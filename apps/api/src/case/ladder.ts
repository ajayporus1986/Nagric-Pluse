/**
 * Escalation ladder (Phase 5, spec F33: role mapping).
 *
 *   GET /case/escalation-ladder?nodeId=      the ladder that applies to an area (nearest definition up the tree, per level)
 *   PUT /case/escalation-ladder/:nodeId      set an area's ladder from the state's rules (levels 1–4: role, optional post, source rule)
 *   GET /case/escalations/mine               overdue complaints that have reached the level mapped to me
 *
 * The worker raises escalation_level once per SLA breach step (it advances
 * sla_due_at with the step, and stops at MAX_ESCALATION_LEVEL); this decides
 * who sees each step, so "late cases rise to office head, department head, DM
 * and state" follows the state's own rules rather than code. Where a state has
 * loaded no rule, the platform default in ./workflow.ts applies, so an
 * escalated case is never invisible.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { getRole } from '@np/shared';
import { DEFAULT_LADDER } from './workflow.js';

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

  /**
   * The ladder actually used to decide who sees an escalation: the loaded
   * rules, with every level the state has not loaded filled in from the
   * platform default. No installation has ever populated
   * `"case".escalation_ladder`, so without this every escalated case matched
   * no step and was invisible to everyone. GET/PUT keep returning only what
   * the state has actually loaded, so the console still shows the gap.
   */
  async function effectiveLadderFor(nodeId: string): Promise<Step[]> {
    const loaded = await ladderFor(nodeId);
    const byLevel = new Map(loaded.map((s) => [s.level, s]));
    for (const d of DEFAULT_LADDER) {
      if (!byLevel.has(d.level)) byLevel.set(d.level, { level: d.level, role: d.role, postId: null, sourceRule: d.sourceRule, definedAt: policy.rootId() });
    }
    return [...byLevel.values()].sort((a, b) => a.level - b.level);
  }

  /**
   * The step a case at `level` belongs to. A case escalated past the top rung
   * stays with the top rung instead of dropping out of the list: the most
   * urgent cases must not become the invisible ones.
   */
  function stepFor(steps: Step[], level: number): Step | undefined {
    return steps.find((s) => s.level === level) ?? steps[steps.length - 1];
  }

  app.get(
    '/api/v1/case/escalation-ladder',
    {
      config: { access: { kind: 'feature', feature: 'case.escalation_ladder', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => ({
      steps: await ladderFor(req.query.nodeId),
      // What escalation routing actually uses: the loaded rules plus the
      // platform default for every level the state has not loaded.
      effectiveSteps: await effectiveLadderFor(req.query.nodeId)
    })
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
      if (!ladders.has(g.node_id)) ladders.set(g.node_id, await effectiveLadderFor(g.node_id));
      const step = stepFor(ladders.get(g.node_id)!, g.escalation_level);
      if (!step) continue;
      const path = policy.pathOf(g.node_id);
      const mine = step.postId
        ? myPosts.has(step.postId)
        : auth.assignments.some((a) => a.role === step.role && path.includes(a.nodeId));
      if (mine) out.push({ id: g.id, referenceCode: g.reference_code, subject: g.subject, nodeId: g.node_id, level: g.escalation_level, slaDueAt: g.sla_due_at, status: g.status, sourceRule: step.sourceRule });
    }
    return { escalations: out };
  });

  // ===== Phase 2: 4-Tier (City/District/State/UT/National) & Portfolio Escalation Ladders =====
  const GOV_TIERS = ['CITY', 'DISTRICT', 'STATE', 'UNION_TERRITORY', 'NATIONAL'] as const;

  app.get(
    '/api/v1/case/portfolio-ladders',
    {
      config: { access: { kind: 'feature', feature: 'case.escalation_ladder', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          tier: z.enum(GOV_TIERS).optional(),
          portfolioCode: z.string().trim().max(60).optional()
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query(
        pools.case,
        `SELECT id, node_id AS "nodeId", governance_tier AS "governanceTier", portfolio_code AS "portfolioCode",
                level, escalation_role AS "escalationRole", department_name AS "departmentName",
                ministry_name AS "ministryName", post_id AS "postId", officer_user_id AS "officerUserId",
                sla_threshold_hours AS "slaThresholdHours", auto_escalate AS "autoEscalate",
                source_rule AS "sourceRule", updated_at AS "updatedAt"
           FROM "case".portfolio_ladders
          WHERE node_id = ANY($1::text[])
            AND ($2::text IS NULL OR governance_tier = $2)
            AND ($3::text IS NULL OR portfolio_code = $3)
          ORDER BY portfolio_code, governance_tier, level LIMIT 300`,
        [subtree, req.query.tier ?? null, req.query.portfolioCode ?? null]
      );
      return { ladders: r.rows };
    }
  );

  app.put(
    '/api/v1/case/portfolio-ladders',
    {
      config: { access: { kind: 'feature', feature: 'case.escalation_ladder', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          governanceTier: z.enum(GOV_TIERS),
          portfolioCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,50}$/).default('GENERAL'),
          steps: z.array(
            z.object({
              level: z.number().int().min(1).max(8),
              escalationRole: z.string().min(2).max(60),
              departmentName: z.string().trim().max(200).optional(),
              ministryName: z.string().trim().max(200).optional(),
              postId: z.string().uuid().nullable().optional(),
              officerUserId: z.string().uuid().nullable().optional(),
              slaThresholdHours: z.number().int().min(1).max(8760).default(48),
              autoEscalate: z.boolean().default(true),
              sourceRule: z.string().trim().min(3).max(300)
            }).strict()
          ).min(1).max(8)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const seenLevels = new Set<number>();
      for (const s of b.steps) {
        if (seenLevels.has(s.level)) throw new AppError('NP-CASE-0012', { reason: `Duplicate level ${s.level}` });
        seenLevels.add(s.level);
        const role = getRole(s.escalationRole);
        if (!role || !role.staff) throw new AppError('NP-CASE-0012', { reason: `${s.escalationRole} is not an eligible staff role` });
      }
      await withTx(pools.case, async (c) => {
        await c.query(
          'DELETE FROM "case".portfolio_ladders WHERE node_id = $1 AND governance_tier = $2 AND portfolio_code = $3',
          [b.nodeId, b.governanceTier, b.portfolioCode]
        );
        for (const s of b.steps) {
          await c.query(
            `INSERT INTO "case".portfolio_ladders
               (node_id, governance_tier, portfolio_code, level, escalation_role, department_name, ministry_name, post_id, officer_user_id, sla_threshold_hours, auto_escalate, source_rule, set_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [b.nodeId, b.governanceTier, b.portfolioCode, s.level, s.escalationRole, s.departmentName ?? null, s.ministryName ?? null, s.postId ?? null, s.officerUserId ?? null, s.slaThresholdHours, s.autoEscalate, s.sourceRule, auth.userId]
          );
        }
        await writeAudit(c, 'case', {
          action: 'case.portfolio_ladder.saved', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'case.escalation_ladder', scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'portfolio_ladder', targetId: `${b.nodeId}:${b.governanceTier}:${b.portfolioCode}`,
          ip: req.ip, detail: { stepsCount: b.steps.length }
        });
      });
      return { ok: true, nodeId: b.nodeId, governanceTier: b.governanceTier, portfolioCode: b.portfolioCode };
    }
  );

  /** Resolves complete effective multi-tier chain (City/District -> State/UT -> National) for a node & portfolio. */
  app.get(
    '/api/v1/case/portfolio-ladders/resolve',
    {
      config: { access: { kind: 'feature', feature: 'case.escalation_ladder', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, portfolioCode: z.string().max(60).default('GENERAL') }).strict() }
    },
    async (req) => {
      const path = policy.pathOf(req.query.nodeId);
      const r = await query(
        pools.case,
        `SELECT id, node_id AS "nodeId", governance_tier AS "governanceTier", portfolio_code AS "portfolioCode",
                level, escalation_role AS "escalationRole", department_name AS "departmentName",
                ministry_name AS "ministryName", sla_threshold_hours AS "slaThresholdHours",
                auto_escalate AS "autoEscalate", source_rule AS "sourceRule"
           FROM "case".portfolio_ladders
          WHERE node_id = ANY($1::text[]) AND portfolio_code IN ($2, 'GENERAL')
          ORDER BY array_position($1::text[], node_id) DESC, portfolio_code DESC, level ASC`,
        [path, req.query.portfolioCode]
      );
      return { nodeId: req.query.nodeId, path, portfolioCode: req.query.portfolioCode, resolvedChain: r.rows };
    }
  );
}
