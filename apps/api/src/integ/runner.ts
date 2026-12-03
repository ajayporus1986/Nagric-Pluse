/**
 * Runs connectors: on schedule from the worker, or on demand from the console.
 * Stores fetched records only when their content changed, keeps a cursor per
 * connector, and logs every run with counts and any error. Never throws: a
 * failing source is recorded and the next one runs.
 */
import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { Connector, ConnectorContext, ConnectorSettings } from './connector.js';

export interface RunEnv { allowedHosts: string[]; env: NodeJS.ProcessEnv; timeoutMs?: number; log: Pick<Logger, 'info' | 'warn' | 'error'> }

function restrictedFetch(allowedHosts: string[], timeoutMs: number) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !allowedHosts.includes(u.host)) throw Object.assign(new Error(`host not allowed: ${u.host}`), { code: 'NP-INTEG-0002' });
    return fetch(u, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'NagrikPulse-connector/1 (+civic grievance platform)', ...(init?.headers ?? {}) } });
  };
}

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest();

export async function loadSettings(pool: pg.Pool, code: string, def: Connector): Promise<ConnectorSettings> {
  const r = await pool.query<{ enabled: boolean; interval_minutes: number; base_url: string | null; auth_env: string | null }>(
    'SELECT enabled, interval_minutes, base_url, auth_env FROM integ.connector_settings WHERE connector = $1', [code]);
  const s = r.rows[0];
  return s ? { enabled: s.enabled, intervalMinutes: s.interval_minutes, baseUrl: s.base_url, authEnv: s.auth_env }
           : { enabled: false, intervalMinutes: def.defaultIntervalMinutes, baseUrl: null, authEnv: null };
}

/** Runs one connector now. Returns the run id. */
export async function runConnector(pool: pg.Pool, c: Connector, trigger: 'SCHEDULE' | 'MANUAL', renv: RunEnv): Promise<number> {
  const settings = await loadSettings(pool, c.code, c);
  const run = await pool.query<{ id: string }>('INSERT INTO integ.runs (connector, trigger) VALUES ($1, $2) RETURNING id', [c.code, trigger]);
  const runId = Number(run.rows[0]!.id);
  const cur = await pool.query<{ cursor: string | null }>('SELECT cursor FROM integ.cursors WHERE connector = $1', [c.code]);
  let cursor = cur.rows[0]?.cursor ?? null;
  let fetched = 0, inserted = 0, changed = 0, partial = false;
  const ctx: ConnectorContext = {
    settings, cursor,
    fetch: restrictedFetch(renv.allowedHosts, renv.timeoutMs ?? 30_000),
    key: () => (settings.authEnv ? renv.env[settings.authEnv] ?? null : null),
    log: renv.log
  };
  try {
    for (let i = 0; i < (c.maxBatches ?? 50); i++) {
      ctx.cursor = cursor;
      const b = await c.fetchBatch(ctx);
      fetched += b.records.length;
      for (const r of b.records) {
        const h = hash(r.payload);
        const x = await pool.query<{ ins: boolean; chg: boolean }>(
          `INSERT INTO integ.raw_records (connector, external_id, content_hash, payload) VALUES ($1, $2, $3, $4)
           ON CONFLICT (connector, external_id) DO UPDATE
             SET last_seen = now(),
                 changed_at = CASE WHEN integ.raw_records.content_hash = EXCLUDED.content_hash THEN integ.raw_records.changed_at ELSE now() END,
                 payload = CASE WHEN integ.raw_records.content_hash = EXCLUDED.content_hash THEN integ.raw_records.payload ELSE EXCLUDED.payload END,
                 content_hash = EXCLUDED.content_hash
           RETURNING (xmax = 0) AS ins, (changed_at = now()) AS chg`,
          [c.code, r.externalId.slice(0, 300), h, r.payload]
        );
        if (x.rows[0]?.ins) inserted++; else if (x.rows[0]?.chg) changed++;
      }
      partial ||= Boolean(b.partial);
      const done = !b.cursorAfter || b.cursorAfter === cursor;
      if (b.cursorAfter) {
        cursor = b.cursorAfter;
        await pool.query(`INSERT INTO integ.cursors (connector, cursor) VALUES ($1, $2) ON CONFLICT (connector) DO UPDATE SET cursor = $2, updated_at = now()`, [c.code, cursor]);
      }
      if (done) break;
    }
    await pool.query(`UPDATE integ.runs SET finished_at = now(), status = $2, fetched = $3, inserted = $4, changed = $5, cursor_after = $6 WHERE id = $1`,
      [runId, partial ? 'PARTIAL' : 'OK', fetched, inserted, changed, cursor]);
  } catch (e) {
    const err = e as Error & { code?: string };
    renv.log.warn({ connector: c.code, err: err.message }, 'connector run failed');
    await pool.query(`UPDATE integ.runs SET finished_at = now(), status = 'FAILED', fetched = $2, inserted = $3, changed = $4, error_code = $5, error_detail = $6 WHERE id = $1`,
      [runId, fetched, inserted, changed, err.code?.startsWith('NP-') ? err.code : 'NP-INTEG-0003', err.message.slice(0, 2000)]);
  }
  return runId;
}

/** Worker tick: runs every enabled connector whose interval has passed. */
export async function runDueConnectors(pool: pg.Pool, all: Connector[], renv: RunEnv): Promise<number> {
  let n = 0;
  for (const c of all) {
    const s = await loadSettings(pool, c.code, c);
    if (!s.enabled) continue;
    const last = await pool.query<{ due: boolean }>(
      `SELECT coalesce(max(started_at) < now() - make_interval(mins => $2), true) AS due FROM integ.runs WHERE connector = $1`, [c.code, s.intervalMinutes]);
    if (!last.rows[0]?.due) continue;
    await runConnector(pool, c, 'SCHEDULE', renv);
    n++;
  }
  return n;
}
