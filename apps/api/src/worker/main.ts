/**
 * Worker process entry point (same image as the API, different command).
 *
 * Runs the background jobs on fixed intervals. A failing job logs its error
 * code and is retried on the next tick; it never stops other jobs.
 */
import { connectors } from '../integ/connectors/index.js';
import { runDueConnectors } from '../integ/runner.js';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { z } from 'zod';
import { createLogger } from '../core/logger.js';
import { keyIdOf } from '../audit/checkpoint.js';
import {
  checkCaseloadAlerts, cleanupCitizen, cleanupIam, cleanupModuleRateLimits, deliverOutboundMovements,
  escalateOverdueCases, expireInterimCouncils, expireJitAccess, expireRecords, fireSlaAlerts, pushMonthlyRollup, relayAudit,
  rollupAggregates, rollupPersonMetrics, rollupProcessMetrics, signCheckpointIfDue, sweepBridgeUnanswered,
  sweepCaseTransfers, sweepClosureConfirmations, sweepDueRetentionItems, sweepExpiredCrises, sweepExpiredDebarments,
  sweepExpiredPolls, sweepOverduePromises, sweepQuestionDeadlines, sweepStaleConnectorRuns, sweepStaleMediaUploads,
  sweepUndeliverableNotifications, type SigningKey
} from './jobs.js';
import { buildKeyRing, type KeyRing } from '../security/crypto.js';
import { dispatchNotifications, enqueueNotifications } from '../notify/jobs.js';
import { ConsoleSms, WebhookSms, type SmsSender } from '../notify/sms.js';

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    DATABASE_URL: z.string().url().optional(),
    DATABASE_URL_AUDIT_RELAY: z.string().url().optional(),
    DATABASE_URL_PLATFORM: z.string().url().optional(),
    DATABASE_URL_IAM: z.string().url().optional(),
    DATABASE_URL_CITIZEN: z.string().url().optional(),
    DATABASE_URL_CASE: z.string().url().optional(),
    DATABASE_URL_ACCOUNTABILITY: z.string().url().optional(),
    DATABASE_URL_NOTIFY: z.string().url().optional(),
    DATABASE_URL_INTEG: z.string().url().optional(),
    DATABASE_URL_AGG: z.string().url().optional(),
    DATABASE_URL_MOVER: z.string().url().optional(),
    DATABASE_URL_BRIDGE: z.string().url().optional(),
    DATABASE_URL_GOV: z.string().url().optional(),
    DATABASE_URL_FORUM: z.string().url().optional(),
    DATABASE_URL_INTAKE: z.string().url().optional(),
    DATABASE_URL_MEDIA: z.string().url().optional(),
    DATABASE_URL_CONSENT: z.string().url().optional(),
    DATABASE_URL_APPEAL: z.string().url().optional(),
    DATABASE_URL_AI: z.string().url().optional(),
    DATABASE_URL_HUB: z.string().url().optional(),
    DATABASE_URL_GEO: z.string().url().optional(),
    DATABASE_URL_PARTY: z.string().url().optional(),
    DATABASE_URL_MCC: z.string().url().optional(),
    DATABASE_URL_LEARN: z.string().url().optional(),
    DATABASE_URL_WORKS: z.string().url().optional(),
    DATABASE_URL_AUDIT_GROUND: z.string().url().optional(),
    DATABASE_URL_INTEGRITY: z.string().url().optional(),
    DATABASE_URL_EMERGENCY: z.string().url().optional(),
    DATABASE_URL_DROPBOX: z.string().url().optional(),
    DATABASE_URL_FILES: z.string().url().optional(),
    DATABASE_URL_VAULT: z.string().url().optional(),
    DATABASE_URL_POLL: z.string().url().optional(),
    DATABASE_URL_PUB: z.string().url().optional(),
    DATABASE_URL_CHANNEL: z.string().url().optional(),
    DATABASE_URL_INTEL: z.string().url().optional(),
    DATABASE_URL_CRISIS: z.string().url().optional(),
    DATABASE_URL_BUSINESS: z.string().url().optional(),
    DATABASE_URL_CRIME: z.string().url().optional(),
    DATABASE_URL_JUDICIARY: z.string().url().optional(),
    INTEG_ALLOWED_HOSTS: z.string().default(''),
    FEDERATION_POD_ID: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).default('local-pod'),
    FEDERATION_ALLOWED_HOSTS: z.string().default(''),
    FEDERATION_SIGNING_KEY_FILE: z.string().optional(),
    FEDERATION_PQC_KEY_FILE: z.string().optional(),
    FEDERATION_HUB_POD_ID: z.string().optional(),
    FEDERATION_HUB_URL: z.string().url().optional(),
    AGG_ROLLUP_INTERVAL_MS: z.coerce.number().int().min(60_000).max(3_600_000).default(900_000),
    MOVER_DELIVER_INTERVAL_MS: z.coerce.number().int().min(5_000).max(300_000).default(15_000),
    CASELOAD_ALERT_THRESHOLD: z.coerce.number().int().min(1).max(1000).default(25),
    // Notifications (F09): the worker decrypts the citizen's mobile number to send template SMS.
    FIELD_ENCRYPTION_KEYS: z.string().optional(),
    FIELD_ENCRYPTION_ACTIVE_KEY: z.string().optional(),
    SMS_PROVIDER: z.enum(['console', 'webhook']).default('console'),
    SMS_WEBHOOK_URL: z.string().url().optional(),
    SMS_WEBHOOK_SECRET: z.string().min(16).optional(),
    NOTIFY_INTERVAL_MS: z.coerce.number().int().min(5_000).max(3_600_000).default(30_000),
    NOTIFY_QUIET_START_HOUR: z.coerce.number().int().min(0).max(23).default(21),
    NOTIFY_QUIET_END_HOUR: z.coerce.number().int().min(0).max(23).default(8),
    NOTIFY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
    AUDIT_SIGNING_KEY_FILE: z.string().optional(),
    RELAY_INTERVAL_MS: z.coerce.number().int().min(100).default(1000),
    CHECKPOINT_TICK_MS: z.coerce.number().int().min(1000).default(30_000),
    CHECKPOINT_MIN_ROWS: z.coerce.number().int().min(1).default(1000),
    CHECKPOINT_MAX_AGE_MS: z.coerce.number().int().min(10_000).default(300_000),
    CASE_SWEEP_INTERVAL_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
    CASE_CLOSURE_CONFIRMATION_WINDOW_DAYS: z.coerce.number().int().min(1).max(60).default(7),
    // Minimum gap between two escalation steps on the same case. This, and not
    // the sweep interval, is what paces escalation; sla_due_at is left alone
    // because it is the statutory deadline (see escalateOverdueCases).
    CASE_ESCALATION_STEP_HOURS: z.coerce.number().int().min(1).max(8760).default(48),
    // Workflow end-state sweeps (docs/workflow-state-machines.md).
    INTEG_RUN_STALE_MINUTES: z.coerce.number().int().min(5).max(10_080).default(120),
    NOTIFY_STUCK_MAX_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    LIFECYCLE_SWEEP_INTERVAL_MS: z.coerce.number().int().min(10_000).max(21_600_000).default(900_000),
    ACCOUNTABILITY_ROLLUP_WINDOW_DAYS: z.coerce.number().int().min(1).max(30).default(3),
    ACCOUNTABILITY_PERSON_WINDOW_DAYS: z.coerce.number().int().min(7).max(180).default(30),
    ACCOUNTABILITY_MIN_RESOLVED_CASES: z.coerce.number().int().min(1).max(1000).default(10),
    ACCOUNTABILITY_MIN_DISTINCT_CITIZENS: z.coerce.number().int().min(1).max(1000).default(5),
    ACCOUNTABILITY_ROLLUP_INTERVAL_MS: z.coerce.number().int().min(60_000).max(21_600_000).default(3_600_000),
    ACCOUNTABILITY_ALERT_INTERVAL_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
    ACCOUNTABILITY_PUSH_INTERVAL_MS: z.coerce.number().int().min(60_000).max(21_600_000).default(3_600_000)
  })
  .parse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ''))); // empty = not set

