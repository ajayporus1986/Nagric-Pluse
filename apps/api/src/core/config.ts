/**
 * Runtime configuration, read once from environment variables and validated.
 *
 * Secure-by-default rules:
 *   - The process refuses to start on any invalid or missing value (NP-CFG-0001).
 *   - In production, cookies are always Secure and per-module database URLs are
 *     mandatory (no shared superuser connection).
 *   - Secrets are never logged; `describeConfig` returns a redacted summary.
 */
import { z } from 'zod';
import { AppError } from './errors.js';

/** Comma-separated list helper for env values. */
const csv = z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean));

/** Boolean env parser: only the literal strings "true"/"false" are accepted. */
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),

    // Database connections. Each module gets its own login role (least privilege).
    DATABASE_URL: z.string().url().optional(), // development fallback only
    DATABASE_URL_PLATFORM: z.string().url().optional(),
    DATABASE_URL_IAM: z.string().url().optional(),
    DATABASE_URL_AUDIT: z.string().url().optional(),
    DATABASE_URL_REGISTRY: z.string().url().optional(),
    DATABASE_URL_CITIZEN: z.string().url().optional(),
    DATABASE_URL_ORG: z.string().url().optional(),
    DATABASE_URL_INTAKE: z.string().url().optional(),
    DATABASE_URL_CASE: z.string().url().optional(),
    DATABASE_URL_ACCOUNTABILITY: z.string().url().optional(),
    DATABASE_URL_MEDIA: z.string().url().optional(),
    DATABASE_URL_NOTIFY: z.string().url().optional(),
    DATABASE_URL_CONSENT: z.string().url().optional(),
    DATABASE_URL_APPEAL: z.string().url().optional(),
    DATABASE_URL_AI: z.string().url().optional(),
    DATABASE_URL_INTEG: z.string().url().optional(),
    DATABASE_URL_AGG: z.string().url().optional(),
    DATABASE_URL_MOVER: z.string().url().optional(),
    DATABASE_URL_HUB: z.string().url().optional(),
    DATABASE_URL_BRIDGE: z.string().url().optional(),
    DATABASE_URL_GEO: z.string().url().optional(),
    DATABASE_URL_PARTY: z.string().url().optional(),
    DATABASE_URL_MCC: z.string().url().optional(),
    DATABASE_URL_GOV: z.string().url().optional(),
    DATABASE_URL_FORUM: z.string().url().optional(),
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
    // Federation identity & allowlisted peer/hub hosts for outbound Data Mover delivery.
    FEDERATION_POD_ID: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).default('UP-144'),
    FEDERATION_ALLOWED_HOSTS: z.string().default(''),
    FEDERATION_SIGNING_KEY_FILE: z.string().optional(),
    // Hybrid ML-KEM-768/ML-DSA-65 (FIPS 203/204) + X25519/Ed25519 pod identity: a
    // JSON key-file bundle (security/pqc.ts HybridPodKeyFile), generated once per
    // pod by scripts/generate-pod-pqc-keys.ts. Optional: a pod without this file
    // keeps working on the pre-existing Ed25519-only federation path; one with it
    // gets end-to-end hybrid encryption and hybrid signatures for Data Mover
    // envelopes and aggregate batches.
    FEDERATION_PQC_KEY_FILE: z.string().optional(),
    // Hosts connectors may call (comma-separated). A connector whose host is not listed is skipped.
    INTEG_ALLOWED_HOSTS: z.string().default(''),
    // Hosts the AI gateway may call (comma-separated). Empty = only the built-in rules provider.
    AI_ALLOWED_HOSTS: z.string().default(''),
    AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(20000),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(10_000),

    // Field encryption keyring: "v1:<base64 32 bytes>,v2:<base64 32 bytes>".
    FIELD_ENCRYPTION_KEYS: csv,
    FIELD_ENCRYPTION_ACTIVE_KEY: z.string().regex(/^[a-z0-9]{1,16}$/),

    // Web security.
    PUBLIC_ORIGIN: z.string().url().transform((u) => new URL(u).origin), // exact origin of the admin console, used for Origin checks
    // prefault: the default string is parsed (and transformed to a boolean) like a real value.
    COOKIE_SECURE: bool.prefault('true'),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0), // number of reverse-proxy hops to trust

    // Session lifetimes.
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(240).default(30),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(24).default(12),

    // General per-IP request budget per API replica (requests per minute). Sign-in and
    // code checks have their own, much stricter, database-backed limits.
    RATE_LIMIT_PER_IP_PER_MIN: z.coerce.number().int().min(60).max(100_000).default(600),

    // Change requests expire if not decided in this many days.
    CHANGE_REQUEST_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),

    // Citizen OTP sign-in. Never hardcoded: an operator may need a longer
    // window for low-connectivity areas, or stricter limits under abuse.
    OTP_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
    OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
    CITIZEN_SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(240).default(30),
    CITIZEN_SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(168).default(72),
    // How the OTP is actually delivered. "console" only logs it (dev/test);
    // "webhook" POSTs to the operator's own SMS-gateway bridge. See
    // citizen/otp-sender.ts for why no vendor SDK is wired in directly.
    SMS_PROVIDER: z.enum(['console', 'webhook']).default('console'),
    // Development-only fixed-OTP demo identities (citizen/demo-otp.ts). When true, the
    // listed +915550000NNN demo numbers get a documented, deterministic code instead of
    // a random one; every other number keeps the real random code, the real rate limits
    // and the real attempt cap. Refused in production below, like the console SMS stub.
    DEMO_OTP: bool.prefault('false'),
    // Key for citizen lookup hashes (HMAC of the mobile number and OTP). 32 bytes, base64.
    // Required in production; dev/test derive one from the field key (security/crypto.ts).
    CITIZEN_LOOKUP_KEY: z.string().optional(),
    SMS_WEBHOOK_URL: z.string().url().optional(),
    SMS_WEBHOOK_SECRET: z.string().min(16).optional(),

    // Media (evidence upload, F07). Files are stored encrypted under MEDIA_DIR on
    // the pod's own disk. MEDIA_SCANNER=clamd (ClamAV daemon) is required in
    // production; "none" skips virus scanning and is for development only.
    MEDIA_DIR: z.string().min(1).default('./var/media'),
    MEDIA_SCANNER: z.enum(['none', 'clamd']).default('none'),
    CLAMD_HOST: z.string().default('127.0.0.1'),
    CLAMD_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    MEDIA_MAX_IMAGE_MB: z.coerce.number().int().min(1).max(50).default(10),
    MEDIA_MAX_DOCUMENT_MB: z.coerce.number().int().min(1).max(50).default(10),
    MEDIA_MAX_VIDEO_MB: z.coerce.number().int().min(1).max(200).default(50),
    MEDIA_MAX_AUDIO_MB: z.coerce.number().int().min(1).max(50).default(10),
    MEDIA_MAX_PER_GRIEVANCE: z.coerce.number().int().min(1).max(50).default(10),
    // Data-rights requests (F12): days the DPO has to decide; shown to the citizen as the due date.
    DSR_DUE_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    MEDIA_LINK_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),

    // Case engine: SLA-breach escalation sweep and the citizen closure-
    // confirmation window (how long a citizen has to confirm or dispute a
    // RESOLVED grievance before it auto-closes).
    CASE_SWEEP_INTERVAL_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
    CASE_CLOSURE_CONFIRMATION_WINDOW_DAYS: z.coerce.number().int().min(1).max(60).default(7),

    // Official accountability & leadership reporting (Phase 4). Rollup
    // windows, the proxy evidence-gate thresholds documented in
    // db/migrations/0015_accountability.sql, and the due-process reply
    // window for a notice.
    ACCOUNTABILITY_ROLLUP_WINDOW_DAYS: z.coerce.number().int().min(1).max(30).default(3),
    ACCOUNTABILITY_PERSON_WINDOW_DAYS: z.coerce.number().int().min(7).max(180).default(30),
    ACCOUNTABILITY_MIN_RESOLVED_CASES: z.coerce.number().int().min(1).max(1000).default(10),
    ACCOUNTABILITY_MIN_DISTINCT_CITIZENS: z.coerce.number().int().min(1).max(1000).default(5),
    ACCOUNTABILITY_NOTICE_REPLY_WINDOW_DAYS: z.coerce.number().int().min(1).max(60).default(14),
    ACCOUNTABILITY_ROLLUP_INTERVAL_MS: z.coerce.number().int().min(60_000).max(21_600_000).default(3_600_000),
    ACCOUNTABILITY_ALERT_INTERVAL_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
    ACCOUNTABILITY_PUSH_INTERVAL_MS: z.coerce.number().int().min(60_000).max(21_600_000).default(3_600_000)
  })
  .superRefine((c, ctx) => {
    // Production must use one database role per module, never a shared URL.
    if (c.NODE_ENV === 'production') {
      for (const k of [
        'DATABASE_URL_PLATFORM', 'DATABASE_URL_IAM', 'DATABASE_URL_AUDIT', 'DATABASE_URL_REGISTRY',
        'DATABASE_URL_CITIZEN', 'DATABASE_URL_ORG', 'DATABASE_URL_INTAKE', 'DATABASE_URL_CASE',
        'DATABASE_URL_ACCOUNTABILITY', 'DATABASE_URL_MEDIA', 'DATABASE_URL_NOTIFY', 'DATABASE_URL_CONSENT',
        'DATABASE_URL_APPEAL', 'DATABASE_URL_AI', 'DATABASE_URL_INTEG',
        'DATABASE_URL_AGG', 'DATABASE_URL_MOVER', 'DATABASE_URL_HUB', 'DATABASE_URL_BRIDGE',
        'DATABASE_URL_GEO', 'DATABASE_URL_PARTY', 'DATABASE_URL_MCC', 'DATABASE_URL_GOV', 'DATABASE_URL_FORUM', 'DATABASE_URL_LEARN',
        'DATABASE_URL_WORKS', 'DATABASE_URL_AUDIT_GROUND', 'DATABASE_URL_INTEGRITY', 'DATABASE_URL_EMERGENCY', 'DATABASE_URL_DROPBOX', 'DATABASE_URL_FILES',
        'DATABASE_URL_VAULT', 'DATABASE_URL_POLL', 'DATABASE_URL_PUB', 'DATABASE_URL_CHANNEL', 'DATABASE_URL_INTEL', 'DATABASE_URL_CRISIS', 'DATABASE_URL_BUSINESS', 'DATABASE_URL_CRIME', 'DATABASE_URL_JUDICIARY'
      ] as const) {
        if (!c[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'required in production' });
      }
      if (!c.COOKIE_SECURE) ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'must be true in production' });
      if (!c.PUBLIC_ORIGIN.startsWith('https://')) ctx.addIssue({ code: 'custom', path: ['PUBLIC_ORIGIN'], message: 'must be https in production' });
      // A derived lookup key would change on every field-key rotation, orphaning every citizen's lookup hash.
      if (!c.CITIZEN_LOOKUP_KEY) ctx.addIssue({ code: 'custom', path: ['CITIZEN_LOOKUP_KEY'], message: 'required in production (32 bytes, base64)' });
      // The console OTP sender only logs the code: never acceptable once real citizens use it.
      if (c.MEDIA_SCANNER !== 'clamd') ctx.addIssue({ code: 'custom', path: ['MEDIA_SCANNER'], message: 'clamd is required in production: files must be virus-scanned' });
      if (c.SMS_PROVIDER === 'console') ctx.addIssue({ code: 'custom', path: ['SMS_PROVIDER'], message: 'console stub cannot be used in production; set webhook' });
      // Fixed, published OTP codes for a known set of numbers: a sign-in bypass for anyone
      // who can read the documentation. Refused outright, exactly like the console stub.
      if (c.DEMO_OTP) ctx.addIssue({ code: 'custom', path: ['DEMO_OTP'], message: 'fixed demo OTP codes cannot be enabled in production' });
      if (c.SMS_PROVIDER === 'webhook' && c.SMS_WEBHOOK_URL && !c.SMS_WEBHOOK_URL.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['SMS_WEBHOOK_URL'], message: 'must be https in production' });
      }
    } else if (
      !c.DATABASE_URL &&
      !(c.DATABASE_URL_PLATFORM && c.DATABASE_URL_IAM && c.DATABASE_URL_AUDIT && c.DATABASE_URL_REGISTRY && c.DATABASE_URL_CITIZEN && c.DATABASE_URL_ORG && c.DATABASE_URL_INTAKE && c.DATABASE_URL_CASE && c.DATABASE_URL_ACCOUNTABILITY && c.DATABASE_URL_MEDIA && c.DATABASE_URL_NOTIFY && c.DATABASE_URL_CONSENT && c.DATABASE_URL_APPEAL && c.DATABASE_URL_AI && c.DATABASE_URL_INTEG && c.DATABASE_URL_AGG && c.DATABASE_URL_MOVER && c.DATABASE_URL_HUB && c.DATABASE_URL_BRIDGE && c.DATABASE_URL_GEO && c.DATABASE_URL_PARTY && c.DATABASE_URL_MCC && c.DATABASE_URL_GOV && c.DATABASE_URL_FORUM && c.DATABASE_URL_LEARN && c.DATABASE_URL_WORKS && c.DATABASE_URL_AUDIT_GROUND && c.DATABASE_URL_INTEGRITY && c.DATABASE_URL_EMERGENCY && c.DATABASE_URL_DROPBOX && c.DATABASE_URL_FILES && c.DATABASE_URL_VAULT && c.DATABASE_URL_POLL && c.DATABASE_URL_PUB && c.DATABASE_URL_CHANNEL && c.DATABASE_URL_INTEL && c.DATABASE_URL_CRISIS && c.DATABASE_URL_BUSINESS && c.DATABASE_URL_CRIME && c.DATABASE_URL_JUDICIARY)
    ) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'set DATABASE_URL or all per-module URLs' });
    }
    if (c.SMS_PROVIDER === 'webhook' && (!c.SMS_WEBHOOK_URL || !c.SMS_WEBHOOK_SECRET)) {
      ctx.addIssue({ code: 'custom', path: ['SMS_WEBHOOK_URL'], message: 'SMS_WEBHOOK_URL and SMS_WEBHOOK_SECRET are required when SMS_PROVIDER=webhook' });
    }
    // The active key id must exist in the keyring.
    const ids = c.FIELD_ENCRYPTION_KEYS.map((k) => k.split(':')[0]);
    if (!ids.includes(c.FIELD_ENCRYPTION_ACTIVE_KEY)) {
      ctx.addIssue({ code: 'custom', path: ['FIELD_ENCRYPTION_ACTIVE_KEY'], message: 'not present in FIELD_ENCRYPTION_KEYS' });
    }
  });

