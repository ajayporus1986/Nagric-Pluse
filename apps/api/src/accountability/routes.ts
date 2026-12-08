/**
 * Official accountability & leadership reporting module (Phase 4): process-
 * level KPI/KRI dashboards (always computed), evidence-gated person-level
 * metrics, due-process notices (notice -> reply -> independent review ->
 * appeal) and audited, reason-coded leadership pulls. See
 * db/migrations/0015_accountability.sql for the schema, the evidence-gate
 * limitation this module documents, and the decisions this route set
 * implements.
 *
 *   GET  /accountability/dashboard                 process metrics for a node + its subtree (Lego-gated)
 *   GET  /accountability/officers                   evidence-gated officer metrics (Lego-gated, separate/narrower feature)
 *   GET  /accountability/notices                     list notices for a node (Lego-gated)
 *   GET  /accountability/notices/:id                 a single notice's detail (Lego-gated)
 *   POST /accountability/notices                    issue a due-process notice to an officer (Lego-gated, audited)
 *   POST /accountability/notices/:id/reply           the named officer's own reply (self-check)
 *   POST /accountability/notices/:id/review          independent review sign-off (Lego-gated to Integrity Reviewer, audited)
 *   POST /accountability/notices/:id/appeal          the named officer's own appeal of an UPHELD notice (self-check)
 *   POST /accountability/pulls                       on-demand leadership pull: logged, reason-coded (Lego-gated to state/national leadership, audited)
 *   GET  /accountability/pulls                        pull history for a node (Lego-gated)
 *
 * The hourly rollups, the monthly push and the immediate SLA-breach alerts
 * are worker jobs (worker/jobs.ts), not routes here.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { bucketKey, dbRateLimit } from './rate-limit.js';
import { floorRows } from '../agg/privacy.js';
import { buildCsvReport, buildPdfReport, buildXlsxReport } from '../analytics/exporters.js';

/** Postgres `numeric` arrives as a string from node-pg; the API contract (and the console) expects a number. */
const toNum = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

const noticeBody = z.object({
  assigneeUserId: z.string().uuid(),
  nodeId: nodeIdField,
  metricRef: z.string().trim().min(1).max(200),
  allegationSummary: z.string().trim().min(1).max(2000),
  replyWindowDays: z.coerce.number().int().min(1).max(60).optional()
}).strict();
const replyBody = z.object({ replyText: z.string().trim().min(1).max(4000) }).strict();
const reviewBody = z.object({ verdict: z.enum(['UPHELD', 'DISMISSED']), note: z.string().trim().max(2000).optional() }).strict();
const appealBody = z.object({ appealNote: z.string().trim().min(1).max(2000) }).strict();
const pullBody = z.object({
  nodeId: nodeIdField,
  reasonCode: z.string().min(1).max(64),
  note: z.string().trim().max(1000).optional(),
  title: z.string().trim().min(2).max(200).optional(),
  departmentFilter: z.string().trim().max(160).optional(),
  portfolioCode: z.string().trim().max(60).optional(),
  modules: z.array(z.enum(['intake', 'case', 'registry', 'vault', 'works', 'business', 'crime', 'judiciary'])).min(1).default(['intake', 'case', 'registry', 'works']),
  fromDate: z.string().date().optional(),
  toDate: z.string().date().optional(),
  priority: z.enum(['NORMAL', 'HIGH', 'URGENT']).default('NORMAL')
}).strict();

import type { PolicyService } from '../policy/service.js';
import type { Pools } from '../db/pools.js';

export interface TopIssueItem {
  rank: number;
  source: 'CITIZEN' | 'BUSINESS' | 'WORKS';
  issueKey: string;
  titleEn: string;
  titleHi: string;
  departmentEn: string;
  departmentHi: string;
  totalCount: number;
  overdueCount: number;
  resolvedCount: number;
  avgResolutionHours: number | null;
}

/**
 * Ranked issue counts for one area and its subtree.
 *
 * Three unauthenticated routes publish this (`pub/routes.ts`,
 * `/public/officials`), and `nodeId` may be a ward or a village, so those
 * callers must pass `kAnonymity: true`: a cell of "2 complaints about this
 * service in this village" is a disclosure about those two households however
 * the number is framed. The staff routes that are feature-gated to the area
 * keep the raw counts, because acting on the case requires them.
 */
