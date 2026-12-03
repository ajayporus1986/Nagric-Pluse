/**
 * Ground-truthing, reality scores, social audits & village scheme checks (`audit_ground`, Phase 8, spec F65).
 *
 *   POST /api/v1/ground/tasks
 *   POST /api/v1/ground/reports
 *   GET  /api/v1/ground/tasks?nodeId=
 *   GET  /api/v1/public/works/:id/ground
 *   POST /api/v1/social-audits
 *   POST /api/v1/social-audits/:id/findings
 *   POST /api/v1/scheme-checks
 *   GET  /api/v1/public/scheme-checks/summary?nodeId=&period=
 */
import type pg from 'pg';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { citizenLookupKey, lookupHash } from '../security/crypto.js';
import { haversineMeters } from '../works/routes.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export async function recomputeGroundScore(db: pg.Pool | pg.PoolClient, taskId: string): Promise<{ verdictCount: number; realityScore: number | null; alertLevel: string; published: boolean }> {
  const rows = await db.query<{ verdict: string }>(
    'SELECT verdict FROM audit_ground.verdicts WHERE task_id = $1 AND NOT quarantined',
    [taskId]
  );
  const total = rows.rows.length;
  if (total === 0) {
    await db.query(
      `INSERT INTO audit_ground.scores (task_id, verdict_count, reality_score, alert_level, published)
       VALUES ($1, 0, NULL, 'INSUFFICIENT', false)
       ON CONFLICT (task_id) DO UPDATE SET verdict_count = 0, reality_score = NULL, alert_level = 'INSUFFICIENT', published = false, computed_at = now()`,
      [taskId]
    );
    return { verdictCount: 0, realityScore: null, alertLevel: 'INSUFFICIENT', published: false };
  }
  const weights: Record<string, number> = { REAL: 100, SUBSTANDARD: 45, INCOMPLETE: 35, GHOST: 0 };
  const sum = rows.rows.reduce((acc, r) => acc + (weights[r.verdict] ?? 50), 0);
  const score = Math.round((sum / total) * 100) / 100;
  const ghostCount = rows.rows.filter((r) => r.verdict === 'GHOST').length;
  const published = total >= 3;
  const alertLevel = !published ? 'INSUFFICIENT' : ghostCount > total / 2 || score < 35 ? 'RED_FLAG' : score < 70 ? 'DISPUTED' : 'OK';
  await db.query(
    `INSERT INTO audit_ground.scores (task_id, verdict_count, reality_score, alert_level, published)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (task_id) DO UPDATE SET verdict_count = $2, reality_score = $3, alert_level = $4, published = $5, computed_at = now()`,
    [taskId, total, score, alertLevel, published]
  );
  return { verdictCount: total, realityScore: score, alertLevel, published };
}

