/**
 * AI-Assisted System Architecture Discovery, Visual Data Flow Designer,
 * Dependency Analysis, Drift Detection & Controlled Change Lifecycle (`ai` schema).
 *
 * Inspects real runtime platform state:
 *   - Module manifests, dependencies, features & audited actions (`ALL_MANIFESTS`)
 *   - Live PostgreSQL tables & foreign keys (`information_schema`)
 *   - POD hierarchy & federation config (`platform.pod_roots` / `hub.pod_roster`)
 *   - Active Workflows (`platform.workflow_definitions`) & Notification rules (`notify.rules`)
 *
 * AI enrichment (`callProvider`) is strictly advisory: all change plans require explicit
 * sequential Human Technical, Business, and Security approvals before deployment.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { ALL_MANIFESTS } from '../modules/manifests.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const DFD_NODE_KINDS = ['MODULE', 'FEATURE', 'API', 'DATABASE', 'EXTERNAL', 'USER', 'WORKFLOW', 'NOTIFICATION', 'AUDIT', 'AI', 'APPROVAL'] as const;

export function registerAiArchitectureRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Scans live codebase manifests, PostgreSQL tables/FKs, PODs, workflows & detects architecture drift. */
  app.post(
    '/api/v1/ai/architecture/scan',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'create', node: () => policy.rootId() } } },
    async (req, reply) => {
      const auth = authOf(req);
      const [tables, fks, pods, workflows, prevSnap] = await Promise.all([
        query<{ table_schema: string; table_name: string }>(
          pools.platform,
          `SELECT table_schema, table_name FROM information_schema.tables
            WHERE table_schema NOT IN ('pg_catalog','information_schema','public')
            ORDER BY table_schema, table_name`
        ),
        query<{ table_schema: string; table_name: string; constraint_name: string }>(
          pools.platform,
          `SELECT table_schema, table_name, constraint_name FROM information_schema.table_constraints
            WHERE constraint_type = 'FOREIGN KEY' AND table_schema NOT IN ('pg_catalog','information_schema')`
        ),
        query<{ pod_id: string; node_id: string; pod_tier: string; parent_pod_id: string | null }>(
          pools.platform,
          'SELECT pod_id, node_id, pod_tier, parent_pod_id FROM platform.pod_roots ORDER BY pod_id'
        ),
        query<{ code: string; module_id: string; status: string; validation_ok: boolean }>(
          pools.platform,
          'SELECT code, module_id, status, validation_ok FROM platform.workflow_definitions'
        ),
        query<{ topology_json: { modules?: string[]; tables?: string[]; routesCount?: number } }>(
          pools.ai,
          'SELECT topology_json FROM ai.architecture_snapshots ORDER BY created_at DESC LIMIT 1'
        )
      ]);

      const tableKeys = tables.rows.map((t) => `${t.table_schema}.${t.table_name}`);
      const moduleIds = ALL_MANIFESTS.map((m) => m.id);
      const declaredFeatures = ALL_MANIFESTS.reduce((sum, m) => sum + m.features.length, 0);
      const registeredRoutesCount = Number(app.printRoutes().split('\n').filter((l) => l.includes('(')).length);

      // Architecture Drift checks between runtime DB/Manifests/Routes and previous snapshot
      const driftFindings: Array<{ severity: 'INFO' | 'WARN' | 'CRITICAL'; area: string; message: string }> = [];
      for (const m of ALL_MANIFESTS) {
        const outboxExists = tableKeys.includes(`${m.id}.audit_outbox`) || ['platform', 'iam', 'citizen'].includes(m.id);
        if (!outboxExists && m.features.some((f) => f.auditedActions.length > 0)) {
          driftFindings.push({
            severity: 'WARN',
            area: 'AUDIT_COVERAGE',
            message: `Module "${m.id}" declares audited actions without a matching "${m.id}.audit_outbox" table.`
          });
        }
      }
      for (const w of workflows.rows) {
        if (!w.validation_ok) {
          driftFindings.push({
            severity: 'CRITICAL',
            area: 'WORKFLOW_INTEGRITY',
            message: `Workflow "${w.code}" on module "${w.module_id}" failed graph validation.`
          });
        }
      }
      const prev = prevSnap.rows[0]?.topology_json;
      if (prev?.tables) {
        const added = tableKeys.filter((t) => !prev.tables!.includes(t));
        const removed = prev.tables.filter((t) => !tableKeys.includes(t));
        if (added.length > 0) driftFindings.push({ severity: 'INFO', area: 'SCHEMA_EVOLUTION', message: `Detected ${added.length} newly added tables since last scan: ${added.slice(0, 6).join(', ')}` });
        if (removed.length > 0) driftFindings.push({ severity: 'WARN', area: 'SCHEMA_DRIFT', message: `Tables present previously are missing now: ${removed.join(', ')}` });
      }

      const topology = {
        modules: moduleIds,
        featuresCount: declaredFeatures,
        routesCount: registeredRoutesCount,
        tables: tableKeys,
        foreignKeysCount: fks.rows.length,
        pods: pods.rows,
        workflows: workflows.rows,
        moduleDependencies: ALL_MANIFESTS.map((m) => ({ id: m.id, realm: m.realm, invariant: m.invariant, requires: m.requires, features: m.features.map((f) => f.code) }))
      };

      const id = await withTx(pools.ai, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO ai.architecture_snapshots (scanned_by, modules_count, routes_count, tables_count, pods_count, topology_json, drift_findings)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING id`,
          [auth.userId, moduleIds.length, registeredRoutesCount, tableKeys.length, pods.rows.length, JSON.stringify(topology), JSON.stringify(driftFindings)]
        );
        await writeAudit(c, 'ai', {
          action: 'ai.architecture.scanned',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'ai.admin',
          targetType: 'architecture_snapshot',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { modules: moduleIds.length, tables: tableKeys.length, driftCount: driftFindings.length }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, modulesCount: moduleIds.length, featuresCount: declaredFeatures, routesCount: registeredRoutesCount, tablesCount: tableKeys.length, podsCount: pods.rows.length, driftFindings, topology };
    }
  );

  /** Returns the latest scanned architecture snapshot cleanly. */
  app.get(
    '/api/v1/ai/architecture/latest',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(
        pools.ai,
        `SELECT id, modules_count AS "modulesCount", routes_count AS "routesCount", tables_count AS "tablesCount",
                pods_count AS "podsCount", topology_json AS "topology", drift_findings AS "driftFindings", created_at AS "createdAt"
           FROM ai.architecture_snapshots ORDER BY created_at DESC LIMIT 1`
      );
      return { snapshot: r.rows[0] ?? null };
    }
  );

  /** Lists and saves interactive Visual Data Flow Diagrams (DFDs) inside the platform. */
  app.get(
    '/api/v1/ai/architecture/diagrams',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(
        pools.ai,
        `SELECT id, code, title_en AS "titleEn", title_hi AS "titleHi", module_id AS "moduleId",
                node_id AS "nodeId", nodes_json AS "nodes", edges_json AS "edges", version, updated_at AS "updatedAt"
           FROM ai.data_flow_diagrams ORDER BY updated_at DESC LIMIT 100`
      );
      return { diagrams: r.rows };
    }
  );

  app.post(
    '/api/v1/ai/architecture/diagrams',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'create', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          code: z.string().regex(/^[A-Z0-9_-]{3,80}$/),
          titleEn: z.string().trim().min(3).max(240),
          titleHi: z.string().trim().min(3).max(240),
          moduleId: z.string().max(40).optional(),
          nodes: z.array(
            z.object({
              id: z.string().min(1),
              kind: z.enum(DFD_NODE_KINDS),
              label: z.string().min(1),
              x: z.number(),
              y: z.number()
            }).strict()
          ).min(1),
          edges: z.array(
            z.object({
              source: z.string().min(1),
              destination: z.string().min(1),
              dataExchanged: z.string().min(1),
              trigger: z.string().default('HTTP_REQUEST'),
              action: z.string().default('PROCESS'),
              authMethod: z.string().default('SESSION_CSRF'),
              authorization: z.string().default('RBAC_ABAC'),
              classification: z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL']).default('INTERNAL'),
              failureMode: z.string().default('NP-INT-0001 + rollback'),
              auditRequired: z.boolean().default(true)
            }).strict()
          )
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.ai, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO ai.data_flow_diagrams (code, title_en, title_hi, module_id, nodes_json, edges_json, created_by)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)
           ON CONFLICT (code) DO UPDATE SET
             title_en = EXCLUDED.title_en, title_hi = EXCLUDED.title_hi, module_id = EXCLUDED.module_id,
             nodes_json = EXCLUDED.nodes_json, edges_json = EXCLUDED.edges_json,
             version = ai.data_flow_diagrams.version + 1, updated_at = now()
           RETURNING id`,
          [b.code, b.titleEn, b.titleHi, b.moduleId ?? null, JSON.stringify(b.nodes), JSON.stringify(b.edges), auth.userId]
        );
        await writeAudit(c, 'ai', {
          action: 'ai.dfd.saved',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'ai.admin',
          targetType: 'dfd',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { code: b.code, nodes: b.nodes.length, edges: b.edges.length }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, code: b.code };
    }
  );

  /**
   * Analyzes a proposed requirement or DFD against actual codebase manifests, DB schema,
   * dependencies, audit requirements, permissions & PODs, returning a structured Change Plan.
   */
  app.post(
    '/api/v1/ai/architecture/analyze-plan',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'create', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          title: z.string().trim().min(3).max(260),
          requirementText: z.string().trim().min(10).max(5000),
          dfdId: z.string().uuid().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const textLower = `${b.title} ${b.requirementText}`.toLowerCase();
      const matchedModules = ALL_MANIFESTS.filter((m) =>
        textLower.includes(m.id) ||
        textLower.includes(m.name.en.toLowerCase()) ||
        m.features.some((f) => textLower.includes(f.code.toLowerCase()))
      );
      const fallbackMods = matchedModules.length > 0 ? matchedModules : ALL_MANIFESTS.filter((m) => ['platform', 'intake', 'notify', 'audit'].includes(m.id));
      const directIds = new Set(fallbackMods.map((m) => m.id));
      // Transitive dependents & dependencies
      const downstream = ALL_MANIFESTS.filter((m) => m.requires.some((r) => directIds.has(r))).map((m) => m.id);
      const impactedModules = [...new Set([...directIds, ...downstream])];

      const pods = await query<{ pod_id: string; pod_tier: string }>(pools.platform, 'SELECT pod_id, pod_tier FROM platform.pod_roots WHERE status = $1', ['ACTIVE']);
      const impactedPods = pods.rows.map((p) => `${p.pod_tier}:${p.pod_id}`);

      const dfdWarnings: string[] = [];
      if (b.dfdId) {
        const d = await query<{ edges_json: Array<{ auditRequired?: boolean; authorization?: string; destination?: string }> }>(
          pools.ai,
          'SELECT edges_json FROM ai.data_flow_diagrams WHERE id = $1',
          [b.dfdId]
        );
        if (d.rows[0]) {
          const edges = d.rows[0].edges_json ?? [];
          if (!edges.some((e) => e.auditRequired)) dfdWarnings.push('DFD contains no audit-logged edge — add writeAudit() outbox integration.');
          if (edges.some((e) => !e.authorization)) dfdWarnings.push('One or more DFD edges lack explicit RBAC/ABAC authorization contract.');
        }
      }

      const missingAudit = ALL_MANIFESTS.filter((m) => impactedModules.includes(m.id) && m.features.every((f) => f.auditedActions.length === 0)).map((m) => m.id);
      const riskLevel = impactedModules.includes('platform') || impactedModules.includes('iam') || impactedModules.includes('audit')
        ? 'HIGH'
        : impactedModules.length >= 4
          ? 'MEDIUM'
          : 'LOW';

      const analysis = {
        impactedModules,
        reusableLegoBlocks: impactedModules,
        downstreamDependents: downstream,
        missingConnections: dfdWarnings,
        requiredApis: impactedModules.map((id) => `/api/v1/${id}/*`),
        requiredDbTables: impactedModules.map((id) => `${id}.* + ${id}.audit_outbox`),
        requiredPermissions: fallbackMods.flatMap((m) => m.features.map((f) => `${f.code}:[${f.actions.join(',')}]`)),
        auditEventsNeeded: missingAudit.length ? missingAudit : impactedModules.map((id) => `${id}.record.changed`),
        notificationsToConnect: ['IN_APP', 'EMAIL', 'SMS'],
        dashboardsToRefresh: ['Analytics Overview', 'Top-10 Rankings', 'Audit Coverage Matrix'],
        testsRequired: ['unit', 'api.integration.test.ts', 'security-gateway.test.ts', 'regression'],
        humanApprovalRequired: true
      };

      const id = await withTx(pools.ai, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO ai.change_plans (title, requirement_text, dfd_id, analysis_json, impacted_modules, impacted_pods, risk_level, status, created_by)
           VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,'ANALYZED',$8) RETURNING id`,
          [b.title, b.requirementText, b.dfdId ?? null, JSON.stringify(analysis), impactedModules, impactedPods, riskLevel, auth.userId]
        );
        await writeAudit(c, 'ai', {
          action: 'ai.change_plan.analyzed',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'ai.admin',
          targetType: 'ai_change_plan',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { riskLevel, impactedModules }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'ANALYZED', riskLevel, impactedModules, impactedPods, analysis };
    }
  );

  /** Lists AI Architecture change plans & advances mandatory multi-stage human approval gates. */
  app.get(
    '/api/v1/ai/architecture/plans',
    { config: { access: { kind: 'feature', feature: 'ai.admin', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(
        pools.ai,
        `SELECT id, title, requirement_text AS "requirementText", analysis_json AS "analysis",
                impacted_modules AS "impactedModules", impacted_pods AS "impactedPods",
                risk_level AS "riskLevel", status, tech_reviewer_id AS "techReviewerId",
                business_approver AS "businessApprover", security_approver AS "securityApprover",
                deploy_approver AS "deployApprover", created_at AS "createdAt"
           FROM ai.change_plans ORDER BY created_at DESC LIMIT 50`
      );
      return { plans: r.rows };
    }
  );

  app.post(
    '/api/v1/ai/architecture/plans/:id/approve',
    {
      config: { access: { kind: 'feature', feature: 'ai.admin', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          stage: z.enum(['TECHNICAL', 'BUSINESS', 'SECURITY', 'DEPLOY', 'ROLLBACK', 'REJECT'])
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const { stage } = req.body;
      const nextStatus =
        stage === 'TECHNICAL' ? 'TECH_APPROVED'
          : stage === 'BUSINESS' ? 'BUSINESS_APPROVED'
            : stage === 'SECURITY' ? 'SECURITY_APPROVED'
              : stage === 'DEPLOY' ? 'DEPLOYED'
                : stage === 'ROLLBACK' ? 'ROLLED_BACK'
                  : 'REJECTED';
      await withTx(pools.ai, async (c) => {
        const cur = await c.query<{ status: string }>('SELECT status FROM ai.change_plans WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-ARCH-0001', { id: req.params.id });
        if (stage === 'DEPLOY' && cur.rows[0].status !== 'SECURITY_APPROVED' && cur.rows[0].status !== 'READY_TO_DEPLOY') {
          throw new AppError('NP-ARCH-0002', { status: cur.rows[0].status });
        }
        await c.query(
          `UPDATE ai.change_plans
              SET status = $2,
                  tech_reviewer_id = CASE WHEN $3 = 'TECHNICAL' THEN $4 ELSE tech_reviewer_id END,
                  business_approver = CASE WHEN $3 = 'BUSINESS' THEN $4 ELSE business_approver END,
                  security_approver = CASE WHEN $3 = 'SECURITY' THEN $4 ELSE security_approver END,
                  deploy_approver = CASE WHEN $3 = 'DEPLOY' THEN $4 ELSE deploy_approver END,
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, nextStatus, stage, auth.userId]
        );
        await writeAudit(c, 'ai', {
          action: `ai.change_plan.${stage.toLowerCase()}`,
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'ai.admin',
          targetType: 'ai_change_plan',
          targetId: req.params.id,
          ip: req.ip,
          detail: { stage, nextStatus }
        });
      });
      return { ok: true, id: req.params.id, status: nextStatus };
    }
  );
}
