/**
 * Crisis & disaster coordination mode (`crisis`, Phase 9, spec F67).
 *
 *   GET   /api/v1/crisis/activations?nodeId=
 *   POST  /api/v1/crisis/activations
 *   PATCH /api/v1/crisis/activations/:id
 *   POST  /api/v1/crisis/resources
 *   PATCH /api/v1/crisis/resources/:id
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerCrisisRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.get(
    '/api/v1/crisis/activations',
    {
      config: { access: { kind: 'feature', feature: 'crisis.mode', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const a = await query<{
        id: string; kind: string; node_ids: string[]; title_en: string; title_hi: string;
        active_from: string; active_until: string | null; ratified_cr_id: string | null; status: string;
      }>(
        pools.crisis,
        `SELECT id, kind, node_ids, title_en, title_hi, active_from, active_until, ratified_cr_id, status
           FROM crisis.activations
          WHERE node_ids && $1::text[]
          ORDER BY active_from DESC LIMIT 50`,
        [subtree]
      );
      const t = await query<{
        id: string; activation_id: string; from_node_id: string; to_node_id: string;
        resource_kind: string; quantity: number; status: string; created_at: string;
      }>(
        pools.crisis,
        `SELECT id, activation_id, from_node_id, to_node_id, resource_kind, quantity, status, created_at
           FROM crisis.resource_transfers
          WHERE from_node_id = ANY($1::text[]) OR to_node_id = ANY($1::text[])
          ORDER BY created_at DESC LIMIT 100`,
        [subtree]
      );
      return {
        activations: a.rows.map((r) => ({
          id: r.id, kind: r.kind, nodeIds: r.node_ids, titleEn: r.title_en, titleHi: r.title_hi,
          activeFrom: r.active_from, activeUntil: r.active_until, ratifiedCrId: r.ratified_cr_id, status: r.status
        })),
        transfers: t.rows.map((r) => ({
          id: r.id, activationId: r.activation_id, fromNodeId: r.from_node_id, toNodeId: r.to_node_id,
          resourceKind: r.resource_kind, quantity: r.quantity, status: r.status, createdAt: r.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/crisis/activations',
    {
      config: { access: { kind: 'feature', feature: 'crisis.mode', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          kind: z.enum(['FLOOD', 'CYCLONE', 'EARTHQUAKE', 'EPIDEMIC', 'HEATWAVE', 'INFRA_COLLAPSE', 'OTHER']),
          nodeIds: z.array(nodeIdField).min(1).max(200),
          titleEn: z.string().trim().min(3).max(200),
          titleHi: z.string().trim().min(3).max(200),
          activeUntil: z.string().datetime().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const allowed = new Set(policy.subtree(b.nodeId, 5000));
      for (const nid of b.nodeIds) {
        policy.node(nid);
        if (!allowed.has(nid)) throw new AppError('NP-POL-0001', { nodeId: nid });
      }
      const id = await withTx(pools.crisis, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO crisis.activations (kind, node_ids, title_en, title_hi, active_until, activated_by)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [b.kind, b.nodeIds, b.titleEn, b.titleHi, b.activeUntil ?? null, auth.userId]
        );
        await writeAudit(c, 'crisis', {
          action: 'crisis.activate', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'crisis.mode',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'crisis_activation', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { kind: b.kind, nodeIds: b.nodeIds }
        });
        return ins.rows[0]!.id;
      });
      return reply.code(201).send({ id, status: 'ACTIVE' });
    }
  );

  app.patch(
    '/api/v1/crisis/activations/:id',
    {
      config: { access: { kind: 'feature', feature: 'crisis.mode', action: 'update', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        params: uuidParam,
        body: z.object({ nodeId: nodeIdField, status: z.enum(['ACTIVE', 'ENDED']) }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.crisis, async (c) => {
        const cur = await c.query<{ status: string; node_ids: string[] }>('SELECT status, node_ids FROM crisis.activations WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-CRISIS-0001', { id: req.params.id });
        const allowed = new Set(policy.subtree(b.nodeId, 5000));
        if (!cur.rows[0].node_ids.some((n) => allowed.has(n))) throw new AppError('NP-POL-0001', { id: req.params.id });
        if (cur.rows[0].status === 'ENDED' && b.status === 'ACTIVE') throw new AppError('NP-CRISIS-0001', { status: cur.rows[0].status });
        await c.query(
          `UPDATE crisis.activations SET status = $2, active_until = CASE WHEN $2 = 'ENDED' THEN COALESCE(active_until, now()) ELSE active_until END WHERE id = $1`,
          [req.params.id, b.status]
        );
        await writeAudit(c, 'crisis', {
          action: 'crisis.update', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'crisis.mode',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'crisis_activation', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { status: b.status }
        });
      });
      return { id: req.params.id, status: b.status };
    }
  );

  app.post(
    '/api/v1/crisis/resources',
    {
      config: { access: { kind: 'feature', feature: 'crisis.mode', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          activationId: z.string().uuid(),
          fromNodeId: nodeIdField,
          toNodeId: nodeIdField,
          resourceKind: z.string().trim().min(2).max(120),
          quantity: z.number().int().min(1)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.fromNodeId);
      policy.node(b.toNodeId);
      const act = await query<{ id: string; status: string }>(pools.crisis, 'SELECT id, status FROM crisis.activations WHERE id = $1', [b.activationId]);
      if (!act.rows[0]) throw new AppError('NP-CRISIS-0001', { activationId: b.activationId });
      if (act.rows[0].status !== 'ACTIVE') throw new AppError('NP-CRISIS-0001', { status: act.rows[0].status });

      const id = await withTx(pools.crisis, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO crisis.resource_transfers (activation_id, from_node_id, to_node_id, resource_kind, quantity, dispatched_by)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [b.activationId, b.fromNodeId, b.toNodeId, b.resourceKind, b.quantity, auth.userId]
        );
        await writeAudit(c, 'crisis', {
          action: 'crisis.resource_dispatch', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'crisis.mode',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'crisis_resource', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { fromNodeId: b.fromNodeId, toNodeId: b.toNodeId, resourceKind: b.resourceKind, quantity: b.quantity }
        });
        return ins.rows[0]!.id;
      });
      return reply.code(201).send({ id, status: 'DISPATCHED' });
    }
  );

  app.patch(
    '/api/v1/crisis/resources/:id',
    {
      config: { access: { kind: 'feature', feature: 'crisis.mode', action: 'update', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        params: uuidParam,
        body: z.object({ nodeId: nodeIdField, status: z.enum(['DELIVERED', 'CANCELLED']) }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.crisis, async (c) => {
        const cur = await c.query<{ status: string; from_node_id: string; to_node_id: string }>(
          'SELECT status, from_node_id, to_node_id FROM crisis.resource_transfers WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-CRISIS-0001', { id: req.params.id });
        const allowed = new Set(policy.subtree(b.nodeId, 5000));
        if (!allowed.has(cur.rows[0].from_node_id) && !allowed.has(cur.rows[0].to_node_id)) throw new AppError('NP-POL-0001', { id: req.params.id });
        if (cur.rows[0].status !== 'DISPATCHED') throw new AppError('NP-CRISIS-0001', { status: cur.rows[0].status });
        await c.query('UPDATE crisis.resource_transfers SET status = $2 WHERE id = $1', [req.params.id, b.status]);
        await writeAudit(c, 'crisis', {
          action: 'crisis.resource_update', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'crisis.mode',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'crisis_resource', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { status: b.status }
        });
      });
      return { id: req.params.id, status: b.status };
    }
  );
}
