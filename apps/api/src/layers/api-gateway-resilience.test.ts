/**
 * Layer 2 (API & Gateway) & Layer 3 (Backend Unit, Resilience & Multi-Tier Orchestration) Tests.
 *
 * Covers without requiring a live Postgres server:
 *   - Fail-closed route guard (`NP-CFG-0004`), security headers (CSP, HSTS, CORP, Cache-Control)
 *   - OpenAPI 3.1 generation & Zod schema strictness (`z.toJSONSchema`, `NP-VAL-0001`)
 *   - Fuzz & negative HTTP boundary inputs (413 body limit, 415 media type, 400 malformed JSON,
 *     prototype-pollution keys, CRLF request-id hardening, unknown paths -> 404 JSON)
 *   - AI Gateway HTTP resilience: 429 / 503 failover chains, TimeoutError -> TIMEOUT outcome,
 *     truncated/corrupt upstream JSON bodies, >8k char completion truncation, MemoryRateLimiter
 *   - Orchestration resilience: `deliverOutboundMovements` exponential backoff & 4xx/5xx/429 handling,
 *     production fail-closed `loadConfig` verification (`NP-CFG-0001`) without secret leakage
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type pg from 'pg';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadConfig, type Config } from '../core/config.js';
import type { Pools } from '../db/pools.js';
import { buildApp, type AppDeps } from '../http/app.js';
import { registerOpenApi } from '../http/openapi.js';
import { MemoryRateLimiter } from '../iam/rate-limit.js';
import { csrfFor } from '../iam/sessions.js';
import type { OtpSender } from '../citizen/otp-sender.js';
import type { PolicyService } from '../policy/service.js';
import { buildKeyRing } from '../security/crypto.js';
import { registerAiRoutes } from '../ai/routes.js';
import { aiFeature } from '../ai/features.js';
import { callProvider, type ProviderRow } from '../ai/providers.js';
import { encryptEnvelope } from '../mover/envelope.js';
import { deliverOutboundMovements } from '../worker/jobs.js';

const quietLog = pino({ level: 'silent' });
const keyBase64 = () => randomBytes(32).toString('base64');

function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://postgres:test@127.0.0.1:5432/np_unit',
    FIELD_ENCRYPTION_KEYS: `v1:${keyBase64()}`,
    FIELD_ENCRYPTION_ACTIVE_KEY: 'v1',
    PUBLIC_ORIGIN: 'http://localhost:4173',
    COOKIE_SECURE: 'false',
    AI_ALLOWED_HOSTS: 'llm.primary.test,llm.backup.test',
    AI_TIMEOUT_MS: '1500',
    ...overrides
  });
}

function makeMockAiPool(state: {
  providers: Record<string, ProviderRow>;
  binding: { node_id: string; feature: string; provider_code: string | null; fallback_code: string | null; max_output_tokens: number; change_request_id: string | null; updated_at: string } | null;
  invocations: Array<unknown[]>;
  audits: Array<unknown[]>;
  rateHits?: number;
}): pg.Pool {
  const execSql = async (sql: string, params: unknown[] = []) => {
    if (sql.includes('INSERT INTO ai.rate_limits')) {
      return { rows: [{ hits: state.rateHits ?? 1 }], rowCount: 1 };
    }
    if (sql.includes('FROM ai.bindings')) {
      return { rows: state.binding ? [state.binding] : [], rowCount: state.binding ? 1 : 0 };
    }
    if (sql.includes('FROM ai.providers WHERE code = $1')) {
      const code = String(params[0] ?? '');
      const p = state.providers[code];
      return { rows: p ? [p] : [], rowCount: p ? 1 : 0 };
    }
    if (sql.includes('INSERT INTO ai.invocations')) {
      state.invocations.push(params);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO ai.audit_outbox')) {
      state.audits.push(params);
      return { rows: [{ id: 1 }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  return {
    query: vi.fn((sql: string, params?: unknown[]) => execSql(sql, params)),
    connect: vi.fn(async () => ({
      query: vi.fn((sql: string, params?: unknown[]) => execSql(sql, params)),
      release: vi.fn()
    }))
  } as unknown as pg.Pool;
}

function makeMockIamPool(userId: string): pg.Pool {
  const now = Date.now();
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM iam.sessions s JOIN iam.users u')) {
        return {
          rows: [
            {
              session_id: '00000000-0000-4000-8000-000000000099',
              user_id: userId,
              username: 'dm1',
              display_name: 'DM',
              preferred_locale: 'en',
              status: 'ACTIVE',
              mfa_verified_at: new Date(now - 10_000),
              totp_enrolled_at: new Date(now - 60_000),
              must_change_password: false,
              revoked_at: null,
              idle_expires_at: new Date(now + 600_000),
              absolute_expires_at: new Date(now + 3_600_000),
              last_seen_at: new Date(now - 5_000)
            }
          ],
          rowCount: 1
        };
      }
      if (sql.includes('FROM iam.role_assignments')) {
        return {
          rows: [{ role: 'DISTRICT_MAGISTRATE', node_id: 'D144', path: 'IN.UP.D144', acting_for: null }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    }),
    connect: vi.fn()
  } as unknown as pg.Pool;
}

function makeStubDeps(cfg: Config, overrides: { pools?: Partial<Pools>; policy?: Partial<PolicyService> } = {}): AppDeps {
  const noopPool = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })), connect: vi.fn() } as unknown as pg.Pool;
  const pools = Object.fromEntries(
    ['platform', 'iam', 'audit', 'registry', 'citizen', 'org', 'intake', 'case', 'accountability', 'media', 'notify', 'consent', 'appeal', 'ai', 'integ', 'agg', 'mover', 'hub', 'bridge', 'geo', 'party', 'mcc', 'gov', 'forum', 'learn', 'works', 'audit_ground', 'integrity', 'emergency', 'dropbox', 'files', 'vault', 'poll', 'pub', 'channel', 'intel', 'crisis']
      .map((k) => [k, (overrides.pools as Record<string, pg.Pool> | undefined)?.[k] ?? noopPool])
  ) as unknown as Pools;

  const policy = {
    decide: () => ({ decision: 'ALLOW', available: true, trace: [] }),
    pathOf: (id: string) => (id === 'D144' ? ['IN', 'UP', 'D144'] : ['IN']),
    subtree: (id: string) => [id],
    ...overrides.policy
  } as unknown as PolicyService;

  const otpSender: OtpSender = { send: vi.fn(async () => undefined) };
  return {
    cfg,
    log: quietLog,
    pools,
    policy,
    ring: buildKeyRing(cfg.FIELD_ENCRYPTION_KEYS, cfg.FIELD_ENCRYPTION_ACTIVE_KEY),
    otpSender
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Layer 2: API Gateway, Contract, Security Headers & Fuzz Testing', () => {
  it('enforces fail-closed access metadata guard (NP-CFG-0004) when registering unguarded routes', async () => {
    const deps = makeStubDeps(testConfig());
    await expect(
      buildApp(deps, (app) => {
        app.get('/api/v1/unguarded', async () => ({ ok: true }));
      })
    ).rejects.toMatchObject({ code: 'NP-CFG-0004' });
  });

  it('sets strict CSP, HSTS, CORP, Cache-Control, request-id sanitization, and 404 JSON envelope', async () => {
    const deps = makeStubDeps(testConfig({ COOKIE_SECURE: 'true', PUBLIC_ORIGIN: 'https://pulse.example.gov.in' }));
    const app = await buildApp(deps, (a) => {
      registerOpenApi(a, { version: '2.0.0' });
      a.get('/api/v1/ping', { config: { access: { kind: 'public' } } }, async () => ({ ok: true }));
      a.post(
        '/api/v1/strict-echo',
        {
          config: { access: { kind: 'public' } },
          schema: { body: z.object({ id: z.string().uuid(), count: z.number().int().min(1).max(10) }).strict() }
        },
        async (req) => req.body
      );
    });

    const ok = await app.inject({ method: 'GET', url: '/api/v1/ping', headers: { 'x-request-id': 'bad id with \r\n spaces' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-security-policy']).toContain("default-src 'none'");
    expect(ok.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(ok.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(ok.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(ok.headers['cache-control']).toBe('no-store');
    // Invalid request-id was replaced with a generated UUID
    expect(ok.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/i);

    // Preserves valid upstream x-request-id
    const validId = await app.inject({ method: 'GET', url: '/api/v1/ping', headers: { 'x-request-id': 'nginx-req-12345678' } });
    expect(validId.headers['x-request-id']).toBe('nginx-req-12345678');

    // OpenAPI 3.1 contract check
    const spec = (await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).json();
    expect(spec.openapi).toMatch(/^3\.1/);
    expect(spec.paths['/api/v1/strict-echo'].post['x-np-access']).toBe('public');
    expect(spec.paths['/api/v1/strict-echo'].post.requestBody.content['application/json'].schema.additionalProperties).toBe(false);

    // Unknown route / path traversal URL returns structured 404 NP-HTTP-0001, zero stack trace
    const notFound = await app.inject({ method: 'GET', url: '/api/v1/../../etc/passwd' });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NP-HTTP-0001');
    expect(notFound.body).not.toContain('at Object');

    await app.close();
  });

  it('rejects fuzz/negative payloads cleanly (413, 415, 400 malformed JSON, .strict() unknown keys, CSRF origin mismatch)', async () => {
    const deps = makeStubDeps(testConfig({ PUBLIC_ORIGIN: 'https://portal.gov.in' }));
    const app = await buildApp(deps, (a) => {
      a.post(
        '/api/v1/fuzz',
        {
          config: { access: { kind: 'public' } },
          schema: { body: z.object({ note: z.string().min(1).max(200), qty: z.number().int().min(1) }).strict() }
        },
        async (req) => req.body
      );
      a.post('/api/v1/protected', { config: { access: { kind: 'session' } } }, async () => ({ ok: true }));
    });

    // 1. Oversized > 64KB body -> 413 NP-HTTP-0002
    const huge = await app.inject({
      method: 'POST', url: '/api/v1/fuzz', headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ note: 'A'.repeat(70_000), qty: 1 })
    });
    expect(huge.statusCode).toBe(413);
    expect(huge.json().error.code).toBe('NP-HTTP-0002');

    // 2. Unsupported content type -> 415 NP-HTTP-0003
    const badMime = await app.inject({
      method: 'POST', url: '/api/v1/fuzz', headers: { 'content-type': 'application/xml' }, payload: '<xml/>'
    });
    expect(badMime.statusCode).toBe(415);
    expect(badMime.json().error.code).toBe('NP-HTTP-0003');

    // 3. Truncated / malformed JSON -> 400 NP-HTTP-0004
    const badJson = await app.inject({
      method: 'POST', url: '/api/v1/fuzz', headers: { 'content-type': 'application/json' }, payload: '{"note": "unclosed'
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json().error.code).toBe('NP-HTTP-0004');

    // 4. Extra keys & prototype keys rejected cleanly by .strict() -> 400 NP-VAL-0001
    const fuzzPayload = await app.inject({
      method: 'POST', url: '/api/v1/fuzz',
      headers: { 'content-type': 'application/json', 'accept-language': 'hi' },
      payload: '{"note":"water issue","qty":1,"extraField":"unexpected"}'
    });
    expect(fuzzPayload.statusCode).toBe(400);
    expect(fuzzPayload.json().error.code).toBe('NP-VAL-0001');
    expect(fuzzPayload.body).not.toContain('water issue');

    const protoPayload = await app.inject({
      method: 'POST', url: '/api/v1/fuzz',
      headers: { 'content-type': 'application/json', 'accept-language': 'hi' },
      payload: '{"note":"water issue","qty":1,"constructor":{"polluted":true}}'
    });
    expect(protoPayload.statusCode).toBe(400);
    expect(protoPayload.json().error.code).toBe('NP-VAL-0001');

    // 5. Foreign Origin / cross-site Sec-Fetch-Site rejected by CSRF guard -> 403 NP-CSRF-0002
    const foreignOrigin = await app.inject({
      method: 'POST', url: '/api/v1/fuzz', headers: { origin: 'https://evil.attacker', 'content-type': 'application/json' },
      payload: { note: 'hi', qty: 1 }
    });
    expect(foreignOrigin.statusCode).toBe(403);
    expect(foreignOrigin.json().error.code).toBe('NP-CSRF-0002');

    const crossSite = await app.inject({
      method: 'POST', url: '/api/v1/fuzz', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      payload: { note: 'hi', qty: 1 }
    });
    expect(crossSite.statusCode).toBe(403);
    expect(crossSite.json().error.code).toBe('NP-CSRF-0002');

    // 6. Unauthenticated session route returns 401 NP-AUTH-0001
    const noAuth = await app.inject({ method: 'POST', url: '/api/v1/protected', payload: {} });
    expect(noAuth.statusCode).toBe(401);
    expect(noAuth.json().error.code).toBe('NP-AUTH-0001');

    await app.close();
  });

  it('enforces per-IP MemoryRateLimiter quotas and recovers after the window elapses', () => {
    vi.useFakeTimers();
    const limiter = new MemoryRateLimiter(3, 60_000);
    expect(limiter.hit('10.0.0.1')).toBe(true);
    expect(limiter.hit('10.0.0.1')).toBe(true);
    expect(limiter.hit('10.0.0.1')).toBe(true);
    expect(limiter.hit('10.0.0.1')).toBe(false);
    expect(limiter.hit('10.0.0.2')).toBe(true);
    vi.advanceTimersByTime(61_000);
    expect(limiter.hit('10.0.0.1')).toBe(true);
    vi.useRealTimers();
  });
});

describe('Layer 2/3: AI Gateway Resilience, 429/5xx Fallback, Timeout & Truncated Response Handling', () => {
  const primaryProvider: ProviderRow = {
    code: 'ext_primary', name: 'Primary LLM', model_class: 'LLM', protocol: 'OPENAI_COMPATIBLE',
    endpoint: 'https://llm.primary.test/v1', model: 'civic-7b', hosted_in_india: true, key_env: null, enabled: true
  };
  const backupProvider: ProviderRow = {
    code: 'ext_backup', name: 'Backup LLM', model_class: 'SLM', protocol: 'OPENAI_COMPATIBLE',
    endpoint: 'https://llm.backup.test/v1', model: 'civic-3b', hosted_in_india: true, key_env: null, enabled: true
  };
  const localProvider: ProviderRow = {
    code: 'local_rules', name: 'Built-in rules', model_class: 'SLM', protocol: 'LOCAL_RULES',
    endpoint: null, model: 'rules-v1', hosted_in_india: true, key_env: null, enabled: true
  };

  it('falls back cleanly from HTTP 429 primary LLM to backup HTTPS provider and enforces 8k char truncation', async () => {
    const token = 'unit-fallback-429';
    const csrf = csrfFor(token);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '  WATER  ' } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const invocations: unknown[][] = [];
    const audits: unknown[][] = [];
    const aiPool = makeMockAiPool({
      providers: { ext_primary: primaryProvider, ext_backup: backupProvider },
      binding: { node_id: 'D144', feature: 'intake.classify', provider_code: 'ext_primary', fallback_code: 'ext_backup', max_output_tokens: 64, change_request_id: null, updated_at: new Date().toISOString() },
      invocations, audits
    });

    const app = await buildApp(
      makeStubDeps(testConfig(), { pools: { ai: aiPool, iam: makeMockIamPool('00000000-0000-4000-8000-000000000001') } }),
      (a, d) => {
        registerAiRoutes(a, d);
      }
    );
    const res = await app.inject({
      method: 'POST', url: '/api/v1/ai/invoke',
      headers: { cookie: `np_session=${token}`, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      payload: { feature: 'intake.classify', nodeId: 'D144', text: 'Tap water broken since Tuesday' }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ answer: 'WATER', outcome: 'FALLBACK', provider: { code: 'ext_backup' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await app.close();

    // Test direct callProvider 8000-char cap on oversized upstream completion
    const fetchMock2 = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'A'.repeat(10_500) } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock2);
    const truncated = await callProvider(backupProvider, aiFeature('case.summarise')!, { kind: 'TEXT', text: 'drain blocked' }, { allowedHosts: ['llm.backup.test'], timeoutMs: 1000, maxOutputTokens: 64, env: {} });
    expect(truncated.length).toBe(8000);
  });

  it('maps aborted timeouts, 503 server errors, and mid-stream malformed JSON to NP-AI-0002 without leaking details', async () => {
    const timeoutErr = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(timeoutErr)
      .mockResolvedValueOnce(new Response('service unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('{"choices":[{"message":{"content":"partial', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const feat = aiFeature('intake.classify')!;
    const opts = { allowedHosts: ['llm.primary.test'], timeoutMs: 50, maxOutputTokens: 32, env: {} };
    await expect(callProvider(primaryProvider, feat, { kind: 'TEXT', text: 'road broken' }, opts)).rejects.toMatchObject({ code: 'NP-AI-0002', detail: { reason: 'timeout' } });
    await expect(callProvider(primaryProvider, feat, { kind: 'TEXT', text: 'road broken' }, opts)).rejects.toMatchObject({ code: 'NP-AI-0002', detail: { reason: 'HTTP 503' } });
    await expect(callProvider(primaryProvider, feat, { kind: 'TEXT', text: 'road broken' }, opts)).rejects.toMatchObject({ code: 'NP-AI-0002', detail: { reason: 'empty answer' } });
    await expect(callProvider(primaryProvider, feat, { kind: 'TEXT', text: 'road broken' }, opts)).rejects.toMatchObject({ code: 'NP-AI-0002', detail: { reason: 'empty answer' } });
  });

  it('invokes primary -> fallback chain inside registerAiRoutes and records metadata without storing prompts', async () => {
    const token = 'unit-session-token';
    const csrf = csrfFor(token);
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('upstream 502', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);

    const invocations: unknown[][] = [];
    const audits: unknown[][] = [];
    const aiPool = makeMockAiPool({
      providers: { ext_primary: primaryProvider, local_rules: localProvider },
      binding: { node_id: 'D144', feature: 'intake.classify', provider_code: 'ext_primary', fallback_code: 'local_rules', max_output_tokens: 64, change_request_id: null, updated_at: new Date().toISOString() },
      invocations, audits
    });
    const deps = makeStubDeps(testConfig(), { pools: { ai: aiPool, iam: makeMockIamPool('00000000-0000-4000-8000-000000000011') } });
    const app = await buildApp(deps, (a, d) => {
      registerAiRoutes(a, d);
    });

    const res = await app.inject({
      method: 'POST', url: '/api/v1/ai/invoke',
      headers: { cookie: `np_session=${token}`, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      payload: { feature: 'intake.classify', nodeId: 'D144', text: 'Streetlight broken for 4 days near 9876543210' }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ answer: 'STREETLIGHT', suggestion: true, outcome: 'FALLBACK', scrubbed: ['PHONE'], provider: { code: 'local_rules' } });
    // Verify invocation log and audit entry contain NO raw user prompt text
    expect(JSON.stringify(invocations)).not.toContain('9876543210');
    expect(JSON.stringify(invocations)).not.toContain('Streetlight broken');
    expect(JSON.stringify(audits)).not.toContain('Streetlight broken');

    // Validate audio endpoint rejects malformed/small audio payloads
    const badAudio = await app.inject({
      method: 'POST', url: '/api/v1/ai/transcribe?nodeId=D144',
      headers: { cookie: `np_session=${token}`, 'x-csrf-token': csrf, 'content-type': 'audio/webm' },
      payload: Buffer.alloc(16)
    });
    expect(badAudio.statusCode).toBe(400);
    expect(badAudio.json().error.code).toBe('NP-AI-0004');
    await app.close();
  });
});

describe('Layer 3: Orchestration Resilience & Fail-Closed Config Checks', () => {
  it('delivers, retries on 429 with exponential backoff, and dead-letters 4xx in deliverOutboundMovements', async () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const ring = buildKeyRing([`v1:${keyBase64()}`], 'v1');
    const makeRow = (id: string, idem: string, attempts: number) => {
      const env = encryptEnvelope(ring, 'M2', idem, { hello: id }, privateKey);
      return {
        id, contract_id: 'M2', sender_pod: 'UP-144', receiver_pod: 'STATE-UP',
        receiver_url: 'https://hub.example.test/api/v1/mover/inbound', idempotency_key: idem,
        lineage_id: '00000000-0000-4000-8000-000000000101', payload_enc: env.payloadEnc,
        payload_hash: env.payloadHash, signature: env.signature,
        expires_at: new Date(Date.now() + 60_000).toISOString(), attempts
      };
    };

    const rows = [makeRow('00000000-0000-4000-8000-000000000001', 'idem-ack-123456', 0), makeRow('00000000-0000-4000-8000-000000000002', 'idem-429-123456', 1), makeRow('00000000-0000-4000-8000-000000000003', 'idem-403-123456', 0)];
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const pool = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        return { rows: [], rowCount: 1 };
      }),
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          queries.push({ sql, params });
          if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ ok: true }], rowCount: 1 };
          if (sql.includes('FROM mover.outbound o')) return { rows, rowCount: rows.length };
          return { rows: [], rowCount: 1 };
        }),
        release: vi.fn()
      }))
    } as unknown as pg.Pool;

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    const out = await deliverOutboundMovements(pool, ring, { allowedHosts: ['hub.example.test'], log: quietLog });
    expect(out).toEqual({ acked: 1, retried: 1, deadLettered: 1 });
    // Retry attempt 1 uses backoff 30 * 2^1 = 60 seconds
    const retryUpdate = queries.find((q) => q.sql.includes('make_interval'));
    expect(retryUpdate?.params).toEqual(['00000000-0000-4000-8000-000000000002', 60]);
    const dlInsert = queries.find((q) => q.sql.includes('INSERT INTO mover.dead_letters'));
    expect(dlInsert?.params?.[2]).toBe('POLICY');
  });

  it('refuses unsafe production configs via loadConfig without echoing secrets', () => {
    const secretVal = `v1:${keyBase64()}`;
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        COOKIE_SECURE: 'false',
        PUBLIC_ORIGIN: 'http://insecure.example.com',
        SMS_PROVIDER: 'console',
        MEDIA_SCANNER: 'none',
        FIELD_ENCRYPTION_KEYS: secretVal,
        FIELD_ENCRYPTION_ACTIVE_KEY: 'v1'
      })
    ).toThrowError(expect.objectContaining({ code: 'NP-CFG-0001' }));

    try {
      loadConfig({ NODE_ENV: 'production', FIELD_ENCRYPTION_KEYS: secretVal, FIELD_ENCRYPTION_ACTIVE_KEY: 'missing' });
    } catch (err) {
      expect(JSON.stringify(err)).not.toContain(secretVal);
    }
  });
});
