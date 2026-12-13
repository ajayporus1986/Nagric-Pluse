/**
 * Org directory module: an ERP-style register of departments, ministries,
 * statutory authorities, SPVs, SEZ offices and other service providers.
 *
 *   GET    /org/entities?nodeId=        entities in the node's subtree
 *   POST   /org/entities                 create an entity
 *   PATCH  /org/entities/:id              edit an entity (not its node)
 *   DELETE /org/entities/:id              retire an entity (soft delete)
 *
 * `kind` is validated against platform.classification_values (axis
 * orgEntityKind) at write time rather than a hardcoded enum, so a new
 * organization type (a state's own parastatal, say) needs only a new
 * classification row, never a code change. This is the directory every other
 * module (registry services today; intake/case-engine/ground-audit later)
 * can point at instead of a free-text department name.
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const localizedName = (max: number) => z.string().trim().min(1).max(max);
const kindCode = z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/);

const entityCreateBody = z
  .object({
    nodeId: nodeIdField,
    kind: kindCode,
    nameEn: localizedName(300),
    nameHi: localizedName(300),
    parentEntityId: z.string().uuid().nullable().optional(),
    contactEn: z.string().trim().max(500).optional(),
    contactHi: z.string().trim().max(500).optional(),
    canonicalCode: z.string().trim().regex(/^[A-Z0-9_]{2,40}$/).optional(),
    entityLevel: z.enum(['CENTRAL', 'STATE', 'DISTRICT', 'LOCAL']).optional(),
    ministryCode: z.string().trim().max(60).optional(),
    headDesignation: z.string().trim().max(160).optional(),
    officialEmail: z.string().email().max(200).optional(),
    phone: z.string().trim().max(30).optional(),
    officeAddress: z.string().trim().max(500).optional()
  })
  .strict();
const entityUpdateBody = entityCreateBody.omit({ nodeId: true }).partial().strict();

export function registerOrgRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Confirms `kind` is a known, active orgEntityKind value (NP-ORG lookup is admin-addable, never hardcoded). */
  async function assertKnownKind(kind: string): Promise<void> {
    const r = await query(pools.org, `SELECT 1 FROM platform.classification_values WHERE axis_code = 'orgEntityKind' AND code = $1 AND active`, [kind]);
    if (!r.rowCount) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'kind', message: `unknown org entity kind ${kind}` }] });
  }

  /** Node of an existing active entity (404 if unknown or retired). */
  async function entityNodeParam(req: FastifyRequest): Promise<string> {
    const { id } = req.params as { id: string };
    const r = await query<{ node_id: string }>(pools.org, 'SELECT node_id FROM org.entities WHERE id = $1 AND active', [id]);
    if (!r.rows[0]) throw new AppError('NP-ORG-0001', { id });
    return r.rows[0].node_id;
  }

  /** Node of any entity (active, inactive, or archived) for restore/audit lookups. */
  async function anyEntityNodeParam(req: FastifyRequest): Promise<string> {
    const { id } = req.params as { id: string };
    const r = await query<{ node_id: string }>(pools.org, 'SELECT node_id FROM org.entities WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-ORG-0001', { id });
    return r.rows[0].node_id;
  }

  app.get(
    '/api/v1/org/entities',
    {
      config: { access: { kind: 'feature', feature: 'org.directory', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, includeInactive: z.enum(['true', 'false']).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const includeInactive = req.query.includeInactive === 'true';
      const { rows } = await query<Record<string, unknown>>(
        pools.org,
        `SELECT id, node_id, kind, name_en, name_hi, parent_entity_id, contact_en, contact_hi, canonical_code, entity_level, active, archived_at,
                ministry_code, head_designation, official_email, phone, office_address, status
           FROM org.entities
          WHERE node_id = ANY($1::text[])
            AND ($2::boolean OR (active AND archived_at IS NULL))
          ORDER BY name_en LIMIT 2000`,
        [subtree, includeInactive]
      );
      return {
        entities: rows.map((r) => ({
          id: r.id, nodeId: r.node_id, kind: r.kind, nameEn: r.name_en, nameHi: r.name_hi, parentEntityId: r.parent_entity_id,
          contactEn: r.contact_en, contactHi: r.contact_hi, canonicalCode: r.canonical_code, entityLevel: r.entity_level, active: r.active, archivedAt: r.archived_at,
          ministryCode: r.ministry_code ?? null, headDesignation: r.head_designation ?? null, officialEmail: r.official_email ?? null,
          phone: r.phone ?? null, officeAddress: r.office_address ?? null, status: r.status ?? 'ACTIVE'
        }))
      };
    }
  );

  /** Inspects active downstream dependencies (child units, offices, services, vacancies, officers, open cases) before archival. */
  app.get(
    '/api/v1/org/entities/:id/dependencies',
    { config: { access: { kind: 'feature', feature: 'org.directory', action: 'view', node: anyEntityNodeParam } }, schema: { params: uuidParam } },
    async (req) => {
      const id = req.params.id;
      const [children, offices, services, vacancies, officers, grievances] = await Promise.all([
        query<{ n: string }>(pools.org, 'SELECT COUNT(*)::text AS n FROM org.entities WHERE parent_entity_id = $1 AND active', [id]),
        query<{ n: string }>(pools.org, 'SELECT COUNT(*)::text AS n FROM registry.offices WHERE entity_id = $1 AND active', [id]),
        query<{ n: string }>(pools.org, 'SELECT COUNT(*)::text AS n FROM registry.services WHERE entity_id = $1 AND active', [id]),
        query<{ n: string }>(pools.org, `SELECT COUNT(*)::text AS n FROM registry.vacancies WHERE entity_id = $1 AND stage NOT IN ('FILLED','CANCELLED','RECRUITMENT_CLOSED','RECRUITMENT_CANCELLED')`, [id]),
        query<{ n: string }>(pools.org, `SELECT COUNT(*)::text AS n FROM vault.officials WHERE entity_id = $1 AND employment_status NOT IN ('RETIRED','RESIGNED','DECEASED')`, [id]),
        query<{ n: string }>(pools.org, `SELECT COUNT(*)::text AS n FROM intake.grievances WHERE entity_id = $1 AND status NOT IN ('CLOSED','REJECTED','MERGED','TRANSFERRED')`, [id])
      ]);
      const counts = {
        childEntities: Number(children.rows[0]?.n ?? 0),
        offices: Number(offices.rows[0]?.n ?? 0),
        services: Number(services.rows[0]?.n ?? 0),
        openVacancies: Number(vacancies.rows[0]?.n ?? 0),
        officers: Number(officers.rows[0]?.n ?? 0),
        openGrievances: Number(grievances.rows[0]?.n ?? 0)
      };
      const blockingTotal = counts.childEntities + counts.offices + counts.services + counts.openVacancies + counts.officers + counts.openGrievances;
      return { entityId: id, canSafelyDeactivate: blockingTotal === 0, blockingTotal, counts };
    }
  );

  app.post(
    '/api/v1/org/entities',
    { config: { access: { kind: 'feature', feature: 'org.directory', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } }, schema: { body: entityCreateBody } },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      await assertKnownKind(b.kind);
      const id = await withTx(pools.org, async (c) => {
        if (b.parentEntityId) {
          // A parent must sit at this node or an ancestor node, mirroring the subtree the child reports into.
          const p = await c.query<{ node_id: string }>('SELECT node_id FROM org.entities WHERE id = $1 AND active', [b.parentEntityId]);
          if (!p.rows[0]) throw new AppError('NP-ORG-0001', { id: b.parentEntityId });
          const childPath = policy.pathOf(b.nodeId);
          const parentPath = policy.pathOf(p.rows[0].node_id);
          if (!parentPath.every((seg, i) => childPath[i] === seg)) throw new AppError('NP-ORG-0003', { nodeId: b.nodeId, parentNodeId: p.rows[0].node_id });
        }
        const r = await c.query<{ id: string }>(
          `INSERT INTO org.entities (node_id, kind, name_en, name_hi, parent_entity_id, contact_en, contact_hi, canonical_code, entity_level, ministry_code, head_designation, official_email, phone, office_address, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
          [
            b.nodeId, b.kind, b.nameEn, b.nameHi, b.parentEntityId ?? null,
            b.contactEn ?? null, b.contactHi ?? null, b.canonicalCode ?? null, b.entityLevel ?? 'DISTRICT',
            b.ministryCode ?? null, b.headDesignation ?? null, b.officialEmail ?? null, b.phone ?? null, b.officeAddress ?? null, auth.userId
          ]
        );
        const newId = r.rows[0]!.id;
        await writeAudit(c, 'org', {
          action: 'org.entity.created', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'org.directory', ip: req.ip,
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'entity', targetId: newId, decision: req.decision?.decision ?? null,
          detail: { kind: b.kind, nameEn: b.nameEn, canonicalCode: b.canonicalCode ?? null, entityLevel: b.entityLevel ?? 'DISTRICT' }
        });
        return newId;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.patch(
    '/api/v1/org/entities/:id',
    { config: { access: { kind: 'feature', feature: 'org.directory', action: 'update', node: entityNodeParam } }, schema: { params: uuidParam, body: entityUpdateBody } },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      if (b.kind) await assertKnownKind(b.kind);
      await withTx(pools.org, async (c) => {
        const cur = await c.query<{ node_id: string }>('SELECT node_id FROM org.entities WHERE id = $1 AND active FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-ORG-0001', { id: req.params.id });
        if (b.parentEntityId) {
          if (b.parentEntityId === req.params.id) {
            throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'parentEntityId', message: 'entity cannot be its own parent' }] });
          }
          const childPath = policy.pathOf(cur.rows[0].node_id);
          let walkId: string | null = b.parentEntityId;
          const visited = new Set<string>();
          let depth = 0;
          while (walkId && depth < 50) {
            if (walkId === req.params.id) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'parentEntityId', message: 'parentEntityId creates a cycle' }] });
            }
            if (visited.has(walkId)) break;
            visited.add(walkId);
            const p: { rows: { node_id: string; parent_entity_id: string | null }[] } = await c.query<{ node_id: string; parent_entity_id: string | null }>(
              'SELECT node_id, parent_entity_id FROM org.entities WHERE id = $1 AND active',
              [walkId]
            );
            if (!p.rows[0]) {
              if (depth === 0) throw new AppError('NP-ORG-0001', { id: b.parentEntityId });
              break;
            }
            if (depth === 0) {
              const parentPath = policy.pathOf(p.rows[0].node_id);
              if (!parentPath.every((seg, i) => childPath[i] === seg)) {
                throw new AppError('NP-ORG-0003', { nodeId: cur.rows[0].node_id, parentNodeId: p.rows[0].node_id });
              }
            }
            walkId = p.rows[0].parent_entity_id;
            depth++;
          }
        }
        const clearParent = Object.prototype.hasOwnProperty.call(b, 'parentEntityId') && b.parentEntityId === null;
        const r = await c.query(
          `UPDATE org.entities SET
             kind = coalesce($2, kind), name_en = coalesce($3, name_en), name_hi = coalesce($4, name_hi),
             parent_entity_id = CASE WHEN $10 THEN NULL ELSE coalesce($5, parent_entity_id) END,
             contact_en = coalesce($6, contact_en), contact_hi = coalesce($7, contact_hi),
             canonical_code = coalesce($8, canonical_code), entity_level = coalesce($9, entity_level),
             ministry_code = coalesce($11, ministry_code), head_designation = coalesce($12, head_designation),
             official_email = coalesce($13, official_email), phone = coalesce($14, phone),
             office_address = coalesce($15, office_address), updated_at = now()
           WHERE id = $1 AND active RETURNING node_id`,
          [req.params.id, b.kind, b.nameEn, b.nameHi, b.parentEntityId, b.contactEn, b.contactHi, b.canonicalCode, b.entityLevel, clearParent, b.ministryCode, b.headDesignation, b.officialEmail, b.phone, b.officeAddress]
        );
        if (!r.rows[0]) throw new AppError('NP-ORG-0001', { id: req.params.id });
        await writeAudit(c, 'org', {
          action: 'org.entity.updated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'org.directory', ip: req.ip,
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'entity', targetId: req.params.id, decision: req.decision?.decision ?? null, detail: { changed: Object.keys(b) }
        });
      });
      return { ok: true };
    }
  );

  /** Deactivates/archives an entity after enforcing downstream dependency checks (`NP-ORG-0004`). */
  app.delete(
    '/api/v1/org/entities/:id',
    { config: { access: { kind: 'feature', feature: 'org.directory', action: 'delete', node: entityNodeParam } }, schema: { params: uuidParam } },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.org, async (c) => {
        const [children, offices, services, vacancies, officers, grievances] = await Promise.all([
          c.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM org.entities WHERE parent_entity_id = $1 AND active', [req.params.id]),
          c.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM registry.offices WHERE entity_id = $1 AND active', [req.params.id]),
          c.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM registry.services WHERE entity_id = $1 AND active', [req.params.id]),
          c.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM registry.vacancies WHERE entity_id = $1 AND stage NOT IN ('FILLED','CANCELLED','RECRUITMENT_CLOSED','RECRUITMENT_CANCELLED')`, [req.params.id]),
          c.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM vault.officials WHERE entity_id = $1 AND employment_status NOT IN ('RETIRED','RESIGNED','DECEASED')`, [req.params.id]),
          c.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM intake.grievances WHERE entity_id = $1 AND status NOT IN ('CLOSED','REJECTED','MERGED','TRANSFERRED')`, [req.params.id])
        ]);
        const childCount = Number(children.rows[0]?.n ?? 0);
        if (childCount > 0) throw new AppError('NP-ORG-0002', { reason: 'entity has active child entities', id: req.params.id });
        const depSum = Number(offices.rows[0]?.n ?? 0) + Number(services.rows[0]?.n ?? 0) + Number(vacancies.rows[0]?.n ?? 0) + Number(officers.rows[0]?.n ?? 0) + Number(grievances.rows[0]?.n ?? 0);
        if (depSum > 0) {
          throw new AppError('NP-ORG-0004', {
            id: req.params.id,
            offices: Number(offices.rows[0]?.n ?? 0),
            services: Number(services.rows[0]?.n ?? 0),
            vacancies: Number(vacancies.rows[0]?.n ?? 0),
            officers: Number(officers.rows[0]?.n ?? 0),
            grievances: Number(grievances.rows[0]?.n ?? 0)
          });
        }
        const r = await c.query(`UPDATE org.entities SET active = false, status = 'ARCHIVED', archived_at = now(), updated_at = now() WHERE id = $1 AND active RETURNING node_id`, [req.params.id]);
        if (!r.rows[0]) throw new AppError('NP-ORG-0001', { id: req.params.id });
        await writeAudit(c, 'org', {
          action: 'org.entity.retired', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'org.directory', ip: req.ip,
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'entity', targetId: req.params.id, decision: req.decision?.decision ?? null
        });
      });
      return { ok: true };
    }
  );

  /** Reactivates a deactivated or archived organisational entity with audit logging. */
  app.post(
    '/api/v1/org/entities/:id/restore',
    { config: { access: { kind: 'feature', feature: 'org.directory', action: 'update', node: anyEntityNodeParam } }, schema: { params: uuidParam } },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.org, async (c) => {
        const r = await c.query<{ node_id: string }>('UPDATE org.entities SET active = true, archived_at = NULL, updated_at = now() WHERE id = $1 RETURNING node_id', [req.params.id]);
        if (!r.rows[0]) throw new AppError('NP-ORG-0001', { id: req.params.id });
        await writeAudit(c, 'org', {
          action: 'org.entity.restored', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'org.directory', ip: req.ip,
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'entity', targetId: req.params.id, decision: req.decision?.decision ?? null
        });
      });
      return { ok: true };
    }
  );
}
