/**
 * HTTP application: builds the Fastify instance with all security middleware,
 * the access-declaration guard, error handling and request logging.
 *
 * Request pipeline (in order):
 *   onRequest   1. request id + per-replica rate limit
 *               2. Origin / Fetch-Metadata check on state-changing methods
 *               3. session cookie → req.auth (if present)
 *               4. access kind check: public / session / feature
 *               5. CSRF token check on state-changing methods with a session
 *   preHandler  6. feature routes: resolve target node, run policy decision
 *   handler
 *   onResponse  7. one structured log line per request (status, ms, user, errCode)
 *
 * Every route MUST declare `config.access`; registration fails otherwise
 * (NP-CFG-0004), so an endpoint can never be accidentally public.
 */
import { randomUUID } from 'node:crypto';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Logger } from 'pino';
import { ERRORS, describeError, negotiateLocale, type Action, type ApiErrorBody, type ErrorCode, type Locale } from '@np/shared';
import { featureAvailability, type PolicyResult } from '@np/policy';
import type { Config } from '../core/config.js';
import { AppError, fromPgError, isAppError } from '../core/errors.js';
import type { Pools } from '../db/pools.js';
import { MemoryRateLimiter } from '../iam/rate-limit.js';
import { csrfValid, loadSession, nextStep, sessionCookieName, type AuthContext } from '../iam/sessions.js';
import type { PolicyService } from '../policy/service.js';
import type { KeyRing } from '../security/crypto.js';
import type { OtpSender } from '../citizen/otp-sender.js';

/** How a route may be reached. */
export type Access =
  /** No session required (health, sign-in). */
  | { kind: 'public' }
  /**
   * Any signed-in staff user. `allowIncomplete` permits sessions that have not
   * yet changed their first password or passed the second factor (used only by
   * the sign-in flow itself).
   */
  | { kind: 'session'; allowIncomplete?: boolean }
  /** Signed-in, fully verified, and the policy resolver allows `action` on `feature` at the node returned by `node`. */
  | { kind: 'feature'; feature: string; action: Action; node: (req: FastifyRequest) => string | Promise<string> };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
    /** Optional Lego feature gate for public routes so Admin Console disables apply immediately everywhere. */
    lego?: { feature: string; node?: (req: FastifyRequest) => string };
  }
  interface FastifyRequest {
    /** Set when a valid session cookie was presented. */
    auth?: AuthContext;
    /** Policy decision for feature routes (ALLOW or ALLOW_AUDITED or LIMIT). */
    decision?: PolicyResult & { nodeId: string };
    /** Error code of a failed request, for the access log line. */
    errCode?: ErrorCode;
    /** Locale used for messages in this response. */
    locale: Locale;
  }
}

/** Dependencies shared by all route modules. */
export interface AppDeps {
  cfg: Config;
  log: Logger;
  pools: Pools;
  policy: PolicyService;
  ring: KeyRing;
  /** Chosen once at startup from SMS_PROVIDER; injectable so tests can capture OTPs instead of sending them. */
  otpSender: OtpSender;
  /** Virus scanner for uploads; chosen from MEDIA_SCANNER when not injected (tests inject one). */
  scanner?: import('../media/scanner.js').Scanner;
}

/** Fastify instance with the zod type provider, as passed to route modules. */
export type App = FastifyInstance<
  import('node:http').Server,
  import('node:http').IncomingMessage,
  import('node:http').ServerResponse,
  FastifyBaseLogger,
  ZodTypeProvider
>;

/** Methods that change state and therefore need CSRF and Origin checks. */
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Builds a localised error body with structured diagnostic identifier & safe user guidance. */
function errorBody(code: ErrorCode, locale: Locale, requestId: string, fields?: { path: string; message: string }[]): ApiErrorBody {
  const spec = describeError(code);
  const diagnosticId = `DIAG-${requestId}`;
  return {
    error: {
      code,
      message: ERRORS[code][locale],
      requestId,
      diagnosticId,
      guidance: spec.recommendedAction,
      ...(fields ? { fields } : {})
    }
  };
}