/** Validated configuration object. */
export type Config = z.output<typeof schema> & {
  /** Resolved connection string per module (falls back to DATABASE_URL in dev/test). */
  db: { platform: string; iam: string; audit: string; registry: string; citizen: string; org: string; intake: string; case: string; accountability: string; media: string; notify: string; consent: string; appeal: string; ai: string; integ: string; agg: string; mover: string; hub: string; bridge: string; geo: string; party: string; mcc: string; gov: string; forum: string; learn: string; works: string; audit_ground: string; integrity: string; emergency: string; dropbox: string; files: string; vault: string; poll: string; pub: string; channel: string; intel: string; crisis: string; business: string; crime: string; judiciary: string };
};

/**
 * Parses and validates the environment. Throws NP-CFG-0001 listing the
 * offending variable names (never their values).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty variable (e.g. "${X:-}" in compose) means "not set".
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    // Only variable names and reasons are reported; values may be secrets.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new AppError('NP-CFG-0001', { problems });
  }
  const c = parsed.data;
  const fallback = c.DATABASE_URL ?? '';
  return {
    ...c,
    db: {
      platform: c.DATABASE_URL_PLATFORM ?? fallback,
      iam: c.DATABASE_URL_IAM ?? fallback,
      audit: c.DATABASE_URL_AUDIT ?? fallback,
      registry: c.DATABASE_URL_REGISTRY ?? fallback,
      citizen: c.DATABASE_URL_CITIZEN ?? fallback,
      org: c.DATABASE_URL_ORG ?? fallback,
      intake: c.DATABASE_URL_INTAKE ?? fallback,
      case: c.DATABASE_URL_CASE ?? fallback,
      accountability: c.DATABASE_URL_ACCOUNTABILITY ?? fallback,
      media: c.DATABASE_URL_MEDIA ?? fallback,
      notify: c.DATABASE_URL_NOTIFY ?? fallback,
      consent: c.DATABASE_URL_CONSENT ?? fallback,
      appeal: c.DATABASE_URL_APPEAL ?? fallback,
      ai: c.DATABASE_URL_AI ?? fallback,
      integ: c.DATABASE_URL_INTEG ?? fallback,
      agg: c.DATABASE_URL_AGG ?? fallback,
      mover: c.DATABASE_URL_MOVER ?? fallback,
      hub: c.DATABASE_URL_HUB ?? fallback,
      bridge: c.DATABASE_URL_BRIDGE ?? fallback,
      geo: c.DATABASE_URL_GEO ?? fallback,
      party: c.DATABASE_URL_PARTY ?? fallback,
      mcc: c.DATABASE_URL_MCC ?? fallback,
      gov: c.DATABASE_URL_GOV ?? fallback,
      forum: c.DATABASE_URL_FORUM ?? fallback,
      learn: c.DATABASE_URL_LEARN ?? fallback,
      works: c.DATABASE_URL_WORKS ?? fallback,
      audit_ground: c.DATABASE_URL_AUDIT_GROUND ?? fallback,
      integrity: c.DATABASE_URL_INTEGRITY ?? fallback,
      emergency: c.DATABASE_URL_EMERGENCY ?? fallback,
      dropbox: c.DATABASE_URL_DROPBOX ?? fallback,
      files: c.DATABASE_URL_FILES ?? fallback,
      vault: c.DATABASE_URL_VAULT ?? fallback,
      poll: c.DATABASE_URL_POLL ?? fallback,
      pub: c.DATABASE_URL_PUB ?? fallback,
      channel: c.DATABASE_URL_CHANNEL ?? fallback,
      intel: c.DATABASE_URL_INTEL ?? fallback,
      crisis: c.DATABASE_URL_CRISIS ?? fallback,
      business: c.DATABASE_URL_BUSINESS ?? fallback,
      crime: c.DATABASE_URL_CRIME ?? fallback,
      judiciary: c.DATABASE_URL_JUDICIARY ?? fallback
    }
  };
}

/** Redacted summary safe to log at startup. */
export function describeConfig(c: Config): Record<string, unknown> {
  // Strip credentials from connection strings before logging.
  const host = (u: string) => {
    try {
      const x = new URL(u);
      return `${x.hostname}:${x.port || 5432}${x.pathname}`;
    } catch {
      return 'invalid';
    }
  };
  return {
    env: c.NODE_ENV,
    port: c.PORT,
    publicOrigin: c.PUBLIC_ORIGIN,
    cookieSecure: c.COOKIE_SECURE,
    trustProxy: c.TRUST_PROXY,
    db: {
      platform: host(c.db.platform), iam: host(c.db.iam), audit: host(c.db.audit), registry: host(c.db.registry),
      citizen: host(c.db.citizen), org: host(c.db.org), intake: host(c.db.intake), case: host(c.db.case), accountability: host(c.db.accountability), media: host(c.db.media), notify: host(c.db.notify), consent: host(c.db.consent), appeal: host(c.db.appeal), ai: host(c.db.ai), integ: host(c.db.integ), agg: host(c.db.agg), mover: host(c.db.mover), hub: host(c.db.hub), bridge: host(c.db.bridge), geo: host(c.db.geo), party: host(c.db.party), mcc: host(c.db.mcc), gov: host(c.db.gov), forum: host(c.db.forum), learn: host(c.db.learn), works: host(c.db.works), audit_ground: host(c.db.audit_ground), integrity: host(c.db.integrity), emergency: host(c.db.emergency), dropbox: host(c.db.dropbox), files: host(c.db.files), vault: host(c.db.vault), poll: host(c.db.poll), pub: host(c.db.pub), channel: host(c.db.channel), intel: host(c.db.intel), crisis: host(c.db.crisis), business: host(c.db.business), crime: host(c.db.crime), judiciary: host(c.db.judiciary)
    },
    smsProvider: c.SMS_PROVIDER,
    demoOtp: c.DEMO_OTP,
    sharedDbUrl: !c.DATABASE_URL_PLATFORM,
    encryptionKeyIds: c.FIELD_ENCRYPTION_KEYS.map((k) => k.split(':')[0]),
    activeKey: c.FIELD_ENCRYPTION_ACTIVE_KEY
  };
}
