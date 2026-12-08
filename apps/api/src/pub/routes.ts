/**
 * Public action records, commendations, snapshots & dossiers (`pub`, Phase 9, spec F39/F48/F58).
 *
 *   GET  /api/v1/public/actions?nodeId=
 *   POST /api/v1/pub/action-records        paused during active MCC blocks (NP-PUB-0001)
 *   GET  /api/v1/public/commendations?nodeId=
 *   POST /api/v1/pub/commendations
 *   GET  /api/v1/public/districts/:id      office-level public scorecard snapshot (k=20 safe)
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { activeMccRestriction } from '../mcc/routes.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { computeTopIssues } from '../accountability/routes.js';
import { K_THRESHOLD, belowK, floorRows } from '../agg/privacy.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const idParam = z.object({ id: nodeIdField }).strict();

export function registerPubRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.get(
    '/api/v1/public/actions',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; node_id: string; office_id: string | null; source_type: string; title_en: string; title_hi: string;
        summary_en: string; summary_hi: string; cost_inr: string | null; published_at: string;
      }>(
        pools.pub,
        'SELECT id, node_id, office_id, source_type, title_en, title_hi, summary_en, summary_hi, cost_inr::text, published_at FROM pub.action_records WHERE node_id = ANY($1::text[]) ORDER BY published_at DESC LIMIT 100',
        [subtree]
      );
      return {
        actions: r.rows.map((a) => ({
          id: a.id, nodeId: a.node_id, officeId: a.office_id, sourceType: a.source_type,
          titleEn: a.title_en, titleHi: a.title_hi, summaryEn: a.summary_en, summaryHi: a.summary_hi,
          costInr: a.cost_inr === null ? null : Number(a.cost_inr), publishedAt: a.published_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/pub/action-records',
    {
      config: { access: { kind: 'feature', feature: 'pub.actions', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          officeId: z.string().uuid().optional(),
          sourceType: z.enum(['GRIEVANCE_CLUSTER', 'WORK', 'HEARING', 'NEED']),
          sourceId: z.string().uuid(),
          titleEn: z.string().trim().min(3).max(240),
          titleHi: z.string().trim().min(3).max(240),
          summaryEn: z.string().trim().min(5).max(4000),
          summaryHi: z.string().trim().min(5).max(4000),
          costInr: z.number().min(0).optional(),
          evidenceRefs: z.array(z.string()).max(20).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const mcc = await activeMccRestriction(pools.pub, policy.pathOf(b.nodeId), 'pub.actions');
      if (mcc && mcc.mode === 'BLOCK') throw new AppError('NP-PUB-0001', { orderRef: mcc.orderRef });

      const id = await withTx(pools.pub, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO pub.action_records (node_id, office_id, source_type, source_id, title_en, title_hi, summary_en, summary_hi, cost_inr, evidence_refs, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [b.nodeId, b.officeId ?? null, b.sourceType, b.sourceId, b.titleEn, b.titleHi, b.summaryEn, b.summaryHi, b.costInr ?? null, JSON.stringify(b.evidenceRefs), auth.userId]
        );
        await writeAudit(c, 'pub', {
          action: 'pub.action_record.published', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'pub.actions',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'action_record', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.get(
    '/api/v1/public/commendations',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; node_id: string; office_id: string | null; note: string; created_at: string }>(
        pools.pub,
        'SELECT id, node_id, office_id, note, created_at FROM pub.commendations WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100',
        [subtree]
      );
      return { commendations: r.rows.map((c) => ({ id: c.id, nodeId: c.node_id, officeId: c.office_id, note: c.note, createdAt: c.created_at })) };
    }
  );

  app.post(
    '/api/v1/pub/commendations',
    {
      config: { access: { kind: 'public' } },
      schema: { body: z.object({ nodeId: nodeIdField, officeId: z.string().uuid().optional(), postId: z.string().uuid().optional(), note: z.string().trim().min(5).max(1000) }).strict() }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const r = await query<{ id: string }>(
        pools.pub,
        'INSERT INTO pub.commendations (node_id, office_id, post_id, person_ref, note) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [req.body.nodeId, req.body.officeId ?? null, req.body.postId ?? null, ref, scrubPersonalData(req.body.note).scrubbed]
      );
      void reply.status(201);
      return { id: r.rows[0]!.id };
    }
  );

  app.get(
    '/api/v1/public/districts/:id',
    { config: { access: { kind: 'public' } }, schema: { params: idParam } },
    async (req) => {
      const subtree = policy.subtree(req.params.id, 5000);
      // Office-level summary only, k=20 floor + 24h lag via date < CURRENT_DATE.
      const [r, counts, daily] = await Promise.all([
        query<{ filed: string; resolved: string; closed: string }>(
          pools.pub,
          `SELECT coalesce(sum(filed_count), 0)::text AS filed,
                  coalesce(sum(resolved_count), 0)::text AS resolved,
                  coalesce(sum(closed_count), 0)::text AS closed
             FROM accountability.process_metrics_daily
            WHERE node_id = ANY($1::text[]) AND metric_date < CURRENT_DATE`,
          [subtree]
        ),
        query<{ actions_n: string; comm_n: string }>(
          pools.pub,
          `SELECT (SELECT count(*)::text FROM pub.action_records WHERE node_id = ANY($1::text[])) AS actions_n,
                  (SELECT count(*)::text FROM pub.commendations WHERE node_id = ANY($1::text[]) AND verified) AS comm_n`,
          [subtree]
        ),
        query<{ metric_date: string; filed_count: number }>(
          pools.pub,
          `SELECT metric_date::text, coalesce(sum(filed_count), 0)::int AS filed_count
             FROM accountability.process_metrics_daily
            WHERE node_id = ANY($1::text[]) AND metric_date < CURRENT_DATE
            GROUP BY metric_date ORDER BY metric_date DESC LIMIT 14`,
          [subtree]
        )
      ]);
      const filed = Number(r.rows[0]?.filed ?? 0);
      const resolved = Number(r.rows[0]?.resolved ?? 0);
      const closed = Number(r.rows[0]?.closed ?? 0);
      // The threshold here was hand-rolled and 20 was written out as a literal;
      // it now comes from the one place that defines the floor (agg/privacy.ts),
      // so raising k raises it everywhere at once.
      const suppressed = belowK(filed, K_THRESHOLD) || (filed === 0 && (resolved > 0 || closed > 0));
      return {
        nodeId: req.params.id,
        suppressed,
        filed: suppressed ? null : filed,
        resolved: suppressed ? null : resolved,
        closed: suppressed ? null : closed,
        // These two count rows that are published by design and already listed
        // in full by GET /public/actions and GET /public/commendations: an
        // action record is an office's own announcement and a commendation is
        // public praise, so neither is a disclosure about a citizen and
        // suppressing the count while serving the rows would be incoherent.
        actionRecordsPublished: Number(counts.rows[0]?.actions_n ?? 0),
        commendationsCount: Number(counts.rows[0]?.comm_n ?? 0),
        // The per-day series needed its own floor. A 90-day total of 25 passes
        // the gate above and then published fourteen daily counts, some of them
        // 1 — the date a single household complained.
        recentMetrics: suppressed
          ? []
          : floorRows(daily.rows, (d) => d.filed_count).map((d) => ({ metricDate: d.metric_date, countValue: d.filed_count }))
      };
    }
  );

  /**
   * Comprehensive Public Transparency Overview covering EVERY issue people complain about,
   * praise, endorse, question, or audit across citizen grievances, MSME business cases,
   * public works, ground truthing, penalties, official disclosures, BNS crime KPIs, and judiciary stats.
   */
  app.get(
    '/api/v1/public/transparency/overview',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [
        topIssues,
        commendations,
        actions,
        penalties,
        promises,
        worksStats,
        crimeStats,
        judStats,
        vaultStats
      ] = await Promise.all([
        // k-anonymity: this route is unauthenticated and nodeId may be a ward or
        // a village, so the issue counts go through the floor (S7).
        computeTopIssues(pools, policy, req.query.nodeId, 90, { kAnonymity: true }),
        // `recentComplaints` used to live here: the twenty most recent
        // grievances for any node, with reference_code, subject,
        // summary_scrubbed, complainant_type and created_at, to anybody. At a
        // village node that is a readable list of who complained about what,
        // and `intake/scrub.ts` catches only phone, Aadhaar, PAN and e-mail —
        // not names, addresses or vehicle numbers — so `summary_scrubbed` was
        // never safe to publish in the first place. The frontend never consumed
        // it. The citizen's own route to their own complaint is unchanged:
        // GET /intake/grievances/lookup with the reference code, and
        // POST /receipts/lookup with the receipt.
        //
        // `forum.needs` went with it, for the same reason: it published the raw
        // `body` a resident typed.
        query<{ id: string; node_id: string; note: string; created_at: string }>(
          pools.pub,
          'SELECT id, node_id, note, created_at FROM pub.commendations WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 25',
          [subtree]
        ),
        query<{ id: string; title_en: string; title_hi: string; summary_en: string; summary_hi: string; cost_inr: string | null; published_at: string }>(
          pools.pub,
          'SELECT id, title_en, title_hi, summary_en, summary_hi, cost_inr::text, published_at FROM pub.action_records WHERE node_id = ANY($1::text[]) ORDER BY published_at DESC LIMIT 20',
          [subtree]
        ),
        query<{ kind: string; amount_paise: string; order_reference: string; entered_at: string }>(
          pools.appeal,
          `SELECT pr.kind, pr.amount_paise::text, pr.order_reference, pr.entered_at
             FROM appeal.penalty_register pr
             JOIN appeal.orders o ON o.id = pr.order_id
             JOIN appeal.appeals a ON a.id = o.appeal_id
            WHERE a.routed_node_id = ANY($1::text[])
            ORDER BY pr.entered_at DESC LIMIT 25`,
          [subtree]
        ),
        query<{ id: string; made_by_kind: string; text: string; due_on: string; status: string }>(
          pools.forum,
          `SELECT id, made_by_kind, text, due_on::text, status
             FROM forum.promises WHERE node_id = ANY($1::text[]) ORDER BY due_on ASC LIMIT 20`,
          [subtree]
        ),
        query<{ total_works: string; total_value: string; terminated_n: string; debarred_n: string }>(
          pools.works,
          `SELECT COUNT(*)::text AS total_works,
                  COALESCE(SUM(value_inr), 0)::text AS total_value,
                  COUNT(*) FILTER (WHERE status = 'TERMINATED')::text AS terminated_n,
                  (SELECT COUNT(*)::text FROM works.debarments WHERE status = 'ACTIVE') AS debarred_n
             FROM works.contracts WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ total_reports: string; actioned: string }>(
          pools.crime,
          `SELECT COUNT(*)::text AS total_reports,
                  COUNT(*) FILTER (WHERE status IN ('PRELIMINARY_INQUIRY','ACTION_INITIATED','CLOSED'))::text AS actioned
             FROM crime.reports WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ total_requests: string; resolved: string }>(
          pools.judiciary,
          `SELECT COUNT(*)::text AS total_requests,
                  COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED','SCHEDULED','PANEL_LAWYER_ASSIGNED'))::text AS resolved
             FROM judiciary.legal_requests WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ officials_n: string; disclosures_n: string; tips_n: string }>(
          pools.vault,
          `SELECT (SELECT COUNT(*)::text FROM vault.officials) AS officials_n,
                  (SELECT COUNT(*)::text FROM vault.financial_disclosures) AS disclosures_n,
                  (SELECT COUNT(*)::text FROM vault.public_tips WHERE node_id = ANY($1::text[])) AS tips_n`,
          [subtree]
        )
      ]);

      return {
        nodeId: req.query.nodeId,
        topIssues,
        commendations: commendations.rows.map((c) => ({ id: c.id, nodeId: c.node_id, note: c.note, createdAt: c.created_at })),
        actions: actions.rows.map((a) => ({
          id: a.id, titleEn: a.title_en, titleHi: a.title_hi, summaryEn: a.summary_en, summaryHi: a.summary_hi,
          costInr: a.cost_inr === null ? null : Number(a.cost_inr), publishedAt: a.published_at
        })),
        penalties: penalties.rows.map((p) => ({
          kind: p.kind, amountInr: Math.round(Number(p.amount_paise) / 100), orderReference: p.order_reference, enteredAt: p.entered_at
        })),
        promises: promises.rows.map((p) => ({ id: p.id, madeByKind: p.made_by_kind, text: p.text, dueOn: p.due_on, status: p.status })),
        summaries: {
          worksCount: Number(worksStats.rows[0]?.total_works ?? 0),
          worksValueInr: Number(worksStats.rows[0]?.total_value ?? 0),
          terminatedContracts: Number(worksStats.rows[0]?.terminated_n ?? 0),
          debarredContractors: Number(worksStats.rows[0]?.debarred_n ?? 0),
          bnsReportsTotal: Number(crimeStats.rows[0]?.total_reports ?? 0),
          bnsReportsActioned: Number(crimeStats.rows[0]?.actioned ?? 0),
          judiciaryRequestsTotal: Number(judStats.rows[0]?.total_requests ?? 0),
          judiciaryRequestsActioned: Number(judStats.rows[0]?.resolved ?? 0),
          trackedOfficials: Number(vaultStats.rows[0]?.officials_n ?? 0),
          declaredFinancialsCount: Number(vaultStats.rows[0]?.disclosures_n ?? 0),
          publicEvidenceTipsCount: Number(vaultStats.rows[0]?.tips_n ?? 0)
        }
      };
    }
  );
}
