/**
 * Centralised BI, Executive KPIs, Time-Series Trends, Configurable Top-10 Rankings
 * & Permission-Scoped Multi-Format Exports (`CSV`, `XLSX`, `PDF`, `JSON`).
 *
 * Queries every operational domain through its own isolated least-privilege pool
 * and explicitly exposes transparent numerators, denominators & calculation formulas
 * on every comparative ranking.
 */
import { z } from 'zod';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { buildCsvReport, buildPdfReport, buildXlsxReport } from './exporters.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const TOP10_METRICS = [
  'TOP_PERFORMING_DEPARTMENTS',
  'TOP_PERFORMING_DISTRICTS',
  'TOP_SERVICE_DELIVERY_UNITS',
  'TOP_OFFICERS_WORKLOAD',
  'FASTEST_GRIEVANCE_DEPARTMENTS',
  'MOST_PENDING_DEPARTMENTS',
  'UNDERSTAFFED_DEPARTMENTS',
  'MOST_VACANT_DEPARTMENTS',
  'MOST_REQUESTED_SERVICES',
  'LONGEST_PROCESSING_SERVICES',
  'HIGHEST_PENDING_JURISDICTIONS',
  'POLICY_IMPLEMENTATION_INDICATORS'
] as const;

export function registerAnalyticsRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Live multi-domain Executive BI Overview & Time Series strictly derived from database state. */
  app.get(
    '/api/v1/analytics/overview',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          days: z.coerce.number().int().min(7).max(365).default(30)
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const { days } = req.query;
      const [
        usersQ,
        deptsQ,
        servicesQ,
        vacQ,
        officersQ,
        grievQ,
        grievSeriesQ,
        deptBreakdownQ,
        pendingCrQ,
        simQ,
        govRegQ,
        councilQ,
        bizQ,
        crimeQ,
        judQ
      ] = await Promise.all([
        query<{ total_users: string }>(pools.iam, `SELECT COUNT(*)::text AS total_users FROM iam.users WHERE status = 'ACTIVE'`),
        query<{ ministries: string; departments: string }>(
          pools.org,
          `SELECT COUNT(*) FILTER (WHERE kind = 'MINISTRY')::text AS ministries,
                  COUNT(*)::text AS departments
             FROM org.entities WHERE node_id = ANY($1::text[]) AND active`,
          [subtree]
        ),
        query<{ services: string }>(pools.registry, 'SELECT COUNT(*)::text AS services FROM registry.services WHERE node_id = ANY($1::text[]) AND active', [subtree]),
        query<{ actual_vac: string; advertised_vac: string; filled_vac: string; total_notices: string }>(
          pools.registry,
          `SELECT COALESCE(SUM(actual_vacancies), 0)::text AS actual_vac,
                  COALESCE(SUM(advertised_posts), 0)::text AS advertised_vac,
                  COUNT(*) FILTER (WHERE stage = 'FILLED')::text AS filled_vac,
                  COUNT(*)::text AS total_notices
             FROM registry.vacancies WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ officers: string }>(pools.vault, 'SELECT COUNT(*)::text AS officers FROM vault.officials WHERE node_id IS NULL OR node_id = ANY($1::text[])', [subtree]),
        query<{ total: string; pending: string; resolved: string; overdue: string; sla_met: string; distinct_cit: string; avg_hrs: string }>(
          pools.intake,
          `SELECT COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED'))::text AS pending,
                  COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::text AS resolved,
                  COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED') AND sla_due_at < now())::text AS overdue,
                  COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED') AND COALESCE(resolved_at, now()) <= sla_due_at)::text AS sla_met,
                  COUNT(DISTINCT citizen_id)::text AS distinct_cit,
                  COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0) FILTER (WHERE resolved_at IS NOT NULL)::numeric, 1), 0)::text AS avg_hrs
             FROM intake.grievances WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ day: string; filed: string; resolved: string }>(
          pools.intake,
          `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
                  COUNT(*)::text AS filed,
                  COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::text AS resolved
             FROM intake.grievances
            WHERE node_id = ANY($1::text[]) AND created_at >= now() - make_interval(days => $2::int)
            GROUP BY 1 ORDER BY 1 ASC LIMIT 60`,
          [subtree, days]
        ),
        query<{ department: string; total: string; pending: string; resolved: string; overdue: string }>(
          pools.intake,
          `SELECT COALESCE(e.name_en, 'General Administration') AS department,
                  COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE g.status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED'))::text AS pending,
                  COUNT(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED'))::text AS resolved,
                  COUNT(*) FILTER (WHERE g.status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED') AND g.sla_due_at < now())::text AS overdue
             FROM intake.grievances g LEFT JOIN org.entities e ON e.id = g.entity_id
            WHERE g.node_id = ANY($1::text[])
            GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 12`,
          [subtree]
        ),
        query<{ pending_approvals: string }>(
          pools.platform,
          `SELECT COUNT(*)::text AS pending_approvals FROM platform.change_requests WHERE node_id = ANY($1::text[]) AND status = 'PENDING'`,
          [subtree]
        ),
        query<{ total_sims: string; implemented_sims: string }>(
          pools.platform,
          `SELECT COUNT(*)::text AS total_sims, COUNT(*) FILTER (WHERE status IN ('APPROVED','IMPLEMENTED'))::text AS implemented_sims
             FROM platform.simulations WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ total_pol: string; active_pol: string }>(
          pools.gov,
          `SELECT COUNT(*)::text AS total_pol, COUNT(*) FILTER (WHERE status = 'ACTIVE')::text AS active_pol
             FROM gov.registry_items WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ decisions: string; implemented: string }>(
          pools.gov,
          `SELECT COUNT(*)::text AS decisions,
                  COUNT(*) FILTER (WHERE d.decision_status = 'IMPLEMENTED' OR d.outcome = 'PASSED')::text AS implemented
             FROM gov.decisions d JOIN gov.councils c ON c.id = d.council_id
            WHERE c.node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ n: string }>(pools.business, 'SELECT COUNT(*)::text AS n FROM business.cases WHERE node_id = ANY($1::text[])', [subtree]),
        query<{ n: string }>(pools.crime, 'SELECT COUNT(*)::text AS n FROM crime.reports WHERE node_id = ANY($1::text[])', [subtree]),
        query<{ n: string }>(pools.judiciary, 'SELECT COUNT(*)::text AS n FROM judiciary.legal_requests WHERE node_id = ANY($1::text[])', [subtree])
      ]);

      const g = grievQ.rows[0];
      const totalGrievances = Number(g?.total ?? 0);
      const resolvedGrievances = Number(g?.resolved ?? 0);
      const slaRatePct = resolvedGrievances > 0 ? Math.round((Number(g?.sla_met ?? 0) / resolvedGrievances) * 100) : 100;
      const totNotices = Number(vacQ.rows[0]?.total_notices ?? 0);
      const filledNotices = Number(vacQ.rows[0]?.filled_vac ?? 0);

      return {
        nodeId: req.query.nodeId,
        days,
        kpis: {
          totalRegisteredUsers: Number(usersQ.rows[0]?.total_users ?? 0),
          totalCitizensServed: Number(g?.distinct_cit ?? 0) + Number(bizQ.rows[0]?.n ?? 0) + Number(judQ.rows[0]?.n ?? 0),
          totalDepartments: Number(deptsQ.rows[0]?.departments ?? 0),
          totalMinistries: Number(deptsQ.rows[0]?.ministries ?? 0),
          totalServices: Number(servicesQ.rows[0]?.services ?? 0),
          totalJurisdictions: subtree.length,
          totalOfficers: Number(officersQ.rows[0]?.officers ?? 0),
          totalVacancies: Number(vacQ.rows[0]?.actual_vac ?? 0),
          advertisedVacancies: Number(vacQ.rows[0]?.advertised_vac ?? 0),
          totalGrievances,
          pendingGrievances: Number(g?.pending ?? 0),
          resolvedGrievances,
          overdueGrievances: Number(g?.overdue ?? 0),
          slaCompliancePct: slaRatePct,
          avgResolutionHours: Number(g?.avg_hrs ?? 0),
          pendingApprovals: Number(pendingCrQ.rows[0]?.pending_approvals ?? 0),
          policyImplementationCount: Number(govRegQ.rows[0]?.active_pol ?? 0) + Number(simQ.rows[0]?.implemented_sims ?? 0),
          totalPolicies: Number(govRegQ.rows[0]?.total_pol ?? 0) + Number(simQ.rows[0]?.total_sims ?? 0),
          councilDecisionsTotal: Number(councilQ.rows[0]?.decisions ?? 0),
          councilDecisionsImplemented: Number(councilQ.rows[0]?.implemented ?? 0),
          recruitmentProgressPct: totNotices > 0 ? Math.round((filledNotices / totNotices) * 100) : 0,
          businessCases: Number(bizQ.rows[0]?.n ?? 0),
          bnsCrimeReports: Number(crimeQ.rows[0]?.n ?? 0),
          judiciaryRequests: Number(judQ.rows[0]?.n ?? 0)
        },
        timeSeries: grievSeriesQ.rows.map((r) => ({ day: r.day, filed: Number(r.filed), resolved: Number(r.resolved) })),
        departmentBreakdown: deptBreakdownQ.rows.map((r) => ({
          department: r.department, total: Number(r.total), pending: Number(r.pending), resolved: Number(r.resolved), overdue: Number(r.overdue)
        }))
      };
    }
  );

  /**
   * Configurable Top-10 Analytics Rankings across all requested governance dimensions
   * with explicit calculation formula, numerator/denominator clarity & ascending/descending order.
   */
  app.get(
    '/api/v1/analytics/top10',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          metric: z.enum(TOP10_METRICS).default('TOP_PERFORMING_DEPARTMENTS'),
          order: z.enum(['desc', 'asc']).default('desc')
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const { metric, order } = req.query;
      const dir = order === 'asc' ? 'ASC' : 'DESC';

      type RankRow = { rank: number; label: string; score: number; unit: string; numerator: number; denominator: number; drilldownKey: string };
      let formula = '';
      let rows: RankRow[] = [];

      if (metric === 'TOP_PERFORMING_DEPARTMENTS' || metric === 'MOST_PENDING_DEPARTMENTS' || metric === 'FASTEST_GRIEVANCE_DEPARTMENTS') {
        formula = metric === 'TOP_PERFORMING_DEPARTMENTS'
          ? 'SLA Resolution Rate (%) = (Resolved Grievances / Total Grievances) * 100 (minimum workload normalized)'
          : metric === 'FASTEST_GRIEVANCE_DEPARTMENTS'
            ? 'Mean Resolution Hours = AVG(resolved_at - created_at) across closed cases'
            : 'Pending Count = Active unresolved grievances not resolved/closed/rejected';
        const orderCol = metric === 'TOP_PERFORMING_DEPARTMENTS' ? `sla_pct ${dir}, total DESC` : metric === 'FASTEST_GRIEVANCE_DEPARTMENTS' ? `avg_hrs ${order === 'desc' ? 'ASC' : 'DESC'}` : `pending ${dir}`;
        const q = await query<{ label: string; total: string; pending: string; resolved: string; sla_pct: string; avg_hrs: string }>(
          pools.intake,
          `SELECT COALESCE(e.name_en, 'General Administration') AS label,
                  COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE g.status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED'))::text AS pending,
                  COUNT(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED'))::text AS resolved,
                  CASE WHEN COUNT(*) > 0 THEN ROUND((COUNT(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED'))::numeric / COUNT(*)) * 100, 1) ELSE 0 END::text AS sla_pct,
                  COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (g.resolved_at - g.created_at)) / 3600.0) FILTER (WHERE g.resolved_at IS NOT NULL)::numeric, 1), 0)::text AS avg_hrs
             FROM intake.grievances g LEFT JOIN org.entities e ON e.id = g.entity_id
            WHERE g.node_id = ANY($1::text[])
            GROUP BY 1 ORDER BY ${orderCol} LIMIT 10`,
          [subtree]
        );
        rows = q.rows.map((r, i) => ({
          rank: i + 1,
          label: r.label,
          score: metric === 'TOP_PERFORMING_DEPARTMENTS' ? Number(r.sla_pct) : metric === 'FASTEST_GRIEVANCE_DEPARTMENTS' ? Number(r.avg_hrs) : Number(r.pending),
          unit: metric === 'TOP_PERFORMING_DEPARTMENTS' ? '%' : metric === 'FASTEST_GRIEVANCE_DEPARTMENTS' ? 'hrs' : 'cases',
          numerator: metric === 'MOST_PENDING_DEPARTMENTS' ? Number(r.pending) : Number(r.resolved),
          denominator: Number(r.total),
          drilldownKey: r.label
        }));
      } else if (metric === 'TOP_PERFORMING_DISTRICTS' || metric === 'HIGHEST_PENDING_JURISDICTIONS' || metric === 'TOP_SERVICE_DELIVERY_UNITS') {
        formula = 'Jurisdiction Resolution Rate (%) vs Total Active Workload per scope_node';
        const col = metric === 'HIGHEST_PENDING_JURISDICTIONS' ? `pending ${dir}` : `pct ${dir}`;
        const q = await query<{ node_id: string; total: string; resolved: string; pending: string; pct: string }>(
          pools.intake,
          `SELECT node_id, COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::text AS resolved,
                  COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED'))::text AS pending,
                  CASE WHEN COUNT(*) > 0 THEN ROUND((COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::numeric / COUNT(*)) * 100, 1) ELSE 0 END::text AS pct
             FROM intake.grievances WHERE node_id = ANY($1::text[])
            GROUP BY node_id ORDER BY ${col} LIMIT 10`,
          [subtree]
        );
        rows = q.rows.map((r, i) => {
          const name = policy.current().nodes.get(r.node_id)?.nameEn ?? r.node_id;
          return {
            rank: i + 1,
            label: `${name} (${r.node_id})`,
            score: metric === 'HIGHEST_PENDING_JURISDICTIONS' ? Number(r.pending) : Number(r.pct),
            unit: metric === 'HIGHEST_PENDING_JURISDICTIONS' ? 'cases' : '%',
            numerator: metric === 'HIGHEST_PENDING_JURISDICTIONS' ? Number(r.pending) : Number(r.resolved),
            denominator: Number(r.total),
            drilldownKey: r.node_id
          };
        });
      } else if (metric === 'TOP_OFFICERS_WORKLOAD') {
        formula = 'SLA Compliance Score (%) = (SLA Met Cases / Assigned Cases) * 100 across verified officer metrics';
        const q = await query<{ assignee_user_id: string; assigned_count: number; sla_met_count: number }>(
          pools.accountability,
          `SELECT assignee_user_id, assigned_count, sla_met_count
             FROM accountability.person_metrics WHERE node_id = ANY($1::text[]) AND evidence_met = true
            ORDER BY CASE WHEN assigned_count > 0 THEN (sla_met_count::numeric / assigned_count) ELSE 0 END ${dir}, assigned_count DESC
            LIMIT 10`,
          [subtree]
        );
        rows = q.rows.map((r, i) => ({
          rank: i + 1,
          label: `Officer ${r.assignee_user_id.slice(0, 8)}`,
          score: r.assigned_count > 0 ? Math.round((r.sla_met_count / r.assigned_count) * 1000) / 10 : 0,
          unit: '% SLA',
          numerator: r.sla_met_count,
          denominator: r.assigned_count,
          drilldownKey: r.assignee_user_id
        }));
      } else if (metric === 'UNDERSTAFFED_DEPARTMENTS' || metric === 'MOST_VACANT_DEPARTMENTS') {
        formula = 'Vacancy Deficit (%) = (Actual Vacant Positions / Sanctioned Strength) * 100';
        const q = await query<{ department_name: string; actual: string; sanctioned: string }>(
          pools.registry,
          `SELECT department_name, SUM(actual_vacancies)::text AS actual, SUM(sanctioned_posts)::text AS sanctioned
             FROM registry.vacancies WHERE node_id = ANY($1::text[]) AND stage NOT IN ('FILLED','CANCELLED')
            GROUP BY department_name ORDER BY SUM(actual_vacancies) ${dir} LIMIT 10`,
          [subtree]
        );
        rows = q.rows.map((r, i) => ({
          rank: i + 1,
          label: r.department_name,
          score: Number(r.actual),
          unit: 'vacant posts',
          numerator: Number(r.actual),
          denominator: Number(r.sanctioned),
          drilldownKey: r.department_name
        }));
      } else if (metric === 'MOST_REQUESTED_SERVICES' || metric === 'LONGEST_PROCESSING_SERVICES') {
        formula = metric === 'MOST_REQUESTED_SERVICES' ? 'Total grievance/request volume per Notified Service' : 'Mean hours to resolution per Notified Service';
        const ord = metric === 'MOST_REQUESTED_SERVICES' ? `total ${dir}` : `avg_hrs ${dir}`;
        const q = await query<{ service_name: string; total: string; avg_hrs: string }>(
          pools.intake,
          `SELECT COALESCE(s.name_en, 'General Citizen Service') AS service_name,
                  COUNT(*)::text AS total,
                  COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (g.resolved_at - g.created_at)) / 3600.0) FILTER (WHERE g.resolved_at IS NOT NULL)::numeric, 1), 0)::text AS avg_hrs
             FROM intake.grievances g LEFT JOIN registry.services s ON s.id = g.service_id
            WHERE g.node_id = ANY($1::text[])
            GROUP BY 1 ORDER BY ${ord} LIMIT 10`,
          [subtree]
        );
        rows = q.rows.map((r, i) => ({
          rank: i + 1,
          label: r.service_name,
          score: metric === 'MOST_REQUESTED_SERVICES' ? Number(r.total) : Number(r.avg_hrs),
          unit: metric === 'MOST_REQUESTED_SERVICES' ? 'requests' : 'hrs',
          numerator: metric === 'MOST_REQUESTED_SERVICES' ? Number(r.total) : Number(r.avg_hrs),
          denominator: Number(r.total),
          drilldownKey: r.service_name
        }));
      } else {
        formula = 'Policy Feasibility & Implementation Score (%) across simulated and enacted instruments';
        const q = await query<{ title: string; feasibility_score: string; status: string }>(
          pools.platform,
          `SELECT title, feasibility_score::text, status FROM platform.simulations
            WHERE node_id = ANY($1::text[]) ORDER BY feasibility_score ${dir} LIMIT 10`,
          [subtree]
        );
        rows = q.rows.map((r, i) => ({
          rank: i + 1,
          label: r.title,
          score: Number(r.feasibility_score),
          unit: '% feasibility',
          numerator: r.status === 'IMPLEMENTED' || r.status === 'APPROVED' ? 1 : 0,
          denominator: 1,
          drilldownKey: r.title
        }));
      }

      return { metric, order, nodeId: req.query.nodeId, formula, rows };
    }
  );

  /** Exports scoped BI Analytics report in CSV, real XLSX workbook, real PDF 1.4 document, or JSON. */
  app.get(
    '/api/v1/analytics/export',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'export', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          format: z.enum(['CSV', 'XLSX', 'PDF', 'JSON']).default('CSV')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const q = await query<{ department: string; total: string; pending: string; resolved: string; overdue: string }>(
        pools.intake,
        `SELECT COALESCE(e.name_en, 'General Administration') AS department,
                COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE g.status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED'))::text AS pending,
                COUNT(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED'))::text AS resolved,
                COUNT(*) FILTER (WHERE g.status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED') AND g.sla_due_at < now())::text AS overdue
           FROM intake.grievances g LEFT JOIN org.entities e ON e.id = g.entity_id
          WHERE g.node_id = ANY($1::text[])
          GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 50`,
        [subtree]
      );
      await withTx(pools.agg, (c) =>
        writeAudit(c, 'agg', {
          action: 'agg.analytics.exported',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'agg.metrics',
          scopePath: policy.pathOf(req.query.nodeId).join('.'),
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { format: req.query.format, rows: q.rows.length }
        })
      );

      const headers = ['Department', 'Total', 'Pending', 'Resolved', 'Overdue'];
      const tableRows = q.rows.map((r) => [r.department, Number(r.total), Number(r.pending), Number(r.resolved), Number(r.overdue)]);

      if (req.query.format === 'JSON') {
        return { exportedAt: new Date().toISOString(), nodeId: req.query.nodeId, rows: q.rows };
      }
      if (req.query.format === 'XLSX') {
        const buf = buildXlsxReport(`BI_${req.query.nodeId}`, headers, tableRows);
        void reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        void reply.header('content-disposition', `attachment; filename="nagrik-pulse-bi-${req.query.nodeId}.xlsx"`);
        return buf;
      }
      if (req.query.format === 'PDF') {
        const pdfLines = [
          `Department                         | Total | Pending | Resolved | Overdue`,
          `---------------------------------------------------------------------------`,
          ...tableRows.map(([d, t, p, r, o]) => `${String(d).slice(0, 34).padEnd(35)} | ${String(t).padStart(5)} | ${String(p).padStart(7)} | ${String(r).padStart(8)} | ${String(o).padStart(7)}`)
        ];
        const buf = buildPdfReport(`Nagrik Pulse BI Report (${req.query.nodeId})`, `Generated ${new Date().toISOString()}`, pdfLines);
        void reply.header('content-type', 'application/pdf');
        void reply.header('content-disposition', `attachment; filename="nagrik-pulse-bi-${req.query.nodeId}.pdf"`);
        return buf;
      }
      void reply.header('content-type', 'text/csv; charset=utf-8');
      void reply.header('content-disposition', `attachment; filename="nagrik-pulse-bi-${req.query.nodeId}.csv"`);
      return buildCsvReport(headers, tableRows);
    }
  );

  /** Lists and creates scheduled BI analytics delivery jobs. */
  app.get(
    '/api/v1/analytics/scheduled-reports',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query(
        pools.agg,
        `SELECT id, node_id AS "nodeId", title, report_kind AS "reportKind", format, frequency, active, last_run_at AS "lastRunAt", created_at AS "createdAt"
           FROM agg.scheduled_reports WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 50`,
        [subtree]
      );
      return { schedules: r.rows };
    }
  );

  app.post(
    '/api/v1/analytics/scheduled-reports',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'export', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          title: z.string().trim().min(3).max(200),
          reportKind: z.string().trim().min(2).max(60).default('EXECUTIVE_SUMMARY'),
          format: z.enum(['CSV', 'XLSX', 'PDF', 'JSON']).default('XLSX'),
          frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']).default('WEEKLY')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.agg, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO agg.scheduled_reports (node_id, title, report_kind, format, frequency, created_by)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [b.nodeId, b.title, b.reportKind, b.format, b.frequency, auth.userId]
        );
        await writeAudit(c, 'agg', {
          action: 'agg.scheduled_report.created', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'agg.metrics', scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'scheduled_report', targetId: ins.rows[0]!.id, ip: req.ip, detail: b
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );
}