const log = createLogger('worker', env.LOG_LEVEL);

// Last-resort handlers, the same pair the API process installs. `every()`
// catches anything a scheduled job throws, but a rejection raised outside it
// (a pool's own callback, an await in this module's start-up, a listener added
// by a library) otherwise killed the process silently and took all 25+
// background jobs with it -- every lifecycle sweep in this file included.
process.on('unhandledRejection', (err) => {
  log.fatal({ err, errCode: 'NP-INT-0001' }, 'unhandled promise rejection');
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  log.fatal({ err, errCode: 'NP-INT-0001' }, 'uncaught exception');
  process.exit(1);
});

/** Resolves a module URL, falling back to DATABASE_URL outside production. */
function url(specific: string | undefined, name: string): string {
  if (specific) return specific;
  if (env.NODE_ENV !== 'production' && env.DATABASE_URL) return env.DATABASE_URL;
  log.fatal({ errCode: 'NP-CFG-0001', missing: name }, 'database URL missing');
  process.exit(1);
}

/** Creates a worker pool only when a dedicated URL (or non-production fallback) is available. */
function optionalPool(specific: string | undefined, name: string): pg.Pool | undefined {
  const conn = specific ?? (env.NODE_ENV !== 'production' ? env.DATABASE_URL : undefined);
  if (!conn) return undefined;
  return new pg.Pool({ connectionString: conn, max: 1, application_name: `np-worker-${name}` });
}