/** Maps public Lego portal route prefixes to their governing policy feature code. */
const PUBLIC_LEGO_GATES: ReadonlyArray<readonly [string, string]> = [
  ['/api/v1/business/', 'business.cases'],
  ['/api/v1/crime/', 'crime.reports'],
  ['/api/v1/judiciary/', 'judiciary.portal'],
  ['/api/v1/public/works', 'works.contracts'],
  ['/api/v1/public/contractors', 'works.contracts'],
  ['/api/v1/ground/', 'audit_ground.tasks'],
  ['/api/v1/public/ground/', 'audit_ground.tasks'],
  ['/api/v1/public/scheme-checks/', 'audit_ground.tasks'],
  ['/api/v1/polls', 'poll.manage'],
  ['/api/v1/poll/', 'poll.manage'],
  ['/api/v1/forum/', 'forum.threads'],
  ['/api/v1/public/threads', 'forum.threads'],
  ['/api/v1/public/hearings', 'forum.hearings'],
  ['/api/v1/public/promises', 'forum.threads'],
  ['/api/v1/emergency/', 'emergency.events'],
  ['/api/v1/dropbox/', 'dropbox.reports'],
  ['/api/v1/public/officials', 'vault.records'],
  ['/api/v1/public/transparency/', 'pub.actions'],
  ['/api/v1/public/commendations', 'pub.actions'],
  ['/api/v1/public/actions', 'pub.actions']
];

