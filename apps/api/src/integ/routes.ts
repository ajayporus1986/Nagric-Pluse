/**
 * Integrations.
 *   GET  /integrations/sources                 public catalogue of every outside source and how it can be reached
 *   GET  /integrations/connectors?nodeId=      connectors, their settings and last run (integ.view)
 *   GET  /integrations/runs?nodeId=&connector= recent runs (integ.view)
 *   POST /integrations/connectors/:code/run    run one now (integ.operate); it must be enabled by CONNECTOR_SET first
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { connector, connectors } from './connectors/index.js';
import { loadSettings, runConnector } from './runner.js';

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
        const host = s.baseUrl ? new URL(s.baseUrl).host : null;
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
        action: 'integ.connector_run', actorId: auth.userId, actorRoles: auth.assignments.map((a) => a.role), featureCode: 'integ.operate',
        scopePath: policy.pathOf(req.query.nodeId).join('.'), targetType: 'connector', targetId: c.code, ip: req.ip, detail: { runId }
      }));
      const r = await query(pools.integ, 'SELECT id, status, fetched, inserted, changed, error_code, error_detail FROM integ.runs WHERE id = $1', [runId]);
      return { run: r.rows[0] };
    });
}
