/**
 * Integrations.
 *   GET  /integrations/sources                 public catalogue of every outside source and how it can be reached
 *   GET  /integrations/connectors?nodeId=      connectors, their settings and last run (integ.view)
 *   GET  /integrations/runs?nodeId=&connector= recent runs (integ.view)
 *   POST /integrations/connectors/:code/run    run one now (integ.operate); it must be enabled by CONNECTOR_SET first
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { sha256 } from '../security/crypto.js';
import { rolesOf, type App, type AppDeps } from '../http/app.js';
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
  const allowedHosts = cfg.INTEG_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean);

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
      await moduleRateLimit(pools.integ, 'integ', `integ-wh:${sys}:${req.ip}`, 300, 60);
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
}