/** Builds the application. Routes are registered by `routes(app)` inside the guarded scope. */
export async function buildApp(deps: AppDeps, routes: (app: App, deps: AppDeps) => Promise<void> | void): Promise<App> {
  const { cfg, log, pools, policy } = deps;

  const app = Fastify({
    loggerInstance: log as unknown as FastifyBaseLogger,
    // We emit our own single access-log line in onResponse.
    disableRequestLogging: true,
    // Trust exactly the configured number of reverse-proxy hops for req.ip.
    trustProxy: (_address: string, hop: number) => hop < cfg.TRUST_PROXY,
    bodyLimit: 64 * 1024,
    // Reuse a well-formed upstream request id (from nginx) or create one.
    genReqId: (req) => {
      const h = req.headers['x-request-id'];
      return typeof h === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(h) ? h : randomUUID();
    }
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('auth', undefined);
  app.decorateRequest('decision', undefined);
  app.decorateRequest('errCode', undefined);
  app.decorateRequest('locale', 'hi');

  // ---- Security headers ---------------------------------------------------
  // API responses are JSON only: forbid everything in CSP and framing.
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    hsts: cfg.COOKIE_SECURE ? { maxAge: 31_536_000, includeSubDomains: true } : false
  });
  await app.register(fastifyCookie);

  // ---- Guard: every route must declare access ----------------------------
  app.addHook('onRoute', (route) => {
    if (!route.config?.access) {
      throw new AppError('NP-CFG-0004', { method: route.method, url: route.url });
    }
  });

  const generalLimiter = new MemoryRateLimiter(cfg.RATE_LIMIT_PER_IP_PER_MIN, 60_000); // per IP, per replica
  const cookieName = sessionCookieName(cfg.COOKIE_SECURE);
  const allowedOrigins = new Set([cfg.PUBLIC_ORIGIN]);
  try {
    const pubUrl = new URL(cfg.PUBLIC_ORIGIN);
    const portSuffix = pubUrl.port ? `:${pubUrl.port}` : '';
    if (
      pubUrl.protocol === 'http:' &&
      (pubUrl.hostname === 'localhost' || pubUrl.hostname === '127.0.0.1' || pubUrl.hostname === '[::1]')
    ) {
      allowedOrigins.add(`http://localhost${portSuffix}`);
      allowedOrigins.add(`http://127.0.0.1${portSuffix}`);
      allowedOrigins.add(`http://[::1]${portSuffix}`);
    }
  } catch {
    /* already validated by config */
  }

  // ---- onRequest: rate limit, origin, session, access kind, CSRF ----------
  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
    reply.header('cache-control', 'no-store');
    req.locale = negotiateLocale(req.headers['accept-language']);

    if (!generalLimiter.hit(req.ip)) throw new AppError('NP-RATE-0001', { limiter: 'general' });

    // Not-found routes have no config; let the 404 handler answer.
    const access = req.routeOptions.config?.access;
    if (!access) return;

    if (UNSAFE.has(req.method)) {
      // Browsers send Origin on every cross-origin and same-origin POST; reject foreign origins.
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedOrigins.has(origin)) throw new AppError('NP-CSRF-0002', { origin });
      // Fetch Metadata: a cross-site request is never legitimate for this API.
      if (req.headers['sec-fetch-site'] === 'cross-site') throw new AppError('NP-CSRF-0002', { secFetchSite: 'cross-site' });
    }

    // Load the session if a cookie is present (even on public routes, e.g. to show "already signed in").
    const token = req.cookies[cookieName];
    if (token) {
      try {
        req.auth = await loadSession(pools.iam, token, { idleMinutes: cfg.SESSION_IDLE_MINUTES, absoluteHours: cfg.SESSION_ABSOLUTE_HOURS });
        req.locale = req.auth.locale;
      } catch (e) {
        // Only clear the cookie when the session itself is invalid/expired/disabled, not on transient DB errors.
        if (isAppError(e) && (e.code === 'NP-SESS-0001' || e.code === 'NP-SESS-0002' || e.code === 'NP-AUTH-0004')) {
          void reply.clearCookie(cookieName, { path: '/', httpOnly: true, sameSite: 'strict', secure: cfg.COOKIE_SECURE });
        }
        if (access.kind !== 'public') throw e;
      }
    }

    if (access.kind === 'public') return;
    if (!req.auth) throw new AppError('NP-AUTH-0001');

    // Sessions that have not finished sign-in may only use the sign-in flow.
    const allowIncomplete = access.kind === 'session' && access.allowIncomplete === true;
    if (!allowIncomplete) {
      const step = nextStep(req.auth);
      if (step === 'CHANGE_PASSWORD') throw new AppError('NP-AUTH-0005');
      if (step === 'MFA_ENROLL') throw new AppError('NP-MFA-0002');
      if (step === 'MFA_VERIFY') throw new AppError('NP-MFA-0001');
    }

    // CSRF: state-changing requests must echo the per-session token in a header.
    if (UNSAFE.has(req.method)) {
      const header = req.headers['x-csrf-token'];
      if (!csrfValid(req.auth.token, typeof header === 'string' ? header : undefined)) {
        throw new AppError('NP-CSRF-0001', { userId: req.auth.userId });
      }
    }
  });

  // ---- preHandler: policy decision for feature routes + public Lego gates ---
  // Runs after body/query validation so the node id can come from validated input.
  app.addHook('preHandler', async (req) => {
    const access = req.routeOptions.config?.access;
    const lego = req.routeOptions.config?.lego;
    const urlPath = req.routeOptions.url ?? '';
    const gateFeature = lego?.feature ?? (access?.kind === 'public' ? PUBLIC_LEGO_GATES.find(([prefix]) => urlPath.startsWith(prefix))?.[1] : undefined);
    if (gateFeature) {
      const snap = policy.current();
      const qNode = (req.query as { nodeId?: string } | undefined)?.nodeId;
      const bNode = (req.body as { nodeId?: string } | undefined)?.nodeId;
      const candidate = lego?.node ? lego.node(req) : (qNode ?? bNode);
      const targetNode = candidate && snap.nodes.has(candidate) ? candidate : policy.rootId();
      if (!featureAvailability(snap.snapshot, gateFeature, policy.pathOf(targetNode), new Date())) {
        throw new AppError('NP-POL-0002', { feature: gateFeature, nodeId: targetNode });
      }
    }
    if (access?.kind !== 'feature' || !req.auth) return;
    const nodeId = await access.node(req);
    const result = policy.decide(req.auth, access.feature, access.action, nodeId);
    if (result.decision === 'BLOCK') {
      // Distinguish "switched off here" from "not permitted" so users get the right message.
      const code: ErrorCode = result.available ? 'NP-POL-0001' : 'NP-POL-0002';
      throw new AppError(code, { feature: access.feature, action: access.action, nodeId, trace: result.trace });
    }
    req.decision = { ...result, nodeId };
  });

  // ---- Errors -------------------------------------------------------------
  app.setErrorHandler((err, req, reply) => {
    let e: AppError;
    if (isAppError(err)) {
      e = err;
    } else if ((err as { validation?: unknown }).validation || (err as { code?: string }).code === 'FST_ERR_VALIDATION') {
      // zod validation failure: report field paths and messages, never the submitted values.
      const issues = ((err as { validation?: { instancePath?: string; message?: string; params?: { issue?: { path?: (string | number)[] } } }[] }).validation ?? []).map((v) => ({
        path: (v.params?.issue?.path ?? []).join('.') || (v.instancePath ?? '').replace(/^\//, '').replace(/\//g, '.'),
        message: v.message ?? 'invalid'
      }));
      e = new AppError('NP-VAL-0001', { context: (err as { validationContext?: string }).validationContext }, { fields: issues });
    } else {
      const fcode = (err as { code?: string }).code;
      if (fcode === 'FST_ERR_CTP_BODY_TOO_LARGE') e = new AppError('NP-HTTP-0002');
      else if (fcode === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') e = new AppError('NP-HTTP-0003');
      else if (fcode === 'FST_ERR_CTP_INVALID_JSON_BODY' || fcode === 'FST_ERR_CTP_EMPTY_JSON_BODY' || (err as { statusCode?: number }).statusCode === 400) {
        e = new AppError('NP-HTTP-0004', { fastifyCode: fcode });
      } else {
        e = fromPgError(err) ?? new AppError('NP-INT-0001', {}, { cause: err });
      }
    }
    req.errCode = e.code;
    const spec = ERRORS[e.code];
    // Faults log the full error with stack; expected user errors log only code and detail.
    const fields = { errCode: e.code, userId: req.auth?.userId, detail: e.detail, route: req.routeOptions.url };
    if (spec.level === 'error' || spec.level === 'fatal') req.log.error({ ...fields, err: e.cause ?? err }, e.message);
    else req.log[spec.level](fields, e.message);
    void reply.status(e.status).send(errorBody(e.code, req.locale, req.id, e.fields));
  });

  app.setNotFoundHandler((req, reply) => {
    req.errCode = 'NP-HTTP-0001';
    void reply.status(404).send(errorBody('NP-HTTP-0001', req.locale, req.id));
  });

  // ---- Access log: exactly one line per request ---------------------------
  app.addHook('onResponse', async (req, reply) => {
    req.log.info(
      {
        method: req.method,
        route: req.routeOptions.url,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
        userId: req.auth?.userId,
        errCode: req.errCode,
        decision: req.decision?.decision
      },
      'request'
    );
  });

  await routes(app, deps);
  return app;
}

/** Helper for handlers: the authenticated context, or NP-AUTH-0001 (should be unreachable behind the guard). */
export function authOf(req: FastifyRequest): AuthContext {
  if (!req.auth) throw new AppError('NP-AUTH-0001', { reason: 'handler reached without session' });
  return req.auth;
}

/** Roles of the caller, for audit records. */
export function rolesOf(req: FastifyRequest): string[] {
  // F35: a delegated role is recorded as "ROLE@acting-for:<user id>" in every audit entry.
  return [...new Set(req.auth?.assignments.map((a) => (a.actingFor ? `${a.role}@acting-for:${a.actingFor}` : a.role)) ?? [])];
}