export function registerGroundRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring, cfg } = deps;
  const hmacKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);

  app.get(
    '/api/v1/ground/tasks',
    {
      config: { access: { kind: 'feature', feature: 'audit_ground.tasks', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; subject_type: string; subject_id: string; node_id: string; paper_claim: string; closes_at: string;
        verdict_count: number | null; reality_score: string | null; alert_level: string | null; published: boolean | null;
      }>(
        pools.audit_ground,
        `SELECT t.id, t.subject_type, t.subject_id, t.node_id, t.paper_claim, t.closes_at,
                s.verdict_count, s.reality_score::text, s.alert_level, s.published
           FROM audit_ground.tasks t LEFT JOIN audit_ground.scores s ON s.task_id = t.id
          WHERE t.node_id = ANY($1::text[]) ORDER BY t.opened_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        tasks: r.rows.map((x) => ({
          id: x.id, subjectType: x.subject_type, subjectId: x.subject_id, nodeId: x.node_id,
          paperClaim: x.paper_claim, closesAt: x.closes_at,
          verdictCount: x.verdict_count ?? 0,
          realityScore: x.reality_score === null ? null : Number(x.reality_score),
          alertLevel: x.alert_level ?? 'INSUFFICIENT',
          published: Boolean(x.published)
        }))
      };
    }
  );

  app.post(
    '/api/v1/ground/tasks',
    {
      config: { access: { kind: 'feature', feature: 'audit_ground.tasks', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          subjectType: z.enum(['WORK', 'CASE']),
          subjectId: z.string().uuid(),
          paperClaim: z.string().trim().min(3).max(1000),
          siteLat: z.number().min(-90).max(90).optional(),
          siteLng: z.number().min(-180).max(180).optional(),
          windowDays: z.number().int().min(1).max(90).default(14)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.audit_ground, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO audit_ground.tasks (subject_type, subject_id, node_id, paper_claim, site_lat, site_lng, closes_at)
           VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7)) RETURNING id`,
          [b.subjectType, b.subjectId, b.nodeId, b.paperClaim, b.siteLat ?? null, b.siteLng ?? null, b.windowDays]
        );
        await writeAudit(c, 'audit_ground', {
          action: 'ground.task.opened', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'audit_ground.tasks',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'ground_task', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/ground/reports',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          taskId: z.string().uuid(),
          verdict: z.enum(['REAL', 'GHOST', 'SUBSTANDARD', 'INCOMPLETE']),
          observedPct: z.number().int().min(0).max(100).optional(),
          // Strict GPS enforcement so real field location is verified & remote fraud blocked:
          lat: z.number().min(-90).max(90),
          lng: z.number().min(-180).max(180),
          locationSource: z.literal('GPS').default('GPS'),
          mediaId: z.string().uuid().optional(),
          mediaIds: z.array(z.string().uuid()).max(6).default([]),
          comment: z.string().trim().max(1500).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const actorRef = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const nullifier = lookupHash(hmacKey, `ground:${req.body.taskId}`, actorRef);
      const b = req.body;
      const mergedMediaIds = Array.from(new Set([...(b.mediaIds ?? []), ...(b.mediaId ? [b.mediaId] : [])]));

      const out = await withTx(pools.audit_ground, async (c) => {
        const t = await c.query<{ id: string; node_id: string; subject_type: string; subject_id: string; closes_at: string; site_lat: string | null; site_lng: string | null }>(
          'SELECT id, node_id, subject_type, subject_id, closes_at, site_lat::text, site_lng::text FROM audit_ground.tasks WHERE id = $1 FOR UPDATE',
          [b.taskId]
        );
        if (!t.rows[0]) throw new AppError('NP-GROUND-0001', { taskId: b.taskId });
        if (Date.now() > new Date(t.rows[0].closes_at).getTime()) throw new AppError('NP-GROUND-0003', {});

        // Prohibition on self-reporting (inspector cannot verify their own inspected work; complainant/assignee cannot self-verify grievance).
        if (t.rows[0].subject_type === 'WORK' && actor.kind === 'STAFF') {
          const insp = await c.query('SELECT 1 FROM works.inspections WHERE contract_id = $1 AND inspector_id = $2 LIMIT 1', [
            t.rows[0].subject_id, actor.auth.userId
          ]);
          if (insp.rowCount) throw new AppError('NP-GROUND-0003', { reason: 'self_reporting_barred' });
        } else if (t.rows[0].subject_type === 'GRIEVANCE') {
          if (actor.kind === 'CITIZEN') {
            const g = await c.query<{ citizen_id: string | null }>('SELECT citizen_id FROM intake.grievances WHERE id = $1', [t.rows[0].subject_id]);
            if (g.rows[0]?.citizen_id === actor.citizen.citizenId) throw new AppError('NP-GROUND-0003', { reason: 'self_reporting_barred' });
          } else {
            const asgn = await c.query('SELECT 1 FROM "case".assignments WHERE grievance_id = $1 AND assignee_user_id = $2 LIMIT 1', [
              t.rows[0].subject_id, actor.auth.userId
            ]);
            if (asgn.rowCount) throw new AppError('NP-GROUND-0003', { reason: 'self_reporting_barred' });
          }
        }

        const dup = await c.query('SELECT 1 FROM audit_ground.verdicts WHERE task_id = $1 AND nullifier_hash = $2', [b.taskId, nullifier]);
        if (dup.rowCount) throw new AppError('NP-GROUND-0002', {});

        const dist =
          t.rows[0].site_lat !== null && t.rows[0].site_lng !== null
            ? haversineMeters(b.lat, b.lng, Number(t.rows[0].site_lat), Number(t.rows[0].site_lng))
            : null;
        if (dist !== null && dist > 25_000) {
          throw new AppError('NP-GROUND-0003', { reason: 'gps_outside_site_geofence', distanceM: dist });
        }
        const ins = await c.query<{ id: string }>(
          `INSERT INTO audit_ground.verdicts (task_id, nullifier_hash, verdict, observed_pct, lat, lng, distance_m, media_id, media_ids, location_source, comment_scrubbed)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [
            b.taskId, nullifier, b.verdict, b.observedPct ?? null, b.lat, b.lng, dist,
            mergedMediaIds[0] ?? null, JSON.stringify(mergedMediaIds), 'GPS',
            b.comment ? scrubPersonalData(b.comment).scrubbed : null
          ]
        );
        const score = await recomputeGroundScore(c, b.taskId);
        // Never correlate actorId/IP with the verdict id in audit_ledger to protect reporter anonymity.
        await writeAudit(c, 'audit_ground', {
          action: 'ground.report_filed', actorId: null,
          scopePath: policy.pathOf(t.rows[0].node_id).join('.'), targetType: 'ground_task', targetId: b.taskId,
          ip: null, detail: { distanceM: dist, locationSource: 'GPS', mediaCount: mergedMediaIds.length, published: score.published }
        });
        return {
          id: ins.rows[0]!.id,
          distanceM: dist,
          locationSource: 'GPS' as const,
          mediaIds: mergedMediaIds,
          score: score.published ? score : { ...score, realityScore: null }
        };
      });
      void reply.status(201);
      return out;
    }
  );

  app.get(
    '/api/v1/public/works/:id/ground',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const t = await query<{ id: string; paper_claim: string; opened_at: string; closes_at: string; verdict_count: number | null; reality_score: string | null; alert_level: string | null; published: boolean | null }>(
        pools.audit_ground,
        `SELECT t.id, t.paper_claim, t.opened_at, t.closes_at, s.verdict_count, s.reality_score::text, s.alert_level, s.published
           FROM audit_ground.tasks t LEFT JOIN audit_ground.scores s ON s.task_id = t.id
          WHERE t.subject_type = 'WORK' AND t.subject_id = $1 ORDER BY t.opened_at DESC`,
        [req.params.id]
      );
      return {
        tasks: t.rows.map((x) => ({
          id: x.id, paperClaim: x.paper_claim, openedAt: x.opened_at, closesAt: x.closes_at,
          verdictCount: x.verdict_count ?? 0,
          realityScore: x.published && x.reality_score !== null ? Number(x.reality_score) : null,
          alertLevel: x.alert_level ?? 'INSUFFICIENT', published: Boolean(x.published)
        }))
      };
    }
  );

  app.get(
    '/api/v1/public/ground/tasks',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string;
        subject_type: string;
        subject_id: string;
        node_id: string;
        paper_claim: string;
        site_lat: string | null;
        site_lng: string | null;
        opened_at: string;
        closes_at: string;
        verdict_count: number | null;
        reality_score: string | null;
        alert_level: string | null;
        published: boolean | null;
        media_n: string;
      }>(
        pools.audit_ground,
        `SELECT t.id, t.subject_type, t.subject_id, t.node_id, t.paper_claim, t.site_lat::text, t.site_lng::text,
                t.opened_at, t.closes_at, s.verdict_count, s.reality_score::text, s.alert_level, s.published,
                (SELECT count(*)::text FROM audit_ground.verdicts v WHERE v.task_id = t.id AND (v.media_id IS NOT NULL OR jsonb_array_length(v.media_ids) > 0)) AS media_n
           FROM audit_ground.tasks t
           LEFT JOIN audit_ground.scores s ON s.task_id = t.id
          WHERE t.node_id = ANY($1::text[])
          ORDER BY t.opened_at DESC
          LIMIT 100`,
        [subtree]
      );
      return {
        tasks: r.rows.map((x) => ({
          id: x.id,
          subjectType: x.subject_type,
          subjectId: x.subject_id,
          nodeId: x.node_id,
          paperClaim: x.paper_claim,
          siteLat: x.site_lat === null ? null : Number(x.site_lat),
          siteLng: x.site_lng === null ? null : Number(x.site_lng),
          openedAt: x.opened_at,
          closesAt: x.closes_at,
          verdictCount: x.verdict_count ?? 0,
          mediaAttachmentCount: Number(x.media_n),
          realityScore: x.published && x.reality_score !== null ? Number(x.reality_score) : null,
          alertLevel: x.alert_level ?? 'INSUFFICIENT',
          published: Boolean(x.published)
        }))
      };
    }
  );

  app.post(
    '/api/v1/social-audits',
    {
      config: { access: { kind: 'feature', feature: 'audit_ground.social_audits', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: { body: z.object({ nodeId: nodeIdField, period: z.string().min(4).max(40), ruleCitation: z.string().min(3).max(240), hearingAt: z.string().datetime() }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const r = await query<{ id: string }>(
        pools.audit_ground,
        'INSERT INTO audit_ground.social_audits (node_id, period, facilitator_user_id, rule_citation, hearing_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [req.body.nodeId, req.body.period, auth.userId, req.body.ruleCitation, req.body.hearingAt]
      );
      void reply.status(201);
      return { id: r.rows[0]!.id };
    }
  );

  app.post(
    '/api/v1/social-audits/:id/findings',
    {
      config: {
        access: {
          kind: 'feature', feature: 'audit_ground.social_audits', action: 'create',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.audit_ground, 'SELECT node_id FROM audit_ground.social_audits WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-GROUND-0001', { auditId: (req.params as { id: string }).id });
            return r.rows[0].node_id;
          }
        }
      },
      schema: { params: uuidParam, body: z.object({ workId: z.string().uuid().optional(), summary: z.string().min(5).max(2000) }).strict() }
    },
    async (req, reply) => {
      const r = await query<{ id: string }>(
        pools.audit_ground,
        'INSERT INTO audit_ground.social_findings (audit_id, work_id, summary) VALUES ($1,$2,$3) RETURNING id',
        [req.params.id, req.body.workId ?? null, scrubPersonalData(req.body.summary).scrubbed]
      );
      void reply.status(201);
      return { id: r.rows[0]!.id };
    }
  );

  app.post(
    '/api/v1/scheme-checks',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          schemeCode: z.string().trim().min(2).max(60),
          villageNodeId: nodeIdField,
          period: z.string().trim().min(4).max(30),
          outcome: z.enum(['RECEIVED', 'PARTIAL', 'NOT_RECEIVED', 'POOR_QUALITY']),
          moneyDemanded: z.boolean().default(false)
        }).strict()
      }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const benHash = lookupHash(hmacKey, `scheme:${req.body.schemeCode}:${req.body.period}`, ref);
      const r = await query<{ id: string }>(
        pools.audit_ground,
        `INSERT INTO audit_ground.scheme_checks (scheme_code, village_node_id, beneficiary_ref, period, outcome, money_demanded)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (scheme_code, beneficiary_ref, period) DO UPDATE SET outcome = $5, money_demanded = $6
         RETURNING id`,
        [req.body.schemeCode, req.body.villageNodeId, benHash, req.body.period, req.body.outcome, req.body.moneyDemanded]
      );
      void reply.status(201);
      return { id: r.rows[0]!.id };
    }
  );

  app.get(
    '/api/v1/public/scheme-checks/summary',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField, period: z.string().optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ scheme_code: string; outcome: string; n: string; bribes: string }>(
        pools.audit_ground,
        `SELECT scheme_code, outcome, count(*)::text AS n, count(*) FILTER (WHERE money_demanded)::text AS bribes
           FROM audit_ground.scheme_checks
          WHERE village_node_id = ANY($1::text[]) AND ($2::text IS NULL OR period = $2)
          GROUP BY scheme_code, outcome HAVING count(*) >= 20 ORDER BY scheme_code, outcome`,
        [subtree, req.query.period ?? null]
      );
      return {
        summary: r.rows.map((x) => ({ schemeCode: x.scheme_code, outcome: x.outcome, count: Number(x.n), moneyDemandedCount: Number(x.bribes) }))
      };
    }
  );
}
