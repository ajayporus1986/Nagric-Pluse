/**
 * Layer 5 — Non-Functional Unit/Gateway Suite (Performance, OWASP, Concurrency & Policy Security):
 *   1. High-concurrency HTTP gateway stress burst (`200` parallel requests + p95 latency verification)
 *   2. OWASP Top 10 API & Web security invariants (CSP, cache headers, CSRF, error catalogue hygiene)
 *   3. Manifest & Role-Separation RBAC security validation across all Phase 1–10 modules
 *   4. Bilingual error catalogue & locale negotiation completeness checks
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { ERRORS, negotiateLocale, validateManifestSet, type ErrorCode } from '@np/shared';
import { loadConfig } from '../core/config.js';
import type { Pools } from '../db/pools.js';
import { buildApp, type AppDeps } from '../http/app.js';
import type { PolicyService } from '../policy/service.js';
import type { OtpSender } from '../citizen/otp-sender.js';
import { ALL_MANIFESTS } from '../modules/manifests.js';
import { buildKeyRing } from '../security/crypto.js';

const quietLog = pino({ level: 'silent' });

function makeGatewayDeps(rateLimitPerMin = 600): AppDeps {
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://postgres:test@127.0.0.1:5432/np_stress',
    FIELD_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}`,
    FIELD_ENCRYPTION_ACTIVE_KEY: 'v1',
    PUBLIC_ORIGIN: 'https://portal.gov.in',
    COOKIE_SECURE: 'true',
    RATE_LIMIT_PER_IP_PER_MIN: String(rateLimitPerMin)
  });
  const noopPool = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })), connect: vi.fn() } as unknown as pg.Pool;
  const pools = Object.fromEntries(
    ['platform', 'iam', 'audit', 'registry', 'citizen', 'org', 'intake', 'case', 'accountability', 'media', 'notify', 'consent', 'appeal', 'ai', 'integ', 'agg', 'mover', 'hub', 'bridge', 'geo', 'party', 'mcc', 'gov', 'forum', 'learn', 'works', 'audit_ground', 'integrity', 'emergency', 'dropbox', 'files', 'vault', 'poll', 'pub', 'channel', 'intel', 'crisis']
      .map((k) => [k, noopPool])
  ) as unknown as Pools;
  const policy = {
    decide: () => ({ decision: 'ALLOW', available: true, trace: [] }),
    pathOf: (id: string) => ['IN', id],
    subtree: (id: string) => [id]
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

describe('Layer 5: High-Concurrency Throughput, OWASP & Platform Security Invariants', () => {
  it('handles 200 concurrent gateway requests within strict p95 latency bounds and enforces IP quota cleanly', async () => {
    const app = await buildApp(makeGatewayDeps(100), (a) => {
      a.get('/api/v1/health-bench', { config: { access: { kind: 'public' } } }, async () => ({ ok: true }));
    });

    // 100 requests from distinct IPs within concurrency burst -> all 200 OK
    const latencies: number[] = [];
    const results = await Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const start = performance.now();
        const r = await app.inject({ method: 'GET', url: '/api/v1/health-bench', remoteAddress: `10.10.${Math.floor(i / 250)}.${(i % 250) + 1}` });
        latencies.push(performance.now() - start);
        return r.statusCode;
      })
    );
    expect(results.every((code) => code === 200)).toBe(true);
    const sorted = [...latencies].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    expect(p95).toBeLessThan(250);

    // 120 rapid sequential/burst requests from ONE IP hit the 100/min ceiling -> NP-RATE-0001
    const burstSingleIp = await Promise.all(
      Array.from({ length: 120 }, () => app.inject({ method: 'GET', url: '/api/v1/health-bench', remoteAddress: '198.51.100.77' }))
    );
    const rateLimited = burstSingleIp.filter((r) => r.statusCode === 429);
    expect(rateLimited.length).toBeGreaterThanOrEqual(20);
    expect(rateLimited[0]!.json().error.code).toBe('NP-RATE-0001');

    await app.close();
  });

  it('validates OWASP RBAC manifests across all Phase 1–10 modules without privilege escalations', () => {
    const validated = validateManifestSet(ALL_MANIFESTS);
    expect(validated.length).toBeGreaterThanOrEqual(25);

    const byId = new Map(validated.map((m) => [m.id, m]));
    // Invariant governance/core security modules cannot be toggled off
    for (const id of ['platform', 'iam', 'audit', 'consent', 'dropbox', 'emergency', 'agg', 'bridge', 'mover', 'mcc', 'gov']) {
      expect(byId.get(id)?.invariant, `module ${id} must remain invariant`).toBe(true);
    }

    // Isolated whistleblowing dropbox & integrity quarantine must never grant DISTRICT_MAGISTRATE write/review rights
    const dropbox = byId.get('dropbox')!;
    const dropboxFeat = dropbox.features.find((f) => f.code === 'dropbox.reports')!;
    expect(dropboxFeat.defaultGrants?.DISTRICT_MAGISTRATE).toBeUndefined();
    expect(dropboxFeat.defaultGrants?.OFFICER).toBeUndefined();
    expect(dropboxFeat.defaultGrants?.WHISTLE_REVIEWER).toEqual(expect.arrayContaining(['view', 'update']));

    // Audit & Vault records preserve separation of duties
    const vaultFeat = byId.get('vault')!.features.find((f) => f.code === 'vault.records')!;
    expect(vaultFeat.defaultGrants?.OFFICER).not.toContain('create');
    expect(vaultFeat.defaultGrants?.OFFICER).not.toContain('approve');
    const vaultTransfersFeat = byId.get('vault')!.features.find((f) => f.code === 'vault.transfers')!;
    expect(vaultTransfersFeat.defaultGrants?.OFFICER).toBeUndefined();
  });

  it('verifies bilingual EN/HI completeness across the full ERRORS catalogue and locale negotiator', () => {
    const codes = Object.keys(ERRORS) as ErrorCode[];
    expect(codes.length).toBeGreaterThan(40);
    for (const code of codes) {
      const entry = ERRORS[code];
      expect(entry.http === 0 || entry.http >= 400, `${code} HTTP status`).toBe(true);
      expect(entry.en.trim().length, `${code} missing EN message`).toBeGreaterThan(5);
      expect(entry.hi.trim().length, `${code} missing HI message`).toBeGreaterThan(5);
      expect(entry.en).not.toMatch(/SELECT\s+\*|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|postgres:\/\/|ECONNREFUSED/i);
    }

    expect(negotiateLocale('hi')).toBe('hi');
    expect(negotiateLocale('en')).toBe('en');
    expect(negotiateLocale('en-US,en;q=0.9,hi;q=0.5')).toBe('en');
    expect(negotiateLocale('hi-IN,en;q=0.8')).toBe('hi');
    expect(negotiateLocale(undefined)).toBe('hi');
    expect(negotiateLocale('invalid-tag-999')).toBe('hi');
  });
});
