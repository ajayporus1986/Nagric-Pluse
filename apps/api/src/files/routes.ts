/**
 * Citizen Application File Tracker (`files`, Phase 8, spec F66).
 *
 *   POST /api/v1/files/applications
 *   GET  /api/v1/files/applications?nodeId=&externalRef=
 *   POST /api/v1/files/applications/:id/visits
 *   GET  /api/v1/public/desk-rules?officeId=
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerFilesRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.get(
    '/api/v1/files/applications',
    {
      config: { access: { kind: 'feature', feature: 'files.applications', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, externalRef: z.string().optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; source_system: string; external_ref: string; node_id: string; office_id: string | null;
        received_at: string; statutory_due_at: string; status: string; visits: string;
      }>(
        pools.files,
        `SELECT a.id, a.source_system, a.external_ref, a.node_id, a.office_id, a.received_at, a.statutory_due_at, a.status,
                (SELECT count(*)::text FROM files.desk_visits v WHERE v.application_id = a.id) AS visits
           FROM files.applications a
          WHERE a.node_id = ANY($1::text[]) AND ($2::text IS NULL OR a.external_ref = $2)
          ORDER BY a.received_at DESC LIMIT 200`,
        [subtree, req.query.externalRef ?? null]
      );
      return {
        applications: r.rows.map((a) => ({
          id: a.id, sourceSystem: a.source_system, externalRef: a.external_ref, nodeId: a.node_id,
          officeId: a.office_id, receivedAt: a.received_at, statutoryDueAt: a.statutory_due_at,
          status: a.status, deskVisitsCount: Number(a.visits)
        }))
      };
    }
  );

  app.post(
    '/api/v1/files/applications',
    {
      config: { access: { kind: 'feature', feature: 'files.applications', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          sourceSystem: z.string().min(2).max(80),
          externalRef: z.string().min(2).max(120),
          nodeId: nodeIdField,
          officeId: z.string().uuid().optional(),
          serviceId: z.string().uuid().optional(),
          applicantRef: z.string().min(2).max(120),
          statutoryDueAt: z.string().datetime()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.files, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO files.applications (source_system, external_ref, node_id, office_id, service_id, applicant_ref, statutory_due_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (source_system, external_ref) DO UPDATE SET status = files.applications.status
           RETURNING id`,
          [b.sourceSystem, b.externalRef, b.nodeId, b.officeId ?? null, b.serviceId ?? null, b.applicantRef, b.statutoryDueAt]
        );
        await writeAudit(c, 'files', {
          action: 'files.application.tracked', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'files.applications',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'file_application', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { sourceSystem: b.sourceSystem, externalRef: b.externalRef }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/files/applications/:id/visits',
    {
      config: {
        access: {
          kind: 'feature', feature: 'files.applications', action: 'update',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.files, 'SELECT node_id FROM files.applications WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-FILES-0001', { id: (req.params as { id: string }).id });
            return r.rows[0].node_id;
          }
        }
      },
      schema: {
        params: uuidParam,
        body: z.object({
          postId: z.string().uuid().optional(),
          officeId: z.string().uuid().optional(),
          stepName: z.string().min(2).max(100),
          outAt: z.string().datetime().optional(),
          newStatus: z.enum(['IN_PROCESS', 'APPROVED', 'REJECTED', 'RETURNED']).optional(),
          outcomeNote: z.string().max(1000).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const vid = await withTx(pools.files, async (c) => {
        const appRow = await c.query<{ node_id: string; status: string }>('SELECT node_id, status FROM files.applications WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!appRow.rows[0]) throw new AppError('NP-FILES-0001', { id: req.params.id });
        if (['APPROVED', 'REJECTED'].includes(appRow.rows[0].status)) throw new AppError('NP-FILES-0001', { status: appRow.rows[0].status });
        const ins = await c.query<{ id: string }>(
          'INSERT INTO files.desk_visits (application_id, post_id, office_id, step_name, out_at, outcome_note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [req.params.id, b.postId ?? null, b.officeId ?? null, b.stepName, b.outAt ?? null, b.outcomeNote ?? null]
        );
        if (b.newStatus) {
          await c.query('UPDATE files.applications SET status = $2 WHERE id = $1', [req.params.id, b.newStatus]);
        }
        await writeAudit(c, 'files', {
          action: 'files.desk_visit.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'files.applications',
          scopePath: policy.pathOf(appRow.rows[0].node_id).join('.'), targetType: 'file_application', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { stepName: b.stepName, newStatus: b.newStatus ?? null }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id: vid };
    }
  );

  app.get(
    '/api/v1/public/desk-rules',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ officeId: z.string().uuid() }).strict() } },
    async (req) => {
      const r = await query<{ step: string; max_days: number; source_ref: string }>(
        pools.files, 'SELECT step, max_days, source_ref FROM files.desk_rules WHERE office_id = $1 ORDER BY step', [req.query.officeId]
      );
      return { rules: r.rows.map((x) => ({ step: x.step, maxDays: x.max_days, sourceRef: x.source_ref })) };
    }
  );
}
