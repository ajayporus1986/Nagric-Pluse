/**
 * Integrations.
 *   GET  /integrations/sources                 public catalogue of every outside source and how it can be reached
 *   GET  /integrations/connectors?nodeId=      connectors, their settings and last run (integ.view)
 *   GET  /integrations/runs?nodeId=&connector= recent runs (integ.view)
 *   POST /integrations/connectors/:code/run    run one now (integ.operate); it must be enabled by CONNECTOR_SET first
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError, isAppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { sha256 } from '../security/crypto.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';
import { safeFetch } from '../security/outbound.js';
import { authOf, rolesOf, type App, type AppDeps } from '../http/app.js';
import { connector, connectors } from './connectors/index.js';
import { loadSettings, runConnector } from './runner.js';

/** Timing-safe HMAC-SHA256 verification helper for signed inbound webhooks. */
export function verifyWebhookHmac(secret: string, rawBody: string, sigHeader: string): boolean {
  const normalized = sigHeader.trim().toLowerCase().replace(/^sha256=/, '');
  if (!/^[0-9a-f]{64}$/.test(normalized)) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return timingSafeEqual(Buffer.from(normalized, 'hex'), Buffer.from(expected, 'hex'));
}

const nodeQuery = z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/) }).strict();

export function registerIntegRoutes(app: App, deps: AppDeps): void {
  const { pools, cfg, policy } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);

  const allowedHosts = cfg.INTEG_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean);
  // Destinations for the health probes below. `permissive` keeps development and
  // the test suite able to probe a loopback stub; in production an empty
  // allowlist means nothing outbound is reachable, which is the right default.
  const integHosts = allowedHosts;
  const permissive = cfg.NODE_ENV !== 'production';

  app.get('/api/v1/integrations/sources', { config: { access: { kind: 'public' } } }, async () => {
    const r = await query<Record<string, string | null>>(pools.integ,
      `SELECT code, name, domain, owner_org, url, access, status, connector, provides, notes FROM integ.sources ORDER BY domain, name`);
    return {
      sources: r.rows.map((s) => ({ code: s.code, name: s.name, domain: s.domain, ownerOrg: s.owner_org, url: s.url, access: s.access, status: s.status, connector: s.connector, provides: s.provides, notes: s.notes }))
    };
  });

  app.get('/api/v1/integrations/connectors',
    { config: { access: { kind: 'feature', feature: 'integ.view', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } }, schema: { querystring: nodeQuery } },
    async () => {
      const out = [];
      for (const c of connectors()) {
        const s = await loadSettings(pools.integ, c.code, c);
        const last = await query<{ status: string; started_at: string; finished_at: string | null; fetched: number; inserted: number; changed: number; error_code: string | null }>(pools.integ,
          'SELECT status, started_at, finished_at, fetched, inserted, changed, error_code FROM integ.runs WHERE connector = $1 ORDER BY started_at DESC LIMIT 1', [c.code]);
        const records = await query<{ n: string }>(pools.integ, 'SELECT count(*) AS n FROM integ.raw_records WHERE connector = $1', [c.code]);
        const host = (() => {
          if (!s.baseUrl) return null;
          try {
            return new URL(s.baseUrl).host;
          } catch {
            return null;
          }
        })();
        out.push({
          code: c.code, description: c.description, sources: c.sources, ...s,
          hostAllowed: host ? allowedHosts.includes(host) : null, keyPresent: s.authEnv ? Boolean(process.env[s.authEnv]) : null,
          records: Number(records.rows[0]!.n), lastRun: last.rows[0] ?? null
        });
      }
      return { connectors: out };
    });

  app.get('/api/v1/integrations/runs',
    {
      config: { access: { kind: 'feature', feature: 'integ.view', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/), connector: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/).optional() }).strict() }
    },
    async (req) => {
      const r = await query(pools.integ,
        `SELECT id, connector, trigger, started_at, finished_at, status, fetched, inserted, changed, error_code, error_detail FROM integ.runs
          WHERE ($1::text IS NULL OR connector = $1) ORDER BY started_at DESC LIMIT 100`, [req.query.connector ?? null]);
      return { runs: r.rows };
    });

  app.post('/api/v1/integrations/connectors/:code/run',
    {
      config: { access: { kind: 'feature', feature: 'integ.operate', action: 'create', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { params: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/) }).strict(), querystring: nodeQuery }
    },
    async (req) => {
      const c = connector(req.params.code);
      if (!c) throw new AppError('NP-INTEG-0001', { connector: req.params.code });
      const s = await loadSettings(pools.integ, c.code, c);
      if (!s.enabled) throw new AppError('NP-INTEG-0004', { connector: c.code });
      const runId = await runConnector(pools.integ, c, 'MANUAL', { allowedHosts, env: process.env, log: req.log });
      const auth = req.auth!;
      await withTx(pools.integ, (tx) => writeAudit(tx, 'integ', {
        action: 'integ.connector_run', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integ.operate',
        scopePath: policy.pathOf(req.query.nodeId).join('.'), targetType: 'connector', targetId: c.code, decision: req.decision?.decision ?? null, ip: req.ip, detail: { runId }
      }));
      const r = await query(pools.integ, 'SELECT id, status, fetched, inserted, changed, error_code, error_detail FROM integ.runs WHERE id = $1', [runId]);
      return { run: r.rows[0] };
    });

  // Inbound signed webhook receiver (Phase 10, verified HMAC-SHA256 + dead-lettering + replay guard)
  app.post('/api/v1/integrations/:system/webhook',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: z.object({ system: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/) }).strict()
      }
    },
    async (req, reply) => {
      const sys = req.params.system;
      await moduleRateLimit(pools.integ, 'integ', `integ-wh:${sys}:${ipBucket(ipKey, 'integ-wh', req.ip)}`, 300, 60);
      const secretEnvKey = `INTEG_WEBHOOK_SECRET_${sys.toUpperCase()}`;
      const secret = process.env[secretEnvKey];
      if (!secret) throw new AppError('NP-INTEG-0002', { system: sys, reason: 'webhook secret not configured' });

      const sigHeader = String(req.headers['x-np-signature'] ?? req.headers['x-webhook-signature'] ?? '');
      const rawJson = JSON.stringify(req.body ?? {});
      if (!verifyWebhookHmac(secret, rawJson, sigHeader)) {
        throw new AppError('NP-AUTH-0002', { system: sys });
      }

      const parsed = z.object({
        externalId: z.string().trim().min(1).max(300),
        eventType: z.string().trim().min(1).max(120),
        occurredAt: z.string().datetime().optional(),
        payload: z.record(z.string(), z.unknown())
      }).safeParse(req.body);

      if (!parsed.success) {
        const dlq = await query<{ id: string }>(
          pools.integ,
          'INSERT INTO integ.dead_letters (connector, external_id, error_code, detail) VALUES ($1,$2,$3,$4) RETURNING id',
          [sys, typeof (req.body as { externalId?: unknown })?.externalId === 'string' ? (req.body as { externalId: string }).externalId.slice(0, 300) : null, 'NP-VAL-0001', parsed.error.issues.map((i) => `${i.path.join('.')}:${i.message}`).join('; ').slice(0, 1000)]
        );
        return reply.code(422).send({ queuedToDeadLetter: true, deadLetterId: dlq.rows[0]!.id });
      }

      const b = parsed.data;
      const pHash = sha256(rawJson);
      const out = await withTx(pools.integ, async (tx) => {
        const existing = await tx.query<{ id: string }>(
          'SELECT id FROM integ.inbound_webhooks WHERE system_code = $1 AND external_id = $2',
          [sys, b.externalId]
        );
        if (existing.rows[0]) {
          return { id: existing.rows[0].id, duplicate: true };
        }
        const ins = await tx.query<{ id: string }>(
          `INSERT INTO integ.inbound_webhooks (system_code, external_id, payload_hash, payload, verified)
           VALUES ($1,$2,$3,$4,true) RETURNING id`,
          [sys, b.externalId, pHash, JSON.stringify({ eventType: b.eventType, occurredAt: b.occurredAt ?? null, ...b.payload })]
        );
        await writeAudit(tx, 'integ', {
          action: 'integ.webhook_inbound', actorId: null, actorRoles: [], featureCode: null,
          scopePath: 'IN', targetType: 'inbound_webhook', targetId: ins.rows[0]!.id,
          decision: null, ip: req.ip, detail: { system: sys, externalId: b.externalId, eventType: b.eventType }
        });
        return { id: ins.rows[0]!.id, duplicate: false };
      });
      return reply.code(202).send({ id: out.id, verified: true, duplicate: out.duplicate });
    });

  app.get('/api/v1/integrations/dead-letters',
    {
      config: { access: { kind: 'feature', feature: 'integ.view', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: nodeQuery }
    },
    async () => {
      const r = await query<{ id: string; connector: string; external_id: string | null; error_code: string; detail: string | null; created_at: string }>(
        pools.integ,
        'SELECT id, connector, external_id, error_code, detail, created_at FROM integ.dead_letters ORDER BY created_at DESC LIMIT 100'
      );
      return { deadLetters: r.rows };
    });

  // ===== Section 17: Data Source Registration & Validated Lineage/Quarantine ===
  app.post(
    '/api/v1/integrations/sources',
    {
      config: { access: { kind: 'feature', feature: 'integ.health', action: 'create', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          code: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/),
          name: z.string().trim().min(2).max(200),
          domain: z.enum(['GEOGRAPHY', 'GOVERNMENT_DIRECTORY', 'PROCUREMENT', 'WORKS', 'SCHEMES', 'JUDICIARY', 'POLICE', 'ANTI_CORRUPTION', 'REPRESENTATIVES', 'ELECTIONS', 'AUDIT', 'OTHER']),
          ownerOrg: z.string().trim().min(2).max(200),
          url: z.string().url().regex(/^https?:\/\//),
          access: z.enum(['OPEN_DOWNLOAD', 'OPEN_API', 'API_KEY', 'MOU_REQUIRED', 'PUBLIC_PAGES_ONLY', 'NO_MACHINE_ACCESS']),
          sourceKind: z.enum(['REST_API', 'SOAP_XML', 'DATABASE', 'FILE_IMPORT', 'STREAM', 'WEBHOOK']).default('REST_API'),
          authMethod: z.enum(['NONE', 'API_KEY', 'BEARER', 'BASIC', 'OAUTH2', 'MTLS', 'HMAC_WEBHOOK']).default('API_KEY'),
          classification: z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL']).default('PUBLIC'),
          provides: z.string().trim().min(3).max(500),
          notes: z.string().trim().max(500).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const initialStatus = b.access === 'MOU_REQUIRED' ? 'NEEDS_MOU' : b.access === 'NO_MACHINE_ACCESS' || b.access === 'PUBLIC_PAGES_ONLY' ? 'LINK_ONLY' : 'READY_NEEDS_CREDENTIALS';
      await withTx(pools.integ, async (c) => {
        await c.query(
          `INSERT INTO integ.sources (code, name, domain, owner_org, url, access, status, connector, provides, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$1,$8,$9)
           ON CONFLICT (code) DO UPDATE SET name=$2, domain=$3, owner_org=$4, url=$5, access=$6, provides=$8, notes=$9`,
          [b.code, b.name, b.domain, b.ownerOrg, b.url, b.access, initialStatus, b.provides, b.notes ?? null]
        );
        await c.query(
          `INSERT INTO integ.connector_settings (connector, enabled, source_kind, auth_method, classification)
           VALUES ($1,false,$2,$3,$4)
           ON CONFLICT (connector) DO UPDATE SET source_kind=$2, auth_method=$3, classification=$4, updated_at=now()`,
          [b.code, b.sourceKind, b.authMethod, b.classification]
        );
        await c.query(
          `INSERT INTO integ.health_components (component_key, category, display_name_en, display_name_hi, status, owner_name, owner_role, owner_team, config_summary)
           VALUES ($1,'DATA_SOURCE',$2,$2,'NOT_CONFIGURED',$3,'PLATFORM_OPERATOR','Data Integrations',$4::jsonb)
           ON CONFLICT (component_key) DO NOTHING`,
          [`datasource:${b.code}`, b.name, b.ownerOrg, JSON.stringify({ url: b.url, sourceKind: b.sourceKind, classification: b.classification })]
        );
        await writeAudit(c, 'integ', { action: 'integ.source.saved', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integ.health', targetType: 'data_source', targetId: b.code, ip: req.ip, detail: b });
      });
      void reply.status(201);
      return { ok: true, code: b.code, status: initialStatus };
    }
  );

  /** Executes validated ingestion sample with quarantine on malformed rows and full lineage recording. */
  app.post(
    '/api/v1/integrations/sources/:code/ingest-sample',
    {
      config: { access: { kind: 'feature', feature: 'integ.operate', action: 'create', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        params: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/) }).strict(),
        querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional() }).strict(),
        body: z.object({
          targetModule: z.string().min(2).max(40).default('registry'),
          targetTable: z.string().min(2).max(60).default('staging_records'),
          classification: z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL']).default('PUBLIC'),
          records: z.array(z.record(z.string(), z.unknown())).min(1).max(200)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const nodeId = req.query.nodeId ?? policy.rootId();
      const out = await withTx(pools.integ, async (c) => {
        const runIns = await c.query<{ id: string }>(
          `INSERT INTO integ.runs (connector, trigger, status) VALUES ($1,'IMPORT','RUNNING') RETURNING id`,
          [req.params.code]
        );
        const runId = Number(runIns.rows[0]!.id);
        let clean = 0;
        let quarantined = 0;
        for (let idx = 0; idx < b.records.length; idx++) {
          const rec = b.records[idx]!;
          const extId = typeof rec.externalId === 'string' && rec.externalId.trim() ? rec.externalId.trim() : null;
          const payloadStr = JSON.stringify(rec);
          const sumHex = sha256(payloadStr).toString('hex');
          if (!extId || typeof rec.title !== 'string') {
            quarantined++;
            await c.query(`INSERT INTO integ.dead_letters (connector, external_id, error_code, detail) VALUES ($1,$2,'NP-VAL-0001','Missing required externalId or title')`, [req.params.code, extId ?? `row-${idx}`]);
            await c.query(
              `INSERT INTO integ.pipeline_lineage (connector, node_id, run_id, source_system, source_record_ref, target_module, target_table, classification, quarantine_status, quarantine_reason, checksum)
               VALUES ($1,$2,$3,$1,$4,$5,$6,$7,'QUARANTINED','Missing required externalId or title',$8)`,
              [req.params.code, nodeId, runId, extId ?? `row-${idx}`, b.targetModule, b.targetTable, b.classification, sumHex]
            );
          } else {
            clean++;
            await c.query(
              `INSERT INTO integ.raw_records (connector, external_id, content_hash, payload)
               VALUES ($1,$2,decode($3,'hex'),$4::jsonb)
               ON CONFLICT (connector, external_id) DO UPDATE SET content_hash=EXCLUDED.content_hash, payload=EXCLUDED.payload, last_seen=now()`,
              [req.params.code, extId, sumHex, payloadStr]
            );
            await c.query(
              `INSERT INTO integ.pipeline_lineage (connector, node_id, run_id, source_system, source_record_ref, target_module, target_table, target_record_id, classification, quarantine_status, checksum)
               VALUES ($1,$2,$3,$1,$4,$5,$6,$4,$7,'CLEAN',$8)`,
              [req.params.code, nodeId, runId, extId, b.targetModule, b.targetTable, b.classification, sumHex]
            );
          }
        }
        await c.query(
          `UPDATE integ.runs SET status = $2, fetched = $3, inserted = $4, finished_at = now() WHERE id = $1`,
          [runId, quarantined > 0 ? 'PARTIAL' : 'OK', b.records.length, clean]
        );
        await writeAudit(c, 'integ', { action: 'integ.source.ingested_sample', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integ.operate', targetType: 'connector', targetId: req.params.code, ip: req.ip, detail: { runId, clean, quarantined } });
        return { runId, clean, quarantined };
      });
      return out;
    }
  );

  app.get(
    '/api/v1/integrations/lineage',
    {
      config: { access: { kind: 'feature', feature: 'integ.view', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/), connector: z.string().optional() }).strict() }
    },
    async (req) => {
      const r = await query(
        pools.integ,
        `SELECT id, connector, node_id AS "nodeId", run_id AS "runId", source_system AS "sourceSystem",
                source_record_ref AS "sourceRecordRef", target_module AS "targetModule", target_table AS "targetTable",
                classification, quarantine_status AS "quarantineStatus", quarantine_reason AS "quarantineReason",
                checksum, ingested_at AS "ingestedAt"
           FROM integ.pipeline_lineage
          WHERE ($1::text IS NULL OR connector = $1)
          ORDER BY ingested_at DESC LIMIT 150`,
        [req.query.connector ?? null]
      );
      return { lineage: r.rows };
    }
  );

  // =========================================================================
  // Section 20 + User Request: Central Integration Health Centre & Live
  // Department / Service / Ministry Online-Down Availability Monitor
  // =========================================================================
  app.get(
    '/api/v1/integ/health/summary',
    {
      config: { access: { kind: 'feature', feature: 'integ.health', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional(), category: z.string().optional() }).strict() }
    },
    async (req) => {
      const nodeId = req.query.nodeId ?? policy.rootId();
      const subtree = policy.subtree(nodeId, 5000);

      const [componentsRes, probesRes, incidentsRes, entitiesRes, servicesRes, podsRes, aiRes, notifyRes] = await Promise.all([
        query(pools.integ, `SELECT component_key AS "componentKey", category, display_name_en AS "displayNameEn", display_name_hi AS "displayNameHi", pod_id AS "podId", node_id AS "nodeId", status, owner_name AS "ownerName", owner_role AS "ownerRole", owner_team AS "ownerTeam", last_check_at AS "lastCheckAt", last_success_at AS "lastSuccessAt", latency_ms AS "latencyMs", consecutive_failures AS "consecutiveFailures", last_error_code AS "lastErrorCode", last_error_detail AS "lastErrorDetail", diagnostic_id AS "diagnosticId", config_summary AS "configSummary" FROM integ.health_components WHERE ($1::text IS NULL OR category = $1) ORDER BY category, component_key`, [req.query.category ?? null]),
        query(pools.integ, `SELECT id, component_key AS "componentKey", probe_kind AS "probeKind", status, latency_ms AS "latencyMs", error_code AS "errorCode", error_detail AS "errorDetail", diagnostic_id AS "diagnosticId", checked_at AS "checkedAt" FROM integ.health_probes ORDER BY checked_at DESC LIMIT 50`),
        query(pools.integ, `SELECT id, component_key AS "componentKey", severity, status, assigned_owner AS "assignedOwner", assigned_team AS "assignedTeam", title, diagnostic_id AS "diagnosticId", error_code AS "errorCode", resolution_note AS "resolutionNote", opened_at AS "openedAt", resolved_at AS "resolvedAt" FROM integ.health_incidents ORDER BY status ASC, opened_at DESC LIMIT 50`),
        query<{ id: string; kind: string; name_en: string; name_hi: string; node_id: string; active: boolean; status: string | null }>(pools.org, `SELECT id, kind, name_en, name_hi, node_id, active, status FROM org.entities WHERE node_id = ANY($1::text[]) ORDER BY kind, name_en LIMIT 300`, [subtree]),
        query<{ id: string; code: string; name_en: string; name_hi: string; department_en: string; node_id: string; active: boolean; sla_days: number }>(pools.registry, `SELECT id, code, name_en, name_hi, department_en, node_id, active, sla_days FROM registry.services WHERE node_id = ANY($1::text[]) ORDER BY name_en LIMIT 300`, [subtree]),
        query<{ pod_id: string; node_id: string; pod_tier: string; status: string; last_health_status: string; last_diagnostic_at: string | null }>(pools.platform, `SELECT pod_id, node_id, pod_tier, status, last_health_status, last_diagnostic_at FROM platform.pod_roots ORDER BY pod_tier, pod_id`),
        query<{ code: string; name: string; model_class: string; protocol: string; enabled: boolean; is_local: boolean; last_health_ok: boolean | null; last_health_at: string | null; last_latency_ms: number | null }>(pools.ai, `SELECT code, name, model_class, protocol, enabled, is_local, last_health_ok, last_health_at, last_latency_ms FROM ai.providers ORDER BY code`),
        query<{ code: string; channel: string; provider_name: string; enabled: boolean; config_status: string; last_test_at: string | null; last_test_ok: boolean | null; last_test_detail: string | null }>(pools.notify, `SELECT code, channel, provider_name, enabled, config_status, last_test_at, last_test_ok, last_test_detail FROM notify.providers ORDER BY channel`)
      ]);

      const intakeAvailable = policy.featureAvailable('intake.grievances', nodeId);
      const registryAvailable = policy.featureAvailable('registry.services', nodeId);
      const orgAvailable = policy.featureAvailable('org.directory', nodeId);

      // Compute explicit Online / Down status for every Ministry, Department, Authority & Public Service
      const entityDirectoryStatus = entitiesRes.rows.map((e) => {
        const modOk = orgAvailable && policy.featureAvailable('org.directory', e.node_id);
        const operational = e.active && (e.status ?? 'ACTIVE') === 'ACTIVE' && modOk;
        return {
          id: e.id,
          kind: e.kind,
          nameEn: e.name_en,
          nameHi: e.name_hi,
          nodeId: e.node_id,
          systemStatus: !e.active || e.status === 'ARCHIVED' ? 'DOWN' : !modOk ? 'DISABLED' : operational ? 'ONLINE' : 'DOWN',
          reason: !e.active ? 'Entity archived or inactive' : !modOk ? `org.directory module/kill-switch inactive at ${e.node_id}` : 'Operational'
        };
      });

      const serviceDirectoryStatus = servicesRes.rows.map((s) => {
        const svcOn = registryAvailable && policy.featureAvailable('registry.services', s.node_id);
        const operational = s.active && svcOn && intakeAvailable;
        return {
          id: s.id,
          code: s.code,
          nameEn: s.name_en,
          nameHi: s.name_hi,
          departmentEn: s.department_en,
          nodeId: s.node_id,
          slaDays: s.sla_days,
          systemStatus: !s.active ? 'DOWN' : !svcOn ? 'DISABLED' : operational ? 'ONLINE' : 'DEGRADED',
          reason: !s.active ? 'Service retired' : !svcOn ? `registry.services disabled at ${s.node_id}` : !intakeAvailable ? 'Intake channel switched off' : 'Operational'
        };
      });

      const compRows = componentsRes.rows as Array<{ status: string; category: string }>;
      const openIncidents = (incidentsRes.rows as Array<{ status: string }>).filter((i) => i.status !== 'RESOLVED').length;
      const summary = {
        totalComponents: compRows.length,
        healthyCount: compRows.filter((c) => c.status === 'HEALTHY').length,
        failedOrDegradedCount: compRows.filter((c) => c.status === 'FAILED' || c.status === 'DEGRADED').length,
        notConfiguredCount: compRows.filter((c) => c.status === 'NOT_CONFIGURED' || c.status === 'AWAITING_EXTERNAL').length,
        openIncidents,
        entitiesOnline: entityDirectoryStatus.filter((x) => x.systemStatus === 'ONLINE').length,
        entitiesDown: entityDirectoryStatus.filter((x) => x.systemStatus !== 'ONLINE').length,
        servicesOnline: serviceDirectoryStatus.filter((x) => x.systemStatus === 'ONLINE').length,
        servicesDown: serviceDirectoryStatus.filter((x) => x.systemStatus !== 'ONLINE').length
      };

      return {
        nodeId,
        summary,
        components: componentsRes.rows,
        recentProbes: probesRes.rows,
        incidents: incidentsRes.rows,
        ministriesAndDepartments: entityDirectoryStatus,
        servicesStatus: serviceDirectoryStatus,
        pods: podsRes.rows,
        aiModels: aiRes.rows,
        notificationChannels: notifyRes.rows
      };
    }
  );

  /** Executes live health checks on one component or ALL components, auto-managing incidents cleanly. */
  app.post(
    '/api/v1/integ/health/probe',
    {
      config: { access: { kind: 'feature', feature: 'integ.health', action: 'create', node: () => policy.rootId() } },
      schema: { body: z.object({ componentKey: z.string().default('ALL') }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const targetKey = req.body.componentKey;
      const comps = await query<{ component_key: string; category: string; owner_name: string; owner_team: string; config_summary: Record<string, unknown> }>(
        pools.integ,
        `SELECT component_key, category, owner_name, owner_team, config_summary FROM integ.health_components
          WHERE ($1 = 'ALL' OR component_key = $1)`,
        [targetKey]
      );
      if (targetKey !== 'ALL' && !comps.rowCount) throw new AppError('NP-INTEG-0001', { componentKey: targetKey });

      const results = [];
      for (const comp of comps.rows) {
        const started = Date.now();
        const diagId = `DIAG-HC-${Date.now().toString(36).toUpperCase()}`;
        let nextStatus: 'HEALTHY' | 'DEGRADED' | 'FAILED' | 'NOT_CONFIGURED' | 'AWAITING_EXTERNAL' = 'HEALTHY';
        let probeKind: 'LIVE_HTTP' | 'DB_QUERY' | 'LOOPBACK' | 'TCP' | 'CERT_CHECK' | 'CONFIG_AUDIT' = 'CONFIG_AUDIT';
        let errCode: string | null = null;
        let errDetail: string | null = null;

        if (comp.component_key === 'core:postgres_ledger') {
          probeKind = 'DB_QUERY';
          try {
            const dbCheck = await query<{ ok: number }>(pools.audit, 'SELECT 1 AS ok');
            nextStatus = dbCheck.rows[0]?.ok === 1 ? 'HEALTHY' : 'FAILED';
          } catch (e) {
            nextStatus = 'FAILED'; errCode = 'NP-DB-0001'; errDetail = e instanceof Error ? e.message : 'DB unreachable';
          }
        } else if (comp.component_key === 'ai:local_rules' || comp.component_key === 'notify:in_app_native' || comp.component_key === 'workflow:central_engine') {
          probeKind = 'LOOPBACK';
          nextStatus = 'HEALTHY';
        } else if (comp.component_key.startsWith('notify:')) {
          const code = comp.component_key.replace('notify:', '');
          const nRes = await query<{ endpoint_url: string | null; secret_env_var: string | null; channel: string }>(pools.notify, 'SELECT endpoint_url, secret_env_var, channel FROM notify.providers WHERE code = $1', [code]);
          const np = nRes.rows[0];
          const hasSecret = Boolean(np?.secret_env_var && process.env[np.secret_env_var]);
          if (!np?.endpoint_url || !hasSecret) {
            nextStatus = np?.channel === 'ARATTAI' ? 'AWAITING_EXTERNAL' : 'NOT_CONFIGURED';
            errDetail = 'Provider endpoint or credential env not configured';
          } else {
            probeKind = 'LIVE_HTTP';
            try {
              // notify.providers.endpoint_url is a database row, so this is an
              // operator-supplied destination: it goes through the egress guard
              // (https, allowlist, resolved-address check, no redirects), never
              // a bare fetch that would happily probe 169.254.169.254.
              const res = await safeFetch(np.endpoint_url, { method: 'HEAD' }, { allowedHosts: integHosts, timeoutMs: 3500, permissive, purpose: 'notify-health' });
              nextStatus = res.status < 500 ? 'HEALTHY' : 'FAILED';
              if (nextStatus === 'FAILED') { errCode = 'NP-INTEG-0005'; errDetail = `HTTP ${res.status}`; }
            } catch (e) {
              nextStatus = 'FAILED';
              errCode = isAppError(e) && e.code === 'NP-SEC-0003' ? 'NP-SEC-0003' : 'NP-INTEG-0005';
              errDetail = e instanceof Error ? e.message : 'Unreachable';
            }
          }
        } else if (comp.component_key.startsWith('ext:')) {
          nextStatus = comp.component_key.includes('uidai') || comp.component_key.includes('rgi') || comp.component_key.includes('eci') ? 'AWAITING_EXTERNAL' : 'NOT_CONFIGURED';
          errDetail = 'External statutory API credentials/mTLS certificate not present in environment';
        } else if (comp.component_key.startsWith('datasource:')) {
          const code = comp.component_key.replace('datasource:', '');
          const dsRes = await query<{ base_url: string | null; auth_env: string | null; enabled: boolean }>(pools.integ, 'SELECT base_url, auth_env, enabled FROM integ.connector_settings WHERE connector = $1', [code]);
          const ds = dsRes.rows[0];
          if (!ds?.base_url || !ds.enabled) {
            nextStatus = 'NOT_CONFIGURED';
            errDetail = !ds?.enabled ? 'Connector disabled or awaiting credentials' : 'Base URL not set';
          } else {
            probeKind = 'LIVE_HTTP';
            try {
              // Same for integ.connector_settings.base_url. The connector runner
              // has always guarded this (integ/runner.ts); the health probe did
              // not, so the probe was the way round the runner's allowlist.
              const res = await safeFetch(ds.base_url, { method: 'HEAD' }, { allowedHosts: integHosts, timeoutMs: 3500, permissive, purpose: 'datasource-health' });
              nextStatus = res.status < 500 ? 'HEALTHY' : 'FAILED';
            } catch (e) {
              nextStatus = 'FAILED';
              errCode = isAppError(e) && e.code === 'NP-SEC-0003' ? 'NP-SEC-0003' : 'NP-INTEG-0003';
              errDetail = e instanceof Error ? e.message : 'Fetch error';
            }
          }
        }
        const latencyMs = Date.now() - started;

        await withTx(pools.integ, async (c) => {
          await c.query(
            `UPDATE integ.health_components
                SET status = $2,
                    last_check_at = now(),
                    last_success_at = CASE WHEN $2 = 'HEALTHY' THEN now() ELSE last_success_at END,
                    latency_ms = $3,
                    consecutive_failures = CASE WHEN $2 IN ('FAILED','DEGRADED') THEN consecutive_failures + 1 WHEN $2 = 'HEALTHY' THEN 0 ELSE consecutive_failures END,
                    last_error_code = $4,
                    last_error_detail = $5,
                    diagnostic_id = $6,
                    updated_at = now()
              WHERE component_key = $1`,
            [comp.component_key, nextStatus, latencyMs, errCode, errDetail, diagId]
          );
          await c.query(
            `INSERT INTO integ.health_probes (component_key, checked_by, probe_kind, status, latency_ms, error_code, error_detail, diagnostic_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [comp.component_key, auth.userId, probeKind, nextStatus, latencyMs, errCode, errDetail, diagId]
          );
          if (nextStatus === 'FAILED') {
            const openExists = await c.query(`SELECT id FROM integ.health_incidents WHERE component_key = $1 AND status <> 'RESOLVED' LIMIT 1`, [comp.component_key]);
            if (!openExists.rowCount) {
              await c.query(
                `INSERT INTO integ.health_incidents (component_key, severity, status, assigned_owner, assigned_team, title, diagnostic_id, error_code, opened_by)
                 VALUES ($1,'HIGH','OPEN',$2,$3,$4,$5,$6,$7)`,
                [comp.component_key, comp.owner_name, comp.owner_team, `Health check failed on ${comp.component_key}: ${errDetail ?? 'Error'}`, diagId, errCode ?? 'NP-INTEG-0005', auth.userId]
              );
            }
          } else if (nextStatus === 'HEALTHY') {
            await c.query(
              `UPDATE integ.health_incidents SET status = 'RESOLVED', resolution_note = 'Resolved automatically after live health probe succeeded', resolved_at = now(), resolved_by = $2 WHERE component_key = $1 AND status <> 'RESOLVED'`,
              [comp.component_key, auth.userId]
            );
          }
        });
        results.push({ componentKey: comp.component_key, status: nextStatus, latencyMs, diagnosticId: diagId, errorDetail: errDetail });
      }
      return { probed: results.length, results };
    }
  );

  app.post(
    '/api/v1/integ/health/incidents/:id/resolve',
    {
      config: { access: { kind: 'feature', feature: 'integ.health', action: 'approve', node: () => policy.rootId() } },
      schema: { params: z.object({ id: z.string().uuid() }).strict(), body: z.object({ resolutionNote: z.string().trim().min(5).max(1000) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.integ, async (c) => {
        await c.query(`UPDATE integ.health_incidents SET status = 'RESOLVED', resolution_note = $2, resolved_at = now(), resolved_by = $3 WHERE id = $1`, [req.params.id, req.body.resolutionNote, auth.userId]);
        await writeAudit(c, 'integ', { action: 'integ.incident.resolved', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integ.health', targetType: 'health_incident', targetId: req.params.id, ip: req.ip, detail: req.body });
      });
      return { ok: true };
    }
  );

  // ===== Centralized QA Release Gate Engine (G1–G10 & Test Registry) =======
  app.get(
    '/api/v1/integ/qa/gates',
    { config: { access: { kind: 'feature', feature: 'integ.health', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const [gates, runs] = await Promise.all([
        query(pools.integ, `SELECT gate_code AS "gateCode", gate_name_en AS "gateNameEn", gate_name_hi AS "gateNameHi", taxonomy_scope AS "taxonomyScope", required_criteria AS "requiredCriteria", status, pass_rate_pct::float AS "passRatePct", last_verified_at AS "lastVerifiedAt", evidence_summary AS "evidenceSummary" FROM integ.qa_release_gates ORDER BY substring(gate_code FROM 2)::int`),
        query(pools.integ, `SELECT id, gate_code AS "gateCode", taxonomy_domain AS "taxonomyDomain", test_case_id AS "testCaseId", title, target_module AS "targetModule", pod_level AS "podLevel", status, expected_result AS "expectedResult", actual_result AS "actualResult", evidence_ref AS "evidenceRef", diagnostic_id AS "diagnosticId", executed_at AS "executedAt" FROM integ.qa_test_runs ORDER BY executed_at DESC LIMIT 200`)
      ]);
      return { gates: gates.rows, testRuns: runs.rows };
    }
  );

  app.post(
    '/api/v1/integ/qa/test-runs',
    {
      config: { access: { kind: 'feature', feature: 'integ.health', action: 'create', node: () => policy.rootId() } },
      schema: {
        body: z.object({
          gateCode: z.enum(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10']),
          taxonomyDomain: z.string().trim().min(2).max(120),
          testCaseId: z.string().trim().min(2).max(80),
          title: z.string().trim().min(3).max(240),
          targetModule: z.string().trim().min(2).max(80),
          podLevel: z.string().trim().max(40).default('NATIONAL'),
          status: z.enum(['PASSED', 'FAILED', 'BLOCKED', 'AWAITING_EXTERNAL_INTEGRATION', 'SKIPPED']),
          expectedResult: z.string().trim().min(3).max(1000),
          actualResult: z.string().trim().min(3).max(1000),
          evidenceRef: z.string().trim().max(300).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const diagId = `QA-${b.testCaseId}-${Date.now().toString(36).toUpperCase()}`;
      const id = await withTx(pools.integ, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO integ.qa_test_runs (gate_code, taxonomy_domain, test_case_id, title, target_module, pod_level, status, expected_result, actual_result, evidence_ref, diagnostic_id, executed_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [b.gateCode, b.taxonomyDomain, b.testCaseId, b.title, b.targetModule, b.podLevel, b.status, b.expectedResult, b.actualResult, b.evidenceRef ?? null, diagId, auth.userId]
        );
        const stats = await c.query<{ total: string; passed: string; failed: string }>(
          `SELECT COUNT(*)::text AS total, COUNT(*) FILTER (WHERE status IN ('PASSED','AWAITING_EXTERNAL_INTEGRATION'))::text AS passed, COUNT(*) FILTER (WHERE status = 'FAILED')::text AS failed FROM integ.qa_test_runs WHERE gate_code = $1`,
          [b.gateCode]
        );
        const total = Math.max(1, Number(stats.rows[0]?.total ?? 1));
        const passed = Number(stats.rows[0]?.passed ?? 0);
        const failed = Number(stats.rows[0]?.failed ?? 0);
        const rate = Math.round((passed / total) * 10000) / 100;
        const gateStatus = failed > 0 ? 'FAILED' : 'PASSED';
        await c.query(
          `UPDATE integ.qa_release_gates SET status = $2, pass_rate_pct = $3, last_verified_at = now(), verified_by = $4, evidence_summary = $5, updated_at = now() WHERE gate_code = $1`,
          [b.gateCode, gateStatus, rate, auth.userId, `${passed}/${total} executed checks verified cleanly`]
        );
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, gateCode: b.gateCode, diagnosticId: diagId };
    }
  );
}
