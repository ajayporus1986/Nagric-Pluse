/**
 * Escalation ladder (Phase 5, spec F33: role mapping).
 *
 *   GET /case/escalation-ladder?nodeId=      the ladder that applies to an area (nearest definition up the tree, per level)
 *   PUT /case/escalation-ladder/:nodeId      set an area's ladder from the state's rules (levels 1–4: role, optional post, source rule)
 *   GET /case/escalations/mine               overdue complaints that have reached the level mapped to me
 *
 * The worker already raises escalation_level once per SLA breach step; this
 * decides who sees each step, so "late cases rise to office head, department
 * head, DM and state" follows the state's own rules rather than code.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { getRole } from '@np/shared';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
type Step = { level: number; role: string; postId: string | null; sourceRule: string; definedAt: string };

export function registerLadderRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Per level, the definition at the nearest node on the area's path (deepest wins). */
  async function ladderFor(nodeId: string): Promise<Step[]> {
    const path = policy.pathOf(nodeId);
    const r = await query<{ node_id: string; level: number; role: string; post_id: string | null; source_rule: string }>(
      pools.case, 'SELECT node_id, level, role, post_id, source_rule FROM "case".escalation_ladder WHERE node_id = ANY($1::text[])', [path]
    );
    const best = new Map<number, Step & { depth: number }>();
    for (const x of r.rows) {
      const depth = path.indexOf(x.node_id);
      const cur = best.get(x.level);
      if (!cur || depth > cur.depth) best.set(x.level, { level: x.level, role: x.role, postId: x.post_id, sourceRule: x.source_rule, definedAt: x.node_id, depth });
    }
    return [...best.values()].sort((a, b) => a.level - b.level).map(({ depth: _d, ...s }) => s);
  }

  app.get(
    '/api/v1/case/escalation-ladder',
    {
      config: { access: { kind: 'feature', feature: 'case.escalation_ladder', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => ({ steps: await ladderFor(req.query.nodeId) })
  );

  app.put(
    '/api/v1/case/escalation-ladder/:nodeId',
    {
      config: { access: { kind: 'feature', feature: 'case.escalation_ladder', action: 'create', node: (req) => (req.params as { nodeId: string }).nodeId } },
      schema: {
        params: z.object({ nodeId: nodeIdField }).strict(),
        body: z.object({
          steps: z.array(z.object({ level: z.number().int().min(1).max(4), role: z.string().min(1).max(40), postId: z.string().uuid().nullable().default(null), sourceRule: z.string().trim().min(3).max(300) }).strict()).min(1).max(4)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const steps = req.body.steps;
      if (new Set(steps.map((s) => s.level)).size !== steps.length) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'steps', message: 'one entry per level' }] });
      for (const s of steps) {
        const role = getRole(s.role);
        if (!role || role.realm !== 'GOVERNMENT') throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'steps.role', message: `${s.role} is not a government role` }] });
        if (s.postId) {
          const p = await query<{ active: boolean }>(pools.case, 'SELECT active FROM registry.posts WHERE id = $1', [s.postId]);
          if (!p.rows[0] || !p.rows[0].active) {
            throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'steps.postId', message: `unknown or retired post ${s.postId}` }] });
          }
        }
      }
      await withTx(pools.case, async (c) => {
        await c.query('DELETE FROM "case".escalation_ladder WHERE node_id = $1', [req.params.nodeId]);
        for (const s of steps) {
          await c.query('INSERT INTO "case".escalation_ladder (node_id, level, role, post_id, source_rule, set_by) VALUES ($1,$2,$3,$4,$5,$6)', [req.params.nodeId, s.level, s.role, s.postId, s.sourceRule, auth.userId]);
        }
        await writeAudit(c, 'case', {
          action: 'case.escalation_ladder.set', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.escalation_ladder', scopePath: policy.pathOf(req.params.nodeId).join('.'),
          decision: req.decision?.decision ?? null, targetType: 'node', targetId: req.params.nodeId, ip: req.ip, detail: { steps }
        });
      });
      return { steps: await ladderFor(req.params.nodeId) };
    }
  );

  app.get('/api/v1/case/escalations/mine', { config: { access: { kind: 'session' } } }, async (req) => {
    const auth = authOf(req);
    const posts = await query<{ post_id: string }>(
      pools.case,
      `SELECT ph.post_id FROM registry.post_holders ph
         JOIN registry.posts p ON p.id = ph.post_id
        WHERE ph.user_id = $1 AND p.active AND ph.assigned_from <= CURRENT_DATE AND (ph.assigned_to IS NULL OR ph.assigned_to >= CURRENT_DATE)`,
      [auth.userId]
    );
    const myPosts = new Set(posts.rows.map((p) => p.post_id));
    // Candidate cases: escalated, open, in areas my roles cover.
    const roots = [...new Set(auth.assignments.map((a) => a.nodeId))];
    const nodes = [...new Set(roots.flatMap((n) => policy.subtree(n, 5000)))].filter((n) => policy.featureAvailable('case.escalation_ladder', n));
    if (nodes.length === 0) return { escalations: [] };
    const r = await query<{ id: string; reference_code: string; subject: string; node_id: string; escalation_level: number; sla_due_at: string; status: string }>(
      pools.case,
      `SELECT id, reference_code, subject, node_id, escalation_level, sla_due_at, status FROM intake.grievances
        WHERE escalation_level > 0 AND status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS') AND node_id = ANY($1::text[])
        ORDER BY escalation_level DESC, sla_due_at LIMIT 500`,
      [nodes]
    );
    const ladders = new Map<string, Step[]>();
    const out = [];
    for (const g of r.rows) {
      if (!ladders.has(g.node_id)) ladders.set(g.node_id, await ladderFor(g.node_id));
      const step = ladders.get(g.node_id)!.find((s) => s.level === g.escalation_level);
      if (!step) continue;
      const path = policy.pathOf(g.node_id);
      const mine = step.postId
        ? myPosts.has(step.postId)
        : auth.assignments.some((a) => a.role === step.role && path.includes(a.nodeId));
      if (mine) out.push({ id: g.id, referenceCode: g.reference_code, subject: g.subject, nodeId: g.node_id, level: g.escalation_level, slaDueAt: g.sla_due_at, status: g.status, sourceRule: step.sourceRule });
    }
    return { escalations: out };
  });
}