export async function computeTopIssues(
  pools: Pools,
  policy: PolicyService,
  nodeId: string,
  days = 90,
  opts: { kAnonymity?: boolean } = {}
): Promise<TopIssueItem[]> {
  const subtree = policy.subtree(nodeId, 5000);
  const [citRows, bizRows, worksRows] = await Promise.all([
    query<{
      issue_key: string; title_en: string; title_hi: string; dept_en: string; dept_hi: string;
      total_n: string; overdue_n: string; resolved_n: string; avg_h: string | null;
    }>(
      pools.intake,
      `SELECT COALESCE(s.code, e.canonical_code, 'GENERAL_CIVIC') AS issue_key,
              COALESCE(s.name_en, e.name_en, 'General Civic Grievance') AS title_en,
              COALESCE(s.name_hi, e.name_hi, 'सामान्य नागरिक शिकायत') AS title_hi,
              COALESCE(s.department_en, e.name_en, 'District Administration') AS dept_en,
              COALESCE(s.department_hi, e.name_hi, 'ज़िला प्रशासन') AS dept_hi,
              COUNT(*)::text AS total_n,
              COUNT(*) FILTER (WHERE g.status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED') AND g.sla_due_at < now())::text AS overdue_n,
              COUNT(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED'))::text AS resolved_n,
              ROUND(AVG(EXTRACT(EPOCH FROM (g.resolved_at - g.created_at)) / 3600.0) FILTER (WHERE g.resolved_at IS NOT NULL), 1)::text AS avg_h
         FROM intake.grievances g
         LEFT JOIN registry.services s ON s.id = g.service_id
         LEFT JOIN org.entities e ON e.id = g.entity_id
        WHERE g.node_id = ANY($1::text[]) AND g.created_at >= now() - make_interval(days => $2)
        GROUP BY 1, 2, 3, 4, 5
        ORDER BY COUNT(*) DESC
        LIMIT 10`,
      [subtree, days]
    ),
    query<{
      category: string; total_n: string; overdue_n: string; resolved_n: string; avg_h: string | null;
    }>(
      pools.business,
      `SELECT category,
              COUNT(*)::text AS total_n,
              COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','REJECTED') AND sla_due_at < now())::text AS overdue_n,
              COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::text AS resolved_n,
              ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(resolved_at, closed_at) - created_at)) / 3600.0)
                    FILTER (WHERE COALESCE(resolved_at, closed_at) IS NOT NULL), 1)::text AS avg_h
         FROM business.cases
        WHERE node_id = ANY($1::text[]) AND created_at >= now() - make_interval(days => $2)
        GROUP BY category
        ORDER BY COUNT(*) DESC
        LIMIT 5`,
      [subtree, days]
    ),
    query<{
      status: string; total_n: string; defects_n: string;
    }>(
      pools.works,
      `SELECT w.status,
              COUNT(DISTINCT w.id)::text AS total_n,
              COUNT(d.grievance_id)::text AS defects_n
         FROM works.contracts w
         LEFT JOIN works.defect_links d ON d.contract_id = w.id
        WHERE w.node_id = ANY($1::text[])
        GROUP BY w.status`,
      [subtree]
    )
  ]);

  const combined: Array<Omit<TopIssueItem, 'rank'>> = [
    ...citRows.rows.map((r) => ({
      source: 'CITIZEN' as const,
      issueKey: r.issue_key,
      titleEn: r.title_en,
      titleHi: r.title_hi,
      departmentEn: r.dept_en,
      departmentHi: r.dept_hi,
      totalCount: Number(r.total_n),
      overdueCount: Number(r.overdue_n),
      resolvedCount: Number(r.resolved_n),
      avgResolutionHours: toNum(r.avg_h)
    })),
    ...bizRows.rows.map((b) => ({
      source: 'BUSINESS' as const,
      issueKey: b.category,
      titleEn: `MSME / Business: ${b.category.replace(/_/g, ' ')}`,
      titleHi: `व्यापार / MSME: ${b.category}`,
      departmentEn: 'Industry, Tax & Ease of Doing Business',
      departmentHi: 'उद्योग, कर एवं व्यापार सुगमता',
      totalCount: Number(b.total_n),
      overdueCount: Number(b.overdue_n),
      resolvedCount: Number(b.resolved_n),
      avgResolutionHours: toNum(b.avg_h)
    })),
    ...worksRows.rows
      .filter((w) => Number(w.defects_n) > 0 || w.status === 'TERMINATED')
      .map((w) => ({
        source: 'WORKS' as const,
        issueKey: `WORKS_${w.status}`,
        titleEn: `Public Works Quality / Defect Alerts (${w.status})`,
        titleHi: `लोक निर्माण गुणवत्ता / त्रुटि (${w.status})`,
        departmentEn: 'PWD, Municipal & Engineering Works',
        departmentHi: 'लोक निर्माण व अभियांत्रिकी',
        totalCount: Number(w.defects_n) + (w.status === 'TERMINATED' ? Number(w.total_n) : 0),
        overdueCount: w.status === 'TERMINATED' ? Number(w.total_n) : 0,
        resolvedCount: 0,
        avgResolutionHours: null
      }))
  ];

  combined.sort((a, b) => b.totalCount - a.totalCount || b.overdueCount - a.overdueCount);
  // The floor is applied AFTER the three sources are combined and sorted,
  // because the combining step is itself a filter: a WORKS row only survives
  // when it has a defect, which can leave a single-case cell.
  const published = opts.kAnonymity ? floorRows(combined, (c) => c.totalCount) : combined;
  return published.slice(0, 10).map((item, idx) => ({ rank: idx + 1, ...item }));
}

