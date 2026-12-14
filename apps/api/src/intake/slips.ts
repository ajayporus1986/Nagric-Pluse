/**
 * Paper complaint slip OCR capture & staff verification (`intake`, Phase 9, spec F129).
 *
 *   POST /api/v1/intake/paper-slips
 *   GET  /api/v1/intake/paper-slips?nodeId=
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerIntakeSlipRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.post(
    '/api/v1/intake/paper-slips',
    {
      config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'update', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          mediaId: z.string().uuid().optional(),
          ocrText: z.string().trim().min(3).max(8000),
          grievanceId: z.string().uuid().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      if (b.grievanceId) {
        const g = await query<{ node_id: string }>(pools.intake, 'SELECT node_id FROM intake.grievances WHERE id = $1', [b.grievanceId]);
        if (!g.rows[0]) throw new AppError('NP-CASE-0001', { grievanceId: b.grievanceId });
        if (!policy.subtree(b.nodeId, 5000).includes(g.rows[0].node_id)) throw new AppError('NP-POL-0001', { grievanceId: b.grievanceId });
      }
      const id = await withTx(pools.intake, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO intake.paper_slips (node_id, media_id, ocr_text, checked_by, grievance_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [b.nodeId, b.mediaId ?? null, b.ocrText, auth.userId, b.grievanceId ?? null]
        );
        await writeAudit(c, 'intake', {
          action: 'intake.paper_slip_create', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'intake.grievances',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'paper_slip', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { grievanceId: b.grievanceId ?? null }
        });
        return ins.rows[0]!.id;
      });
      return reply.code(201).send({ id });
    }
  );

  app.get(
    '/api/v1/intake/paper-slips',
    {
      config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; node_id: string; media_id: string | null; ocr_text: string; grievance_id: string | null; created_at: string }>(
        pools.intake,
        'SELECT id, node_id, media_id, ocr_text, grievance_id, created_at FROM intake.paper_slips WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100',
        [subtree]
      );
      return {
        slips: r.rows.map((s) => ({
          id: s.id, nodeId: s.node_id, mediaId: s.media_id, ocrText: s.ocr_text, grievanceId: s.grievance_id, createdAt: s.created_at
        }))
      };
    }
  );
}