const pools = {
  relay: new pg.Pool({ connectionString: url(env.DATABASE_URL_AUDIT_RELAY, 'DATABASE_URL_AUDIT_RELAY'), max: 2, application_name: 'np-worker-relay' }),
  platform: new pg.Pool({ connectionString: url(env.DATABASE_URL_PLATFORM, 'DATABASE_URL_PLATFORM'), max: 2, application_name: 'np-worker-platform' }),
  iam: new pg.Pool({ connectionString: url(env.DATABASE_URL_IAM, 'DATABASE_URL_IAM'), max: 2, application_name: 'np-worker-iam' }),
  citizen: new pg.Pool({ connectionString: url(env.DATABASE_URL_CITIZEN, 'DATABASE_URL_CITIZEN'), max: 2, application_name: 'np-worker-citizen' }),
  case: new pg.Pool({ connectionString: url(env.DATABASE_URL_CASE, 'DATABASE_URL_CASE'), max: 2, application_name: 'np-worker-case' }),
  accountability: new pg.Pool({ connectionString: url(env.DATABASE_URL_ACCOUNTABILITY, 'DATABASE_URL_ACCOUNTABILITY'), max: 2, application_name: 'np-worker-accountability' }),
  notify: new pg.Pool({ connectionString: url(env.DATABASE_URL_NOTIFY, 'DATABASE_URL_NOTIFY'), max: 2, application_name: 'np-worker-notify' }),
  integ: new pg.Pool({ connectionString: url(env.DATABASE_URL_INTEG, 'DATABASE_URL_INTEG'), max: 2, application_name: 'np-worker-integ' }),
  agg: new pg.Pool({ connectionString: url(env.DATABASE_URL_AGG, 'DATABASE_URL_AGG'), max: 3, application_name: 'np-worker-agg' }),
  mover: new pg.Pool({ connectionString: url(env.DATABASE_URL_MOVER, 'DATABASE_URL_MOVER'), max: 2, application_name: 'np-worker-mover' }),
  bridge: new pg.Pool({ connectionString: url(env.DATABASE_URL_BRIDGE, 'DATABASE_URL_BRIDGE'), max: 2, application_name: 'np-worker-bridge' }),
  gov: new pg.Pool({ connectionString: url(env.DATABASE_URL_GOV, 'DATABASE_URL_GOV'), max: 2, application_name: 'np-worker-gov' }),
  forum: new pg.Pool({ connectionString: url(env.DATABASE_URL_FORUM, 'DATABASE_URL_FORUM'), max: 2, application_name: 'np_worker_forum' })
};
const optPools = {
  intake: optionalPool(env.DATABASE_URL_INTAKE, 'intake'),
  media: optionalPool(env.DATABASE_URL_MEDIA, 'media'),
  consent: optionalPool(env.DATABASE_URL_CONSENT, 'consent'),
  appeal: optionalPool(env.DATABASE_URL_APPEAL, 'appeal'),
  ai: optionalPool(env.DATABASE_URL_AI, 'ai'),
  hub: optionalPool(env.DATABASE_URL_HUB, 'hub'),
  geo: optionalPool(env.DATABASE_URL_GEO, 'geo'),
  party: optionalPool(env.DATABASE_URL_PARTY, 'party'),
  mcc: optionalPool(env.DATABASE_URL_MCC, 'mcc'),
  learn: optionalPool(env.DATABASE_URL_LEARN, 'learn'),
  works: optionalPool(env.DATABASE_URL_WORKS, 'works'),
  audit_ground: optionalPool(env.DATABASE_URL_AUDIT_GROUND, 'audit-ground'),
  integrity: optionalPool(env.DATABASE_URL_INTEGRITY, 'integrity'),
  emergency: optionalPool(env.DATABASE_URL_EMERGENCY, 'emergency'),
  dropbox: optionalPool(env.DATABASE_URL_DROPBOX, 'dropbox'),
  files: optionalPool(env.DATABASE_URL_FILES, 'files'),
  vault: optionalPool(env.DATABASE_URL_VAULT, 'vault'),
  poll: optionalPool(env.DATABASE_URL_POLL, 'poll'),
  pub: optionalPool(env.DATABASE_URL_PUB, 'pub'),
  channel: optionalPool(env.DATABASE_URL_CHANNEL, 'channel'),
  intel: optionalPool(env.DATABASE_URL_INTEL, 'intel'),
  crisis: optionalPool(env.DATABASE_URL_CRISIS, 'crisis'),
  business: optionalPool(env.DATABASE_URL_BUSINESS, 'business'),
  crime: optionalPool(env.DATABASE_URL_CRIME, 'crime'),
  judiciary: optionalPool(env.DATABASE_URL_JUDICIARY, 'judiciary')
};
const allPools: Record<string, pg.Pool | undefined> = { ...pools, ...optPools };
for (const [name, p] of Object.entries(allPools)) {
  p?.on('error', (err) => log.error({ err, pool: name, errCode: 'NP-DB-0001' }, 'idle client error'));
}