export function registerAccountabilityRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg } = deps;
  const defaultReplyWindowDays = cfg.ACCOUNTABILITY_NOTICE_REPLY_WINDOW_DAYS;

  /** Node of an existing notice (404 NP-ACC-0001 if unknown). */
  async function noticeNode(id: string): Promise<{ nodeId: string; assigneeUserId: string; reviewStatus: string; replyDueAt: string }> {
    const r = await query<{ node_id: string; assignee_user_id: string; review_status: string; reply_due_at: string }>(
      pools.accountability, 'SELECT node_id, assignee_user_id, review_status, reply_due_at FROM accountability.notices WHERE id = $1', [id]
    );
    if (!r.rows[0]) throw new AppError('NP-ACC-0001', { id });
    return { nodeId: r.rows[0].node_id, assigneeUserId: r.rows[0].assignee_user_id, reviewStatus: r.rows[0].review_status, replyDueAt: r.rows[0].reply_due_at };
  }

  // ===== GET /accountability/dashboard (staff) ===============================
  app.get(
    '/api/v1/accountability/dashboard',
    {
      config: { access: { kind: 'feature', feature: 'accountability.dashboard', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, days: z.coerce.number().int().min(1).max(366).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const days = req.query.days ?? 30;
      const { rows } = await query(
        pools.accountability,
        `SELECT m.node_id, m.entity_id, e.name_en AS entity_name_en, e.name_hi AS entity_name_hi, m.metric_date,
                m.filed_count, m.resolved_count, m.closed_count, m.reopened_count, m.escalated_count,
                m.sla_met_count, m.sla_breached_count, m.avg_time_to_resolution_hours, m.avg_time_to_first_ack_hours,
                m.citizen_confirmed_count, m.computed_at
           FROM accountability.process_metrics_daily m
           LEFT JOIN org.entities e ON e.id = m.entity_id
           WHERE m.node_id = ANY($1::text[]) AND m.metric_date >= CURRENT_DATE - $2::int
           ORDER BY m.metric_date DESC LIMIT 5000`,
        [subtree, days]
      );
      return {
        rows: rows.map((r) => ({
          nodeId: r.node_id, entityId: r.entity_id, entityNameEn: r.entity_name_en, entityNameHi: r.entity_name_hi,
          metricDate: r.metric_date, filedCount: r.filed_count, resolvedCount: r.resolved_count, closedCount: r.closed_count,
          reopenedCount: r.reopened_count, escalatedCount: r.escalated_count, slaMetCount: r.sla_met_count, slaBreachedCount: r.sla_breached_count,
          avgTimeToResolutionHours: toNum(r.avg_time_to_resolution_hours), avgTimeToFirstAckHours: toNum(r.avg_time_to_first_ack_hours),
          citizenConfirmedCount: r.citizen_confirmed_count, computedAt: r.computed_at
        }))
      };
    }
  );

  // ===== GET /accountability/officers (staff, narrower feature) ==============
  app.get(
    '/api/v1/accountability/officers',
    {
      config: { access: { kind: 'feature', feature: 'accountability.officers', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      // evidence_met is enforced here AND stored on the row (defence in
      // depth, see migration comment): a bug in this WHERE clause still
      // cannot leak evidence that hasn't cleared the gate, because the
      // underlying column is only ever set true when the worker job's own
      // threshold check passes.
      const { rows } = await query(
        pools.accountability,
        `SELECT p.assignee_user_id, u.display_name, p.node_id, p.window_days, p.assigned_count, p.resolved_count,
                p.sla_met_count, p.sla_breached_count, p.avg_time_to_resolution_hours, p.distinct_citizens, p.computed_at
           FROM accountability.person_metrics p JOIN iam.users u ON u.id = p.assignee_user_id
           WHERE p.node_id = ANY($1::text[]) AND p.evidence_met
           ORDER BY p.resolved_count DESC LIMIT 1000`,
        [subtree]
      );
      return {
        rows: rows.map((r) => ({
          assigneeUserId: r.assignee_user_id, assigneeName: r.display_name, nodeId: r.node_id, windowDays: r.window_days,
          assignedCount: r.assigned_count, resolvedCount: r.resolved_count, slaMetCount: r.sla_met_count, slaBreachedCount: r.sla_breached_count,
          avgTimeToResolutionHours: toNum(r.avg_time_to_resolution_hours), distinctCitizens: r.distinct_citizens, computedAt: r.computed_at
        }))
      };
    }
  );

  // ===== GET /accountability/notices (staff) ==================================
  app.get(
    '/api/v1/accountability/notices',
    {
      config: { access: { kind: 'feature', feature: 'accountability.notices', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const { rows } = await query(
        pools.accountability,
        `SELECT n.id, n.node_id, n.assignee_user_id, u.display_name, n.metric_ref, n.issued_by, n.issued_at, n.reply_due_at,
                n.replied_at, n.review_status, n.reviewed_by, n.reviewed_at
           FROM accountability.notices n JOIN iam.users u ON u.id = n.assignee_user_id
           WHERE n.node_id = $1 ORDER BY n.issued_at DESC LIMIT 500`,
        [req.query.nodeId]
      );
      return {
        notices: rows.map((r) => ({
          id: r.id, nodeId: r.node_id, assigneeUserId: r.assignee_user_id, assigneeName: r.display_name, metricRef: r.metric_ref,
          issuedBy: r.issued_by, issuedAt: r.issued_at, replyDueAt: r.reply_due_at, repliedAt: r.replied_at,
          reviewStatus: r.review_status, reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at
        }))
      };
    }
  );

  // ===== GET /accountability/notices/:id (staff) ===============================
  app.get(
    '/api/v1/accountability/notices/:id',
    {
      config: { access: { kind: 'feature', feature: 'accountability.notices', action: 'view', node: async (req) => (await noticeNode((req.params as { id: string }).id)).nodeId } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const { rows } = await query(
        pools.accountability,
        `SELECT n.*, u.display_name FROM accountability.notices n JOIN iam.users u ON u.id = n.assignee_user_id WHERE n.id = $1`,
        [req.params.id]
      );
      const r = rows[0];
      if (!r) throw new AppError('NP-ACC-0001', { id: req.params.id });
      return {
        id: r.id, nodeId: r.node_id, assigneeUserId: r.assignee_user_id, assigneeName: r.display_name, metricRef: r.metric_ref,
        allegationSummary: r.allegation_summary, issuedBy: r.issued_by, issuedAt: r.issued_at, replyDueAt: r.reply_due_at,
        replyText: r.reply_text, repliedAt: r.replied_at, reviewStatus: r.review_status, reviewedBy: r.reviewed_by,
        reviewedAt: r.reviewed_at, reviewNote: r.review_note, appealNote: r.appeal_note, appealedAt: r.appealed_at
      };
    }
  );

  // ===== POST /accountability/notices (staff) =================================
  app.post(
    '/api/v1/accountability/notices',
    {
      config: { access: { kind: 'feature', feature: 'accountability.notices', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: { body: noticeBody }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.accountability, async (c) => {
        const u = await c.query<{ status: string }>('SELECT status FROM iam.users WHERE id = $1', [b.assigneeUserId]);
        if (!u.rows[0] || u.rows[0].status !== 'ACTIVE') throw new AppError('NP-ACC-0002', { assigneeUserId: b.assigneeUserId });

        const r = await c.query<{ id: string }>(
          `INSERT INTO accountability.notices (node_id, assignee_user_id, metric_ref, allegation_summary, issued_by, reply_due_at)
             VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6)) RETURNING id`,
          [b.nodeId, b.assigneeUserId, b.metricRef, b.allegationSummary, auth.userId, b.replyWindowDays ?? defaultReplyWindowDays]
        );
        await writeAudit(c, 'accountability', {
          action: 'accountability.notice.issued', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'accountability.notices', ip: req.ip,
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'notice', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, detail: { assigneeUserId: b.assigneeUserId, metricRef: b.metricRef }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  // ===== POST /accountability/notices/:id/reply (the named officer) ==========
  app.post(
    '/api/v1/accountability/notices/:id/reply',
    {
      config: { access: { kind: 'feature', feature: 'accountability.notices', action: 'update', node: async (req) => (await noticeNode((req.params as { id: string }).id)).nodeId } },
      schema: { params: uuidParam, body: replyBody }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.accountability, async (c) => {
        const cur = await c.query<{ node_id: string; assignee_user_id: string; review_status: string; reply_due_at: string }>(
          'SELECT node_id, assignee_user_id, review_status, reply_due_at FROM accountability.notices WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const n = cur.rows[0];
        if (!n) throw new AppError('NP-ACC-0001', { id: req.params.id });
        if (n.assignee_user_id !== auth.userId) throw new AppError('NP-ACC-0004', {});
        if (n.review_status !== 'PENDING_REPLY') throw new AppError('NP-ACC-0003', { reviewStatus: n.review_status });
        if (new Date(n.reply_due_at).getTime() < Date.now()) throw new AppError('NP-ACC-0005', {});
        await c.query(
          `UPDATE accountability.notices SET reply_text = $2, replied_at = now(), review_status = 'UNDER_REVIEW' WHERE id = $1`,
          [req.params.id, req.body.replyText]
        );
        await writeAudit(c, 'accountability', {
          action: 'accountability.notice.replied', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'accountability.notices', ip: req.ip,
          scopePath: policy.pathOf(n.node_id).join('.'), targetType: 'notice', targetId: req.params.id,
          decision: req.decision?.decision ?? null, detail: {}
        });
      });
      return { ok: true };
    }
  );

  // ===== POST /accountability/notices/:id/review (Integrity Reviewer) ========
  app.post(
    '/api/v1/accountability/notices/:id/review',
    {
      config: { access: { kind: 'feature', feature: 'accountability.notices', action: 'approve', node: async (req) => (await noticeNode((req.params as { id: string }).id)).nodeId } },
      schema: { params: uuidParam, body: reviewBody }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.accountability, async (c) => {
        const cur = await c.query<{ node_id: string; review_status: string }>(
          'SELECT node_id, review_status FROM accountability.notices WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const n = cur.rows[0];
        if (!n) throw new AppError('NP-ACC-0001', { id: req.params.id });
        if (n.review_status !== 'UNDER_REVIEW') throw new AppError('NP-ACC-0003', { reviewStatus: n.review_status });
        await c.query(
          `UPDATE accountability.notices SET review_status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4 WHERE id = $1`,
          [req.params.id, req.body.verdict, auth.userId, req.body.note ?? null]
        );
        await writeAudit(c, 'accountability', {
          action: 'accountability.notice.reviewed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'accountability.notices', ip: req.ip,
          scopePath: policy.pathOf(n.node_id).join('.'), targetType: 'notice', targetId: req.params.id,
          decision: req.decision?.decision ?? null, detail: { verdict: req.body.verdict }
        });
      });
      return { ok: true };
    }
  );

  // ===== POST /accountability/notices/:id/appeal (the named officer) =========
  app.post(
    '/api/v1/accountability/notices/:id/appeal',
    {
      config: { access: { kind: 'feature', feature: 'accountability.notices', action: 'update', node: async (req) => (await noticeNode((req.params as { id: string }).id)).nodeId } },
      schema: { params: uuidParam, body: appealBody }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.accountability, async (c) => {
        const cur = await c.query<{ node_id: string; assignee_user_id: string; review_status: string }>(
          'SELECT node_id, assignee_user_id, review_status FROM accountability.notices WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const n = cur.rows[0];
        if (!n) throw new AppError('NP-ACC-0001', { id: req.params.id });
        if (n.assignee_user_id !== auth.userId) throw new AppError('NP-ACC-0004', {});
        if (n.review_status !== 'UPHELD') throw new AppError('NP-ACC-0003', { reviewStatus: n.review_status });
        await c.query(`UPDATE accountability.notices SET review_status = 'APPEALED', appeal_note = $2, appealed_at = now() WHERE id = $1`, [
          req.params.id, req.body.appealNote
        ]);
        await writeAudit(c, 'accountability', {
          action: 'accountability.notice.appealed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'accountability.notices', ip: req.ip,
          scopePath: policy.pathOf(n.node_id).join('.'), targetType: 'notice', targetId: req.params.id,
          decision: req.decision?.decision ?? null, detail: {}
        });
      });
      return { ok: true };
    }
  );

  // ===== POST /accountability/pulls (Structured Multi-Module Pull Execution) ===
  app.post(
    '/api/v1/accountability/pulls',
    {
      config: { access: { kind: 'feature', feature: 'accountability.pulls', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: { body: pullBody }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      await dbRateLimit(pools.accountability, bucketKey('accountability-pull', auth.userId), 20, 3600);

      const subtree = policy.subtree(b.nodeId, 5000);
      const stepLog: Array<{ step: number; label: string; status: string; count?: number; at: string }> = [];
      const markStep = (step: number, label: string, count?: number) => {
        stepLog.push({ step, label, status: 'OK', ...(count !== undefined ? { count } : {}), at: new Date().toISOString() });
      };

      markStep(1, 'Jurisdiction & Portfolio Scope Resolved', subtree.length);
      const code = await query(pools.accountability, 'SELECT 1 FROM platform.classification_values WHERE axis_code = $1 AND code = $2', ['accountabilityPullReason', b.reasonCode]);
      if (!code.rowCount) throw new AppError('NP-ACC-0006', { reasonCode: b.reasonCode });
      markStep(2, 'Reason Code & Leadership Authorization Validated');

      const [dailyMetrics, vacRes, offRes, worksRes, bizRes, crimeRes, judRes] = await Promise.all([
        query(
          pools.accountability,
          `SELECT node_id AS "nodeId", metric_date::text AS "metricDate", filed_count AS "filedCount",
                  resolved_count AS "resolvedCount", sla_met_count AS "slaMetCount",
                  sla_breached_count AS "slaBreachedCount", escalated_count AS "escalatedCount"
             FROM accountability.process_metrics_daily
            WHERE node_id = ANY($1::text[])
              AND ($2::date IS NULL OR metric_date >= $2::date)
              AND ($3::date IS NULL OR metric_date <= $3::date)
            ORDER BY metric_date DESC LIMIT 200`,
          [subtree, b.fromDate ?? null, b.toDate ?? null]
        ),
        b.modules.includes('registry')
          ? query(pools.accountability, `SELECT department_name AS "department", stage, sanctioned_posts AS "sanctioned", actual_vacancies AS "vacant", advertised_posts AS "advertised" FROM registry.vacancies WHERE node_id = ANY($1::text[]) AND ($2::text IS NULL OR department_name ILIKE '%' || $2 || '%') LIMIT 100`, [subtree, b.departmentFilter ?? null])
          : Promise.resolve({ rows: [] }),
        b.modules.includes('vault')
          ? query(pools.accountability, `SELECT department_en AS "department", employment_status AS "status", COUNT(*)::int AS "count" FROM vault.officials WHERE (node_id IS NULL OR node_id = ANY($1::text[])) GROUP BY 1, 2 LIMIT 50`, [subtree])
          : Promise.resolve({ rows: [] }),
        b.modules.includes('works')
          ? query(pools.accountability, `SELECT title_en AS "title", status, value_inr::text AS "amountInr" FROM works.contracts WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 50`, [subtree])
          : Promise.resolve({ rows: [] }),
        b.modules.includes('business')
          ? query(pools.accountability, `SELECT category, status, COUNT(*)::int AS "count" FROM business.cases WHERE node_id = ANY($1::text[]) GROUP BY 1, 2`, [subtree])
          : Promise.resolve({ rows: [] }),
        b.modules.includes('crime')
          ? query(pools.accountability, `SELECT status, COUNT(*)::int AS "count" FROM crime.reports WHERE node_id = ANY($1::text[]) GROUP BY 1`, [subtree])
          : Promise.resolve({ rows: [] }),
        b.modules.includes('judiciary')
          ? query(pools.accountability, `SELECT status, COUNT(*)::int AS "count" FROM judiciary.legal_requests WHERE node_id = ANY($1::text[]) GROUP BY 1`, [subtree])
          : Promise.resolve({ rows: [] })
      ]);

      markStep(3, 'Retrieved Intake & Case Process Metrics', dailyMetrics.rows.length);
      markStep(4, 'Retrieved Registry Vacancies & Officer Deployment', vacRes.rows.length + offRes.rows.length);
      markStep(5, 'Retrieved Public Works, Business, Crime & Judiciary Data', worksRes.rows.length + bizRes.rows.length + crimeRes.rows.length + judRes.rows.length);

      const structuredPayload = {
        meta: {
          title: b.title ?? `Leadership Pull (${b.nodeId})`,
          nodeId: b.nodeId,
          reasonCode: b.reasonCode,
          departmentFilter: b.departmentFilter ?? null,
          portfolioCode: b.portfolioCode ?? null,
          modules: b.modules,
          priority: b.priority,
          freshnessAt: new Date().toISOString()
        },
        processMetrics: dailyMetrics.rows,
        vacancies: vacRes.rows,
        officersByDepartment: offRes.rows,
        worksContracts: worksRes.rows,
        businessCases: bizRes.rows,
        crimeReports: crimeRes.rows,
        judiciaryRequests: judRes.rows
      };
      const recordsCount = dailyMetrics.rows.length + vacRes.rows.length + offRes.rows.length + worksRes.rows.length + bizRes.rows.length + crimeRes.rows.length + judRes.rows.length;
      markStep(6, 'Compiled & Persisted Immutable Multi-Module Report', recordsCount);

      const id = await withTx(pools.accountability, async (c) => {
        const r = await c.query<{ id: string }>(
          `INSERT INTO accountability.pull_requests
             (requested_by, node_id, reason_code, note, title, department_filter, portfolio_code, modules,
              from_date, to_date, priority, status, step_log, freshness_at, records_count, result_summary)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,'COMPLETED',$12::jsonb,now(),$13,$14::jsonb) RETURNING id`,
          [
            auth.userId, b.nodeId, b.reasonCode, b.note ?? null, b.title ?? `Leadership Pull (${b.nodeId})`,
            b.departmentFilter ?? null, b.portfolioCode ?? null, b.modules, b.fromDate ?? null, b.toDate ?? null,
            b.priority, JSON.stringify(stepLog), recordsCount, JSON.stringify(structuredPayload)
          ]
        );
        await writeAudit(c, 'accountability', {
          action: 'accountability.pull.requested', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'accountability.pulls', ip: req.ip,
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'pull_request', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, detail: { reasonCode: b.reasonCode, modules: b.modules, recordsCount }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'COMPLETED', recordsCount, stepLog, resultSummary: structuredPayload };
    }
  );

  // ===== GET /accountability/top-issues (Top 10 Reported Issues & Employee Workflow) =====
  app.get(
    '/api/v1/accountability/top-issues',
    {
      config: { access: { kind: 'feature', feature: 'accountability.dashboard', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, days: z.coerce.number().int().min(1).max(366).optional() }).strict() }
    },
    async (req) => {
      const issues = await computeTopIssues(pools, policy, req.query.nodeId, req.query.days ?? 90);
      return { nodeId: req.query.nodeId, issues };
    }
  );

  // ===== GET /accountability/pulls (history + detail + multi-format export) =====
  app.get(
    '/api/v1/accountability/pulls',
    {
      config: { access: { kind: 'feature', feature: 'accountability.pulls', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const { rows } = await query<Record<string, unknown>>(
        pools.accountability,
        `SELECT id, requested_by AS "requestedBy", node_id AS "nodeId", reason_code AS "reasonCode", note,
                title, department_filter AS "departmentFilter", portfolio_code AS "portfolioCode",
                modules, priority, status, step_log AS "stepLog", freshness_at AS "freshnessAt",
                records_count AS "recordsCount", result_summary AS "resultSummary", requested_at AS "requestedAt"
           FROM accountability.pull_requests WHERE node_id = $1 ORDER BY requested_at DESC LIMIT 200`,
        [req.query.nodeId]
      );
      return { pulls: rows };
    }
  );

  app.get(
    '/api/v1/accountability/pulls/:id/export',
    {
      config: { access: { kind: 'feature', feature: 'accountability.pulls', action: 'view', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        querystring: z.object({ format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('csv') }).strict()
      }
    },
    async (req, reply) => {
      const r = await query<{ id: string; title: string | null; node_id: string; reason_code: string; result_summary: Record<string, unknown>; requested_at: string }>(
        pools.accountability,
        'SELECT id, title, node_id, reason_code, result_summary, requested_at FROM accountability.pull_requests WHERE id = $1',
        [req.params.id]
      );
      const p = r.rows[0];
      if (!p) throw new AppError('NP-ACC-0001', { id: req.params.id });
      if (req.query.format === 'json') return p;

      const summary = p.result_summary ?? {};
      const metrics = Array.isArray(summary.processMetrics) ? (summary.processMetrics as Array<Record<string, unknown>>) : [];
      const vacs = Array.isArray(summary.vacancies) ? (summary.vacancies as Array<Record<string, unknown>>) : [];
      const headers = ['Section', 'Area/Department', 'Metric/Stage', 'Filed/Sanctioned', 'Resolved/Vacant', 'SLA Breach/Advertised'];
      const tableRows: Array<Array<string | number>> = [
        ...metrics.map((m) => ['ProcessMetrics', String(m.nodeId ?? ''), String(m.metricDate ?? ''), Number(m.filedCount ?? 0), Number(m.resolvedCount ?? 0), Number(m.slaBreachedCount ?? 0)]),
        ...vacs.map((v) => ['VacancyPipeline', String(v.department ?? ''), String(v.stage ?? ''), Number(v.sanctioned ?? 0), Number(v.vacant ?? 0), Number(v.advertised ?? 0)])
      ];
      if (tableRows.length === 0) tableRows.push(['Summary', p.node_id, p.reason_code, 0, 0, 0]);

      if (req.query.format === 'csv') {
        void reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="leadership-pull-${p.node_id}.csv"`);
        return buildCsvReport(headers, tableRows);
      }
      if (req.query.format === 'xlsx') {
        void reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename="leadership-pull-${p.node_id}.xlsx"`);
        return buildXlsxReport('LeadershipPull', headers, tableRows);
      }
      const pdfLines = [
        `Node: ${p.node_id} | Reason: ${p.reason_code} | Generated: ${p.requested_at}`,
        '---',
        ...tableRows.map((tr) => tr.join(' | '))
      ];
      void reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="leadership-pull-${p.node_id}.pdf"`);
      return buildPdfReport(p.title ?? `Leadership Pull (${p.node_id})`, `Reason: ${p.reason_code}`, pdfLines);
    }
  );
}
