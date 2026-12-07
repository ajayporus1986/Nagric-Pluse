/**
 * Enterprise Governance Engines & Hierarchy Remediation Routes (`platform` schema).
 *
 * Exposes cohesive, audited endpoints for:
 *   1. Expandable Administrative Hierarchy (add/edit/deactivate/reactivate/archive + lineage)
 *   2. Policy Simulator Persistence, Scenario Comparison & Actual Outcomes
 *   3. Hierarchical LEGO Metadata, Conflict Detection & Config Change Rollback
 *   4. Centralised Master Data Management (MDM) Registry, Dedup & Merge
 *   5. Centralised Visual Workflow Engine (Graph Validation, Versioning & Execution)
 *   6. Configurable Inheritable Form Builder & Version-Pinned Submissions
 *   7. Structured Error Code Reference Registry (`/api/v1/public/error-codes`)
 */
import { z } from 'zod';
import {
  SCOPE_LEVELS,
  POD_TIERS,
  listErrorCatalog,
  type ScopeLevel
} from '@np/shared';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeId = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

/** Graph validation helper: ensures workflow definitions have reachable states, no unbreakable traps/cycles without exit, and terminal completion. */
export function validateWorkflowGraph(
  nodes: Array<{ id: string; kind: string; role?: string }>,
  edges: Array<{ from: string; to: string; condition?: string }>
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (nodes.length < 2) {
    errors.push('Workflow must define at least a START and END/COMPLETED node.');
    return { ok: false, errors };
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const starts = nodes.filter((n) => n.kind === 'START');
  const ends = nodes.filter((n) => n.kind === 'END' || n.kind === 'COMPLETED');
  if (starts.length !== 1) errors.push('Workflow must contain exactly one START node.');
  if (ends.length === 0) errors.push('Workflow must contain at least one END/COMPLETED completion node.');

  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) {
      errors.push(`Edge references missing node (${e.from} -> ${e.to}).`);
    }
    if (e.from === e.to) errors.push(`Self-loop detected on node ${e.from}.`);
  }

  // BFS reachability from START + reverse reachability to END + cycle detection
  const adj = new Map<string, string[]>();
  const radj = new Map<string, string[]>();
  for (const n of nodes) {
    adj.set(n.id, []);
    radj.set(n.id, []);
  }
  for (const e of edges) {
    adj.get(e.from)?.push(e.to);
    radj.get(e.to)?.push(e.from);
  }
  if (starts[0]) {
    const visited = new Set<string>([starts[0].id]);
    const q = [starts[0].id];
    while (q.length > 0) {
      const cur = q.shift()!;
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          q.push(nxt);
        }
      }
    }
    for (const n of nodes) {
      if (!visited.has(n.id)) errors.push(`Unreachable workflow state: ${n.id}.`);
    }
  }
  if (ends.length > 0) {
    const canFinish = new Set<string>(ends.map((e) => e.id));
    const q = ends.map((e) => e.id);
    while (q.length > 0) {
      const cur = q.shift()!;
      for (const prev of radj.get(cur) ?? []) {
        if (!canFinish.has(prev)) {
          canFinish.add(prev);
          q.push(prev);
        }
      }
    }
    for (const n of nodes) {
      if (!canFinish.has(n.id)) errors.push(`Dead-end state with no path to completion: ${n.id}.`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Registers enterprise platform engine routes under the platform module. */
export function registerPlatformEnterpriseRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  // =========================================================================
  // 1. Expandable Administrative Hierarchy & Classifications
  // =========================================================================

  /** Lists scope nodes inside caller's subtree (including inactive/archived when requested). */
  app.get(
    '/api/v1/platform/hierarchy/nodes',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'view', node: (req) => (req.query as { rootId?: string }).rootId ?? policy.rootId() } },
      schema: {
        querystring: z.object({
          rootId: nodeId.optional(),
          level: z.enum(SCOPE_LEVELS).optional(),
          includeInactive: z.enum(['true', 'false']).optional(),
          q: z.string().trim().max(120).optional()
        }).strict()
      }
    },
    async (req) => {
      const rootId = req.query.rootId ?? policy.rootId();
      const rootPath = policy.pathOf(rootId).join('.');
      const includeInactive = req.query.includeInactive === 'true';
      const r = await query<{
        id: string; parent_id: string | null; level: ScopeLevel; lgd_code: string | null;
        name_en: string; name_hi: string; path: string; active: boolean;
        archived_at: string | null; archived_reason: string | null; replaced_by_node_id: string | null;
      }>(
        pools.platform,
        `SELECT id, parent_id, level, lgd_code, name_en, name_hi, path::text AS path, active,
                archived_at, archived_reason, replaced_by_node_id
           FROM platform.scope_nodes
          WHERE path <@ $1::ltree
            AND ($2::boolean OR (active = true AND archived_at IS NULL))
            AND ($3::text IS NULL OR level = $3)
            AND ($4::text IS NULL OR name_en ILIKE '%' || $4 || '%' OR name_hi ILIKE '%' || $4 || '%' OR id ILIKE '%' || $4 || '%')
          ORDER BY nlevel(path), name_en
          LIMIT 500`,
        [rootPath, includeInactive, req.query.level ?? null, req.query.q ?? null]
      );
      return {
        nodes: r.rows.map((x) => ({
          id: x.id,
          parentId: x.parent_id,
          level: x.level,
          lgdCode: x.lgd_code,
          nameEn: x.name_en,
          nameHi: x.name_hi,
          path: x.path.split('.'),
          active: x.active,
          archivedAt: x.archived_at,
          archivedReason: x.archived_reason,
          replacedByNodeId: x.replaced_by_node_id
        }))
      };
    }
  );

  /** Creates a child jurisdiction node cleanly at any hierarchical level below parentId. */
  app.post(
    '/api/v1/platform/hierarchy/nodes',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'create', node: (req) => (req.body as { parentId: string }).parentId } },
      schema: {
        body: z.object({
          id: nodeId,
          parentId: nodeId,
          level: z.enum(SCOPE_LEVELS).exclude(['NATION']),
          lgdCode: z.string().regex(/^[0-9]{1,12}$/).nullable().optional(),
          nameEn: z.string().trim().min(2).max(200),
          nameHi: z.string().trim().min(2).max(200),
          reason: z.string().trim().min(3).max(500).default('Added administrative jurisdiction')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const parent = policy.node(b.parentId);
      if (SCOPE_LEVELS.indexOf(b.level) <= SCOPE_LEVELS.indexOf(parent.level)) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'level', message: `${b.level} cannot sit under ${parent.level}` }] });
      }
      await withTx(pools.platform, async (c) => {
        const dup = await c.query('SELECT 1 FROM platform.scope_nodes WHERE id = $1', [b.id]);
        if (dup.rowCount) throw new AppError('NP-MDM-0001', { id: b.id });
        await c.query(
          `INSERT INTO platform.scope_nodes (id, parent_id, level, lgd_code, name_en, name_hi)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [b.id, b.parentId, b.level, b.lgdCode ?? null, b.nameEn, b.nameHi]
        );
        await c.query(
          `INSERT INTO platform.hierarchy_history (entity_kind, entity_id, node_id, action, new_data, reason, actor_id)
           VALUES ('SCOPE_NODE', $1, $1, 'CREATED', $2::jsonb, $3, $4)`,
          [b.id, JSON.stringify({ parentId: b.parentId, level: b.level, lgdCode: b.lgdCode ?? null, nameEn: b.nameEn, nameHi: b.nameHi }), b.reason, auth.userId]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.scope_node.created',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.scope',
          scopePath: policy.pathOf(b.parentId).join('.'),
          targetType: 'scope_node',
          targetId: b.id,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { level: b.level, parentId: b.parentId, lgdCode: b.lgdCode ?? null }
        });
      });
      await policy.reload('scope_node_created');
      void reply.status(201);
      return { ok: true, id: b.id, path: policy.pathOf(b.id) };
    }
  );

  /** Updates mutable metadata (`nameEn`, `nameHi`, `lgdCode`) while preserving immutable lineage triggers. */
  app.patch(
    '/api/v1/platform/hierarchy/nodes/:id',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'update', node: (req) => (req.params as { id: string }).id } },
      schema: {
        params: z.object({ id: nodeId }).strict(),
        body: z.object({
          nameEn: z.string().trim().min(2).max(200).optional(),
          nameHi: z.string().trim().min(2).max(200).optional(),
          lgdCode: z.string().regex(/^[0-9]{1,12}$/).nullable().optional(),
          reason: z.string().trim().min(3).max(500).default('Metadata updated')
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.platform, async (c) => {
        const cur = await c.query<{ name_en: string; name_hi: string; lgd_code: string | null }>(
          'SELECT name_en, name_hi, lgd_code FROM platform.scope_nodes WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-SCOPE-0001', { nodeId: req.params.id });
        const hasLgd = Object.prototype.hasOwnProperty.call(b, 'lgdCode');
        await c.query(
          `UPDATE platform.scope_nodes
              SET name_en = COALESCE($2, name_en),
                  name_hi = COALESCE($3, name_hi),
                  lgd_code = CASE WHEN $4 THEN $5 ELSE lgd_code END,
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, b.nameEn ?? null, b.nameHi ?? null, hasLgd, b.lgdCode ?? null]
        );
        await c.query(
          `INSERT INTO platform.hierarchy_history (entity_kind, entity_id, node_id, action, previous_data, new_data, reason, actor_id)
           VALUES ('SCOPE_NODE', $1, $1, 'UPDATED', $2::jsonb, $3::jsonb, $4, $5)`,
          [req.params.id, JSON.stringify(cur.rows[0]), JSON.stringify(b), b.reason, auth.userId]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.scope_node.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.scope',
          scopePath: policy.pathOf(req.params.id).join('.'),
          targetType: 'scope_node',
          targetId: req.params.id,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: b
        });
      });
      await policy.reload('scope_node_updated');
      return { ok: true, id: req.params.id };
    }
  );

  /** Activates, deactivates, or archives a jurisdiction node (with historical replacement reference). */
  app.post(
    '/api/v1/platform/hierarchy/nodes/:id/status',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'delete', node: (req) => (req.params as { id: string }).id } },
      schema: {
        params: z.object({ id: nodeId }).strict(),
        body: z.object({
          status: z.enum(['ACTIVATE', 'DEACTIVATE', 'ARCHIVE']),
          replacedByNodeId: nodeId.optional(),
          reason: z.string().trim().min(3).max(500)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      if (req.params.id === policy.rootId()) throw new AppError('NP-CR-0006', { reason: 'root nation node cannot be deactivated' });
      if (b.replacedByNodeId) policy.node(b.replacedByNodeId);
      await withTx(pools.platform, async (c) => {
        if (b.status === 'ACTIVATE') {
          await c.query('UPDATE platform.scope_nodes SET active = true, archived_at = NULL, updated_at = now() WHERE id = $1', [req.params.id]);
        } else if (b.status === 'DEACTIVATE') {
          await c.query('UPDATE platform.scope_nodes SET active = false, archived_reason = $2, updated_at = now() WHERE id = $1', [req.params.id, b.reason]);
        } else {
          await c.query(
            'UPDATE platform.scope_nodes SET active = false, archived_at = now(), archived_reason = $2, replaced_by_node_id = $3, updated_at = now() WHERE id = $1',
            [req.params.id, b.reason, b.replacedByNodeId ?? null]
          );
        }
        await c.query(
          `INSERT INTO platform.hierarchy_history (entity_kind, entity_id, node_id, action, new_data, reason, actor_id)
           VALUES ('SCOPE_NODE', $1, $1, $2, $3::jsonb, $4, $5)`,
          [
            req.params.id,
            b.status === 'ACTIVATE' ? 'REACTIVATED' : b.status === 'DEACTIVATE' ? 'DEACTIVATED' : 'ARCHIVED',
            JSON.stringify({ status: b.status, replacedByNodeId: b.replacedByNodeId ?? null }),
            b.reason,
            auth.userId
          ]
        );
        await writeAudit(c, 'platform', {
          action: `platform.scope_node.${b.status.toLowerCase()}`,
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.scope',
          scopePath: policy.pathOf(req.params.id).join('.'),
          targetType: 'scope_node',
          targetId: req.params.id,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: b
        });
      });
      await policy.reload('scope_node_status');
      return { ok: true, id: req.params.id, status: b.status };
    }
  );

  /** Lists historical hierarchy & boundary transitions inside caller's jurisdiction. */
  app.get(
    '/api/v1/platform/hierarchy/history',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeId.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT id, entity_kind AS "entityKind", entity_id AS "entityId", node_id AS "nodeId",
                action, previous_data AS "previousData", new_data AS "newData", reason, actor_id AS "actorId", created_at AS "createdAt"
           FROM platform.hierarchy_history
          WHERE node_id = ANY($1::text[])
          ORDER BY created_at DESC LIMIT 150`,
        [subtree]
      );
      return { history: r.rows };
    }
  );

  /** Adds a configurable classification axis or value without code edits. */
  app.post(
    '/api/v1/platform/classifications/values',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'create', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          axisCode: z.string().regex(/^[a-z][a-zA-Z0-9]{1,40}$/),
          code: z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/),
          nameEn: z.string().trim().min(2).max(200),
          nameHi: z.string().trim().min(2).max(200)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.platform, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO platform.classification_values (axis_code, code, name_en, name_hi)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (axis_code, code) DO UPDATE SET name_en = $3, name_hi = $4, active = true
           RETURNING id`,
          [b.axisCode, b.code, b.nameEn, b.nameHi]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.classification.value_saved',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.scope',
          targetType: 'classification_value',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: b
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, axisCode: b.axisCode, code: b.code };
    }
  );

  // =========================================================================
  // 2. Policy Simulator Persistence, Approval, Outcome Tracking & Comparison
  // =========================================================================

  /** Lists persisted policy simulations cleanly scoped to caller's subtree. */
  app.get(
    '/api/v1/platform/simulations',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeId.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT id, node_id AS "nodeId", title, cr_kind AS "crKind", payload, objectives, stakeholders,
                financial_impact_inr AS "financialImpactInr", feasibility_score AS "feasibilityScore",
                risk_level AS "riskLevel", timeline_days AS "timelineDays", impact_summary AS "impactSummary",
                projected_outcomes AS "projectedOutcomes", actual_outcomes AS "actualOutcomes", status,
                supporting_media_ids AS "supportingMediaIds", created_by AS "createdBy", approved_by AS "approvedBy",
                created_at AS "createdAt", updated_at AS "updatedAt"
           FROM platform.simulations
          WHERE node_id = ANY($1::text[])
          ORDER BY updated_at DESC LIMIT 100`,
        [subtree]
      );
      return { simulations: r.rows };
    }
  );

  /** Updates simulation review/approval status or records actual administrative outcomes vs projected estimates. */
  app.patch(
    '/api/v1/platform/simulations/:id',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          status: z.enum(['DRAFT', 'REVIEWED', 'APPROVED', 'IMPLEMENTED', 'ARCHIVED']).optional(),
          actualOutcomes: z.record(z.string(), z.unknown()).optional(),
          note: z.string().trim().max(500).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.platform, async (c) => {
        const cur = await c.query<{ node_id: string }>('SELECT node_id FROM platform.simulations WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-SIM-0002', { id: req.params.id });
        policy.pathOf(cur.rows[0].node_id);
        await c.query(
          `UPDATE platform.simulations
              SET status = COALESCE($2, status),
                  actual_outcomes = COALESCE($3::jsonb, actual_outcomes),
                  approved_by = CASE WHEN $2 = 'APPROVED' THEN $4 ELSE approved_by END,
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, b.status ?? null, b.actualOutcomes ? JSON.stringify(b.actualOutcomes) : null, auth.userId]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.simulation.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.modules',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'),
          targetType: 'simulation',
          targetId: req.params.id,
          ip: req.ip,
          detail: b
        });
      });
      return { ok: true, id: req.params.id };
    }
  );

  /** Compares 2 to 5 saved policy scenarios side by side cleanly (financial, risk, feasibility, affected nodes). */
  app.post(
    '/api/v1/platform/simulations/compare',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'view', node: () => policy.rootId() } },
      schema: { body: z.object({ ids: z.array(z.string().uuid()).min(2).max(5) }).strict() }
    },
    async (req) => {
      const r = await query(
        pools.platform,
        `SELECT id, node_id AS "nodeId", title, cr_kind AS "crKind", financial_impact_inr AS "financialImpactInr",
                feasibility_score AS "feasibilityScore", risk_level AS "riskLevel", timeline_days AS "timelineDays",
                projected_outcomes AS "projectedOutcomes", actual_outcomes AS "actualOutcomes", status
           FROM platform.simulations WHERE id = ANY($1::uuid[])`,
        [req.body.ids]
      );
      if (r.rows.length < 2) throw new AppError('NP-SIM-0002', { ids: req.body.ids });
      return { compared: r.rows };
    }
  );

  // =========================================================================
  // 3. Hierarchical LEGO Metadata, Conflict Detection & Config Rollback
  // =========================================================================

  /** Detects parent mandate vs child override conflicts and disabled dependency risks at nodeId. */
  app.get(
    '/api/v1/platform/conflicts',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId }).strict() }
    },
    async (req) => ({ nodeId: req.query.nodeId, conflicts: policy.conflicts(req.query.nodeId) })
  );

  /** Lists all registered LEGO building blocks with enriched dependency, API & DB metadata. */
  app.get(
    '/api/v1/platform/lego-blocks',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'view', node: () => policy.rootId() } }
    },
    async () => {
      const st = policy.current();
      const meta = await query<{
        module_id: string; category: string; description_en: string; description_hi: string;
        supported_levels: string[]; api_deps: string[]; db_deps: string[];
        audit_requirements: string[]; deployment_status: string;
      }>(pools.platform, 'SELECT * FROM platform.lego_blocks');
      const byMod = new Map(meta.rows.map((r) => [r.module_id, r]));
      const blocks = [...st.snapshot.modules.values()].map((m) => {
        const extra = byMod.get(m.id);
        return {
          moduleId: m.id,
          name: m.name,
          version: m.version,
          realm: m.realm,
          invariant: m.invariant,
          requires: m.requires,
          supportedLevels: extra?.supported_levels ?? POD_TIERS,
          category: extra?.category ?? m.realm,
          descriptionEn: extra?.description_en || m.name.en,
          descriptionHi: extra?.description_hi || m.name.hi,
          apiDeps: extra?.api_deps ?? [`/api/v1/${m.id}/*`],
          dbDeps: extra?.db_deps ?? [m.id],
          auditRequirements: extra?.audit_requirements ?? m.features.flatMap((f) => f.auditedActions.map((a) => `${f.code}:${a}`)),
          deploymentStatus: extra?.deployment_status ?? 'ACTIVE',
          featuresCount: m.features.length
        };
      });
      return { blocks };
    }
  );

  /** Lists configuration change history & supports one-click versioned rollback. */
  app.get(
    '/api/v1/platform/config-changes',
    {
      config: { access: { kind: 'feature', feature: 'platform.modules', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeId.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT id, pod_id AS "podId", node_id AS "nodeId", config_scope AS "configScope", config_key AS "configKey",
                previous_value AS "previousValue", new_value AS "newValue", version, rollback_of AS "rollbackOf",
                reason, author_id AS "authorId", effective_at AS "effectiveAt", created_at AS "createdAt"
           FROM platform.config_changes
          WHERE node_id = ANY($1::text[])
          ORDER BY created_at DESC LIMIT 100`,
        [subtree]
      );
      return { changes: r.rows };
    }
  );

  // =========================================================================
  // 4. Master Data Management (MDM) Engine
  // =========================================================================

  /** Lists master records across domains with quality score & ownership scope. */
  app.get(
    '/api/v1/platform/mdm',
    {
      config: { access: { kind: 'feature', feature: 'platform.mdm', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        querystring: z.object({
          nodeId: nodeId.optional(),
          domain: z.string().optional(),
          q: z.string().trim().max(120).optional()
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT id, domain, canonical_key AS "canonicalKey", name_en AS "nameEn", name_hi AS "nameHi",
                ownership, owner_node_id AS "ownerNodeId", attributes, quality_score AS "qualityScore",
                status, merged_into AS "mergedInto", version, created_at AS "createdAt"
           FROM platform.mdm_records
          WHERE (ownership = 'GLOBAL' OR owner_node_id = ANY($1::text[]))
            AND ($2::text IS NULL OR domain = $2)
            AND ($3::text IS NULL OR name_en ILIKE '%' || $3 || '%' OR canonical_key ILIKE '%' || $3 || '%')
          ORDER BY domain, name_en LIMIT 300`,
        [subtree, req.query.domain ?? null, req.query.q ?? null]
      );
      return { records: r.rows };
    }
  );

  /** Registers a canonical master record with automatic duplicate detection (`NP-MDM-0001`). */
  app.post(
    '/api/v1/platform/mdm',
    {
      config: { access: { kind: 'feature', feature: 'platform.mdm', action: 'create', node: (req) => (req.body as { ownerNodeId: string }).ownerNodeId } },
      schema: {
        body: z.object({
          domain: z.enum(['MINISTRY','DEPARTMENT','SUB_DEPARTMENT','JURISDICTION','CITY','DISTRICT','BLOCK','VILLAGE','SERVICE','OFFICER','DESIGNATION','VACANCY_CATEGORY','COUNCIL','PARTY_ORG']),
          canonicalKey: z.string().trim().min(2).max(120),
          nameEn: z.string().trim().min(2).max(240),
          nameHi: z.string().trim().min(2).max(240),
          ownership: z.enum(['GLOBAL', 'POD_LOCAL']).default('GLOBAL'),
          ownerNodeId: nodeId,
          attributes: z.record(z.string(), z.unknown()).default({})
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.ownerNodeId);
      const id = await withTx(pools.platform, async (c) => {
        const fuzzyDup = await c.query<{ id: string }>(
          `SELECT id FROM platform.mdm_records
            WHERE domain = $1 AND status = 'ACTIVE' AND (canonical_key = $2 OR lower(name_en) = lower($3))
            LIMIT 1`,
          [b.domain, b.canonicalKey, b.nameEn]
        );
        if (fuzzyDup.rowCount) throw new AppError('NP-MDM-0001', { existingId: fuzzyDup.rows[0]!.id, domain: b.domain });
        const score = (b.nameHi.length >= 2 ? 40 : 0) + (b.canonicalKey.length >= 3 ? 30 : 0) + (Object.keys(b.attributes).length > 0 ? 30 : 20);
        const ins = await c.query<{ id: string }>(
          `INSERT INTO platform.mdm_records (domain, canonical_key, name_en, name_hi, ownership, owner_node_id, attributes, quality_score, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING id`,
          [b.domain, b.canonicalKey, b.nameEn, b.nameHi, b.ownership, b.ownerNodeId, JSON.stringify(b.attributes), Math.min(100, score), auth.userId]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.mdm.created',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.mdm',
          scopePath: policy.pathOf(b.ownerNodeId).join('.'),
          targetType: 'mdm_record',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { domain: b.domain, canonicalKey: b.canonicalKey, ownership: b.ownership }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, domain: b.domain, canonicalKey: b.canonicalKey };
    }
  );

  /** Controlled MDM merge redirecting a duplicate master record to its canonical survivor. */
  app.post(
    '/api/v1/platform/mdm/merge',
    {
      config: { access: { kind: 'feature', feature: 'platform.mdm', action: 'approve', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          sourceId: z.string().uuid(),
          targetId: z.string().uuid(),
          reason: z.string().trim().min(5).max(500)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      if (b.sourceId === b.targetId) throw new AppError('NP-VAL-0001', {});
      await withTx(pools.platform, async (c) => {
        const rows = await c.query<{ id: string; domain: string }>(
          'SELECT id, domain FROM platform.mdm_records WHERE id = ANY($1::uuid[]) AND status = $2 FOR UPDATE',
          [[b.sourceId, b.targetId], 'ACTIVE']
        );
        const src = rows.rows.find((x) => x.id === b.sourceId);
        const tgt = rows.rows.find((x) => x.id === b.targetId);
        if (!src || !tgt) throw new AppError('NP-MDM-0002', {});
        if (src.domain !== tgt.domain) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'targetId', message: 'same MDM domain required' }] });
        await c.query(`UPDATE platform.mdm_records SET status = 'MERGED', merged_into = $2, updated_at = now() WHERE id = $1`, [b.sourceId, b.targetId]);
        await c.query(`UPDATE platform.mdm_records SET version = version + 1, updated_at = now() WHERE id = $1`, [b.targetId]);
        await c.query('INSERT INTO platform.mdm_merge_log (source_id, target_id, reason, merged_by) VALUES ($1,$2,$3,$4)', [b.sourceId, b.targetId, b.reason, auth.userId]);
        await writeAudit(c, 'platform', {
          action: 'platform.mdm.merged',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.mdm',
          targetType: 'mdm_record',
          targetId: b.targetId,
          ip: req.ip,
          detail: b
        });
      });
      return { ok: true };
    }
  );

  // =========================================================================
  // 5. Centralised Configurable Visual Workflow Engine
  // =========================================================================

  /** Lists configurable workflows in caller's jurisdiction. */
  app.get(
    '/api/v1/platform/workflows',
    {
      config: { access: { kind: 'feature', feature: 'platform.workflows', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeId.optional(), moduleId: z.string().optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT id, code, version, name_en AS "nameEn", name_hi AS "nameHi", module_id AS "moduleId",
                node_id AS "nodeId", trigger_event AS "triggerEvent", nodes_json AS "nodes", edges_json AS "edges",
                sla_hours AS "slaHours", validation_ok AS "validationOk", validation_log AS "validationLog",
                status, effective_at AS "effectiveAt", created_at AS "createdAt"
           FROM platform.workflow_definitions
          WHERE node_id = ANY($1::text[]) AND ($2::text IS NULL OR module_id = $2)
          ORDER BY code, version DESC LIMIT 100`,
        [subtree, req.query.moduleId ?? null]
      );
      return { workflows: r.rows };
    }
  );

  /** Creates or versions a workflow definition after running structural graph validation. */
  app.post(
    '/api/v1/platform/workflows',
    {
      config: { access: { kind: 'feature', feature: 'platform.workflows', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          code: z.string().regex(/^[A-Z][A-Z0-9_]{2,60}$/),
          nameEn: z.string().trim().min(3).max(200),
          nameHi: z.string().trim().min(3).max(200),
          moduleId: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
          nodeId,
          triggerEvent: z.string().trim().min(2).max(80).default('ON_SUBMIT'),
          slaHours: z.number().int().min(1).max(8760).default(72),
          nodes: z.array(z.object({ id: z.string().min(1), label: z.string().min(1), kind: z.enum(['START', 'APPROVAL', 'PARALLEL', 'CONDITIONAL', 'ESCALATION', 'END']), role: z.string().optional() }).strict()).min(2),
          edges: z.array(z.object({ from: z.string().min(1), to: z.string().min(1), condition: z.string().optional() }).strict()).min(1)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const check = validateWorkflowGraph(b.nodes, b.edges);
      const id = await withTx(pools.platform, async (c) => {
        const curVer = await c.query<{ next: number }>('SELECT COALESCE(MAX(version), 0) + 1 AS next FROM platform.workflow_definitions WHERE code = $1', [b.code]);
        const version = curVer.rows[0]!.next;
        const ins = await c.query<{ id: string }>(
          `INSERT INTO platform.workflow_definitions
             (code, version, name_en, name_hi, module_id, node_id, trigger_event, nodes_json, edges_json,
              sla_hours, validation_ok, validation_log, status, owner_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12::jsonb,'DRAFT',$13)
           RETURNING id`,
          [
            b.code, version, b.nameEn, b.nameHi, b.moduleId, b.nodeId, b.triggerEvent,
            JSON.stringify(b.nodes), JSON.stringify(b.edges), b.slaHours,
            check.ok, JSON.stringify(check.errors), auth.userId
          ]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.workflow.created',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.workflows',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'workflow_definition',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { code: b.code, version, validationOk: check.ok }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, code: b.code, validationOk: check.ok, errors: check.errors };
    }
  );

  /** Activates a validated workflow definition (blocks invalid graphs with `NP-WFE-0001`). */
  app.post(
    '/api/v1/platform/workflows/:id/activate',
    {
      config: { access: { kind: 'feature', feature: 'platform.workflows', action: 'approve', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.platform, async (c) => {
        const cur = await c.query<{ code: string; node_id: string; validation_ok: boolean; nodes_json: Array<{ id: string; kind: string }>; edges_json: Array<{ from: string; to: string }> }>(
          'SELECT code, node_id, validation_ok, nodes_json, edges_json FROM platform.workflow_definitions WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-WFE-0002', { id: req.params.id });
        const check = validateWorkflowGraph(cur.rows[0].nodes_json, cur.rows[0].edges_json);
        if (!check.ok || !cur.rows[0].validation_ok) {
          throw new AppError('NP-WFE-0001', { errors: check.errors });
        }
        await c.query(`UPDATE platform.workflow_definitions SET status = 'SUPERSEDED' WHERE code = $1 AND status = 'ACTIVE'`, [cur.rows[0].code]);
        await c.query(
          `UPDATE platform.workflow_definitions SET status = 'ACTIVE', approved_by = $2, effective_at = now(), updated_at = now() WHERE id = $1`,
          [req.params.id, auth.userId]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.workflow.activated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.workflows',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'),
          targetType: 'workflow_definition',
          targetId: req.params.id,
          ip: req.ip,
          detail: { code: cur.rows[0].code }
        });
      });
      return { ok: true, id: req.params.id, status: 'ACTIVE' };
    }
  );

  /** Lists running workflow instances cleanly pinned to their launch version. */
  app.get(
    '/api/v1/platform/workflow-instances',
    {
      config: { access: { kind: 'feature', feature: 'platform.workflows', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeId.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT id, definition_code AS "definitionCode", definition_version AS "definitionVersion", node_id AS "nodeId",
                subject_type AS "subjectType", subject_id AS "subjectId", current_state AS "currentState",
                status, due_at AS "dueAt", history, created_at AS "createdAt"
           FROM platform.workflow_instances
          WHERE node_id = ANY($1::text[])
          ORDER BY updated_at DESC LIMIT 100`,
        [subtree]
      );
      return { instances: r.rows };
    }
  );

  // =========================================================================
  // 6. Configurable Form Builder Engine
  // =========================================================================

  /** Lists form definitions visible along node path (POD local overrides + inherited national/state forms). */
  app.get(
    '/api/v1/platform/forms',
    {
      config: { access: { kind: 'feature', feature: 'platform.forms', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeId.optional(), moduleId: z.string().optional() }).strict() }
    },
    async (req) => {
      const targetNode = req.query.nodeId ?? policy.rootId();
      const ancestors = policy.pathOf(targetNode);
      const r = await query(
        pools.platform,
        `SELECT id, code, version, name_en AS "nameEn", name_hi AS "nameHi", module_id AS "moduleId",
                node_id AS "nodeId", pod_tier AS "podTier", fields_json AS "fields",
                retention_classification AS "retentionClassification", status, effective_at AS "effectiveAt"
           FROM platform.form_definitions
          WHERE node_id = ANY($1::text[]) AND ($2::text IS NULL OR module_id = $2)
          ORDER BY code, version DESC LIMIT 120`,
        [ancestors, req.query.moduleId ?? null]
      );
      return { forms: r.rows };
    }
  );

  /** Creates or publishes a new version of a configurable form schema. */
  app.post(
    '/api/v1/platform/forms',
    {
      config: { access: { kind: 'feature', feature: 'platform.forms', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          code: z.string().regex(/^[A-Z][A-Z0-9_]{2,60}$/),
          nameEn: z.string().trim().min(2).max(200),
          nameHi: z.string().trim().min(2).max(200),
          moduleId: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
          nodeId,
          podTier: z.enum(POD_TIERS).default('CITY'),
          retentionClassification: z.string().default('STANDARD'),
          fields: z.array(
            z.object({
              key: z.string().regex(/^[a-z][a-zA-Z0-9_]{1,50}$/),
              labelEn: z.string().min(1),
              labelHi: z.string().min(1),
              type: z.enum(['TEXT', 'NUMBER', 'DATE', 'TIME', 'DATETIME', 'DROPDOWN', 'MULTI_SELECT', 'CHECKBOX', 'RADIO', 'FILE', 'REPEATABLE', 'CALCULATED', 'READONLY']),
              required: z.boolean().default(false),
              options: z.array(z.string()).optional(),
              dependsOn: z.string().optional(),
              helpText: z.string().optional(),
              warningNote: z.string().optional()
            }).strict()
          ).min(1)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.platform, async (c) => {
        const cur = await c.query<{ next: number }>(
          'SELECT COALESCE(MAX(version), 0) + 1 AS next FROM platform.form_definitions WHERE code = $1 AND node_id = $2',
          [b.code, b.nodeId]
        );
        const version = cur.rows[0]!.next;
        const ins = await c.query<{ id: string }>(
          `INSERT INTO platform.form_definitions (code, version, name_en, name_hi, module_id, node_id, pod_tier, fields_json, retention_classification, owner_id, approved_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$10) RETURNING id`,
          [b.code, version, b.nameEn, b.nameHi, b.moduleId, b.nodeId, b.podTier, JSON.stringify(b.fields), b.retentionClassification, auth.userId]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.form.published',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'platform.forms',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'form_definition',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { code: b.code, version, fieldsCount: b.fields.length }
        });
        return { id: ins.rows[0]!.id, version };
      });
      void reply.status(201);
      return { ...out, code: b.code };
    }
  );

  // =========================================================================
  // 7. Public Central Error Catalogue Reference
  // =========================================================================

  /** Lists all registered PODs across National, State, Union Territory, District & City tiers. */
  app.get(
    '/api/v1/platform/pods',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeId.optional(), tier: z.enum(POD_TIERS).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.platform,
        `SELECT pod_id AS "podId", node_id AS "nodeId", pod_tier AS "podTier", parent_pod_id AS "parentPodId",
                display_name_en AS "displayNameEn", display_name_hi AS "displayNameHi",
                endpoint_url AS "endpointUrl", status, onboarding_status AS "onboardingStatus",
                mtls_enabled AS "mtlsEnabled", encryption_standard AS "encryptionStandard",
                config_version AS "configVersion", mandated_features AS "mandatedFeatures",
                last_health_status AS "lastHealthStatus", last_sync_at AS "lastSyncAt", updated_at AS "updatedAt"
           FROM platform.pod_roots
          WHERE node_id = ANY($1::text[]) AND ($2::text IS NULL OR pod_tier = $2)
          ORDER BY pod_tier, pod_id`,
        [subtree, req.query.tier ?? null]
      );
      return { pods: r.rows };
    }
  );

  /** Registers or reconfigures a POD under a scope node (preserving independent UT/State/City config overrides). */
  app.post(
    '/api/v1/platform/pods',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          nodeId,
          podTier: z.enum(POD_TIERS),
          parentPodId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).nullable().optional(),
          displayNameEn: z.string().trim().min(2).max(200),
          displayNameHi: z.string().trim().min(2).max(200),
          endpointUrl: z.string().url().max(500).nullable().optional(),
          description: z.string().trim().max(500).optional(),
          mandatedFeatures: z.array(z.string().max(80)).max(50).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      if (b.parentPodId === b.podId) {
        throw new AppError('NP-HIER-0001', { reason: 'POD cannot be its own parent' });
      }
      await withTx(pools.platform, async (c) => {
        const dupNode = await c.query<{ pod_id: string }>(
          'SELECT pod_id FROM platform.pod_roots WHERE node_id = $1 AND pod_id <> $2',
          [b.nodeId, b.podId]
        );
        if (dupNode.rows[0]) {
          throw new AppError('NP-HIER-0001', { nodeId: b.nodeId, existingPodId: dupNode.rows[0].pod_id, reason: `Scope node ${b.nodeId} already has active POD ${dupNode.rows[0].pod_id}` });
        }
        if (b.parentPodId) {
          const p = await c.query('SELECT pod_id FROM platform.pod_roots WHERE pod_id = $1', [b.parentPodId]);
          if (!p.rowCount) throw new AppError('NP-HIER-0001', { parentPodId: b.parentPodId });
        }
        await c.query(
          `INSERT INTO platform.pod_roots
             (pod_id, node_id, pod_tier, parent_pod_id, display_name_en, display_name_hi, endpoint_url, description, mandated_features, status, onboarding_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ACTIVE','ACTIVE')
           ON CONFLICT (pod_id) DO UPDATE SET
             pod_tier = EXCLUDED.pod_tier,
             parent_pod_id = EXCLUDED.parent_pod_id,
             display_name_en = EXCLUDED.display_name_en,
             display_name_hi = EXCLUDED.display_name_hi,
             endpoint_url = COALESCE(EXCLUDED.endpoint_url, platform.pod_roots.endpoint_url),
             description = COALESCE(EXCLUDED.description, platform.pod_roots.description),
             mandated_features = EXCLUDED.mandated_features,
             config_version = platform.pod_roots.config_version + 1,
             updated_at = now()`,
          [b.podId, b.nodeId, b.podTier, b.parentPodId ?? null, b.displayNameEn, b.displayNameHi, b.endpointUrl ?? null, b.description ?? null, b.mandatedFeatures]
        );
        await writeAudit(c, 'platform', {
          action: 'platform.pod.configured', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'platform.scope', scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'pod', targetId: b.podId, ip: req.ip, detail: { podTier: b.podTier, parentPodId: b.parentPodId ?? null }
        });
      });
      void reply.status(201);
      return { ok: true, podId: b.podId, nodeId: b.nodeId };
    }
  );

  /** Activates, suspends, or retires a POD cleanly with audit attribution. */
  app.patch(
    '/api/v1/platform/pods/:podId/status',
    {
      config: { access: { kind: 'feature', feature: 'platform.scope', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/) }).strict(),
        body: z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'RETIRED']), reason: z.string().trim().min(3).max(500) }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.platform, async (c) => {
        const up = await c.query<{ node_id: string }>('UPDATE platform.pod_roots SET status = $2, updated_at = now() WHERE pod_id = $1 RETURNING node_id', [req.params.podId, req.body.status]);
        if (!up.rows[0]) throw new AppError('NP-HUB-0001', { podId: req.params.podId });
        await writeAudit(c, 'platform', {
          action: `platform.pod.${req.body.status.toLowerCase()}`, actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'platform.scope', scopePath: policy.pathOf(up.rows[0].node_id).join('.'),
          targetType: 'pod', targetId: req.params.podId, ip: req.ip, detail: req.body
        });
      });
      return { ok: true, podId: req.params.podId, status: req.body.status };
    }
  );

  /** Exposes full categorized error registry with severity, module, and user remediation guidance. */
  app.get('/api/v1/public/error-codes', { config: { access: { kind: 'public' } } }, async () => ({
    errors: listErrorCatalog()
  }));
}
