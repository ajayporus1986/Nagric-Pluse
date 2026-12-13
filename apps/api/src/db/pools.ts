/**
 * Database connection pools, one per module.
 *
 * Each module connects with its own Postgres login role, so a bug or injection
 * in one module cannot read or write another module's schema. Every
 * connection gets a statement timeout and an application_name that shows up
 * in pg_stat_activity for debugging.
 */
import pg from 'pg';
import type { Logger } from 'pino';
import type { Config } from '../core/config.js';
import { AppError, fromPgError } from '../core/errors.js';

/** Module pools available to the API. */
export interface Pools {
  platform: pg.Pool;
  iam: pg.Pool;
  audit: pg.Pool;
  registry: pg.Pool;
  citizen: pg.Pool;
  org: pg.Pool;
  intake: pg.Pool;
  case: pg.Pool;
  accountability: pg.Pool;
  media: pg.Pool;
  notify: pg.Pool;
  consent: pg.Pool;
  appeal: pg.Pool;
  ai: pg.Pool;
  integ: pg.Pool;
  agg: pg.Pool;
  mover: pg.Pool;
  hub: pg.Pool;
  bridge: pg.Pool;
  geo: pg.Pool;
  party: pg.Pool;
  mcc: pg.Pool;
  gov: pg.Pool;
  forum: pg.Pool;
  learn: pg.Pool;
  works: pg.Pool;
  audit_ground: pg.Pool;
  integrity: pg.Pool;
  emergency: pg.Pool;
  dropbox: pg.Pool;
  files: pg.Pool;
  vault: pg.Pool;
  poll: pg.Pool;
  pub: pg.Pool;
  channel: pg.Pool;
  intel: pg.Pool;
  crisis: pg.Pool;
  business: pg.Pool;
  crime: pg.Pool;
  judiciary: pg.Pool;
}

/** Creates one pool with safe defaults and error logging. */
function makePool(name: keyof Pools, url: string, cfg: Config, log: Logger): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max: cfg.DB_POOL_MAX,
    application_name: `np-api-${name}`,
    // Fail fast instead of queueing forever when the database is unreachable.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Server-side guard against runaway queries.
    statement_timeout: cfg.DB_STATEMENT_TIMEOUT_MS,
    // Never hold a transaction open while idle (e.g. after an unhandled await).
    idle_in_transaction_session_timeout: 30_000
  });
  // Errors on idle clients (e.g. server restart) would otherwise crash the process.
  pool.on('error', (err) => log.error({ err, pool: name, errCode: 'NP-DB-0001' }, 'idle database client error'));
  return pool;
}

/** Creates all module pools from config. */
export function createPools(cfg: Config, log: Logger): Pools {
  return {
    platform: makePool('platform', cfg.db.platform, cfg, log),
    iam: makePool('iam', cfg.db.iam, cfg, log),
    audit: makePool('audit', cfg.db.audit, cfg, log),
    registry: makePool('registry', cfg.db.registry, cfg, log),
    citizen: makePool('citizen', cfg.db.citizen, cfg, log),
    org: makePool('org', cfg.db.org, cfg, log),
    intake: makePool('intake', cfg.db.intake, cfg, log),
    case: makePool('case', cfg.db.case, cfg, log),
    accountability: makePool('accountability', cfg.db.accountability, cfg, log),
    media: makePool('media', cfg.db.media, cfg, log),
    notify: makePool('notify', cfg.db.notify, cfg, log),
    consent: makePool('consent', cfg.db.consent, cfg, log),
    appeal: makePool('appeal', cfg.db.appeal, cfg, log),
    ai: makePool('ai', cfg.db.ai, cfg, log),
    integ: makePool('integ', cfg.db.integ, cfg, log),
    agg: makePool('agg', cfg.db.agg, cfg, log),
    mover: makePool('mover', cfg.db.mover, cfg, log),
    hub: makePool('hub', cfg.db.hub, cfg, log),
    bridge: makePool('bridge', cfg.db.bridge, cfg, log),
    geo: makePool('geo', cfg.db.geo, cfg, log),
    party: makePool('party', cfg.db.party, cfg, log),
    mcc: makePool('mcc', cfg.db.mcc, cfg, log),
    gov: makePool('gov', cfg.db.gov, cfg, log),
    forum: makePool('forum', cfg.db.forum, cfg, log),
    learn: makePool('learn', cfg.db.learn, cfg, log),
    works: makePool('works', cfg.db.works, cfg, log),
    audit_ground: makePool('audit_ground', cfg.db.audit_ground, cfg, log),
    integrity: makePool('integrity', cfg.db.integrity, cfg, log),
    emergency: makePool('emergency', cfg.db.emergency, cfg, log),
    dropbox: makePool('dropbox', cfg.db.dropbox, cfg, log),
    files: makePool('files', cfg.db.files, cfg, log),
    vault: makePool('vault', cfg.db.vault, cfg, log),
    poll: makePool('poll', cfg.db.poll, cfg, log),
    pub: makePool('pub', cfg.db.pub, cfg, log),
    channel: makePool('channel', cfg.db.channel, cfg, log),
    intel: makePool('intel', cfg.db.intel, cfg, log),
    crisis: makePool('crisis', cfg.db.crisis, cfg, log),
    business: makePool('business', cfg.db.business, cfg, log),
    crime: makePool('crime', cfg.db.crime, cfg, log),
    judiciary: makePool('judiciary', cfg.db.judiciary, cfg, log)
  };
}

/** Closes all pools; used on graceful shutdown. */
export async function closePools(p: Pools): Promise<void> {
  await Promise.allSettled([p.platform.end(), p.iam.end(), p.audit.end(), p.registry.end(), p.citizen.end(), p.org.end(), p.intake.end(), p.case.end(), p.accountability.end(), p.media.end(), p.notify.end(), p.consent.end(), p.appeal.end(), p.ai.end(), p.integ.end(), p.agg.end(), p.mover.end(), p.hub.end(), p.bridge.end(), p.geo.end(), p.party.end(), p.mcc.end(), p.gov.end(), p.forum.end(), p.learn.end(), p.works.end(), p.audit_ground.end(), p.integrity.end(), p.emergency.end(), p.dropbox.end(), p.files.end(), p.vault.end(), p.poll.end(), p.pub.end(), p.channel.end(), p.intel.end(), p.crisis.end(), p.business.end(), p.crime.end(), p.judiciary.end()]);
}

/**
 * Runs `fn` inside a READ COMMITTED transaction on a client from `pool`.
 * Commits on success, rolls back on any error, always releases the client.
 * Postgres errors are translated to catalogue codes.
 */
export async function withTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  let client: pg.PoolClient;
  try {
    client = await pool.connect();
  } catch (e) {
    // Could not even get a connection: report as database unavailable.
    throw fromPgError(e) ?? new AppError('NP-DB-0001', { reason: (e as Error).message }, { cause: e });
  }
  let rollbackFailed = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    // Rollback failure is ignored: the original error is the one that matters,
    // and a broken connection is discarded by release(true) below.
    await client.query('ROLLBACK').catch(() => {
      rollbackFailed = true;
    });
    throw fromPgError(e) ?? e;
  } finally {
    client.release(rollbackFailed);
  }
}

/** Single query outside a transaction, with error translation. */
export async function query<R extends pg.QueryResultRow>(pool: pg.Pool | pg.PoolClient, text: string, params: unknown[] = []): Promise<pg.QueryResult<R>> {
  try {
    return await pool.query<R>(text, params);
  } catch (e) {
    throw fromPgError(e) ?? e;
  }
}