/** Loads the Ed25519 signing key, if configured. Without it checkpoints are disabled (warned every start). */
async function loadKey(): Promise<SigningKey | null> {
  if (!env.AUDIT_SIGNING_KEY_FILE) {
    log.warn({ errCode: 'NP-WORK-0003' }, 'AUDIT_SIGNING_KEY_FILE not set: audit checkpoints will NOT be signed');
    return null;
  }
  const privateKey = createPrivateKey(await readFile(env.AUDIT_SIGNING_KEY_FILE, 'utf8'));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('audit signing key must be Ed25519');
  return { privateKey, keyId: keyIdOf(createPublicKey(privateKey)) };
}

/** Tracks currently running job ticks so shutdown waits for them before closing DB pools. */
const inFlight = new Set<Promise<unknown>>();

/** Schedules a job; overlapping ticks are skipped, errors are logged with the job's code. */
function every(name: string, ms: number, errCode: string, fn: () => Promise<unknown>): NodeJS.Timeout {
  let running = false;
  return setInterval(() => {
    if (running) return;
    running = true;
    const started = Date.now();
    const p = fn()
      .then((result) => {
        // Log only ticks that did something, to keep logs useful.
        const did = typeof result === 'number' ? result > 0 : result && typeof result === 'object' ? Object.values(result).some((v) => v) : Boolean(result);
        if (did) log.info({ job: name, result, ms: Date.now() - started }, 'job tick');
      })
      .catch((err) => log.error({ err, job: name, errCode }, 'job failed'))
      .finally(() => {
        running = false;
        inFlight.delete(p);
      });
    inFlight.add(p);
  }, ms);
}

