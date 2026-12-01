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
  cleanupCitizen, cleanupIam, escalateOverdueCases, expireRecords, fireSlaAlerts, pushMonthlyRollup, relayAudit,
  rollupPersonMetrics, rollupProcessMetrics, signCheckpointIfDue, sweepClosureConfirmations, type SigningKey
} from './jobs.js';
import { buildKeyRing } from '../security/crypto.js';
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
    INTEG_ALLOWED_HOSTS: z.string().default(''),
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

/** Resolves a module URL, falling back to DATABASE_URL outside production. */
function url(specific: string | undefined, name: string): string {
  if (specific) return specific;
  if (env.NODE_ENV !== 'production' && env.DATABASE_URL) return env.DATABASE_URL;
  log.fatal({ errCode: 'NP-CFG-0001', missing: name }, 'database URL missing');
  process.exit(1);
}

const pools = {
  relay: new pg.Pool({ connectionString: url(env.DATABASE_URL_AUDIT_RELAY, 'DATABASE_URL_AUDIT_RELAY'), max: 2, application_name: 'np-worker-relay' }),
  platform: new pg.Pool({ connectionString: url(env.DATABASE_URL_PLATFORM, 'DATABASE_URL_PLATFORM'), max: 2, application_name: 'np-worker-platform' }),
  iam: new pg.Pool({ connectionString: url(env.DATABASE_URL_IAM, 'DATABASE_URL_IAM'), max: 2, application_name: 'np-worker-iam' }),
  citizen: new pg.Pool({ connectionString: url(env.DATABASE_URL_CITIZEN, 'DATABASE_URL_CITIZEN'), max: 2, application_name: 'np-worker-citizen' }),
  case: new pg.Pool({ connectionString: url(env.DATABASE_URL_CASE, 'DATABASE_URL_CASE'), max: 2, application_name: 'np-worker-case' }),
  accountability: new pg.Pool({ connectionString: url(env.DATABASE_URL_ACCOUNTABILITY, 'DATABASE_URL_ACCOUNTABILITY'), max: 2, application_name: 'np-worker-accountability' }),
  notify: new pg.Pool({ connectionString: url(env.DATABASE_URL_NOTIFY, 'DATABASE_URL_NOTIFY'), max: 2, application_name: 'np-worker-notify' }),
  integ: new pg.Pool({ connectionString: url(env.DATABASE_URL_INTEG, 'DATABASE_URL_INTEG'), max: 2, application_name: 'np-worker-integ' })
};
for (const [name, p] of Object.entries(pools)) p.on('error', (err) => log.error({ err, pool: name, errCode: 'NP-DB-0001' }, 'idle client error'));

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

/** Schedules a job; overlapping ticks are skipped, errors are logged with the job's code. */
function every(name: string, ms: number, errCode: string, fn: () => Promise<unknown>): NodeJS.Timeout {
  let running = false;
  return setInterval(() => {
    if (running) return;
    running = true;
    const started = Date.now();
    fn()
      .then((result) => {
        // Log only ticks that did something, to keep logs useful.
        const did = typeof result === 'number' ? result > 0 : result && typeof result === 'object' ? Object.values(result).some((v) => v) : Boolean(result);
        if (did) log.info({ job: name, result, ms: Date.now() - started }, 'job tick');
      })
      .catch((err) => log.error({ err, job: name, errCode }, 'job failed'))
      .finally(() => {
        running = false;
      });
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
    every('escalateOverdueCases', env.CASE_SWEEP_INTERVAL_MS, 'NP-WORK-0001', () => escalateOverdueCases(pools.case)),
    every('sweepClosureConfirmations', env.CASE_SWEEP_INTERVAL_MS, 'NP-WORK-0001', () => sweepClosureConfirmations(pools.case, env.CASE_CLOSURE_CONFIRMATION_WINDOW_DAYS)),
    every('rollupProcessMetrics', env.ACCOUNTABILITY_ROLLUP_INTERVAL_MS, 'NP-WORK-0001', () => rollupProcessMetrics(pools.accountability, env.ACCOUNTABILITY_ROLLUP_WINDOW_DAYS)),
    every('rollupPersonMetrics', env.ACCOUNTABILITY_ROLLUP_INTERVAL_MS, 'NP-WORK-0001', () =>
      rollupPersonMetrics(pools.accountability, env.ACCOUNTABILITY_PERSON_WINDOW_DAYS, env.ACCOUNTABILITY_MIN_RESOLVED_CASES, env.ACCOUNTABILITY_MIN_DISTINCT_CITIZENS)),
    every('fireSlaAlerts', env.ACCOUNTABILITY_ALERT_INTERVAL_MS, 'NP-WORK-0001', () => fireSlaAlerts(pools.accountability)),
    every('pushMonthlyRollup', env.ACCOUNTABILITY_PUSH_INTERVAL_MS, 'NP-WORK-0001', () => pushMonthlyRollup(pools.accountability))
  ];
  // Notifications need the field keys (to read the mobile number) and an SMS transport.
  if (env.FIELD_ENCRYPTION_KEYS && env.FIELD_ENCRYPTION_ACTIVE_KEY) {
    if (env.NODE_ENV === 'production' && env.SMS_PROVIDER === 'console') {
      log.fatal({ errCode: 'NP-CFG-0001' }, 'SMS_PROVIDER=console cannot be used in production');
      process.exit(1);
    }
    const ring = buildKeyRing(env.FIELD_ENCRYPTION_KEYS.split(','), env.FIELD_ENCRYPTION_ACTIVE_KEY);
    const sms: SmsSender = env.SMS_PROVIDER === 'webhook' && env.SMS_WEBHOOK_URL && env.SMS_WEBHOOK_SECRET ? new WebhookSms(env.SMS_WEBHOOK_URL, env.SMS_WEBHOOK_SECRET) : new ConsoleSms(log);
    timers.push(every('enqueueNotifications', env.NOTIFY_INTERVAL_MS, 'NP-WORK-0001', () => enqueueNotifications(pools.notify)));
    timers.push(every('dispatchNotifications', env.NOTIFY_INTERVAL_MS, 'NP-WORK-0001', () =>
      dispatchNotifications(pools.notify, ring, sms, { quietStartHour: env.NOTIFY_QUIET_START_HOUR, quietEndHour: env.NOTIFY_QUIET_END_HOUR, maxAttempts: env.NOTIFY_MAX_ATTEMPTS })));
  } else {
    log.warn({ errCode: 'NP-WORK-0001' }, 'FIELD_ENCRYPTION_KEYS not set: citizen notifications are NOT being sent');
  }
  // Connectors switched on by CONNECTOR_SET run on their own interval.
  const integHosts = (env.INTEG_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  timers.push(every('runDueConnectors', 60_000, 'NP-WORK-0001', () => runDueConnectors(pools.integ, connectors(), { allowedHosts: integHosts, env: process.env, log })));
  if (key) timers.push(every('signCheckpoint', env.CHECKPOINT_TICK_MS, 'NP-WORK-0003', () => signCheckpointIfDue(pools.relay, key, env.CHECKPOINT_MIN_ROWS, env.CHECKPOINT_MAX_AGE_MS, log)));

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'worker stopping');
    timers.forEach(clearInterval);
    // One last relay so events written just before shutdown reach the ledger promptly.
    await relayAudit(pools.relay).catch((err) => log.error({ err, errCode: 'NP-WORK-0002' }, 'final relay failed'));
    await Promise.allSettled(Object.values(pools).map((p) => p.end()));
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  log.fatal({ err, errCode: 'NP-CFG-0002' }, 'worker failed to start');
  process.exit(1);
});