async function main(): Promise<void> {
  const key = await loadKey();
  log.info({ checkpoints: Boolean(key), keyId: key?.keyId }, 'worker starting');
  const timers = [
    every('relayAudit', env.RELAY_INTERVAL_MS, 'NP-WORK-0002', () => relayAudit(pools.relay)),
    every('expireRecords', 60_000, 'NP-WORK-0001', () => expireRecords(pools.platform)),
    every('cleanupIam', 3_600_000, 'NP-WORK-0001', () => cleanupIam(pools.iam)),
    every('cleanupCitizen', 3_600_000, 'NP-WORK-0001', () => cleanupCitizen(pools.citizen)),
    every('escalateOverdueCases', env.CASE_SWEEP_INTERVAL_MS, 'NP-WORK-0001', () => escalateOverdueCases(pools.case, undefined, env.CASE_ESCALATION_STEP_HOURS)),
    every('sweepClosureConfirmations', env.CASE_SWEEP_INTERVAL_MS, 'NP-WORK-0001', () => sweepClosureConfirmations(pools.case, env.CASE_CLOSURE_CONFIRMATION_WINDOW_DAYS)),
    every('rollupProcessMetrics', env.ACCOUNTABILITY_ROLLUP_INTERVAL_MS, 'NP-WORK-0001', () => rollupProcessMetrics(pools.accountability, env.ACCOUNTABILITY_ROLLUP_WINDOW_DAYS)),
    every('rollupPersonMetrics', env.ACCOUNTABILITY_ROLLUP_INTERVAL_MS, 'NP-WORK-0001', () =>
      rollupPersonMetrics(pools.accountability, env.ACCOUNTABILITY_PERSON_WINDOW_DAYS, env.ACCOUNTABILITY_MIN_RESOLVED_CASES, env.ACCOUNTABILITY_MIN_DISTINCT_CITIZENS)),
    every('fireSlaAlerts', env.ACCOUNTABILITY_ALERT_INTERVAL_MS, 'NP-WORK-0001', () => fireSlaAlerts(pools.accountability)),
    every('pushMonthlyRollup', env.ACCOUNTABILITY_PUSH_INTERVAL_MS, 'NP-WORK-0001', () => pushMonthlyRollup(pools.accountability)),
    every('checkCaseloadAlerts', 3_600_000, 'NP-WORK-0001', () => checkCaseloadAlerts(pools.case, env.CASELOAD_ALERT_THRESHOLD)),
    every('sweepBridgeUnanswered', 3_600_000, 'NP-WORK-0001', () => sweepBridgeUnanswered(pools.bridge))
  ];
  let workerRing: KeyRing | undefined;
  // Notifications need the field keys (to read the mobile number) and an SMS transport.
  if (env.FIELD_ENCRYPTION_KEYS && env.FIELD_ENCRYPTION_ACTIVE_KEY) {
    if (env.NODE_ENV === 'production' && env.SMS_PROVIDER === 'console') {
      log.fatal({ errCode: 'NP-CFG-0001' }, 'SMS_PROVIDER=console cannot be used in production');
      process.exit(1);
    }
    if (env.SMS_PROVIDER === 'webhook' && (!env.SMS_WEBHOOK_URL || !env.SMS_WEBHOOK_SECRET || (env.NODE_ENV === 'production' && !env.SMS_WEBHOOK_URL.startsWith('https://')))) {
      log.fatal({ errCode: 'NP-CFG-0001' }, 'SMS_PROVIDER=webhook requires SMS_WEBHOOK_URL (https in production) and SMS_WEBHOOK_SECRET');
      process.exit(1);
    }
    workerRing = buildKeyRing(env.FIELD_ENCRYPTION_KEYS.split(','), env.FIELD_ENCRYPTION_ACTIVE_KEY);
    const sms: SmsSender = env.SMS_PROVIDER === 'webhook' ? new WebhookSms(env.SMS_WEBHOOK_URL!, env.SMS_WEBHOOK_SECRET!) : new ConsoleSms(log);
    timers.push(every('enqueueNotifications', env.NOTIFY_INTERVAL_MS, 'NP-WORK-0001', () => enqueueNotifications(pools.notify)));
    timers.push(every('dispatchNotifications', env.NOTIFY_INTERVAL_MS, 'NP-WORK-0001', () =>
      dispatchNotifications(pools.notify, workerRing!, sms, { quietStartHour: env.NOTIFY_QUIET_START_HOUR, quietEndHour: env.NOTIFY_QUIET_END_HOUR, maxAttempts: env.NOTIFY_MAX_ATTEMPTS })));
  } else {
    log.warn({ errCode: 'NP-WORK-0001' }, 'FIELD_ENCRYPTION_KEYS not set: citizen notifications are NOT being sent');
  }
  const fedHosts = (env.FEDERATION_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  const fedKeyFile = env.FEDERATION_SIGNING_KEY_FILE ?? env.AUDIT_SIGNING_KEY_FILE;
  timers.push(every('rollupAggregates', env.AGG_ROLLUP_INTERVAL_MS, 'NP-WORK-0001', () =>
    rollupAggregates(pools.agg, {
      podId: env.FEDERATION_POD_ID,
      signingKeyFile: fedKeyFile,
      pqcKeyFile: env.FEDERATION_PQC_KEY_FILE,
      hubPodId: env.FEDERATION_HUB_POD_ID,
      hubUrl: env.FEDERATION_HUB_URL,
      ring: workerRing
    })));
  timers.push(every('deliverOutboundMovements', env.MOVER_DELIVER_INTERVAL_MS, 'NP-WORK-0001', () =>
    deliverOutboundMovements(pools.mover, workerRing, { allowedHosts: fedHosts, log })));
  timers.push(every('sweepQuestionDeadlines', 3_600_000, 'NP-WORK-0001', () => sweepQuestionDeadlines(pools.forum)));
  timers.push(every('sweepOverduePromises', 3_600_000, 'NP-WORK-0001', () => sweepOverduePromises(pools.forum)));
  timers.push(every('expireInterimCouncils', 3_600_000, 'NP-WORK-0001', () => expireInterimCouncils(pools.gov)));
  if (optPools.works) timers.push(every('sweepExpiredDebarments', 3_600_000, 'NP-WORK-0001', () => sweepExpiredDebarments(optPools.works!)));
  if (optPools.poll) timers.push(every('sweepExpiredPolls', 300_000, 'NP-WORK-0001', () => sweepExpiredPolls(optPools.poll!)));
  if (optPools.crisis) timers.push(every('sweepExpiredCrises', 300_000, 'NP-WORK-0001', () => sweepExpiredCrises(optPools.crisis!)));
  timers.push(every('expireJitAccess', 60_000, 'NP-WORK-0001', () => expireJitAccess(pools.iam)));
  if (optPools.consent) timers.push(every('sweepDueRetentionItems', 3_600_000, 'NP-WORK-0001', () => sweepDueRetentionItems(optPools.consent!)));
  timers.push(every('cleanupModuleRateLimits', 3_600_000, 'NP-WORK-0001', () => cleanupModuleRateLimits(allPools)));
  // Workflow end states: records whose finishing step is never written by the
  // path that created them (docs/workflow-state-machines.md).
  timers.push(every('sweepStaleConnectorRuns', env.LIFECYCLE_SWEEP_INTERVAL_MS, 'NP-FLOW-0006', () => sweepStaleConnectorRuns(pools.integ, env.INTEG_RUN_STALE_MINUTES)));
  timers.push(every('sweepCaseTransfers', env.LIFECYCLE_SWEEP_INTERVAL_MS, 'NP-FLOW-0006', () => sweepCaseTransfers(pools.case)));
  timers.push(every('sweepUndeliverableNotifications', env.LIFECYCLE_SWEEP_INTERVAL_MS, 'NP-FLOW-0006', () => sweepUndeliverableNotifications(pools.notify, env.NOTIFY_STUCK_MAX_DAYS)));
  if (optPools.media) timers.push(every('sweepStaleMediaUploads', env.LIFECYCLE_SWEEP_INTERVAL_MS, 'NP-FLOW-0006', () => sweepStaleMediaUploads(optPools.media!)));
  // Connectors switched on by CONNECTOR_SET run on their own interval.
  const integHosts = (env.INTEG_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  timers.push(every('runDueConnectors', 60_000, 'NP-WORK-0001', () => runDueConnectors(pools.integ, connectors(), { allowedHosts: integHosts, env: process.env, log })));
  if (key) timers.push(every('signCheckpoint', env.CHECKPOINT_TICK_MS, 'NP-WORK-0003', () => signCheckpointIfDue(pools.relay, key, env.CHECKPOINT_MIN_ROWS, env.CHECKPOINT_MAX_AGE_MS, log)));

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'worker stopping');
    timers.forEach(clearInterval);
    await Promise.allSettled([...inFlight]);
    // One last relay so events written just before shutdown reach the ledger promptly.
    await relayAudit(pools.relay).catch((err) => log.error({ err, errCode: 'NP-WORK-0002' }, 'final relay failed'));
    await Promise.allSettled(Object.values(allPools).filter((p): p is pg.Pool => Boolean(p)).map((p) => p.end()));
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  log.fatal({ err, errCode: 'NP-CFG-0002' }, 'worker failed to start');
  process.exit(1);
});
