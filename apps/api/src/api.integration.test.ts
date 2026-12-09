/**
 * End-to-end API tests against a real Postgres, using real per-module login
 * roles (so the least-privilege grants are exercised, not bypassed).
 *
 * Requires DATABASE_URL pointing at a superuser on a disposable server
 * (CI service container or local dev). Skipped otherwise.
 */
import { createHash, createHmac, createSign, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateManifestSet } from '@np/shared';
import { loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { createPools, closePools, type Pools } from './db/pools.js';
import { migrate } from './db/migrator.js';
import { buildApp, type App } from './http/app.js';
import { ALL_MANIFESTS } from './modules/manifests.js';
import { registerManifests } from './platform/registry.js';
import { PolicyService } from './policy/service.js';
import { registerRoutes } from './routes.js';
import { buildKeyRing, encryptField, hashPassword, sha256, type KeyRing } from './security/crypto.js';
import { assertOutboundAllowed, isBlockedAddress } from './security/outbound.js';
import { isApprovedLocalHost } from './ai/providers.js';
import { stripWebp } from './media/content.js';
import { belowK, coarseCoord } from './agg/privacy.js';
import { generateTotpSecret, totpAt } from './security/totp.js';
import {
  checkCaseloadAlerts, cleanupCitizen, cleanupIam, cleanupModuleRateLimits, deliverOutboundMovements,
  escalateOverdueCases, expireInterimCouncils, expireRecords, fireSlaAlerts, pushMonthlyRollup, relayAudit,
  rollupAggregates, rollupPersonMetrics, rollupProcessMetrics, signCheckpointIfDue, sweepBridgeUnanswered,
  sweepCaseTransfers, sweepClosureConfirmations, sweepExpiredCrises, sweepExpiredDebarments, sweepExpiredPolls,
  sweepOverduePromises, sweepQuestionDeadlines, sweepStaleConnectorRuns, sweepStaleMediaUploads,
  sweepUndeliverableNotifications
} from './worker/jobs.js';
import { aggCellLeafHash, batchSignMessage, merkleRoot } from './agg/merkle.js';
import { keyIdOf, signCheckpoint } from './audit/checkpoint.js';
import { mccBundleMessage } from './mcc/routes.js';
import { verifyLotDraw } from './gov/routes.js';
import { DEMO_CITIZENS } from './citizen/demo-otp.js';
import type { OtpSender } from './citizen/otp-sender.js';
import { seedDemoCitizens } from './scripts/seed-demo.js';
import { dispatchNotifications, enqueueNotifications, inQuietHours } from './notify/jobs.js';
import { solvePow } from './intake/limits.js';
import { CapturingSms } from './notify/sms.js';

/** Test-only OTP sender: records the last code per mobile instead of sending an SMS. */
class CapturingOtpSender implements OtpSender {
  readonly sent = new Map<string, string>();
  async send(mobile: string, otp: string): Promise<void> {
    this.sent.set(mobile, otp);
  }
}

const ADMIN_URL = process.env.DATABASE_URL;
const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../db/migrations');
const tag = `${process.pid}_${Date.now()}`;
const dbName = `np_api_${tag}`;
const PW = 'Correct-Horse-Battery-2026';

/** A non-invariant demo module so switching and kill switches can be tested. */
const DEMO = validateManifestSet([
  ...ALL_MANIFESTS,
  {
    id: 'demo', version: '1.0.0', name: { en: 'Demo', hi: 'डेमो' }, realm: 'GOVERNMENT',
    features: [{ code: 'demo.items', name: { en: 'Items', hi: 'वस्तुएँ' }, actions: ['view', 'create'], defaultGrants: { OBSERVER: ['view'] } }]
  }
]);

describe.skipIf(!ADMIN_URL)('API (integration)', () => {
  let admin: pg.Client;
  let ownerUrl: string;
  let roleUrl: (role: string) => string;
  let pools: Pools;
  let relayPool: pg.Pool;
  let policy: PolicyService;
  let app: App;
  let ring: KeyRing;
  let otpSender: CapturingOtpSender;
  const secrets = new Map<string, string>();
  const ids = new Map<string, string>();

  /** Creates a ready-to-use staff user (password set, authenticator enrolled) with roles. */
  async function seedUser(owner: pg.Client, username: string, roles: [string, string][]) {
    const secret = generateTotpSecret();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO iam.users (username, display_name, password_hash, must_change_password, totp_enrolled_at) VALUES ($1, $3, $2, false, now()) RETURNING id`,
      [username, await hashPassword(PW), username]
    );
    const id = r.rows[0]!.id;
    await owner.query('UPDATE iam.users SET totp_secret_enc = $2 WHERE id = $1', [id, encryptField(ring, secret, `iam.users.totp_secret:${id}`)]);
    for (const [role, node] of roles) await owner.query('INSERT INTO iam.role_assignments (user_id, role, node_id) VALUES ($1, $2, $3)', [id, role, node]);
    secrets.set(username, secret);
    ids.set(username, id);
  }

  /** Extracts the staff session cookie pair from a response. */
  function cookieOf(res: { headers: Record<string, unknown> }): string {
    return cookieNamed(res, 'np_session');
  }

  /** Extracts the citizen session cookie from a response. */
  function citizenCookieOf(res: { headers: Record<string, unknown> }): string {
    return cookieNamed(res, 'np_citizen');
  }

  function cookieNamed(res: { headers: Record<string, unknown> }, name: string): string {
    const raw = res.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : [raw];
    const c = list.find((x) => typeof x === 'string' && x.startsWith(`${name}=`)) as string;
    return c.split(';')[0]!;
  }

  /**
   * Full sign-in (password + TOTP) for a seeded user. Replay protection rejects a
   * second use of the same 30-second code, so the test clears the user's last-used
   * step first (tests sign the same user in several times within one window).
   */
  async function signIn(username: string): Promise<{ cookie: string; csrf: string }> {
    const o = new pg.Client({ connectionString: ownerUrl });
    await o.connect();
    await o.query('UPDATE iam.users SET totp_last_step = NULL WHERE username = $1', [username]);
    await o.end();
    const r1 = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password: PW } });
    expect(r1.statusCode, r1.body).toBe(200);
    const c1 = cookieOf(r1);
    const r2 = await app.inject({
      method: 'POST', url: '/api/v1/auth/mfa/verify', headers: { cookie: c1, 'x-csrf-token': r1.json().csrfToken },
      payload: { code: totpAt(secrets.get(username)!, Date.now()) }
    });
    expect(r2.statusCode, r2.body).toBe(200);
    return { cookie: cookieOf(r2), csrf: r2.json().csrfToken };
  }

  /** Authenticated request helper. */
  const call = (s: { cookie: string; csrf: string }, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie: s.cookie, 'x-csrf-token': s.csrf }, ...(payload !== undefined ? { payload: payload as object } : {}) });

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const u = new URL(ADMIN_URL!);
    u.pathname = `/${dbName}`;
    ownerUrl = u.toString();
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await migrate(owner, MIGRATIONS);

    // Real login roles per module, each inheriting only its group role.
    const loginPw = randomBytes(12).toString('hex');
    for (const [suffix, group] of [
      ['platform', 'np_platform_rw'], ['iam', 'np_iam_rw'], ['audit', 'np_audit_reader'], ['relay', 'np_audit_relay'],
      ['registry', 'np_registry_rw'], ['citizen', 'np_citizen_rw'], ['org', 'np_org_rw'], ['intake', 'np_intake_rw'], ['case', 'np_case_rw'],
      ['accountability', 'np_accountability_rw'], ['media', 'np_media_rw'], ['notify', 'np_notify_rw'], ['consent', 'np_consent_rw'], ['appeal', 'np_appeal_rw'], ['ai', 'np_ai_rw'], ['integ', 'np_integ_rw'], ['agg', 'np_agg_rw'], ['mover', 'np_mover_rw'], ['hub', 'np_hub_rw'], ['bridge', 'np_bridge_rw'], ['geo', 'np_geo_rw'], ['party', 'np_party_rw'], ['mcc', 'np_mcc_rw'], ['gov', 'np_gov_rw'], ['forum', 'np_forum_rw'], ['learn', 'np_learn_rw'], ['works', 'np_works_rw'], ['audit_ground', 'np_audit_ground_rw'], ['integrity', 'np_integrity_rw'], ['emergency', 'np_emergency_rw'], ['dropbox', 'np_dropbox_rw'], ['files', 'np_files_rw'], ['vault', 'np_vault_rw'], ['poll', 'np_poll_rw'], ['pub', 'np_pub_rw'], ['channel', 'np_channel_rw'], ['intel', 'np_intel_rw'], ['crisis', 'np_crisis_rw'],
      ['business', 'np_business_rw'], ['crime', 'np_crime_rw'], ['judiciary', 'np_judiciary_rw']
    ]) {
      await admin.query(`CREATE ROLE np_t_${suffix}_${tag} LOGIN PASSWORD '${loginPw}' IN ROLE ${group}`);
    }
    roleUrl = (suffix: string) => {
      const x = new URL(ownerUrl);
      x.username = `np_t_${suffix}_${tag}`;
      x.password = loginPw;
      return x.toString();
    };

    ring = buildKeyRing([`v1:${randomBytes(32).toString('base64')}`], 'v1');
    await owner.query(`INSERT INTO platform.scope_nodes (id, parent_id, level, lgd_code, name_en, name_hi) VALUES
      ('IN', NULL, 'NATION', NULL, 'India', 'भारत'), ('UP', 'IN', 'STATE', '9', 'Uttar Pradesh', 'उत्तर प्रदेश'),
      ('D144', 'UP', 'DISTRICT', '144', 'Gautam Buddha Nagar', 'गौतम बुद्ध नगर'),
      ('SUB_A', 'D144', 'SUBDISTRICT', NULL, 'Tehsil A', 'तहसील ए'), ('SUB_B', 'D144', 'SUBDISTRICT', NULL, 'Tehsil B', 'तहसील बी')`);
    // F97 proof of work is exercised in its own test; elsewhere anonymous filing runs without it.
    await owner.query(`UPDATE platform.volume_limits SET value = 0 WHERE code = 'ANON_POW'`);
    for (const g of ['gov1', 'gov2', 'gov3']) await seedUser(owner, g, [['REALM_GOVERNOR', 'D144']]);
    await seedUser(owner, 'natgov1', [['REALM_GOVERNOR', 'IN']]);
    await seedUser(owner, 'natgov2', [['REALM_GOVERNOR', 'IN']]);
    await seedUser(owner, 'natgov3', [['REALM_GOVERNOR', 'IN']]);
    await seedUser(owner, 'sre1', [['PLATFORM_OPERATOR', 'D144']]);
    await seedUser(owner, 'obs1', [['OBSERVER', 'D144']]);
    await seedUser(owner, 'clerk1', [['OFFICER', 'SUB_A']]);
    await seedUser(owner, 'dm1', [['DISTRICT_MAGISTRATE', 'D144']]);
    await seedUser(owner, 'clerk2', [['OFFICER', 'SUB_A']]);
    await seedUser(owner, 'depthead1', [['DEPARTMENT_HEAD', 'D144']]);
    await seedUser(owner, 'reviewer1', [['INTEGRITY_REVIEWER', 'D144']]);
    await seedUser(owner, 'state1', [['STATE_LEADERSHIP', 'UP']]);
    await seedUser(owner, 'nat1', [['NATIONAL_LEADERSHIP', 'IN']]);
    await seedUser(owner, 'ohead1', [['OFFICE_HEAD', 'SUB_A']]);
    await seedUser(owner, 'dpo1', [['DATA_PROTECTION_OFFICER', 'D144']]);
    // A second Data Protection Officer: crypto-shredding needs an independent
    // approver, so one DPO alone cannot exercise the flow.
    await seedUser(owner, 'dpo2', [['DATA_PROTECTION_OFFICER', 'D144']]);
    await seedUser(owner, 'eo1', [['ELECTION_OFFICER', 'D144']]);
    await seedUser(owner, 'ea1', [['ELECTION_APPROVER', 'D144']]);
    await seedUser(owner, 'rep1', [['ELECTED_REPRESENTATIVE', 'SUB_A']]);
    await seedUser(owner, 'mod1', [['MODERATOR', 'D144']]);
    await seedUser(owner, 'mod2', [['MODERATOR', 'D144']]);
    await seedUser(owner, 'padmin1', [['PARTY_UNIT_ADMIN', 'D144']]);
    await seedUser(owner, 'pwork1', [['PARTY_WORKER', 'SUB_A']]);
    await seedUser(owner, 'council1', [['COUNCIL_MEMBER', 'D144']]);
    await seedUser(owner, 'whistle1', [['WHISTLE_REVIEWER', 'D144']]);
    await seedUser(owner, 'pollrev1', [['POLL_REVIEWER', 'D144']]);
    await owner.end();

    const cfg = loadConfig({
      NODE_ENV: 'test', LOG_LEVEL: (process.env.TEST_LOG_LEVEL as string) ?? 'fatal', PUBLIC_ORIGIN: 'http://localhost:5173', COOKIE_SECURE: 'false',
      DATABASE_URL_PLATFORM: roleUrl('platform'), DATABASE_URL_IAM: roleUrl('iam'), DATABASE_URL_AUDIT: roleUrl('audit'), DATABASE_URL_REGISTRY: roleUrl('registry'),
      DATABASE_URL_CITIZEN: roleUrl('citizen'), DATABASE_URL_ORG: roleUrl('org'), DATABASE_URL_INTAKE: roleUrl('intake'), DATABASE_URL_CASE: roleUrl('case'),
      DATABASE_URL_ACCOUNTABILITY: roleUrl('accountability'), DATABASE_URL_MEDIA: roleUrl('media'), DATABASE_URL_NOTIFY: roleUrl('notify'), DATABASE_URL_CONSENT: roleUrl('consent'), DATABASE_URL_APPEAL: roleUrl('appeal'), DATABASE_URL_AI: roleUrl('ai'), DATABASE_URL_INTEG: roleUrl('integ'), DATABASE_URL_AGG: roleUrl('agg'), DATABASE_URL_MOVER: roleUrl('mover'), DATABASE_URL_HUB: roleUrl('hub'), DATABASE_URL_BRIDGE: roleUrl('bridge'), DATABASE_URL_GEO: roleUrl('geo'), DATABASE_URL_PARTY: roleUrl('party'), DATABASE_URL_MCC: roleUrl('mcc'), DATABASE_URL_GOV: roleUrl('gov'), DATABASE_URL_FORUM: roleUrl('forum'), DATABASE_URL_LEARN: roleUrl('learn'), DATABASE_URL_WORKS: roleUrl('works'), DATABASE_URL_AUDIT_GROUND: roleUrl('audit_ground'), DATABASE_URL_INTEGRITY: roleUrl('integrity'), DATABASE_URL_EMERGENCY: roleUrl('emergency'), DATABASE_URL_DROPBOX: roleUrl('dropbox'), DATABASE_URL_FILES: roleUrl('files'), DATABASE_URL_VAULT: roleUrl('vault'), DATABASE_URL_POLL: roleUrl('poll'), DATABASE_URL_PUB: roleUrl('pub'), DATABASE_URL_CHANNEL: roleUrl('channel'), DATABASE_URL_INTEL: roleUrl('intel'), DATABASE_URL_CRISIS: roleUrl('crisis'),
      DATABASE_URL_BUSINESS: roleUrl('business'), DATABASE_URL_CRIME: roleUrl('crime'), DATABASE_URL_JUDICIARY: roleUrl('judiciary'),
      FIELD_ENCRYPTION_KEYS: `v1:${ring.keys.get('v1')!.toString('base64')}`, FIELD_ENCRYPTION_ACTIVE_KEY: 'v1',
      MEDIA_DIR: mkdtempSync(path.join(tmpdir(), 'np-media-')),
      // The suite sends thousands of requests from one address within a minute; per-feature limits are tested explicitly.
      RATE_LIMIT_PER_IP_PER_MIN: '100000'
    });
    const log = createLogger('api-test', cfg.LOG_LEVEL);
    pools = createPools(cfg, log);
    relayPool = new pg.Pool({ connectionString: roleUrl('relay'), max: 2 });
    // Dropping the database at teardown terminates idle connections; that is expected, not a failure.
    relayPool.on('error', () => undefined);
    await registerManifests(pools.platform, DEMO, log);
    policy = new PolicyService(pools.platform, cfg.db.platform, log);
    await policy.start();
    otpSender = new CapturingOtpSender();
    app = await buildApp({ cfg, log, pools, policy, ring, otpSender }, registerRoutes);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await policy?.stop();
    if (pools) await closePools(pools);
    await relayPool?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    for (const s of ['platform', 'iam', 'audit', 'relay', 'registry', 'citizen', 'org', 'intake', 'case', 'accountability', 'media', 'notify', 'consent', 'appeal', 'ai', 'integ', 'agg', 'mover', 'hub', 'bridge', 'geo', 'party', 'mcc', 'gov', 'forum', 'learn', 'works', 'audit_ground', 'integrity', 'emergency', 'dropbox', 'files', 'vault', 'poll', 'pub', 'channel', 'intel', 'crisis', 'business', 'crime', 'judiciary']) await admin.query(`DROP ROLE IF EXISTS np_t_${s}_${tag}`);
    await admin.end();
  });

  it('serves health and readiness with every module role connected', async () => {
    expect((await app.inject('/healthz')).json()).toEqual({ status: 'ok' });
    const r = await app.inject('/readyz');
    expect(r.statusCode, r.body).toBe(200);
  });

  it('refuses to register a route without an access declaration', async () => {
    const log = createLogger('x', 'fatal');
    await expect(
      buildApp({ cfg: loadConfig({ NODE_ENV: 'test', DATABASE_URL: ownerUrl, PUBLIC_ORIGIN: 'http://x.test', FIELD_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}`, FIELD_ENCRYPTION_ACTIVE_KEY: 'v1' }), log, pools, policy, ring, otpSender }, (a) => {
        a.get('/oops', async () => 'x');
      })
    ).rejects.toMatchObject({ code: 'NP-CFG-0004' });
  });

  it('returns catalogue error codes with request ids', async () => {
    const r = await app.inject('/api/v1/nope');
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toMatchObject({ code: 'NP-HTTP-0001' });
    expect(r.json().error.requestId).toBe(r.headers['x-request-id']);
    const v = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: '' } });
    expect(v.json().error.code).toBe('NP-VAL-0001');
    expect(v.json().error.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'username' }), expect.objectContaining({ path: 'password' })]));
    const hi = await app.inject({ url: '/api/v1/modules?nodeId=D144', headers: { 'accept-language': 'hi-IN' } });
    expect(hi.json().error).toMatchObject({ code: 'NP-AUTH-0001', message: 'कृपया साइन इन करें।' });
  });

  it('walks a new account through password change, authenticator enrolment and verification', async () => {
    const s = await signIn('gov1');
    const created = await call(s, 'POST', '/api/v1/users', { nodeId: 'D144', username: 'newuser', displayName: 'नया उपयोगकर्ता' });
    expect(created.statusCode, created.body).toBe(201);
    ids.set('newuser', created.json().id);
    const otp = created.json().oneTimePassword as string;

    const l = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'newuser', password: otp } });
    expect(l.json().next).toBe('CHANGE_PASSWORD');
    const c = { cookie: cookieOf(l), csrf: l.json().csrfToken };
    // Nothing else is reachable until the flow completes.
    expect((await call(c, 'GET', '/api/v1/capabilities?nodeId=D144')).json().error.code).toBe('NP-AUTH-0005');
    expect((await call(c, 'POST', '/api/v1/auth/password', { currentPassword: otp, newPassword: 'short' })).json().error.code).toBe('NP-AUTH-0006');
    const pw = await call(c, 'POST', '/api/v1/auth/password', { currentPassword: otp, newPassword: PW });
    expect(pw.json().next).toBe('MFA_ENROLL');
    const start = await call(c, 'POST', '/api/v1/auth/mfa/enroll/start');
    expect(start.json().qrDataUrl).toMatch(/^data:image\/png;base64,/);
    secrets.set('newuser', start.json().secret);
    expect((await call(c, 'POST', '/api/v1/auth/mfa/enroll/confirm', { code: '000000' })).json().error.code).toBe('NP-MFA-0003');
    const ok = await call(c, 'POST', '/api/v1/auth/mfa/enroll/confirm', { code: totpAt(start.json().secret, Date.now()) });
    expect(ok.json().next).toBe('READY');
    // The pre-MFA session token is dead; the upgraded one works.
    expect((await call(c, 'GET', '/api/v1/auth/session')).json().error.code).toBe('NP-SESS-0002');
    const s2 = await call({ cookie: cookieOf(ok), csrf: ok.json().csrfToken }, 'GET', '/api/v1/auth/session');
    expect(s2.json().next).toBe('READY');
  });

  it('rate-limits repeated failed sign-ins per account', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'obs1', password: 'wrong-password!' } })).statusCode;
    }
    expect(last).toBe(429);
    await admin.query('SELECT 1'); // keep connection alive
    const o = new pg.Client({ connectionString: ownerUrl });
    await o.connect();
    await o.query('DELETE FROM iam.rate_limits');
    await o.query('UPDATE iam.users SET failed_logins = 0, locked_until = NULL');
    await o.end();
  });

  it('rejects a reused authenticator code (replay)', async () => {
    await signIn('gov3');
    const l = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'gov3', password: PW } });
    const again = await app.inject({
      method: 'POST', url: '/api/v1/auth/mfa/verify', headers: { cookie: cookieOf(l), 'x-csrf-token': l.json().csrfToken },
      payload: { code: totpAt(secrets.get('gov3')!, Date.now()) }
    });
    expect(again.json().error.code).toBe('NP-MFA-0003');
  });

  it('enforces CSRF tokens and same-origin requests', async () => {
    const s = await signIn('gov2');
    const noCsrf = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: s.cookie } });
    expect(noCsrf.json().error.code).toBe('NP-CSRF-0001');
    const foreign = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, origin: 'https://evil.example' } });
    expect(foreign.json().error.code).toBe('NP-CSRF-0002');
  });

  it('applies role permissions per scope', async () => {
    const obs = await signIn('obs1');
    expect((await call(obs, 'GET', '/api/v1/change-requests?nodeId=D144')).statusCode).toBe(200);
    const create = await call(obs, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'MODULE_SETTING', payload: { moduleId: 'demo', state: 'DISABLED' }, reason: 'observer should not be able to do this' });
    expect(create.json().error.code).toBe('NP-POL-0001');
    // Observer at D144 cannot see above its scope.
    expect((await call(obs, 'GET', '/api/v1/change-requests?nodeId=UP')).json().error.code).toBe('NP-POL-0001');
    const caps = (await call(obs, 'GET', '/api/v1/capabilities?nodeId=SUB_A')).json().capabilities;
    expect(caps['demo.items']).toEqual({ view: 'ALLOW' });
  });

  it('runs a quorum change request with impact preview, and switches a module off below the district', async () => {
    const g1 = await signIn('gov3');
    const g2 = await signIn('gov2');
    const p = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'SUB_A', kind: 'MODULE_SETTING', payload: { moduleId: 'demo', state: 'DISABLED' }, reason: 'pilot paused in tehsil A' });
    expect(p.statusCode, p.body).toBe(201);
    expect(p.json().impact.lines).toEqual([{ featureCode: 'demo.items', from: true, to: false, nodes: 1, sample: ['SUB_A'] }]);
    const id = p.json().id as string;
    // Duplicate pending proposal for the same target is refused.
    const dup = await call(g2, 'POST', '/api/v1/change-requests', { nodeId: 'SUB_A', kind: 'MODULE_SETTING', payload: { moduleId: 'demo', state: 'ENABLED' }, reason: 'conflicting proposal here' });
    expect(dup.json().error.code).toBe('NP-CR-0009');
    expect((await call(g1, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' })).json().error.code).toBe('NP-CR-0003');
    const v = await call(g2, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' });
    expect(v.json().status, v.body).toBe('APPLIED');
    const mods = (await call(g1, 'GET', '/api/v1/modules?nodeId=SUB_A')).json().modules;
    expect(mods.find((m: { id: string }) => m.id === 'demo').features[0].available).toBe(false);
    const sibling = (await call(g1, 'GET', '/api/v1/modules?nodeId=SUB_B')).json().modules;
    expect(sibling.find((m: { id: string }) => m.id === 'demo').features[0].available).toBe(true);
    const obs = await signIn('obs1');
    expect((await call(obs, 'GET', '/api/v1/capabilities?nodeId=SUB_A')).json().capabilities['demo.items']).toBeUndefined();
  });

  it('refuses to switch off protected modules and self-concerning changes', async () => {
    const g = await signIn('gov1');
    const inv = await call(g, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'MODULE_SETTING', payload: { moduleId: 'audit', state: 'DISABLED' }, reason: 'trying to turn off audit' });
    expect(inv.json().error.code).toBe('NP-CR-0006');
    const self = await call(g, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'ROLE_GRANT', payload: { userId: ids.get('gov1'), role: 'OBSERVER' }, reason: 'granting myself more power' });
    expect(self.json().error.code).toBe('NP-CR-0004');
    const lvl = await call(g, 'POST', '/api/v1/change-requests', { nodeId: 'SUB_A', kind: 'ROLE_GRANT', payload: { userId: ids.get('newuser'), role: 'DISTRICT_MAGISTRATE' }, reason: 'DM only at district level' });
    expect(lvl.json().error.code).toBe('NP-SCOPE-0002');
  });

  it('grants a role by quorum and resets credentials by quorum', async () => {
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    const grant = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'ROLE_GRANT', payload: { userId: ids.get('newuser'), role: 'OBSERVER' }, reason: 'new district observer' });
    expect(grant.statusCode, grant.body).toBe(201);
    expect((await call(g2, 'POST', `/api/v1/change-requests/${grant.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    const nu = await signIn('newuser');
    expect((await call(nu, 'GET', '/api/v1/capabilities?nodeId=D144')).json().capabilities['audit.ledger']).toEqual({ view: 'ALLOW_AUDITED', special: 'ALLOW_AUDITED' });

    const reset = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'USER_RESET_CREDENTIALS', payload: { userId: ids.get('newuser') }, reason: 'lost phone, reset authenticator' });
    const applied = await call(g2, 'POST', `/api/v1/change-requests/${reset.json().id}/votes`, { verdict: 'APPROVE' });
    expect(applied.json().status).toBe('APPLIED');
    expect(applied.json().oneTimePassword).toHaveLength(20);
    // Existing sessions of the reset account are revoked.
    expect((await call(nu, 'GET', '/api/v1/auth/session')).json().error.code).toBe('NP-SESS-0002');
  });

  it('activates and clears a kill switch, never on protected modules', async () => {
    const sre = await signIn('sre1');
    const bad = await call(sre, 'POST', '/api/v1/kill-switches', { nodeId: 'D144', moduleId: 'iam', reason: 'should never be allowed', hours: 2 });
    expect(bad.json().error.code).toBe('NP-KILL-0001');
    const k = await call(sre, 'POST', '/api/v1/kill-switches', { nodeId: 'D144', moduleId: 'demo', reason: 'database overload from demo', hours: 2 });
    expect(k.statusCode, k.body).toBe(201);
    const obs = await signIn('obs1');
    expect((await call(obs, 'GET', '/api/v1/capabilities?nodeId=SUB_B')).json().capabilities['demo.items']).toBeUndefined();
    expect((await call(sre, 'POST', `/api/v1/kill-switches/${k.json().id}/clear`)).statusCode).toBe(200);
    expect((await call(obs, 'GET', '/api/v1/capabilities?nodeId=SUB_B')).json().capabilities['demo.items']).toEqual({ view: 'ALLOW' });
  });

  it('disables an ordinary account immediately and signs it out', async () => {
    const g = await signIn('gov1');
    const clerk = await signIn('clerk1');
    const r = await call(g, 'POST', `/api/v1/users/${ids.get('clerk1')}/disable`, { nodeId: 'D144', reason: 'left the department today' });
    expect(r.json().sessionsRevoked).toBeGreaterThan(0);
    expect((await call(clerk, 'GET', '/api/v1/auth/session')).statusCode).toBe(401);
  });

  it('needs a quorum to disable an account with an oversight role', async () => {
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    // One governor cannot lock out another (or an observer) alone.
    expect((await call(g1, 'POST', `/api/v1/users/${ids.get('gov3')}/disable`, { nodeId: 'D144', reason: 'trying to remove a colleague' })).json().error.code).toBe('NP-USER-0003');
    const o = await signIn('obs1');
    const p = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'USER_DISABLE', payload: { userId: ids.get('obs1') }, reason: 'observer term ended today' });
    expect(p.statusCode, p.body).toBe(201);
    expect((await call(g2, 'POST', `/api/v1/change-requests/${p.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    expect((await call(o, 'GET', '/api/v1/auth/session')).statusCode).toBe(401);
  });

  it('manages offices, posts and post holders with least-privilege roles and jurisdiction checks', async () => {
    const dm = await signIn('dm1');
    const clerk = await signIn('clerk2');

    // A clerk (view-only on registry.offices) cannot create an office.
    const denied = await call(clerk, 'POST', '/api/v1/registry/offices', {
      nodeId: 'SUB_A', nameEn: 'Tehsil Office', nameHi: 'तहसील कार्यालय', departmentEn: 'Revenue', departmentHi: 'राजस्व'
    });
    expect(denied.json().error.code).toBe('NP-POL-0001');

    // The District Magistrate (DISTRICT_MAGISTRATE @ D144) covers SUB_A, a child node.
    const office = await call(dm, 'POST', '/api/v1/registry/offices', {
      nodeId: 'SUB_A', nameEn: 'Tehsil Office', nameHi: 'तहसील कार्यालय', departmentEn: 'Revenue', departmentHi: 'राजस्व', phone: '0120-1234567'
    });
    expect(office.statusCode, office.body).toBe(201);
    const officeId = office.json().id as string;

    const list = await call(dm, 'GET', '/api/v1/registry/offices?nodeId=D144');
    expect(list.json().offices.map((o: { id: string }) => o.id)).toContain(officeId);

    const post = await call(dm, 'POST', '/api/v1/registry/posts', { officeId, titleEn: 'Tehsildar', titleHi: 'तहसीलदार' });
    expect(post.statusCode, post.body).toBe(201);
    const postId = post.json().id as string;

    // An office with an active post cannot be retired.
    expect((await call(dm, 'DELETE', `/api/v1/registry/offices/${officeId}`)).json().error.code).toBe('NP-REG-0004');

    // Assign clerk2 (clerk1 was disabled above) as the current holder; a second assignment while one is open is rejected.
    const assign = await call(dm, 'POST', `/api/v1/registry/posts/${postId}/holder`, { userId: ids.get('clerk2') });
    expect(assign.statusCode, assign.body).toBe(201);
    expect((await call(dm, 'POST', `/api/v1/registry/posts/${postId}/holder`, { userId: ids.get('dm1') })).json().error.code).toBe('NP-REG-0006');

    const posts = await call(dm, 'GET', `/api/v1/registry/posts?officeId=${officeId}`);
    expect(posts.json().posts[0]).toMatchObject({ id: postId, holder: { userId: ids.get('clerk2') } });

    // Ending the assignment frees the post for a new holder.
    expect((await call(dm, 'POST', `/api/v1/registry/posts/${postId}/holder/end`)).statusCode).toBe(200);
    expect((await call(dm, 'POST', `/api/v1/registry/posts/${postId}/holder`, { userId: ids.get('dm1') })).statusCode).toBe(201);

    // Retiring the post, then the office, now succeeds.
    expect((await call(dm, 'DELETE', `/api/v1/registry/posts/${postId}`)).statusCode).toBe(200);
    expect((await call(dm, 'DELETE', `/api/v1/registry/offices/${officeId}`)).statusCode).toBe(200);
  });

  it('creates a notified service and changes its SLA only through a Realm Governor quorum', async () => {
    const dm = await signIn('dm1');
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');

    const svc = await call(dm, 'POST', '/api/v1/registry/services', {
      nodeId: 'D144', code: 'caste_certificate', nameEn: 'Caste certificate', nameHi: 'जाति प्रमाण पत्र',
      departmentEn: 'Revenue', departmentHi: 'राजस्व', slaDays: 15
    });
    expect(svc.statusCode, svc.body).toBe(201);
    const serviceId = svc.json().id as string;

    // Same code at the same node is refused.
    expect(
      (
        await call(dm, 'POST', '/api/v1/registry/services', {
          nodeId: 'D144', code: 'caste_certificate', nameEn: 'x', nameHi: 'x', departmentEn: 'x', departmentHi: 'x', slaDays: 10
        })
      ).json().error.code
    ).toBe('NP-REG-0005');

    // sla_days is not even a recognised field on the direct-edit endpoint.
    const directEdit = await call(dm, 'PATCH', `/api/v1/registry/services/${serviceId}`, { slaDays: 5 });
    expect(directEdit.json().error.code).toBe('NP-VAL-0001');

    // The SLA changes only once a second Realm Governor approves.
    const propose = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'SERVICE_SLA_SET', payload: { serviceId, slaDays: 10 }, reason: 'aligning with the state notification'
    });
    expect(propose.statusCode, propose.body).toBe(201);
    const approve = await call(g2, 'POST', `/api/v1/change-requests/${propose.json().id}/votes`, { verdict: 'APPROVE' });
    expect(approve.json().status).toBe('APPLIED');

    const after = await call(dm, 'GET', '/api/v1/registry/services?nodeId=D144');
    expect(after.json().services.find((s: { id: string }) => s.id === serviceId)).toMatchObject({ slaDays: 10 });
  });

  it('manages the org directory and links a registry service to an entity', async () => {
    const dm = await signIn('dm1');
    const clerk = await signIn('clerk2');

    const denied = await call(clerk, 'POST', '/api/v1/org/entities', { nodeId: 'D144', kind: 'DEPARTMENT', nameEn: 'Revenue Dept', nameHi: 'राजस्व विभाग' });
    expect(denied.json().error.code).toBe('NP-POL-0001');

    const unknownKind = await call(dm, 'POST', '/api/v1/org/entities', { nodeId: 'D144', kind: 'NOT_A_REAL_KIND', nameEn: 'x', nameHi: 'x' });
    expect(unknownKind.json().error.code).toBe('NP-VAL-0001');

    const dept = await call(dm, 'POST', '/api/v1/org/entities', { nodeId: 'D144', kind: 'DEPARTMENT', nameEn: 'Revenue Department', nameHi: 'राजस्व विभाग' });
    expect(dept.statusCode, dept.body).toBe(201);
    const deptId = dept.json().id as string;

    // A child entity's node must be the parent's node or a descendant of it.
    const child = await call(dm, 'POST', '/api/v1/org/entities', { nodeId: 'SUB_A', kind: 'SERVICE_PROVIDER', nameEn: 'Tehsil Revenue Cell', nameHi: 'तहसील राजस्व प्रभाग', parentEntityId: deptId });
    expect(child.statusCode, child.body).toBe(201);

    const list = await call(dm, 'GET', '/api/v1/org/entities?nodeId=D144');
    expect(list.json().entities.map((e: { id: string }) => e.id)).toEqual(expect.arrayContaining([deptId, child.json().id]));

    // Link a notified service to the department entity.
    const svc = await call(dm, 'POST', '/api/v1/registry/services', {
      nodeId: 'D144', code: 'land_mutation', nameEn: 'Land mutation', nameHi: 'भूमि म्यूटेशन',
      departmentEn: 'Revenue', departmentHi: 'राजस्व', slaDays: 15, entityId: deptId
    });
    expect(svc.statusCode, svc.body).toBe(201);
    const after = await call(dm, 'GET', '/api/v1/registry/services?nodeId=D144');
    expect(after.json().services.find((s: { id: string }) => s.id === svc.json().id)).toMatchObject({ entityId: deptId });

    // An entity that is still a parent cannot be retired.
    expect((await call(dm, 'DELETE', `/api/v1/org/entities/${deptId}`)).json().error.code).toBe('NP-ORG-0002');
  });

  it('classifies a node (e.g. policing model) only through a Realm Governor quorum, never a direct edit', async () => {
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');

    const before = await call(g1, 'GET', '/api/v1/classifications?nodeId=D144');
    const policingAxis = before.json().axes.find((a: { code: string }) => a.code === 'policingModel');
    expect(policingAxis.current).toBeNull();

    const propose = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'NODE_CLASSIFICATION_SET', payload: { axisCode: 'policingModel', valueCode: 'COMMISSIONERATE' }, reason: 'GB Nagar runs a police commissionerate'
    });
    expect(propose.statusCode, propose.body).toBe(201);
    const approve = await call(g2, 'POST', `/api/v1/change-requests/${propose.json().id}/votes`, { verdict: 'APPROVE' });
    expect(approve.json().status).toBe('APPLIED');

    const after = await call(g1, 'GET', '/api/v1/classifications?nodeId=D144');
    expect(after.json().axes.find((a: { code: string }) => a.code === 'policingModel').current).toBe('COMMISSIONERATE');

    // An unknown value for a known axis is rejected before any quorum step.
    const bad = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'NODE_CLASSIFICATION_SET', payload: { axisCode: 'policingModel', valueCode: 'NOT_A_VALUE' }, reason: 'testing an unknown classification value'
    });
    expect(bad.json().error.code).toBe('NP-CLASS-0002');
  });

  it('signs a citizen in by mobile + OTP, kept entirely separate from staff sessions', async () => {
    const mobile = '9876543210';
    const req1 = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'D144' } });
    expect(req1.statusCode, req1.body).toBe(200);
    const otp = otpSender.sent.get('+919876543210');
    expect(otp).toMatch(/^\d{6}$/);

    // A wrong code is rejected and counted; it does not consume the challenge.
    const wrong = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'D144', otp: '000000' } });
    expect(wrong.json().error.code).toBe('NP-CIT-0003');

    const verify = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'D144', otp } });
    expect(verify.statusCode, verify.body).toBe(200);
    const cCookie = citizenCookieOf(verify);
    const cCsrf = verify.json().csrfToken as string;

    // The citizen cookie is a different name from the staff one and carries no staff session.
    expect(cCookie.startsWith('np_citizen=')).toBe(true);
    const session = await app.inject({ method: 'GET', url: '/api/v1/citizen/session', headers: { cookie: cCookie } });
    expect(session.json().citizen.locale).toBe('hi');

    // Logging in again with the same mobile number returns the same citizen (no duplicate row).
    const req2 = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'D144' } });
    expect(req2.statusCode).toBe(200);
    const otp2 = otpSender.sent.get('+919876543210')!;
    const verify2 = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'D144', otp: otp2 } });
    expect(verify2.json().citizen).toEqual(verify.json().citizen);

    // CSRF is required on mutating citizen routes, just as for staff sessions.
    const noCsrf = await app.inject({ method: 'POST', url: '/api/v1/citizen/logout', headers: { cookie: cCookie } });
    expect(noCsrf.json().error.code).toBe('NP-CSRF-0001');
    const out = await app.inject({ method: 'POST', url: '/api/v1/citizen/logout', headers: { cookie: cCookie, 'x-csrf-token': cCsrf } });
    expect(out.statusCode, out.body).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/citizen/session', headers: { cookie: cCookie } })).json().error.code).toBe('NP-CIT-0007');

    // The citizen module/feature was never switched off here, so staff never had to act — but it IS
    // an ordinary Lego toggle: confirm a district can turn it off for part of its subtree.
    const o = new pg.Client({ connectionString: ownerUrl });
    await o.connect();
    await o.query(
      `INSERT INTO platform.feature_settings (node_id, feature_code, state, change_request_id) VALUES ('SUB_B', 'citizen.identity', 'DISABLED', gen_random_uuid())`
    );
    await policy.reload('test');
    const blocked = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: '9123456780', nodeId: 'SUB_B' } });
    expect(blocked.json().error.code).toBe('NP-CIT-0001');
    // A sibling node is unaffected.
    expect((await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: '9123456781', nodeId: 'SUB_A' } })).statusCode).toBe(200);
    // Restore SUB_B citizen self-service for downstream integration tests.
    await o.query(`DELETE FROM platform.feature_settings WHERE node_id = 'SUB_B' AND feature_code = 'citizen.identity'`);
    await o.end();
    await policy.reload('test');

    // Too many wrong attempts on one challenge locks that challenge out (NP-CIT-0004), not just NP-CIT-0003.
    const mobile3 = '9988776655';
    await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile3, nodeId: 'D144' } });
    let lastCode = '';
    // OTP_MAX_ATTEMPTS defaults to 5: the 6th wrong attempt is the one that trips NP-CIT-0004.
    for (let i = 0; i < 6; i++) {
      lastCode = (await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile3, nodeId: 'D144', otp: '111111' } })).json().error.code;
    }
    expect(lastCode).toBe('NP-CIT-0004');

    // The citizen module writes its own audit trail to its own outbox, the same transactional pattern as
    // every other module (relaying it into the shared ledger is exercised by the dedicated audit test
    // below; draining it here would starve that test of the >10 rows it expects).
    const owner2 = new pg.Client({ connectionString: ownerUrl });
    await owner2.connect();
    const citizenEvents = await owner2.query<{ action: string }>(`SELECT action FROM citizen.audit_outbox ORDER BY id`);
    await owner2.end();
    expect(citizenEvents.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['citizen.otp.requested', 'citizen.registered', 'citizen.login.success', 'citizen.logout']));

    // The cleanup job removes what is now a spent/expired OTP challenge without touching active citizen rows.
    const cleaned = await cleanupCitizen(pools.citizen);
    expect(cleaned.otpChallenges).toBeGreaterThan(0);
  });

  it('relays audit events, signs a checkpoint, and verifies the ledger', async () => {
    const moved = await relayAudit(relayPool);
    expect(moved).toBeGreaterThan(10);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const o = new pg.Client({ connectionString: ownerUrl });
    await o.connect();
    await o.query('INSERT INTO audit.signing_keys (key_id, public_key) VALUES ($1, $2)', [keyIdOf(publicKey), publicKey.export({ type: 'spki', format: 'pem' })]);
    await o.end();
    const seq = await signCheckpointIfDue(relayPool, { privateKey, keyId: keyIdOf(publicKey) }, 1, 60_000, createLogger('t', 'fatal'));
    expect(seq).not.toBeNull();

    const g = await signIn('gov1');
    const ev = await call(g, 'GET', '/api/v1/audit/events?nodeId=D144&limit=200');
    const actions = ev.json().events.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['iam.login.failure', 'iam.mfa.enrolled', 'platform.change_request.applied', 'platform.kill_switch.activated', 'iam.user.disabled']));
    const v = await call(g, 'POST', '/api/v1/audit/verify', { nodeId: 'D144' });
    expect(v.json()).toMatchObject({ ok: true, checkpointsChecked: 1, errCode: null });
  });

  it('expires stale change requests', async () => {
    const g = await signIn('gov1');
    const p = await call(g, 'POST', '/api/v1/change-requests', { nodeId: 'SUB_B', kind: 'FEATURE_SETTING', payload: { featureCode: 'demo.items', state: 'DISABLED' }, reason: 'will expire in this test' });
    const o = new pg.Client({ connectionString: ownerUrl });
    await o.connect();
    await o.query(`UPDATE platform.change_requests SET proposed_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE id = $1`, [p.json().id]);
    await o.end();
    expect((await expireRecords(pools.platform)).changeRequests).toBe(1);
    const g2 = await signIn('gov2');
    expect((await call(g2, 'POST', `/api/v1/change-requests/${p.json().id}/votes`, { verdict: 'APPROVE' })).json().error.code).toBe('NP-CR-0002');
  });

  it('files a grievance (citizen and anonymous), tracks it by reference code, and triages it through its status machine', async () => {
    // Clear the shared per-IP login bucket: by this point in the suite, many
    // earlier tests' signIns share app.inject's synthetic IP and could
    // otherwise trip the 30-per-900s cap here, which would be a test-order
    // artifact, not something this test is checking.
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    // Defensive, same spirit as the rate-limit test's own reset above: this
    // suite shares one database and one app instance across every test in
    // the file, so an account used by this late test is reset to a known
    // good state rather than trusting whatever an earlier test left behind.
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1', 'obs1')`);
    await rl.end();

    const dm = await signIn('dm1');
    const obs = await signIn('obs1');

    // A notified service to file against, so the SLA is copied onto the grievance.
    const svc = await call(dm, 'POST', '/api/v1/registry/services', {
      nodeId: 'D144', code: 'water_connection', nameEn: 'New water connection', nameHi: 'नया जल संयोजन',
      departmentEn: 'Jal Nigam', departmentHi: 'जल निगम', slaDays: 20
    });
    const serviceId = svc.json().id as string;

    // Two org entities, so the grievance can be routed to more than one
    // department (single-window-style, per the business-sector research).
    const dept1 = await call(dm, 'POST', '/api/v1/org/entities', { nodeId: 'D144', kind: 'DEPARTMENT', nameEn: 'Jal Nigam', nameHi: 'जल निगम' });
    const dept2 = await call(dm, 'POST', '/api/v1/org/entities', { nodeId: 'D144', kind: 'TOWN_VENDING_COMMITTEE', nameEn: 'Town Vending Committee', nameHi: 'नगर विक्रय समिति' });
    const entityId = dept1.json().id as string;
    const extraEntityId = dept2.json().id as string;

    // Filing as CITIZEN without a citizen session is refused.
    const noSession = await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances',
      payload: { nodeId: 'D144', serviceId, subject: 'No water for 10 days', description: 'No connection despite application.', complainant: { type: 'CITIZEN' } }
    });
    expect(noSession.json().error.code).toBe('NP-INTAKE-0005');

    // Sign a citizen in, then file a BUSINESS grievance with a friction report.
    const mobile = '9988776655';
    await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'D144' } });
    const otp = otpSender.sent.get('+919988776655')!;
    const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'D144', otp } });
    const cCookie = citizenCookieOf(v);
    const cCsrf = v.json().csrfToken as string;

    const filed = await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: { cookie: cCookie, 'x-csrf-token': cCsrf },
      payload: {
        nodeId: 'D144', areaUnsure: true, serviceId, entityId, additionalEntityIds: [extraEntityId], subtype: 'ENFORCEMENT_EVICTION',
        subject: 'Had to pay to get a water connection', description: 'Office demanded cash before processing.',
        complainant: {
          type: 'BUSINESS',
          businessProfile: { sectorFormality: 'MSME_REGISTERED', operatingContext: 'SHOP' },
          frictionReport: { occurred: true, reasonCodes: ['PAYMENT_CALLED_MANDATORY', 'HAD_TO_HIRE_AGENT'] }
        }
      }
    });
    expect(filed.statusCode, filed.body).toBe(201);
    const { id: filedId, referenceCode } = filed.json() as { id: string; referenceCode: string };
    expect(referenceCode).toMatch(/^NP-D144-\d{6}$/);

    // Filing anonymously needs no citizen session at all.
    const anon = await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances',
      payload: { nodeId: 'D144', areaUnsure: true, subject: 'Streetlight broken for weeks', description: 'Outside house 12, dark since a month.', complainant: { type: 'ANONYMOUS' } }
    });
    expect(anon.statusCode, anon.body).toBe(201);

    // The public reference-code lookup returns status only, no PII.
    const lookup = await app.inject({ method: 'GET', url: `/api/v1/intake/grievances/lookup?referenceCode=${referenceCode}` });
    expect(lookup.json()).toMatchObject({ referenceCode, status: 'NEW' });
    expect(lookup.json().description).toBeUndefined();
    expect((await app.inject({ method: 'GET', url: '/api/v1/intake/grievances/lookup?referenceCode=NP-D144-999999' })).json().error.code).toBe('NP-INTAKE-0001');

    // Staff list at the district sees both grievances, with the friction flag surfaced.
    const list = await call(dm, 'GET', '/api/v1/intake/grievances?nodeId=D144');
    const row = list.json().grievances.find((r: { id: string }) => r.id === filedId);
    expect(row).toMatchObject({ referenceCode, status: 'NEW', complainantType: 'BUSINESS', subtype: 'ENFORCEMENT_EVICTION', hasFriction: true });

    // Filtering the list by subtype only returns matching rows.
    const bySubtype = await call(dm, 'GET', '/api/v1/intake/grievances?nodeId=D144&subtype=ENFORCEMENT_EVICTION');
    expect(bySubtype.json().grievances.map((r: { id: string }) => r.id)).toContain(filedId);
    const byOtherSubtype = await call(dm, 'GET', '/api/v1/intake/grievances?nodeId=D144&subtype=STANDARD');
    expect(byOtherSubtype.json().grievances.map((r: { id: string }) => r.id)).not.toContain(filedId);

    // An unknown subtype, or an unknown additional department, is refused.
    expect(
      (
        await app.inject({
          method: 'POST', url: '/api/v1/intake/grievances',
          payload: { nodeId: 'D144', areaUnsure: true, subtype: 'NOT_A_REAL_SUBTYPE', subject: 'Streetlight broken', description: 'Dark for a month.', complainant: { type: 'ANONYMOUS' } }
        })
      ).json().error.code
    ).toBe('NP-INTAKE-0002');
    expect(
      (
        await app.inject({
          method: 'POST', url: '/api/v1/intake/grievances',
          payload: {
            nodeId: 'D144', areaUnsure: true, additionalEntityIds: ['00000000-0000-0000-0000-000000000000'],
            subject: 'Streetlight broken', description: 'Dark for a month.', complainant: { type: 'ANONYMOUS' }
          }
        })
      ).json().error.code
    ).toBe('NP-INTAKE-0002');

    // Staff detail carries the full business profile, friction report, and
    // every department named at filing time (primary flagged).
    const detail = await call(dm, 'GET', `/api/v1/intake/grievances/${filedId}`);
    expect(detail.json().frictionReport).toMatchObject({ occurred: true, reasonCodes: ['PAYMENT_CALLED_MANDATORY', 'HAD_TO_HIRE_AGENT'] });
    expect(detail.json().subtype).toBe('ENFORCEMENT_EVICTION');
    expect(detail.json().slaDays).toBe(20);
    expect(detail.json().slaDueAt).not.toBeNull();
    expect(detail.json().events).toHaveLength(1);
    expect(detail.json().departments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entityId, isPrimary: true }),
        expect.objectContaining({ entityId: extraEntityId, isPrimary: false })
      ])
    );
    expect(detail.json().departments).toHaveLength(2);

    // An observer (view-only) may not change status.
    expect((await call(obs, 'PATCH', `/api/v1/intake/grievances/${filedId}/status`, { toStatus: 'ACKNOWLEDGED' })).json().error.code).toBe('NP-POL-0001');

    // Skipping straight to RESOLVED from NEW is not a valid transition.
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${filedId}/status`, { toStatus: 'RESOLVED' })).json().error.code).toBe('NP-INTAKE-0003');

    // The valid path: NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED.
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${filedId}/status`, { toStatus: 'ACKNOWLEDGED', note: 'assigned to Jal Nigam field office' })).statusCode).toBe(200);
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${filedId}/status`, { toStatus: 'IN_PROGRESS' })).statusCode).toBe(200);
    const resolved = await call(dm, 'PATCH', `/api/v1/intake/grievances/${filedId}/status`, { toStatus: 'RESOLVED' });
    expect(resolved.statusCode, resolved.body).toBe(200);

    const after = await call(dm, 'GET', `/api/v1/intake/grievances/${filedId}`);
    expect(after.json().status).toBe('RESOLVED');
    expect(after.json().resolvedAt).not.toBeNull();
    expect(after.json().events.map((e: { toStatus: string }) => e.toStatus)).toEqual(['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED']);
  });

  it('Phase 5 intake: area rule, service inheritance, scrubber, idempotency, anonymous receipt and citizen tracking', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username = 'dm1'`);
    const dm = await signIn('dm1');
    const file = (payload: object, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers, payload });
    const anonBase = { subject: 'Drain overflowing', description: 'Sewage on the road near the school.', complainant: { type: 'ANONYMOUS' } };

    // Area rule: D144 has finer areas below it, so filing there needs "not sure"; a leaf (SUB_A) does not.
    expect((await file({ nodeId: 'D144', ...anonBase })).json().error.code).toBe('NP-INTAKE-0006');
    expect((await file({ nodeId: 'D144', areaUnsure: true, ...anonBase })).statusCode).toBe(201);

    // A district service is offered in every tehsil below; a tehsil service is not offered in its sibling.
    const dSvc = (await call(dm, 'POST', '/api/v1/registry/services', { nodeId: 'D144', code: 'drain_cleaning', nameEn: 'Drain cleaning', nameHi: 'नाली सफाई', departmentEn: 'Municipal', departmentHi: 'नगर', slaDays: 3 })).json().id;
    const bSvc = (await call(dm, 'POST', '/api/v1/registry/services', { nodeId: 'SUB_B', code: 'drain_cleaning_b', nameEn: 'Drain cleaning B', nameHi: 'नाली सफाई बी', departmentEn: 'Municipal', departmentHi: 'नगर', slaDays: 3 })).json().id;
    const inherited = await file({ nodeId: 'SUB_A', serviceId: dSvc, ...anonBase });
    expect(inherited.statusCode, inherited.body).toBe(201);
    expect((await file({ nodeId: 'SUB_A', serviceId: bSvc, ...anonBase })).json().error.code).toBe('NP-INTAKE-0010');

    // Public lookups for the citizen app: area drill-down, search, and services offered in an area.
    const top = (await app.inject({ method: 'GET', url: '/api/v1/public/areas' })).json();
    expect(top.areas.map((a: { id: string }) => a.id)).toContain('UP');
    const d = (await app.inject({ method: 'GET', url: '/api/v1/public/areas?parentId=D144' })).json();
    expect(d.path.map((p: { id: string }) => p.id)).toEqual(['UP', 'D144']);
    expect(d.areas).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'SUB_A', childCount: 0, filingOpen: true })]));
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/areas?q=Tehsil' })).json().areas.length).toBeGreaterThanOrEqual(2);
    const offered = (await app.inject({ method: 'GET', url: '/api/v1/public/services?nodeId=SUB_A' })).json().services.map((x: { id: string }) => x.id);
    expect(offered).toContain(dSvc);
    expect(offered).not.toContain(bSvc);

    // Anonymous: a one-time 256-bit receipt, no IP kept, and tracking by receipt (same 404 for a wrong one).
    const { id: anonId, receiptSecret, referenceCode } = inherited.json() as { id: string; receiptSecret: string; referenceCode: string };
    expect(receiptSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await rl.query('SELECT created_by_ip, receipt_hash IS NOT NULL AS has FROM intake.grievances WHERE id = $1', [anonId])).rows[0]).toEqual({ created_by_ip: null, has: true });
    const track = await app.inject({ method: 'POST', url: '/api/v1/receipts/lookup', payload: { secret: receiptSecret } });
    expect(track.json()).toMatchObject({ referenceCode, status: 'NEW', area: { id: 'SUB_A' }, timeline: [{ status: 'NEW' }], closure: null });
    expect(track.json().description).toBeUndefined();
    const wrong = await app.inject({ method: 'POST', url: '/api/v1/receipts/lookup', payload: { secret: 'A'.repeat(43) } });
    expect(wrong.json().error.code).toBe('NP-INTAKE-0008');

    // Scrubber: personal data is masked in the shared summary and reported back so the filer can be warned.
    const leaky = await file({ nodeId: 'SUB_A', subject: 'Water bill wrong', description: 'Call me on +91 98100 11101 or mail a.b@example.com; Aadhaar 2345 6789 0123.', complainant: { type: 'ANONYMOUS' } });
    expect(leaky.json().personalDataFound.sort()).toEqual(['AADHAAR', 'EMAIL', 'PHONE']);
    const det = await call(dm, 'GET', `/api/v1/intake/grievances/${leaky.json().id}`);
    expect(det.json().summaryScrubbed).toBe('Call me on [PHONE] or mail [EMAIL]; Aadhaar [AADHAAR].');
    expect(det.json().description).toContain('98100 11101');

    // Idempotency: a retry returns the first result (receipt included); same key + different body is refused.
    const key = { 'idempotency-key': 'retry-test-0000000001' };
    const first = await file({ nodeId: 'SUB_A', ...anonBase }, key);
    const again = await file({ nodeId: 'SUB_A', ...anonBase }, key);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toMatchObject({ id: first.json().id, referenceCode: first.json().referenceCode, receiptSecret: first.json().receiptSecret, replayed: true });
    expect((await file({ nodeId: 'SUB_A', ...anonBase, subject: 'Something else' }, key)).json().error.code).toBe('NP-INTAKE-0007');
    expect((await file({ nodeId: 'SUB_A', ...anonBase }, { 'idempotency-key': 'short' })).json().error.code).toBe('NP-INTAKE-0009');
    expect((await rl.query('SELECT count(*)::int AS n FROM intake.grievances WHERE subject = $1 AND node_id = $2', ['Drain overflowing', 'SUB_A'])).rows[0].n).toBe(2);

    // Citizen tracking: own list and detail; another citizen's complaint looks missing.
    async function citizenSession(mobile: string) {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }
    const me = await citizenSession('9123450001');
    const other = await citizenSession('9123450002');
    const mine = await file({ nodeId: 'SUB_A', subject: 'Road pothole', description: 'Deep pothole near the market.', complainant: { type: 'CITIZEN' } }, me);
    expect(mine.statusCode, mine.body).toBe(201);
    expect(mine.json().receiptSecret).toBeUndefined();
    const list = await app.inject({ method: 'GET', url: '/api/v1/citizen/grievances', headers: { cookie: me.cookie } });
    expect(list.json().grievances).toEqual([expect.objectContaining({ id: mine.json().id, status: 'NEW', awaitingConfirmation: false, area: expect.objectContaining({ id: 'SUB_A' }) })]);
    expect((await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${mine.json().id}`, headers: { cookie: me.cookie } })).json()).toMatchObject({ subject: 'Road pothole', timeline: [{ status: 'NEW' }] });
    expect((await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${mine.json().id}`, headers: { cookie: other.cookie } })).json().error.code).toBe('NP-INTAKE-0001');
    expect((await app.inject({ method: 'GET', url: '/api/v1/citizen/grievances' })).json().error.code).toBe('NP-CIT-0008');
    await rl.end();
  });

  it('F07 evidence: checks, strips metadata, encrypts, attaches, and opens only through short-lived signed links', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1', 'clerk1')`);
    const dm = await signIn('dm1');
    async function citizenSession(mobile: string) {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }
    const me = await citizenSession('9123451001');
    const other = await citizenSession('9123451002');
    const g = (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: me, payload: { nodeId: 'SUB_A', subject: 'Garbage dump', description: 'Uncollected for a week.', complainant: { type: 'CITIZEN' } } })).json();

    // A small JPEG carrying an EXIF segment with a GPS marker and a comment.
    const seg = (marker: number, data: Buffer) => { const h = Buffer.alloc(4); h.writeUInt16BE(0xff00 | marker); h.writeUInt16BE(data.length + 2, 2); return Buffer.concat([h, data]); };
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
      seg(0xe1, Buffer.from('Exif\0\0GPSLatitude 28.47N', 'latin1')), seg(0xfe, Buffer.from('owner Ramesh', 'latin1')),
      seg(0xdb, Buffer.alloc(67, 1)), Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]), Buffer.from([0x12, 0x34, 0x56]), Buffer.from([0xff, 0xd9])
    ]);
    const declare = (headers: Record<string, string>, body: object) => app.inject({ method: 'POST', url: '/api/v1/media/uploads', headers, payload: body });
    const put = (id: string, headers: Record<string, string>, mime: string, bytes: Buffer) =>
      app.inject({ method: 'PUT', url: `/api/v1/media/uploads/${id}`, headers: { ...headers, 'content-type': mime }, payload: bytes });

    // Type and size rules at declaration.
    expect((await declare(me, { mime: 'application/zip', size: 10 })).json().error.code).toBe('NP-MEDIA-0002');
    expect((await declare(me, { mime: 'image/jpeg', size: 200 * 1024 * 1024 })).json().error.code).toBe('NP-MEDIA-0003');

    // Upload: metadata is stripped, content hashed, stored encrypted.
    const up = (await declare(me, { mime: 'image/jpeg', size: jpeg.length })).json();
    expect((await put(up.id, other, 'image/jpeg', jpeg)).json().error.code).toBe('NP-MEDIA-0001'); // not the uploader
    const done = await put(up.id, me, 'image/jpeg', jpeg);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ status: 'READY', metadataStripped: true });
    expect(done.json().size).toBeLessThan(jpeg.length);
    expect((await put(up.id, me, 'image/jpeg', jpeg)).json().error.code).toBe('NP-MEDIA-0007'); // only once

    // Content must match the declared type; the EICAR test signature is refused.
    const fake = (await declare(me, { mime: 'image/png', size: jpeg.length })).json();
    expect((await put(fake.id, me, 'image/png', jpeg)).json().error.code).toBe('NP-MEDIA-0004');
    const eicarBytes = Buffer.concat([jpeg.subarray(0, 20), Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'latin1'), jpeg.subarray(20)]);
    const bad = (await declare(me, { mime: 'image/jpeg', size: eicarBytes.length })).json();
    expect((await put(bad.id, me, 'image/jpeg', eicarBytes)).json().error.code).toBe('NP-MEDIA-0005');
    expect((await rl.query('SELECT status FROM media.objects WHERE id = $1', [bad.id])).rows[0].status).toBe('INFECTED');

    // Attach to own complaint only; another citizen cannot attach to it.
    expect((await app.inject({ method: 'POST', url: `/api/v1/intake/grievances/${g.id}/evidence`, headers: me, payload: { mediaId: up.id } })).statusCode).toBe(200);
    const theirs = (await declare(other, { mime: 'image/jpeg', size: jpeg.length })).json();
    await put(theirs.id, other, 'image/jpeg', jpeg);
    expect((await app.inject({ method: 'POST', url: `/api/v1/intake/grievances/${g.id}/evidence`, headers: other, payload: { mediaId: theirs.id } })).json().error.code).toBe('NP-MEDIA-0008');

    // The filer, and staff with view rights in the area, get a signed link; the file opens clean; others see "not found".
    const view = (await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${g.id}`, headers: { cookie: me.cookie } })).json();
    expect(view.evidence).toEqual([expect.objectContaining({ id: up.id, mime: 'image/jpeg', byOffice: false })]);
    const link = (await app.inject({ method: 'POST', url: `/api/v1/media/${up.id}/link`, headers: me, payload: {} })).json();
    const file = await app.inject({ method: 'GET', url: link.url });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.rawPayload.includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(file.rawPayload.includes(Buffer.from('Ramesh'))).toBe(false);
    expect(file.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect((await call(dm, 'POST', `/api/v1/media/${up.id}/link`, {})).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/v1/media/${up.id}/link`, headers: other, payload: {} })).json().error.code).toBe('NP-MEDIA-0001');
    expect((await app.inject({ method: 'GET', url: link.url.replace(/sig=[^&]+/, 'sig=forged') })).json().error.code).toBe('NP-MEDIA-0006');
    expect((await app.inject({ method: 'GET', url: link.url.replace(/exp=\d+/, 'exp=1000') })).json().error.code).toBe('NP-MEDIA-0006');
    // Encrypted at rest: the stored bytes are not the image.
    expect((await rl.query('SELECT key_enc IS NOT NULL AS k, sha256 IS NOT NULL AS h FROM media.objects WHERE id = $1', [up.id])).rows[0]).toEqual({ k: true, h: true });

    // Anonymous: photos only, attached with the receipt plus the one-time upload token.
    const anon = (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', payload: { nodeId: 'SUB_A', subject: 'Illegal dumping', description: 'Truck dumps waste at night.', complainant: { type: 'ANONYMOUS' } } })).json();
    // NP-SEC-0005 rather than the generic NP-MEDIA-0009: a PDF is refused to an
    // anonymous uploader because this module cannot strip its metadata, and the
    // message says which types it can clean.
    expect((await declare({}, { mime: 'application/pdf', size: 100 })).json().error.code).toBe('NP-SEC-0005');
    const au = (await declare({}, { mime: 'image/jpeg', size: jpeg.length })).json();
    expect(au.uploadToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await put(au.id, { 'x-upload-token': au.uploadToken }, 'image/jpeg', jpeg)).statusCode).toBe(200);
    const attach = (secret?: string) => app.inject({ method: 'POST', url: `/api/v1/intake/grievances/${anon.id}/evidence`, headers: { 'x-upload-token': au.uploadToken }, payload: { mediaId: au.id, ...(secret ? { receiptSecret: secret } : {}) } });
    expect((await attach('A'.repeat(43))).json().error.code).toBe('NP-MEDIA-0008');
    expect((await attach(anon.receiptSecret)).statusCode).toBe(200);
    const track = (await app.inject({ method: 'POST', url: '/api/v1/receipts/lookup', payload: { secret: anon.receiptSecret } })).json();
    expect(track.evidence).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: `/api/v1/media/${au.id}/link`, payload: { receiptSecret: anon.receiptSecret } })).statusCode).toBe(200);

    // Staff detail lists the evidence; closure proof is staff-only.
    expect((await call(dm, 'GET', `/api/v1/intake/grievances/${g.id}`)).json().evidence).toHaveLength(1);
    expect((await declare(me, { mime: 'image/jpeg', size: 10, purpose: 'CLOSURE_PROOF' })).json().error.code).toBe('NP-MEDIA-0008');
    const proof = (await call(dm, 'POST', '/api/v1/media/uploads', { mime: 'image/png', size: 100, purpose: 'CLOSURE_PROOF' })).json();
    expect(proof.uploadToken).toBeUndefined();
    await rl.end();
  });

  it('F09 notifications: template SMS on status changes, opt-out, quiet hours, one per day, retries, operator view', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username = 'dm1'`);
    // Earlier tests' events: mark them sent so this test sees only its own.
    await enqueueNotifications(pools.notify);
    await rl.query(`UPDATE notify.outbox SET status = 'SUPPRESSED', reason = 'test reset' WHERE status = 'QUEUED'`);
    const dm = await signIn('dm1');
    async function citizenSession(mobile: string) {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }
    const me = await citizenSession('9123452001');
    const quiet = await citizenSession('9123452002');
    const fileAs = async (h: Record<string, string> | null, subject: string) =>
      (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: h ?? {}, payload: { nodeId: 'SUB_A', subject, description: 'Details of the problem here.', complainant: { type: h ? 'CITIZEN' : 'ANONYMOUS' } } })).json().id as string;
    const g1 = await fileAs(me, 'Tap water muddy');
    const gq = await fileAs(quiet, 'Park lights');
    await fileAs(null, 'Anonymous one');
    // The second citizen turns SMS off.
    expect((await app.inject({ method: 'PUT', url: '/api/v1/notify/preferences', headers: quiet, payload: { smsEnabled: false, everyUpdate: false } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/notify/preferences', headers: { cookie: quiet.cookie } })).json()).toEqual({ smsEnabled: false, everyUpdate: false });

    const nowBase = new Date();
    const yr = nowBase.getUTCFullYear();
    const mo = nowBase.getUTCMonth();
    const dy = nowBase.getUTCDate() + 1;
    const night = new Date(Date.UTC(yr, mo, dy, 17, 0, 0)); // tomorrow 22:30 India time
    const expectedMorning = new Date(Date.UTC(yr, mo, dy + 1, 2, 30, 0)); // next day 08:00 India time
    const noon = new Date(Date.UTC(yr, mo, dy + 1, 6, 30, 0)); // next day 12:00 India time
    expect(inQuietHours(night, 21, 8)).toBe(true);
    expect(inQuietHours(noon, 21, 8)).toBe(false);
    const opts = { quietStartHour: 21, quietEndHour: 8, maxAttempts: 3 };
    const sms = new CapturingSms();

    expect(await enqueueNotifications(pools.notify)).toBe(2); // two named filings; nothing for the anonymous one
    expect(await enqueueNotifications(pools.notify)).toBe(0); // idempotent
    // Quiet hours: deferred to 08:00 India time, nothing sent.
    expect(await dispatchNotifications(pools.notify, ring, sms, { ...opts, now: night })).toMatchObject({ sent: 0, suppressed: 1, deferred: 1 });
    const nb = (await rl.query("SELECT not_before FROM notify.outbox WHERE grievance_id = $1", [g1])).rows[0].not_before as Date;
    expect(nb.toISOString()).toBe(expectedMorning.toISOString());
    await rl.query("UPDATE notify.outbox SET not_before = now() - interval '1 minute' WHERE grievance_id = $1", [g1]);
    expect(await dispatchNotifications(pools.notify, ring, sms, { ...opts, now: noon })).toMatchObject({ sent: 1 });
    expect(sms.sent).toEqual([{ mobile: '+919123452001', templateCode: 'GRIEVANCE_FILED', text: expect.stringMatching(/^नागरिक पल्स: आपकी शिकायत NP-\S+ दर्ज/) }]);
    expect((await rl.query("SELECT status, reason FROM notify.outbox WHERE grievance_id = $1", [gq])).rows[0]).toEqual({ status: 'SUPPRESSED', reason: 'citizen turned SMS off' });

    // Two quick status changes: the older is superseded; the newer waits for the one-per-day cap.
    await call(dm, 'PATCH', `/api/v1/intake/grievances/${g1}/status`, { toStatus: 'ACKNOWLEDGED' });
    await call(dm, 'PATCH', `/api/v1/intake/grievances/${g1}/status`, { toStatus: 'IN_PROGRESS' });
    await enqueueNotifications(pools.notify);
    expect(await dispatchNotifications(pools.notify, ring, sms, { ...opts, now: noon })).toMatchObject({ sent: 0, suppressed: 1, deferred: 1 });
    // Asking for every update lifts the cap.
    await app.inject({ method: 'PUT', url: '/api/v1/notify/preferences', headers: me, payload: { smsEnabled: true, everyUpdate: true } });
    await rl.query("UPDATE notify.outbox SET not_before = now() - interval '1 minute' WHERE grievance_id = $1 AND status = 'QUEUED'", [g1]);
    expect(await dispatchNotifications(pools.notify, ring, sms, { ...opts, now: noon })).toMatchObject({ sent: 1 });
    expect(sms.sent.at(-1)!.templateCode).toBe('STATUS_IN_PROGRESS');

    // Gateway failure: retried with backoff, then FAILED, visible to the operator.
    sms.fail = true;
    await call(dm, 'PATCH', `/api/v1/intake/grievances/${g1}/status`, { toStatus: 'RESOLVED' });
    await enqueueNotifications(pools.notify);
    for (let i = 0; i < 3; i++) {
      await rl.query("UPDATE notify.outbox SET not_before = now() - interval '1 minute' WHERE grievance_id = $1 AND status = 'QUEUED'", [g1]);
      await dispatchNotifications(pools.notify, ring, sms, { ...opts, now: noon });
    }
    const failed = (await call(dm, 'GET', '/api/v1/notify/outbox?nodeId=D144&status=FAILED')).json().messages;
    expect(failed).toEqual(expect.arrayContaining([expect.objectContaining({ template: 'STATUS_RESOLVED', attempts: 3, reason: 'gateway failed after retries' })]));
    expect(JSON.stringify(failed)).not.toContain('9123452001');
    await rl.end();
  });

  it('F08 add my voice and duplicate merge: one support per person, rule-based candidates, merge keeps everyone informed', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1', 'obs1')`);
    const dm = await signIn('dm1');
    async function citizenSession(mobile: string) {
      const rq = await app.inject({ method: "POST", url: "/api/v1/citizen/otp/request", payload: { mobileNumber: mobile, nodeId: "SUB_A" } });
      if (rq.statusCode >= 400) throw new Error(rq.body);
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }
    const a = await citizenSession('9123453001');
    const b = await citizenSession('9123453002');
    const c = await citizenSession('9123453003');
    const file = async (h: Record<string, string>, subject: string, shareable: boolean) =>
      (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: h, payload: { nodeId: 'SUB_B', subject, description: 'Water logging for days, call 9810099999.', shareable, complainant: { type: 'CITIZEN' } } })).json().id as string;
    const main = await file(a, 'Water logging near Sector 4 market', true);
    const dup = await file(b, 'Severe water logging Sector 4 market road', false);
    const unrelated = await file(c, 'Streetlight not working', true);

    // Neighbours see only shared problems, with scrubbed titles and a support count.
    const listed = (await app.inject({ method: 'GET', url: '/api/v1/public/grievances?nodeId=SUB_B' })).json().problems;
    expect(listed.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining([main, unrelated]));
    expect(listed.map((p: { id: string }) => p.id)).not.toContain(dup);
    expect(JSON.stringify(listed)).not.toContain('9810099999');

    // One support per person; not on your own; not on an unshared complaint.
    const support = (h: Record<string, string>, id: string) => app.inject({ method: 'POST', url: `/api/v1/intake/grievances/${id}/support`, headers: h });
    expect((await support(c, main)).json()).toEqual({ supports: 1 });
    expect((await support(c, main)).json().error.code).toBe('NP-INTAKE-0011');
    expect((await support(a, main)).json().error.code).toBe('NP-INTAKE-0011');
    expect((await support(a, dup)).json().error.code).toBe('NP-INTAKE-0001');
    expect((await support({}, main)).json().error.code).toBe('NP-CIT-0008');
    expect((await rl.query('SELECT count(*)::int AS n FROM intake.supports WHERE grievance_id = $1', [main])).rows[0].n).toBe(1);
    expect(Object.keys((await rl.query('SELECT * FROM intake.supports LIMIT 1')).rows[0]).sort()).toEqual(['created_at', 'grievance_id', 'nullifier']); // no citizen id

    // Rule-based duplicates: same area and service, close in time, overlapping title words.
    const cands = (await call(dm, 'GET', `/api/v1/intake/grievances/${dup}/duplicates`)).json().candidates;
    expect(cands[0]).toMatchObject({ id: main });
    expect(cands.map((x: { id: string }) => x.id)).not.toContain(unrelated);

    // Merge: duplicate becomes MERGED, its filer follows the main complaint, supports carry over.
    expect((await call(dm, 'POST', `/api/v1/intake/grievances/${dup}/merge`, { intoId: dup })).json().error.code).toBe('NP-CASE-0006');
    const merged = await call(dm, 'POST', `/api/v1/intake/grievances/${dup}/merge`, { intoId: main });
    expect(merged.statusCode, merged.body).toBe(200);
    expect((await call(dm, 'POST', `/api/v1/intake/grievances/${dup}/merge`, { intoId: main })).json().error.code).toBe('NP-CASE-0006');
    const bView = (await app.inject({ method: 'GET', url: '/api/v1/citizen/grievances', headers: { cookie: b.cookie } })).json().grievances;
    expect(bView.map((g: { id: string; status: string }) => [g.id, g.status])).toEqual(expect.arrayContaining([[dup, 'MERGED'], [main, 'NEW']]));
    const dupView = (await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${dup}`, headers: { cookie: b.cookie } })).json();
    expect(dupView.mergedInto).toMatch(/^NP-/);
    expect((await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${main}`, headers: { cookie: b.cookie } })).json().supports).toBe(2);

    // Both filers get the main complaint's next update.
    await enqueueNotifications(pools.notify);
    await call(dm, 'PATCH', `/api/v1/intake/grievances/${main}/status`, { toStatus: 'ACKNOWLEDGED' });
    await enqueueNotifications(pools.notify);
    const rcpt = (await rl.query(`SELECT recipient_id FROM notify.outbox WHERE grievance_id = $1 AND template_code = 'STATUS_ACKNOWLEDGED'`, [main])).rows.map((r) => r.recipient_id);
    expect(rcpt).toHaveLength(2);
    await rl.end();
  });

  it('F11 statutory appeals: rules from the Act, eligibility and windows, routing to the post holder, orders and the public register', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1', 'clerk1', 'ohead1')`);
    const dm = await signIn('dm1');
    const clerk = await signIn('clerk1');
    const oh = await signIn('ohead1');
    async function citizenSession(mobile: string) {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }
    const me = await citizenSession('9123454001');
    const other = await citizenSession('9123454002');
    const svc = (await call(dm, 'POST', '/api/v1/registry/services', { nodeId: 'D144', code: 'income_certificate', nameEn: 'Income certificate', nameHi: 'आय प्रमाण पत्र', departmentEn: 'Revenue', departmentHi: 'राजस्व', slaDays: 7 })).json().id as string;
    const office = (await rl.query(`INSERT INTO registry.offices (node_id, name_en, name_hi, department_en, department_hi, created_by) VALUES ('SUB_A','Tehsil office A','तहसील कार्यालय ए','Revenue','राजस्व',$1) RETURNING id`, [ids.get('dm1')])).rows[0].id;
    const post = (await rl.query(`INSERT INTO registry.posts (office_id, title_en, title_hi, created_by) VALUES ($1,'Sub-Divisional Magistrate','उप जिलाधिकारी',$2) RETURNING id`, [office, ids.get('dm1')])).rows[0].id;
    await rl.query(`INSERT INTO registry.post_holders (post_id, user_id, created_by) VALUES ($1,$2,$3)`, [post, ids.get('ohead1'), ids.get('dm1')]);
    await rl.query(`UPDATE registry.services SET first_appeal_officer_post_id = $2 WHERE id = $1`, [svc, post]);
    const fileG = async () => (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: me, payload: { nodeId: 'SUB_A', serviceId: svc, subject: 'Income certificate not issued', description: 'Applied 3 weeks ago.', complainant: { type: 'CITIZEN' } } })).json().id as string;
    const g = await fileG();
    const appeal = (h: Record<string, string>, body: object) => app.inject({ method: 'POST', url: '/api/v1/appeals', headers: h, payload: body });
    const grounds = 'The certificate was not issued within the notified time limit.';

    // No rule loaded: no appeal (never a guessed window). Only DM / department head load rules.
    expect((await appeal(me, { grievanceId: g, grounds })).json().error.code).toBe('NP-APPEAL-0009');
    const rule = { firstAppealWindowDays: 30, firstAppealDecisionDays: 30, secondAppealWindowDays: 60, secondAppealDecisionDays: 60, sourceReference: 'UP Janhit Guarantee Adhiniyam 2011, s.6; Rules 2011, r.5' };
    expect((await call(clerk, 'PUT', `/api/v1/appeal/rules/${svc}`, rule)).json().error.code).toBe('NP-POL-0001');
    expect((await call(dm, 'PUT', `/api/v1/appeal/rules/${svc}`, rule)).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/v1/appeal/rules/${svc}` })).json()).toMatchObject({ firstAppealWindowDays: 30 });

    // Not yet eligible (time limit not over); only the filer may appeal.
    expect((await appeal(me, { grievanceId: g, grounds })).json().error.code).toBe('NP-APPEAL-0003');
    await rl.query(`UPDATE intake.grievances SET sla_due_at = now() - interval '2 days' WHERE id = $1`, [g]);
    expect((await appeal(other, { grievanceId: g, grounds })).json().error.code).toBe('NP-APPEAL-0005');
    const filed = await appeal(me, { grievanceId: g, grounds });
    expect(filed.statusCode, filed.body).toBe(201);
    expect(filed.json()).toMatchObject({ level: 1, postVacant: false, routedNodeId: 'SUB_A' });
    const appealId = filed.json().id as string;
    expect((await appeal(me, { grievanceId: g, grounds })).json().error.code).toBe('NP-APPEAL-0004');
    expect((await appeal(me, { grievanceId: g, grounds, level: 2 })).json().error.code).toBe('NP-APPEAL-0008');

    // Outside the window: refused.
    const late = await fileG();
    await rl.query(`UPDATE intake.grievances SET sla_due_at = now() - interval '40 days' WHERE id = $1`, [late]);
    expect((await appeal(me, { grievanceId: late, grounds })).json().error.code).toBe('NP-APPEAL-0003');

    // The routed officer's queue; only that officer decides.
    const q = (await call(oh, 'GET', '/api/v1/appeals?nodeId=SUB_A')).json().appeals;
    expect(q).toEqual([expect.objectContaining({ id: appealId, status: 'FILED', overdue: false })]);
    const order = { decision: 'ALLOWED', textEn: 'Issue the certificate within 3 days. Penalty imposed.', textHi: 'तीन दिन में प्रमाण पत्र जारी करें। अर्थदंड लगाया गया।', orderReference: 'SDM/A/2026/17', orderedOn: '2026-12-01',
      entries: [{ kind: 'PENALTY', amountPaise: 25000 * 100, officerPostId: post }, { kind: 'COMPENSATION', amountPaise: 500 * 100 }] };
    expect((await call(dm, 'POST', `/api/v1/appeals/${appealId}/order`, order)).json().error.code).toBe('NP-POL-0001');
    expect((await call(oh, 'POST', `/api/v1/appeals/${appealId}/hearings`, { scheduledAt: '2026-12-05T05:30:00Z', mode: 'IN_PERSON', placeOrNote: 'Tehsil court room' })).statusCode).toBe(201);
    expect((await call(oh, 'POST', `/api/v1/appeals/${appealId}/order`, { ...order, entries: [{ kind: 'PENALTY', amountPaise: 100 }] })).json().error.code).toBe('NP-VAL-0001');
    const decided = await call(oh, 'POST', `/api/v1/appeals/${appealId}/order`, order);
    expect(decided.statusCode, decided.body).toBe(201);
    expect(decided.json()).toMatchObject({ status: 'DECIDED', order: { decision: 'ALLOWED' }, register: [{ kind: 'PENALTY', amountPaise: 2500000 }, { kind: 'COMPENSATION', amountPaise: 50000 }] });
    expect((await call(oh, 'POST', `/api/v1/appeals/${appealId}/order`, order)).json().error.code).toBe('NP-APPEAL-0007');
    await expect(rl.query(`UPDATE appeal.orders SET decision = 'DISMISSED'`)).resolves.toBeDefined(); // owner can; the module role cannot:
    await expect(pools.appeal.query(`UPDATE appeal.orders SET decision = 'DISMISSED'`)).rejects.toThrow(/permission denied/);
    await rl.query(`UPDATE appeal.orders SET decision = 'ALLOWED' WHERE appeal_id = $1`, [appealId]);

    // The filer sees it; the decision is notified; the public register shows posts and amounts, no names.
    const view = (await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${g}`, headers: { cookie: me.cookie } })).json();
    expect(view.appeals).toEqual([expect.objectContaining({ level: 1, status: 'DECIDED', order: expect.objectContaining({ decision: 'ALLOWED' }) })]);
    expect((await app.inject({ method: 'GET', url: `/api/v1/appeals/${appealId}`, headers: { cookie: other.cookie } })).json().error.code).toBe('NP-APPEAL-0001');
    await enqueueNotifications(pools.notify);
    expect((await rl.query(`SELECT count(*)::int AS n FROM notify.outbox WHERE dedupe_key = $1`, [`appeal:${appealId}`])).rows[0].n).toBe(1);
    const reg = (await app.inject({ method: 'GET', url: '/api/v1/public/penalty-register?nodeId=D144' })).json().entries;
    expect(reg).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'PENALTY', amountPaise: 2500000, post: expect.objectContaining({ titleEn: 'Sub-Divisional Magistrate' }) })]));
    expect(JSON.stringify(reg)).not.toContain('ohead1');

    // Second appeal after the first is decided: to the service's area.
    const second = await appeal(me, { grievanceId: g, grounds: 'Order of first appeal not complied with.', level: 2 });
    expect(second.json()).toMatchObject({ level: 2, routedNodeId: 'D144', postVacant: false });
    // Leave no overdue complaints behind for the escalation and KPI tests that follow.
    await rl.query(`UPDATE intake.grievances SET sla_due_at = now() + interval '30 days' WHERE id = ANY($1::uuid[])`, [[g, late]]);
    await rl.end();
  });

  it('F12 consent and data rights: notice, consent, access export, nominee, DPO-approved erasure that crypto-shreds, receipt erasure', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dpo1', 'clerk1')`);
    async function citizenSession(mobile: string) {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }
    const me = await citizenSession('9123455001');
    const get = (url: string, h: Record<string, string> = me) => app.inject({ method: 'GET', url, headers: { cookie: h.cookie ?? '' } });
    const send = (method: 'POST' | 'PUT', url: string, payload: object, h: Record<string, string> = me) => app.inject({ method, url, headers: h, payload });

    // Notice and consent, against the version read.
    const n = (await app.inject({ method: 'GET', url: '/api/v1/privacy/notice' })).json();
    expect(n.version).toBe(1);
    expect(n.purposes.map((p: { code: string }) => p.code)).toEqual(['GOVT_FOLLOWUP', 'PARTY_CONTACT', 'PUBLISHER_POLLS']);
    expect((await send('PUT', '/api/v1/privacy/consents', { noticeVersion: 99, decisions: { GOVT_FOLLOWUP: true } })).json().error.code).toBe('NP-CONSENT-0006');
    expect((await send('PUT', '/api/v1/privacy/consents', { noticeVersion: 1, decisions: { SELL_DATA: true } })).json().error.code).toBe('NP-CONSENT-0002');
    expect((await send('PUT', '/api/v1/privacy/consents', { noticeVersion: 1, decisions: { GOVT_FOLLOWUP: true, PARTY_CONTACT: true } })).statusCode).toBe(200);
    expect((await send('PUT', '/api/v1/privacy/consents', { noticeVersion: 1, decisions: { PARTY_CONTACT: false } })).statusCode).toBe(200); // withdraw
    const cons = (await get('/api/v1/privacy/consents')).json().consents;
    expect(cons.find((c: { code: string }) => c.code === 'PARTY_CONTACT').granted).toBe(false);
    expect(cons.find((c: { code: string }) => c.code === 'PUBLISHER_POLLS').granted).toBeNull();

    // Data held: a complaint with a photo.
    const g = (await send('POST', '/api/v1/intake/grievances', { nodeId: 'SUB_A', subject: 'Pension not credited for Ram Lal', description: 'My father Ram Lal, pension stopped.', complainant: { type: 'CITIZEN' } })).json().id;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('0000000d49484452000000010000000108060000001f15c4890000000049454e44ae426082', 'hex')]);
    const up = (await send('POST', '/api/v1/media/uploads', { mime: 'image/png', size: png.length })).json();
    expect((await app.inject({ method: 'PUT', url: `/api/v1/media/uploads/${up.id}`, headers: { ...me, 'content-type': 'image/png' }, payload: png })).statusCode).toBe(200);
    await send('POST', `/api/v1/intake/grievances/${g}/evidence`, { mediaId: up.id });

    // Right of access: one export with everything, logged as a completed request.
    const ex = (await get('/api/v1/privacy/export')).json();
    expect(ex.profile.mobile).toBe('+919123455001');
    expect(ex.complaints).toEqual([expect.objectContaining({ description: 'My father Ram Lal, pension stopped.', history: [expect.objectContaining({ status: 'NEW' })] })]);
    expect(ex.files).toHaveLength(1);
    expect(ex.consents.length).toBe(3);

    // Nominee recorded at once (encrypted); erasure waits for the DPO, one open at a time.
    expect((await send('POST', '/api/v1/privacy/requests', { kind: 'NOMINEE', nominee: { name: 'Sita Devi', mobile: '9812345678' } })).statusCode).toBe(201);
    expect((await rl.query(`SELECT nominee_enc FROM consent.dsr_requests WHERE kind = 'NOMINEE' ORDER BY created_at DESC LIMIT 1`)).rows[0].nominee_enc).not.toContain('Sita');
    const er = await send('POST', '/api/v1/privacy/requests', { kind: 'ERASURE', detail: 'Please delete my data.' });
    expect(er.statusCode).toBe(201);
    expect((await send('POST', '/api/v1/privacy/requests', { kind: 'ERASURE' })).json().error.code).toBe('NP-CONSENT-0005');
    const mine = (await get('/api/v1/privacy/requests')).json().requests;
    expect(mine.map((r: { kind: string; status: string }) => `${r.kind}:${r.status}`)).toEqual(expect.arrayContaining(['ERASURE:OPEN', 'NOMINEE:DONE', 'ACCESS:DONE']));

    // DPO queue and decision; others may not decide.
    const clerk = await signIn('clerk1');
    expect((await call(clerk, 'GET', '/api/v1/privacy/dsr?nodeId=D144')).json().error.code).toBe('NP-POL-0001');
    const dpo = await signIn('dpo1');
    const queue = (await call(dpo, 'GET', '/api/v1/privacy/dsr?nodeId=D144&status=OPEN')).json().requests;
    expect(queue).toEqual(expect.arrayContaining([expect.objectContaining({ id: er.json().id, kind: 'ERASURE', overdue: false })]));
    const done = await call(dpo, 'POST', `/api/v1/privacy/dsr/${er.json().id}/decide?nodeId=D144`, { approve: true, outcome: 'No legal hold; erased.' });
    expect(done.json()).toMatchObject({ status: 'DONE', complaints: 1, files: 1 });
    expect((await call(dpo, 'POST', `/api/v1/privacy/dsr/${er.json().id}/decide?nodeId=D144`, { approve: true, outcome: 'again' })).json().error.code).toBe('NP-CONSENT-0004');

    // Crypto-shredded: identity gone, session revoked, text replaced, file key destroyed; the de-identified record stays.
    const cz = (await rl.query(`SELECT status, display_name FROM citizen.citizens c JOIN citizen.sessions s ON s.citizen_id = c.id WHERE s.revoked_at IS NOT NULL AND s.revoke_reason = 'data erased' LIMIT 1`)).rows[0];
    expect(cz).toEqual({ status: 'DISABLED', display_name: null });
    expect((await get('/api/v1/privacy/consents')).json().error.code).toBe('NP-CIT-0008');
    const gr = (await rl.query('SELECT description, subject, status, node_id FROM intake.grievances WHERE id = $1', [g])).rows[0];
    expect(gr).toMatchObject({ description: '[erased at the request of the person who filed it]', status: 'NEW', node_id: 'SUB_A' });
    expect((await rl.query('SELECT status, key_enc FROM media.objects WHERE id = $1', [up.id])).rows[0]).toEqual({ status: 'ERASED', key_enc: null });
    // The same number can register afresh as a new person.
    const again = await citizenSession('9123455001');
    expect((await get('/api/v1/citizen/grievances', again)).json().grievances).toEqual([]);

    // Anonymous: export and erase with the receipt alone.
    const anon = (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', payload: { nodeId: 'SUB_A', subject: 'Bribe asked at ration shop', description: 'Dealer at shop 12 asks Rs 50 extra.', complainant: { type: 'ANONYMOUS' } } })).json();
    expect((await app.inject({ method: 'POST', url: '/api/v1/privacy/receipt/export', payload: { secret: anon.receiptSecret } })).json().complaint.description).toContain('shop 12');
    expect((await app.inject({ method: 'POST', url: '/api/v1/privacy/receipt/erase', payload: { secret: anon.receiptSecret } })).statusCode).toBe(200);
    expect((await rl.query('SELECT description FROM intake.grievances WHERE id = $1', [anon.id])).rows[0].description).toContain('[erased');
    await rl.end();
  });

  it('Phase 5 registry: service guide, office charter, participation ladder, office claims, localities and LGD coverage', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1', 'ohead1', 'gov1', 'gov2', 'clerk1')`);
    const dm = await signIn('dm1');
    const oh = await signIn('ohead1');
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    const cr = async (nodeId: string, kind: string, payload: object) => {
      const p = await call(g1, 'POST', '/api/v1/change-requests', { nodeId, kind, payload, reason: 'phase 5 registry test' });
      if (p.statusCode !== 201) return p;
      return call(g2, 'POST', `/api/v1/change-requests/${p.json().id}/votes`, { verdict: 'APPROVE' });
    };

    // F06: the "what do I need" guide, with its citation.
    const svcRes = await call(dm, 'POST', '/api/v1/registry/services', { nodeId: 'D144', code: 'caste_cert_p5', nameEn: 'Caste certificate (P5)', nameHi: 'जाति प्रमाण पत्र', departmentEn: 'Revenue', departmentHi: 'राजस्व', slaDays: 14 });
    expect(svcRes.statusCode, svcRes.body).toBe(201);
    const svc = svcRes.json().id;
    const tpl = { documentsEn: ['Aadhaar card (copy)', 'Self-declaration'], documentsHi: ['आधार कार्ड (प्रति)', 'स्व-घोषणा पत्र'], feeEn: 'No fee', feeHi: 'कोई शुल्क नहीं', howToApplyEn: 'Apply at a CSC or online on e-District.', howToApplyHi: 'जन सेवा केंद्र या ई-डिस्ट्रिक्ट पर आवेदन करें।', citation: 'UP Revenue Dept G.O. 1234/2014' };
    const tset = await call(dm, "PUT", `/api/v1/registry/services/${svc}/template`, tpl);
    expect(tset.statusCode, tset.body).toBe(200);
    const guide = (await app.inject({ method: 'GET', url: `/api/v1/public/services/${svc}/guide` })).json();
    expect(guide).toMatchObject({ slaDays: 14, template: { documentsEn: tpl.documentsEn, citation: tpl.citation }, appeal: null });

    // F17: charter with timings and grievance officer by post, never by name.
    const office = (await rl.query(`INSERT INTO registry.offices (node_id, name_en, name_hi, department_en, department_hi, created_by) VALUES ('SUB_A','Tehsil Revenue Office','तहसील राजस्व कार्यालय','Revenue','राजस्व',$1) RETURNING id`, [ids.get('dm1')])).rows[0].id;
    const post = (await rl.query(`INSERT INTO registry.posts (office_id, title_en, title_hi, created_by) VALUES ($1,'Tehsildar','तहसीलदार',$2) RETURNING id`, [office, ids.get('dm1')])).rows[0].id;
    await rl.query(`INSERT INTO registry.post_holders (post_id, user_id, created_by) VALUES ($1,$2,$3)`, [post, ids.get('ohead1'), ids.get('dm1')]);
    expect((await call(dm, 'PATCH', `/api/v1/registry/offices/${office}/charter`, { timingsEn: 'Mon–Sat 10:00–17:00', timingsHi: 'सोम–शनि 10:00–17:00', grievanceOfficerPostId: post, statePortalUrl: 'https://jansunwai.up.nic.in' })).statusCode).toBe(200);
    const charter = (await app.inject({ method: 'GET', url: `/api/v1/public/offices/${office}/charter` })).json();
    expect(charter).toMatchObject({ participationLevel: 'L0', grievanceOfficer: { en: 'Tehsildar' }, posts: [{ titleEn: 'Tehsildar', filled: true }] });
    expect(charter.services.map((x: { id: string }) => x.id)).toContain(svc);
    expect(JSON.stringify(charter)).not.toContain('ohead1');

    // F110: an officer of the office claims it; the district verifies; L2 at once. No self-verification; one pending at a time.
    const clerk = await signIn('clerk1');
    expect((await call(clerk, 'POST', `/api/v1/registry/offices/${office}/claim`, { evidence: 'OFFICIAL_EMAIL', evidenceRef: 'tehsildar-a@up.gov.in' })).json().error.code).toBe('NP-POL-0001');
    const claim = await call(oh, 'POST', `/api/v1/registry/offices/${office}/claim`, { evidence: 'OFFICIAL_EMAIL', evidenceRef: 'tehsildar-a@up.gov.in' });
    expect(claim.statusCode, claim.body).toBe(201);
    expect((await call(oh, 'POST', `/api/v1/registry/offices/${office}/claim`, { evidence: 'OFFICE_ORDER', evidenceRef: 'order 12' })).json().error.code).toBe('NP-CR-0005');
    expect((await call(dm, 'GET', '/api/v1/registry/office-claims?nodeId=D144')).json().claims[0]).toMatchObject({ officeId: office, status: 'PENDING' });
    expect((await call(dm, 'POST', `/api/v1/registry/office-claims/${claim.json().id}/decide`, { verify: true })).json()).toEqual({ status: 'VERIFIED', participationLevel: 'L2' });

    // F108: higher levels only by quorum; history is public.
    const up = await cr('SUB_A', 'OFFICE_PARTICIPATION_SET', { officeId: office, level: 'L3', note: 'API integration live' });
    expect(up.json().status).toBe('APPLIED');
    const hist = (await app.inject({ method: 'GET', url: `/api/v1/public/offices/${office}/charter` })).json().participationHistory;
    expect(hist.map((h: { to: string }) => h.to)).toEqual(['L2', 'L3']);
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/offices?nodeId=D144' })).json().offices).toEqual(expect.arrayContaining([expect.objectContaining({ id: office, participationLevel: 'L3' })]));

    // F96: localities only under the finest area, by quorum.
    expect((await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'LOCALITY_ADD', payload: { kind: 'COLONY', nameEn: 'Shanti Nagar', nameHi: 'शांति नगर' }, reason: 'test' })).json().error.code).toBe('NP-VAL-0001');
    expect((await cr('SUB_A', 'LOCALITY_ADD', { kind: 'MOHALLA', nameEn: 'Purana Bazaar', nameHi: 'पुराना बाज़ार' })).json().status).toBe('APPLIED');
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/localities?nodeId=SUB_A' })).json().localities).toEqual([expect.objectContaining({ kind: 'MOHALLA', nameEn: 'Purana Bazaar' })]);

    // F81: LGD units missing from the tree are listed with ready change requests; once the parent is added, the child becomes ready.
    await rl.query(`INSERT INTO platform.lgd_units (lgd_code, level, parent_code, name_en, name_hi) VALUES ('144','DISTRICT','9','Gautam Buddha Nagar',NULL), ('7001','SUBDISTRICT','144','Tehsil C','तहसील सी'), ('700101','VILLAGE','7001','Village X',NULL)`);
    const cov = (await call(g1, 'GET', '/api/v1/platform/coverage?nodeId=D144')).json();
    expect(cov).toMatchObject({ lgdCode: '144', total: 2, present: 0 });
    const ready = cov.missing.find((m: { lgdCode: string }) => m.lgdCode === '7001').proposal;
    expect(cov.missing.find((m: { lgdCode: string }) => m.lgdCode === '700101').proposal).toBeNull();
    expect((await cr(ready.nodeId, ready.kind, ready.payload)).json().status).toBe('APPLIED');
    await new Promise((r) => setTimeout(r, 300)); // tree reload after the change
    await policy.reload('test');
    const cov2 = (await call(g1, 'GET', '/api/v1/platform/coverage?nodeId=D144')).json();
    expect(cov2.present).toBe(1);
    expect(cov2.missing[0].proposal).toMatchObject({ nodeId: 'LGD_7001', payload: { level: 'VILLAGE' } });
    await rl.end();
  });

  it('Phase 5 intake: SLA pause for documents, geofenced closure proof, sealed identity with access log, citizen-carried bridge, platform complaints', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1', 'dpo1', 'sre1')`);
    const dm = await signIn('dm1');
    async function citizenSession(mobile: string) {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }
    const me = await citizenSession('9123456001');
    const svc = (await call(dm, 'POST', '/api/v1/registry/services', { nodeId: 'D144', code: 'drain_desilting_p5', nameEn: 'Drain de-silting', nameHi: 'नाली सफाई', departmentEn: 'Municipal', departmentHi: 'नगर', slaDays: 5 })).json().id;
    expect((await call(dm, 'PUT', `/api/v1/registry/services/${svc}/geofence`, { radiusM: 200 })).statusCode).toBe(200);
    const loc = (await rl.query(`INSERT INTO registry.localities (node_id, kind, name_en, name_hi) VALUES ('SUB_A','COLONY','Green Park P5','ग्रीन पार्क') RETURNING id`)).rows[0].id;
    const fileG = (body: object) => app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: me, payload: { nodeId: 'SUB_A', serviceId: svc, subject: 'Drain choked', description: 'Overflowing near gate 2.', complainant: { type: 'CITIZEN' }, ...body } });
    const bad = await fileG({ localityId: '00000000-0000-0000-0000-000000000000' });
    expect(bad.json().error.code).toBe('NP-INTAKE-0016');
    const g = (await fileG({ localityId: loc, location: { lat: 28.4744, lng: 77.504 } })).json().id;

    // F32: pause only for a document request; citizen sees it and answers; the due date moves by the paused time.
    expect((await call(dm, 'POST', `/api/v1/intake/grievances/${g}/pause`, { documents: 'Photo of the drain' })).json().error.code).toBe('NP-INTAKE-0014'); // still NEW
    await call(dm, 'PATCH', `/api/v1/intake/grievances/${g}/status`, { toStatus: 'ACKNOWLEDGED' });
    const due0 = (await rl.query('SELECT sla_due_at FROM intake.grievances WHERE id = $1', [g])).rows[0].sla_due_at as Date;
    expect((await call(dm, 'POST', `/api/v1/intake/grievances/${g}/pause`, { documents: 'Please share the house number and a photo of the blocked drain.' })).statusCode).toBe(200);
    await rl.query(`UPDATE intake.grievances SET sla_paused_at = sla_paused_at - interval '2 days' WHERE id = $1`, [g]); // two days pass
    const pv = (await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${g}`, headers: { cookie: me.cookie } })).json();
    expect(pv.paused).toMatchObject({ documents: expect.stringContaining('house number') });
    expect((await call(dm, 'POST', `/api/v1/intake/grievances/${g}/pause`, { documents: 'Another request' })).json().error.code).toBe('NP-INTAKE-0014');
    expect((await app.inject({ method: 'POST', url: `/api/v1/citizen/grievances/${g}/respond`, headers: me, payload: { response: 'House 14; photo attached.' } })).statusCode).toBe(200);
    const due1 = (await rl.query('SELECT sla_due_at, sla_paused_at FROM intake.grievances WHERE id = $1', [g])).rows[0];
    expect(due1.sla_paused_at).toBeNull();
    expect(Math.round((new Date(due1.sla_due_at).getTime() - due0.getTime()) / 3600_000)).toBe(48);
    await enqueueNotifications(pools.notify);
    expect((await rl.query(`SELECT count(*)::int AS n FROM notify.outbox WHERE grievance_id = $1 AND template_code = 'DOCUMENTS_REQUESTED'`, [g])).rows[0].n).toBe(1);

    // F34: resolving needs a closure proof; its EXIF GPS is compared with the complaint location.
    await call(dm, 'PATCH', `/api/v1/intake/grievances/${g}/status`, { toStatus: 'IN_PROGRESS' });
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${g}/status`, { toStatus: 'RESOLVED' })).json().error.code).toBe('NP-INTAKE-0013');
    // A JPEG with an EXIF GPS IFD (big-endian TIFF), ~5 km from the complaint.
    const rat = (n: number, d = 1) => { const b = Buffer.alloc(8); b.writeUInt32BE(n); b.writeUInt32BE(d, 4); return b; };
    const ifd = (entries: [number, number, number, Buffer | number][], dataStart: number) => {
      const head = Buffer.alloc(2 + entries.length * 12 + 4); head.writeUInt16BE(entries.length);
      const data: Buffer[] = []; let off = dataStart + head.length;
      entries.forEach(([tag, type, count, v], k) => {
        const o = 2 + k * 12; head.writeUInt16BE(tag, o); head.writeUInt16BE(type, o + 2); head.writeUInt32BE(count, o + 4);
        if (typeof v === 'number') head.writeUInt32BE(v, o + 8);
        else if (v.length <= 4) v.copy(head, o + 8);
        else { head.writeUInt32BE(off, o + 8); data.push(v); off += v.length; }
      });
      return Buffer.concat([head, ...data]);
    };
    const gpsAt = (lat: number, lng: number) => {
      const ifd0 = ifd([[0x8825, 4, 1, 26]], 8); // GPS IFD pointer at offset 8 + 18 = 26
      const deg = (x: number) => Buffer.concat([rat(Math.floor(x)), rat(Math.floor((x % 1) * 60)), rat(Math.round((((x % 1) * 60) % 1) * 60 * 1000), 1000)]);
      const gpsIfd = ifd([[1, 2, 2, Buffer.from('N\0')], [2, 5, 3, deg(lat)], [3, 2, 2, Buffer.from('E\0')], [4, 5, 3, deg(lng)]], 26);
      const tiff = Buffer.concat([Buffer.from('MM\0\x2a\0\0\0\x08', 'latin1'), ifd0, gpsIfd]);
      const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
      const h = Buffer.alloc(4); h.writeUInt16BE(0xffe1); h.writeUInt16BE(app1.length + 2, 2);
      return Buffer.concat([Buffer.from([0xff, 0xd8]), h, app1, Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9])]);
    };
    const proof = async (bytes: Buffer, location?: object) => {
      const d = (await call(dm, 'POST', '/api/v1/media/uploads', { mime: 'image/jpeg', size: bytes.length, purpose: 'CLOSURE_PROOF', ...(location ? { location } : {}) })).json();
      const put = await app.inject({ method: 'PUT', url: `/api/v1/media/uploads/${d.id}`, headers: { cookie: dm.cookie, 'x-csrf-token': dm.csrf, 'content-type': 'image/jpeg' }, payload: bytes });
      expect(put.statusCode, put.body).toBe(200);
      expect((await call(dm, 'POST', `/api/v1/intake/grievances/${g}/evidence`, { mediaId: d.id })).statusCode).toBe(200);
      return d.id as string;
    };
    const far = await proof(gpsAt(28.52, 77.504));
    const near = await proof(gpsAt(28.4745, 77.5041), { lat: 1, lng: 1 }); // EXIF wins over the device report
    const ev = (await call(dm, 'GET', `/api/v1/intake/grievances/${g}`)).json().evidence;
    expect(ev.find((e: { id: string }) => e.id === far)).toMatchObject({ offSite: true });
    expect(ev.find((e: { id: string }) => e.id === near)).toMatchObject({ offSite: false });
    expect(ev.find((e: { id: string }) => e.id === near).distanceM).toBeLessThan(50);
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${g}/status`, { toStatus: 'RESOLVED' })).statusCode).toBe(200);

    // F102: the citizen sees every look-up by role and time, and every unsealing of their number with its reason.
    const unsealed = await call(dm, 'POST', `/api/v1/intake/grievances/${g}/contact`, { reason: 'To fix a site visit time with the filer.' });
    expect(unsealed.json()).toEqual({ mobile: '+919123456001' });
    const log = (await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${g}/access-log`, headers: { cookie: me.cookie } })).json().entries;
    expect(log[0]).toMatchObject({ kind: 'CONTACT_UNSEALED', roles: ['DISTRICT_MAGISTRATE'], reason: expect.stringContaining('site visit') });
    expect(log.some((e: { kind: string }) => e.kind === 'VIEWED')).toBe(true);
    expect(JSON.stringify(log)).not.toContain('dm1');
    // Consent withdrawn: no unsealing.
    await app.inject({ method: 'PUT', url: '/api/v1/privacy/consents', headers: me, payload: { noticeVersion: 1, decisions: { GOVT_FOLLOWUP: false } } });
    expect((await call(dm, 'POST', `/api/v1/intake/grievances/${g}/contact`, { reason: 'Second call for the visit.' })).json().error.code).toBe('NP-INTAKE-0015');

    // F109: a ready pack for an office not on the platform; the citizen records where they submitted it.
    const off = (await rl.query(`INSERT INTO registry.offices (node_id, name_en, name_hi, department_en, department_hi, address_en, state_portal_url, cpgrams_org, created_by)
      VALUES ('D144','Municipal Office','नगर कार्यालय','Municipal','नगर','Civic Centre, Sector 20','https://jansunwai.up.nic.in','Govt of UP',$1) RETURNING id`, [ids.get('dm1')])).rows[0].id;
    const pack = (await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${g}/bridge-pack`, headers: { cookie: me.cookie } })).json();
    expect(pack).toMatchObject({ onPlatform: false, office: { id: off } });
    expect(pack.text).toContain('Drain choked');
    // This letter goes to CPGRAMS in the citizen's own name, so it may not assert a
    // statutory deadline the platform cannot stand behind. Until a human confirms
    // the Act notifying this service at this node (registry.services
    // source_act_verified, see db/migrations/0055_demo_provenance.sql), it asks for
    // action and a reply WITHOUT naming a time limit.
    expect(pack.text).not.toContain('5 days');
    expect(pack.text).not.toContain('statutory time limit');
    expect(pack.text).toContain('timeline notified for this service');
    expect(pack.destinations.map((d: { channel: string }) => d.channel)).toEqual(['CPGRAMS', 'STATE_PORTAL', 'POST']);
    // Once the Act is confirmed, the statutory sentence comes back.
    await rl.query(
      `UPDATE registry.services SET source_act_en = $1, source_act_hi = $2, source_act_verified = true
        WHERE id = (SELECT service_id FROM intake.grievances WHERE id = $3)`,
      ['Uttar Pradesh Janhit Guarantee Adhiniyam, 2011', 'उत्तर प्रदेश जनहित गारंटी अधिनियम, 2011', g]
    );
    const packVerified = (await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${g}/bridge-pack`, headers: { cookie: me.cookie } })).json();
    expect(packVerified.text).toContain('5 days');
    expect(packVerified.text).toContain('Janhit Guarantee Adhiniyam');
    expect(packVerified.text).toContain('The statutory time limit for this service is 5 days');
    expect((await app.inject({ method: 'POST', url: `/api/v1/citizen/grievances/${g}/external-refs`, headers: me, payload: { channel: 'CPGRAMS', reference: 'GOVUP/E/2026/0012345', submittedOn: '2026-12-01' } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${g}/bridge-pack`, headers: { cookie: me.cookie } })).json().references).toEqual([expect.objectContaining({ channel: 'CPGRAMS', remindAfter: expect.stringMatching(/2026-12-31/) })]);

    // F18: complaints about the platform go to the operator/DPO queue, never an office.
    const pc = await app.inject({ method: 'POST', url: '/api/v1/platform-complaints', headers: me, payload: { category: 'ACCESS', text: 'The Hindi font is too small on my phone.' } });
    expect(pc.statusCode).toBe(201);
    expect((await call(dm, 'GET', '/api/v1/platform-complaints?nodeId=D144')).json().error.code).toBe('NP-POL-0001');
    const sre = await signIn('sre1');
    expect((await call(sre, 'GET', '/api/v1/platform-complaints?nodeId=D144&status=OPEN')).json().complaints).toEqual(expect.arrayContaining([expect.objectContaining({ id: pc.json().id, signedIn: true })]));
    expect((await call(sre, 'POST', `/api/v1/platform-complaints/${pc.json().id}/answer?nodeId=D144`, { response: 'Fixed in the next release: text size follows your phone setting.' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/platform-complaints/mine', headers: { cookie: me.cookie } })).json().complaints[0]).toMatchObject({ status: 'CLOSED', response: expect.stringContaining('Fixed') });
    await rl.query(`UPDATE intake.grievances SET sla_due_at = now() + interval '30 days' WHERE id = $1`, [g]);
    await rl.end();
  });

  it('Phase 5 IAM: delegation with acting-for tags, interim appointments that lapse, passkeys with clone detection, escalation ladder', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL`);
    const oh = await signIn('ohead1');
    const roles = async (s: { cookie: string; csrf: string }) => (await call(s, 'GET', '/api/v1/auth/session')).json().assignments.map((a: { role: string }) => a.role).sort();

    // F35: delegate own role only; no loops; the delegate gets it, tagged "acting for"; revocable early.
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const notMine = await call(oh, 'POST', '/api/v1/iam/delegations', { toUsername: 'clerk1', role: 'DISTRICT_MAGISTRATE', nodeId: 'D144', startsAt: iso(now - 1000), endsAt: iso(now + 86_400_000), reason: 'on leave' });
    expect(notMine.json().error.code, notMine.body).toBe('NP-POL-0001');
    expect((await call(oh, 'POST', '/api/v1/iam/delegations', { toUsername: 'clerk1', role: 'OFFICE_HEAD', nodeId: 'SUB_A', startsAt: iso(now - 1000), endsAt: iso(now + 100 * 86_400_000), reason: 'on leave' })).json().error.code).toBe('NP-VAL-0001');
    const d = await call(oh, 'POST', '/api/v1/iam/delegations', { toUsername: 'clerk1', role: 'OFFICE_HEAD', nodeId: 'SUB_A', startsAt: iso(now - 1000), endsAt: iso(now + 7 * 86_400_000), reason: 'Earned leave 1–7 Dec' });
    expect(d.statusCode, d.body).toBe(201);
    const clerk = await signIn('clerk1');
    expect(await roles(clerk)).toEqual(['OFFICER', 'OFFICE_HEAD']);
    // Re-delegating a delegated role, or delegating back (a loop), is refused.
    const passOn = await call(clerk, 'POST', '/api/v1/iam/delegations', { toUsername: 'clerk2', role: 'OFFICE_HEAD', nodeId: 'SUB_A', startsAt: iso(now), endsAt: iso(now + 86_400_000), reason: 'pass on' });
    expect(passOn.json().error.code, passOn.body).toBe('NP-POL-0001');
    const loop = await call(clerk, 'POST', '/api/v1/iam/delegations', { toUsername: 'ohead1', role: 'OFFICER', nodeId: 'SUB_A', startsAt: iso(now), endsAt: iso(now + 86_400_000), reason: 'swap back' });
    expect(loop.json().error.code, loop.body).toBe('NP-POL-0001');
    // An action taken with it is tagged in the audit outbox.
    const actG = (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', payload: { nodeId: 'SUB_A', subject: 'Acting test', description: 'For the acting-for tag.', complainant: { type: 'ANONYMOUS' } } })).json().id;
    expect((await call(clerk, 'PATCH', `/api/v1/intake/grievances/${actG}/status`, { toStatus: 'ACKNOWLEDGED' })).statusCode).toBe(200);
    const tag = `%OFFICE_HEAD@acting-for:${ids.get('ohead1')}%`;
    const tagged = (await rl.query(`SELECT (SELECT count(*) FROM audit.ledger WHERE array_to_string(actor_roles, ',') LIKE $1) + (SELECT count(*) FROM intake.audit_outbox WHERE array_to_string(actor_roles, ',') LIKE $1) AS n`, [tag])).rows[0];
    expect(Number(tagged.n)).toBeGreaterThan(0);
    expect((await call(oh, 'POST', `/api/v1/iam/delegations/${d.json().id}/revoke`, {})).statusCode).toBe(200);
    expect(await roles(clerk)).toEqual(['OFFICER']);

    // F113: an interim appointment carries an end date and lapses by itself.
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    const grant = async (expiresAt: string) => call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'ROLE_GRANT', payload: { userId: ids.get('clerk2'), role: 'INTEGRITY_REVIEWER', expiresAt }, reason: 'interim moderator' });
    expect((await grant(iso(now - 60_000))).json().error.code).toBe('NP-VAL-0001');
    const p = await grant(iso(now + 30 * 86_400_000));
    expect(p.statusCode, p.body).toBe(201);
    expect((await call(g2, 'POST', `/api/v1/change-requests/${p.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    const c2 = await signIn('clerk2');
    expect(await roles(c2)).toContain('INTEGRITY_REVIEWER');
    await rl.query(`UPDATE iam.role_assignments SET expires_at = now() - interval '1 second' WHERE role = 'INTEGRITY_REVIEWER' AND user_id = $1`, [ids.get('clerk2')]);
    expect(await roles(c2)).not.toContain('INTEGRITY_REVIEWER');
    await cleanupIam(pools.iam);
    expect((await rl.query(`SELECT revoked_at IS NOT NULL AS r FROM iam.role_assignments WHERE role = 'INTEGRITY_REVIEWER' AND user_id = $1`, [ids.get('clerk2')])).rows[0].r).toBe(true);

    // F73: a software authenticator (P-256) registers a passkey, then signs in with it; a replayed counter revokes it.
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    const coseKey = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
    const credId = randomBytes(16);
    const rpHash = createHash('sha256').update('localhost').digest(); // test config: PUBLIC_ORIGIN http://localhost:5173
    const b64 = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
    const counterBuf = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
    const clientData = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin: 'http://localhost:5173', crossOrigin: false }));
    const regRes = await call(oh, 'POST', '/api/v1/auth/passkeys/register/options', {});
    expect(regRes.statusCode, regRes.body).toBe(200);
    const regOpts = regRes.json();
    const credLen = Buffer.alloc(2); credLen.writeUInt16BE(credId.length);
    const authDataReg = Buffer.concat([rpHash, Buffer.from([0x45]), counterBuf(0), Buffer.alloc(16), credLen, credId, Buffer.from(coseKey)]);
    const attObj = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authDataReg]]) as never);
    const reg = await call(oh, 'POST', '/api/v1/auth/passkeys/register/verify', {
      name: 'Office laptop', response: { id: b64(credId), rawId: b64(credId), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(clientData('webauthn.create', regOpts.challenge)), attestationObject: b64(attObj), transports: ['internal'] } }
    });
    expect(reg.statusCode, reg.body).toBe(201);
    const assertWith = async (counter: number) => {
      const l = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'ohead1', password: PW } });
      const ck = cookieOf(l);
      const h = { cookie: ck, 'x-csrf-token': l.json().csrfToken };
      const o = (await app.inject({ method: 'POST', url: '/api/v1/auth/passkeys/auth/options', headers: h })).json();
      const ad = Buffer.concat([rpHash, Buffer.from([0x05]), counterBuf(counter)]);
      const cd = clientData('webauthn.get', o.challenge);
      const sig = createSign('SHA256').update(Buffer.concat([ad, createHash('sha256').update(cd).digest()])).sign(privateKey);
      return app.inject({ method: 'POST', url: '/api/v1/auth/passkeys/auth/verify', headers: h, payload: { response: { id: b64(credId), rawId: b64(credId), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(cd), authenticatorData: b64(ad), signature: b64(sig) } } } });
    };
    const ok = await assertWith(1);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().next).toBe('READY');
    expect((await assertWith(1)).json().error.code).toBe('NP-MFA-0003'); // counter did not increase: cloned
    expect((await rl.query('SELECT revoke_reason FROM iam.passkeys WHERE credential_id = $1', [b64(credId)])).rows[0].revoke_reason).toBe('clone_suspected');

    // F33: the ladder decides who sees each escalation level.
    const dm = await signIn('dm1');
    expect((await call(dm, 'PUT', '/api/v1/case/escalation-ladder/D144', { steps: [{ level: 1, role: 'PARTY_WORKER', sourceRule: 'x' }] })).json().error.code).toBe('NP-VAL-0001');
    const lad = await call(dm, 'PUT', '/api/v1/case/escalation-ladder/D144', { steps: [
      { level: 1, role: 'OFFICE_HEAD', sourceRule: 'UP Janhit Guarantee Rules, r.4' }, { level: 2, role: 'DEPARTMENT_HEAD', sourceRule: 'UP Janhit Guarantee Rules, r.4' }, { level: 3, role: 'DISTRICT_MAGISTRATE', sourceRule: 'UP Janhit Guarantee Rules, r.4' }
    ] });
    expect(lad.json().steps).toHaveLength(3);
    const late = (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', payload: { nodeId: 'SUB_A', subject: 'Ladder test', description: 'Waiting long.', complainant: { type: 'ANONYMOUS' } } })).json().id;
    await rl.query(`UPDATE intake.grievances SET escalation_level = 1 WHERE id = $1`, [late]);
    const oh2 = await signIn('ohead1');
    const dh = await signIn('depthead1');
    expect((await call(oh2, 'GET', '/api/v1/case/escalations/mine')).json().escalations.map((e: { id: string }) => e.id)).toContain(late);
    expect((await call(dh, 'GET', '/api/v1/case/escalations/mine')).json().escalations.map((e: { id: string }) => e.id)).not.toContain(late);
    await rl.query(`UPDATE intake.grievances SET escalation_level = 2 WHERE id = $1`, [late]);
    expect((await call(dh, 'GET', '/api/v1/case/escalations/mine')).json().escalations.map((e: { id: string }) => e.id)).toContain(late);
    await rl.query(`UPDATE intake.grievances SET status = 'REJECTED' WHERE id = $1`, [late]);
    await rl.end();
  });

  it('F97 limits and proof of work, F116 compliance desk, F117 data trust charter', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits`);
    await rl.query(`DELETE FROM intake.rate_limits`);
    await rl.query(`DELETE FROM citizen.rate_limits`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL`);
    async function citizenSession(mobile: string) {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp: otpSender.sent.get(`+91${mobile}`)! } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    }

    // F97 proof of work for anonymous filing (difficulty is policy data).
    await rl.query(`UPDATE platform.volume_limits SET value = 8 WHERE code = 'ANON_POW'`);
    const anon = (headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers, payload: { nodeId: 'SUB_A', subject: 'PoW test', description: 'Anonymous filing with proof of work.', complainant: { type: 'ANONYMOUS' } } });
    expect((await anon()).json().error.code).toBe('NP-INTAKE-0017');
    const pow = (await app.inject({ method: 'GET', url: '/api/v1/public/pow' })).json();
    expect(pow.bits).toBe(8);
    const solved = `${pow.challenge}:${solvePow(pow.challenge, 8)}`;
    let badNonce = 0;
    while (createHash('sha256').update(`${pow.challenge}:${badNonce}`).digest()[0] === 0) badNonce++;
    expect((await anon({ 'x-pow': `${pow.challenge}:${badNonce}` })).json().error.code).toBe('NP-INTAKE-0017');
    expect((await anon({ 'x-pow': solved })).statusCode).toBe(201);
    expect((await anon({ 'x-pow': solved })).json().error.code).toBe('NP-INTAKE-0017'); // single use
    // A named citizen's own complaint never needs it.
    const me = await citizenSession('9123457001');
    expect((await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: me, payload: { nodeId: 'SUB_A', subject: 'Named', description: 'No proof of work needed.', complainant: { type: 'CITIZEN' } } })).statusCode).toBe(201);
    await rl.query(`UPDATE platform.volume_limits SET value = 0 WHERE code = 'ANON_POW'`);

    // F97 daily limits: sharing over the limit files the complaint but does not share it; supports stop for the day.
    await rl.query(`UPDATE platform.volume_limits SET value = 1 WHERE code IN ('SHARE', 'SUPPORT')`);
    const share = () => app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: me, payload: { nodeId: 'SUB_A', subject: 'Shared problem', description: 'Neighbours should see.', shareable: true, complainant: { type: 'CITIZEN' } } });
    const s1 = (await share()).json();
    const s2 = (await share()).json();
    expect(s1.shareWithheld).toBeUndefined();
    expect(s2.shareWithheld).toBe(true);
    const other = await citizenSession('9123457002');
    expect((await app.inject({ method: 'POST', url: `/api/v1/intake/grievances/${s1.id}/support`, headers: other })).statusCode).toBe(200);
    const third = (await app.inject({ method: 'POST', url: '/api/v1/intake/grievances', headers: other, payload: { nodeId: 'SUB_A', subject: 'Another', description: 'Shared too.', shareable: true, complainant: { type: 'CITIZEN' } } })).json();
    const fourthCitizen = await citizenSession('9123457003');
    void fourthCitizen;
    expect((await app.inject({ method: 'POST', url: `/api/v1/intake/grievances/${third.id}/support`, headers: me })).statusCode).toBe(200); // me: first support today
    await rl.query(`UPDATE intake.grievances SET shareable = true WHERE id = $1`, [s2.id]);
    expect((await app.inject({ method: 'POST', url: `/api/v1/intake/grievances/${s2.id}/support`, headers: other })).json().error.code).toBe('NP-RATE-0002');
    await rl.query(`UPDATE platform.volume_limits SET value = 50 WHERE code = 'SUPPORT'`);
    await rl.query(`UPDATE platform.volume_limits SET value = 10 WHERE code = 'SHARE'`);

    // F97 limits change only by a national quorum (policy data).
    const n1 = await signIn('natgov1');
    const n2 = await signIn('natgov2');
    const n3 = await signIn('natgov3');
    // The national level needs a larger quorum: every other national governor approves.
    const approveAll = async (id: string) => {
      const a = await call(n2, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' });
      return a.json().status === 'APPLIED' ? a : call(n3, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' });
    };
    expect((await call(n1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'VOLUME_LIMIT_SET', payload: { code: 'SUPPORT', value: 20 }, reason: 'x' })).json().error.code).toBe('NP-VAL-0001');
    const vl = await call(n1, 'POST', '/api/v1/change-requests', { nodeId: 'IN', kind: 'VOLUME_LIMIT_SET', payload: { code: 'SUPPORT', value: 20 }, reason: 'reduce bot pressure' });
    expect(vl.statusCode, vl.body).toBe(201);
    expect((await approveAll(vl.json().id)).json().status).toBe('APPLIED');
    expect((await rl.query(`SELECT value FROM platform.volume_limits WHERE code = 'SUPPORT'`)).rows[0].value).toBe(20);

    // F117 charter: public, versioned, changed only by the national quorum.
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/data-trust-charter' })).json().current).toMatchObject({ version: 1, textEn: expect.stringContaining('No sale') });
    const text = { textEn: 'Version 2. ' + 'Personal data is never sold and never used for campaign targeting. '.repeat(3), textHi: 'संस्करण 2। ' + 'व्यक्तिगत डेटा कभी बेचा नहीं जाता और अभियान लक्ष्यीकरण में उपयोग नहीं होता। '.repeat(3) };
    const g1 = await signIn('gov1');
    expect((await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'CHARTER_PUBLISH', payload: text, reason: 'x' })).json().error.code).toBe('NP-VAL-0001');
    const ch = await call(n1, 'POST', '/api/v1/change-requests', { nodeId: 'IN', kind: 'CHARTER_PUBLISH', payload: text, reason: 'council resolution 2026/4' });
    expect((await approveAll(ch.json().id)).json().status).toBe('APPLIED');
    const charter = (await app.inject({ method: 'GET', url: '/api/v1/public/data-trust-charter' })).json();
    expect(charter.current.version).toBe(2);
    expect(charter.history).toEqual([expect.objectContaining({ version: 1 })]);

    // F116 compliance desk: orders with citation and deadline, outcome once, public monthly counts.
    const dpo = await signIn('dpo1');
    const dm = await signIn('dm1');
    const order = {
      kind: 'TAKEDOWN', issuingAuthority: 'District Magistrate, Example', legalBasis: 'IT Act 2000 s.79(3)(b); IT Rules 2021 r.3(1)(d)',
      referenceNo: 'DM/2026/88', targetRef: 'public problem title P5',
      receivedAt: new Date(Date.now() - 3600_000).toISOString(), dueAt: new Date(Date.now() + 86_400_000).toISOString()
    };
    expect((await call(dm, 'POST', '/api/v1/compliance/orders?nodeId=D144', order)).json().error.code).toBe('NP-POL-0001');
    const o = await call(dpo, 'POST', '/api/v1/compliance/orders?nodeId=D144', order);
    expect(o.statusCode, o.body).toBe(201);
    expect((await call(dpo, 'GET', '/api/v1/compliance/orders?nodeId=D144&status=RECEIVED')).json().orders[0]).toMatchObject({ id: o.json().id, referenceNo: 'DM/2026/88' });
    expect((await call(dpo, 'POST', `/api/v1/compliance/orders/${o.json().id}/outcome?nodeId=D144`, { status: 'COMPLIED', actionNote: 'Title hidden from public listing.' })).statusCode).toBe(200);
    expect((await call(dpo, 'POST', `/api/v1/compliance/orders/${o.json().id}/outcome?nodeId=D144`, { status: 'REJECTED', actionNote: 'again' })).json().error.code).toBe('NP-CONSENT-0009');
    const currentMonth = new Date().toISOString().slice(0, 7);
    const rep = (await app.inject({ method: 'GET', url: `/api/v1/public/compliance-report?month=${currentMonth}` })).json();
    expect(rep.rows).toEqual([{ kind: 'TAKEDOWN', status: 'COMPLIED', count: 1, decidedOnTime: 1 }]);
    expect(JSON.stringify(rep)).not.toContain('DM/2026/88');
    await rl.query(`DELETE FROM iam.rate_limits`);
    await rl.end();
  });

  it('integrations: public source catalogue, connectors switched on only by national quorum, runs store only changed records', async () => {
    const { registerConnector } = await import('./integ/connectors/index.js');
    let version = 1;
    registerConnector({
      code: 'test_feed', sources: ['lgd'], description: 'test feed', defaultIntervalMinutes: 60,
      fetchBatch: async (ctx) => ctx.cursor === 'p2'
        ? { records: [{ externalId: 'c', payload: { v: 3 } }], cursorAfter: 'p2' }
        : { records: [{ externalId: 'a', payload: { v: 1 } }, { externalId: 'b', payload: { v: version } }], cursorAfter: 'p2' }
    });
    const cat = (await app.inject({ method: 'GET', url: '/api/v1/integrations/sources' })).json().sources;
    expect(cat.length).toBeGreaterThan(40);
    expect(cat.find((x: { code: string }) => x.code === 'cctns')).toMatchObject({ access: 'MOU_REQUIRED', status: 'NEEDS_MOU' });
    expect(cat.find((x: { code: string }) => x.code === 'ecourts_services').notes).toMatch(/CAPTCHA/);

    const sre = await signIn('sre1');
    expect((await call(sre, 'POST', '/api/v1/integrations/connectors/test_feed/run?nodeId=D144')).json().error.code).toBe('NP-INTEG-0004');
    const n1 = await signIn('natgov1');
    const n2 = await signIn('natgov2');
    const n3 = await signIn('natgov3');
    const bad = await call(n1, 'POST', '/api/v1/change-requests', { nodeId: 'IN', kind: 'CONNECTOR_SET', payload: { connector: 'nope', enabled: true, intervalMinutes: 60, baseUrl: null, authEnv: null }, reason: 'try it' });
    expect(bad.json().error.code).toBe('NP-VAL-0001');
    const cr = await call(n1, 'POST', '/api/v1/change-requests', { nodeId: 'IN', kind: 'CONNECTOR_SET', payload: { connector: 'test_feed', enabled: true, intervalMinutes: 60, baseUrl: 'https://example.gov.in/feed', authEnv: 'INTEG_KEY_TEST' }, reason: 'switch on the feed' });
    expect(cr.statusCode, cr.body).toBe(201);
    const v = await call(n2, 'POST', `/api/v1/change-requests/${cr.json().id}/votes`, { verdict: 'APPROVE' });
    if (v.json().status !== 'APPLIED') expect((await call(n3, 'POST', `/api/v1/change-requests/${cr.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');

    const r1 = (await call(sre, 'POST', '/api/v1/integrations/connectors/test_feed/run?nodeId=D144')).json().run;
    expect(r1).toMatchObject({ status: 'OK', fetched: 3, inserted: 3, changed: 0 });
    version = 2;
    const r2 = (await call(sre, 'POST', '/api/v1/integrations/connectors/test_feed/run?nodeId=D144')).json().run;
    // The cursor carried over: only page 2 was fetched, and nothing in it changed.
    expect(r2).toMatchObject({ status: 'OK', fetched: 1, inserted: 0, changed: 0 });
    const list = (await call(sre, 'GET', '/api/v1/integrations/connectors?nodeId=D144')).json().connectors;
    expect(list.find((c: { code: string }) => c.code === 'test_feed')).toMatchObject({ enabled: true, records: 3, hostAllowed: false, keyPresent: false, authEnv: 'INTEG_KEY_TEST' });
    expect((await call(sre, 'GET', '/api/v1/integrations/runs?nodeId=D144&connector=test_feed')).json().runs).toHaveLength(2);
    const clerk = await signIn('clerk2');
    expect((await call(clerk, 'GET', '/api/v1/integrations/connectors?nodeId=D144')).statusCode).toBe(403);
  });

  it('AI gateway: models chosen per feature and area by quorum, scrubbed input, logged without content, fallback, kill by binding; OpenAPI export', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits`);
    const dm = await signIn('dm1');
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    const n1 = await signIn('natgov1');
    const n2 = await signIn('natgov2');
    const n3 = await signIn('natgov3');
    const approveAll = async (id: string) => {
      const a = await call(n2, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' });
      return a.json().status === 'APPLIED' ? a : call(n3, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' });
    };

    // Nothing is bound yet: every AI feature is off.
    const fr = await call(dm, 'GET', '/api/v1/ai/features?nodeId=D144');
    expect(fr.statusCode, fr.body).toBe(200);
    const feats = fr.json().features;
    expect(feats.map((f: { code: string }) => f.code)).toEqual([
      'case.summarise', 'intake.classify', 'citizen.translate', 'dashboard.narrate', 'voice.transcribe',
      'voice.conversation', 'triage.route', 'work.audit_summary', 'legal.aid_assist'
    ]);
    expect(feats.every((f: { enabled: boolean }) => !f.enabled)).toBe(true);
    const off = await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'intake.classify', nodeId: 'D144', text: 'Paani nahi aa raha, water pipeline broken' });
    expect(off.json().error.code).toBe('NP-AI-0001');

    // The district binds classification to the built-in rules (two governors).
    const b1 = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'AI_BINDING_SET', payload: { feature: 'intake.classify', providerCode: 'local_rules' }, reason: 'try category hints' });
    expect(b1.statusCode, b1.body).toBe(201);
    expect((await call(g2, 'POST', `/api/v1/change-requests/${b1.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    const cls = await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'intake.classify', nodeId: 'D144', text: 'Water pipeline broken near 9876543210, call me' });
    expect(cls.statusCode, cls.body).toBe(200);
    expect(cls.json()).toMatchObject({ answer: 'WATER', suggestion: true, outcome: 'OK', scrubbed: ['PHONE'], provider: { code: 'local_rules', hostedInIndia: true } });
    // Unknown features and providers are refused at proposal time.
    expect((await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'AI_BINDING_SET', payload: { feature: 'case.decide', providerCode: 'local_rules' }, reason: 'x' })).json().error.code).toBe('NP-VAL-0001');
    expect((await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'AI_BINDING_SET', payload: { feature: 'case.summarise', providerCode: 'nope' }, reason: 'x' })).json().error.code).toBe('NP-VAL-0001');

    // A model endpoint is registered only by the national quorum, only over https; keys are named, never stored.
    expect((await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'AI_PROVIDER_SET', payload: { code: 'ext_llm', name: 'External LLM', modelClass: 'LLM', protocol: 'OPENAI_COMPATIBLE', endpoint: 'https://llm.example.in/v1', model: 'm', hostedInIndia: true, keyEnv: 'AI_KEY_EXT', enabled: true }, reason: 'x' })).json().error.code).toBe('NP-VAL-0001');
    const pr = await call(n1, 'POST', '/api/v1/change-requests', { nodeId: 'IN', kind: 'AI_PROVIDER_SET', payload: { code: 'ext_llm', name: 'External LLM', modelClass: 'LLM', protocol: 'OPENAI_COMPATIBLE', endpoint: 'https://llm.example.in/v1', model: 'm', hostedInIndia: true, keyEnv: 'AI_KEY_EXT', enabled: true }, reason: 'council approved model' });
    expect(pr.statusCode, pr.body).toBe(201);
    expect((await approveAll(pr.json().id)).json().status).toBe('APPLIED');
    const provs = (await call(n1, 'GET', '/api/v1/ai/providers?nodeId=IN')).json();
    expect(provs.providers.find((p: { code: string }) => p.code === 'ext_llm')).toMatchObject({ keyEnv: 'AI_KEY_EXT', keyPresent: false, hostAllowed: false });
    expect(JSON.stringify(provs)).not.toMatch(/sk-|Bearer/);

    // The state binds summaries to the external model with the rules as fallback; the district inherits it.
    const s1 = await call(n1, 'POST', '/api/v1/change-requests', { nodeId: 'IN', kind: 'AI_BINDING_SET', payload: { feature: 'case.summarise', providerCode: 'ext_llm', fallbackCode: 'local_rules', maxOutputTokens: 200 }, reason: 'national default' });
    expect((await approveAll(s1.json().id)).json().status).toBe('APPLIED');
    const gid = (await rl.query(`SELECT g.id FROM intake.grievances g JOIN platform.scope_nodes n ON n.id = g.node_id WHERE n.path <@ (SELECT path FROM platform.scope_nodes WHERE id = 'D144') LIMIT 1`)).rows[0].id;
    await rl.query(`UPDATE intake.grievances SET summary_scrubbed = 'Streetlight on the main road has been off for two weeks. It is dark and unsafe at night. Please fix it.' WHERE id = $1`, [gid]);
    // The external host is not in AI_ALLOWED_HOSTS, so the call falls back to the rules.
    const sum = await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'case.summarise', nodeId: 'D144', grievanceId: gid });
    expect(sum.statusCode, sum.body).toBe(200);
    expect(sum.json()).toMatchObject({ outcome: 'FALLBACK', provider: { code: 'local_rules' }, answer: 'Streetlight on the main road has been off for two weeks. It is dark and unsafe at night.' });
    // A complaint outside the caller's area is not found.
    expect((await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'case.summarise', nodeId: 'D144', grievanceId: '00000000-0000-4000-8000-000000000000' })).json().error.code).toBe('NP-INTAKE-0001');

    // Dashboard narration from numbers only.
    const nb = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'AI_BINDING_SET', payload: { feature: 'dashboard.narrate', providerCode: 'local_rules' }, reason: 'plain-words dashboard' });
    expect((await call(g2, 'POST', `/api/v1/change-requests/${nb.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    const nar = await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'dashboard.narrate', nodeId: 'D144', stats: [{ label: 'Water', open: 12, overdue: 5, avgDaysToClose: 9 }, { label: 'Roads', open: 30, overdue: 2 }] });
    expect(nar.json().answer).toContain('The biggest backlog is Roads (30 open).');
    // Translation needs a real model: the rules refuse honestly.
    const tb = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'AI_BINDING_SET', payload: { feature: 'citizen.translate', providerCode: 'local_rules' }, reason: 'try translation' });
    expect((await call(g2, 'POST', `/api/v1/change-requests/${tb.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    expect((await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'citizen.translate', nodeId: 'D144', text: 'hello', targetLang: 'hi' })).json().error.code).toBe('NP-AI-0004');
    // Voice needs an ASR model; a bad body is refused before anything is sent.
    const tr = await app.inject({ method: 'POST', url: '/api/v1/ai/transcribe?nodeId=D144', headers: { cookie: dm.cookie, 'x-csrf-token': dm.csrf, 'content-type': 'audio/webm' }, payload: Buffer.alloc(10) });
    expect(tr.json().error.code).toBe('NP-AI-0004');

    // Switching a feature off is a binding with no provider.
    const ob = await call(g1, 'POST', '/api/v1/change-requests', { nodeId: 'D144', kind: 'AI_BINDING_SET', payload: { feature: 'intake.classify', providerCode: null }, reason: 'pause hints' });
    expect((await call(g2, 'POST', `/api/v1/change-requests/${ob.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    expect((await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'intake.classify', nodeId: 'D144', text: 'water' })).json().error.code).toBe('NP-AI-0001');

    // Bindings show the path and the effective choice; usage holds counts only.
    const bind = (await call(dm, 'GET', '/api/v1/ai/bindings?nodeId=D144')).json();
    expect(bind.effective).toMatchObject({ 'case.summarise': 'ext_llm', 'intake.classify': null, 'dashboard.narrate': 'local_rules' });
    const usage = (await call(dm, 'GET', '/api/v1/ai/usage?nodeId=D144')).json().usage;
    expect(usage).toEqual(expect.arrayContaining([expect.objectContaining({ feature: 'case.summarise', provider: 'local_rules', outcome: 'FALLBACK', calls: 1 })]));
    const logged = await rl.query(`SELECT * FROM ai.invocations`);
    expect(JSON.stringify(logged.rows)).not.toMatch(/Streetlight|9876543210|pipeline/);
    // Officers without the feature are refused.
    const clerk = await signIn('clerk2');
    expect((await call(clerk, 'GET', '/api/v1/ai/usage?nodeId=D144')).statusCode).toBe(403);

    // OpenAPI lists every route with its access rule.
    const spec = (await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).json();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/api/v1/ai/invoke'].post['x-np-access']).toBe('ai.use:create');
    expect(spec.paths['/api/v1/appeals/{id}'].get).toBeDefined();
    expect(Object.keys(spec.paths).length).toBeGreaterThan(120);
    await rl.end();
  });

  it('assigns a case, escalates it past its SLA, and closes it by citizen confirmation (and by auto-close on timeout)', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1', 'clerk1', 'clerk2', 'state1', 'ohead1', 'depthead1')`);

    const dm = await signIn('dm1');
    const clerk1 = await signIn('clerk1');

    // A citizen-filed civic complaint at SUB_A (a descendant of dm1's D144 post).
    const mobile = '9123459990';
    await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
    const otp = otpSender.sent.get('+919123459990')!;
    const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp } });
    const cCookie = citizenCookieOf(v);
    const cCsrf = v.json().csrfToken as string;

    const filed = await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: { cookie: cCookie, 'x-csrf-token': cCsrf },
      payload: { nodeId: 'SUB_A', subject: 'Broken hand pump', description: 'No drinking water in the ward for a week.', complainant: { type: 'CITIZEN' } }
    });
    expect(filed.statusCode, filed.body).toBe(201);
    const grievanceId = filed.json().id as string;

    // dm1 (jurisdiction above SUB_A) assigns it to clerk1 (OFFICER at SUB_A).
    const clerk1Id = ids.get('clerk1')!;
    const assign = await call(dm, 'POST', '/api/v1/case/assignments', { grievanceId, assigneeUserId: clerk1Id });
    expect(assign.statusCode, assign.body).toBe(201);

    const history = await call(dm, 'GET', `/api/v1/case/assignments/${grievanceId}`);
    expect(history.json().current).toBe(clerk1Id);
    expect(history.json().history).toHaveLength(1);

    // Reassigning closes the old row and opens a new one; history grows, current changes.
    const clerk2Id = ids.get('clerk2')!;
    expect((await call(dm, 'POST', '/api/v1/case/assignments', { grievanceId, assigneeUserId: clerk2Id })).statusCode).toBe(201);
    const history2 = await call(dm, 'GET', `/api/v1/case/assignments/${grievanceId}`);
    expect(history2.json().current).toBe(clerk2Id);
    expect(history2.json().history).toHaveLength(2);

    // Assigning to an unknown/inactive user is refused.
    expect((await call(dm, 'POST', '/api/v1/case/assignments', { grievanceId, assigneeUserId: '00000000-0000-0000-0000-000000000000' })).json().error.code).toBe(
      'NP-CASE-0002'
    );

    // clerk1 no longer holds it, so their inbox shows it only among "unassigned" -- it is not unassigned, so it shows up for no one but clerk2.
    const clerk1Inbox = await call(clerk1, 'GET', '/api/v1/case/inbox?nodeId=SUB_A');
    expect(clerk1Inbox.json().mine.some((g: { id: string }) => g.id === grievanceId)).toBe(false);

    // Force the grievance overdue (CHECK sla_days 1..365 forbids a negative value at filing time;
    // this directly simulates time having passed, not a malformed input).
    await rl.query(`UPDATE intake.grievances SET sla_days = 1, sla_due_at = now() - interval '1 day' WHERE id = $1`, [grievanceId]);
    expect(await escalateOverdueCases(pools.case)).toBe(1);
    const afterEscalate = await call(dm, 'GET', `/api/v1/intake/grievances/${grievanceId}`);
    // escalation bumps the level but never the status -- that is still staff's call.
    expect(afterEscalate.json().status).toBe('NEW');
    // One escalation per SLA breach step, not one per tick. The case is still
    // overdue (the statutory deadline is never moved to pace escalation), but
    // the step interval has not passed, so the next sweeps do nothing.
    expect(await escalateOverdueCases(pools.case)).toBe(0);
    expect(await escalateOverdueCases(pools.case)).toBe(0);
    expect((await rl.query('SELECT escalation_level FROM intake.grievances WHERE id = $1', [grievanceId])).rows[0].escalation_level).toBe(1);
    // Each further step interval raises it one rung, and it stops at the ceiling.
    for (const level of [2, 3, 4]) {
      await rl.query(`UPDATE "case".sla_escalations SET escalated_at = now() - interval '30 days' WHERE grievance_id = $1`, [grievanceId]);
      expect(await escalateOverdueCases(pools.case)).toBe(1);
      expect((await rl.query('SELECT escalation_level FROM intake.grievances WHERE id = $1', [grievanceId])).rows[0].escalation_level).toBe(level);
    }
    await rl.query(`UPDATE "case".sla_escalations SET escalated_at = now() - interval '30 days' WHERE grievance_id = $1`, [grievanceId]);
    expect(await escalateOverdueCases(pools.case)).toBe(0);
    expect((await rl.query('SELECT escalation_level FROM intake.grievances WHERE id = $1', [grievanceId])).rows[0].escalation_level).toBe(4);
    // One row per rung, never one per tick.
    expect(Number((await rl.query('SELECT count(*)::int AS n FROM "case".sla_escalations WHERE grievance_id = $1', [grievanceId])).rows[0].n)).toBe(4);
    // A case at the ceiling is still visible to the top of the ladder: the
    // loaded D144 ladder stops at level 3, so the platform default supplies
    // level 4 (state leadership) instead of the case matching nothing at all.
    const ceilVisible = await call(await signIn('state1'), 'GET', '/api/v1/case/escalations/mine');
    expect(ceilVisible.statusCode, ceilVisible.body).toBe(200);
    expect(ceilVisible.json().escalations.map((e: { id: string }) => e.id)).toContain(grievanceId);

    // Move it to RESOLVED the ordinary way, then the closure sweep opens a confirmation window.
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${grievanceId}/status`, { toStatus: 'ACKNOWLEDGED' })).statusCode).toBe(200);
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${grievanceId}/status`, { toStatus: 'IN_PROGRESS' })).statusCode).toBe(200);
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${grievanceId}/status`, { toStatus: 'RESOLVED' })).statusCode).toBe(200);
    expect((await sweepClosureConfirmations(pools.case, 7)).opened).toBeGreaterThanOrEqual(1);

    // Someone else's citizen session cannot confirm this grievance's closure.
    const otherMobile = '9123459991';
    await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: otherMobile, nodeId: 'SUB_A' } });
    const otherOtp = otpSender.sent.get('+919123459991')!;
    const otherV = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: otherMobile, nodeId: 'SUB_A', otp: otherOtp } });
    expect(
      (
        await app.inject({
          method: 'POST', url: `/api/v1/case/grievances/${grievanceId}/confirm-closure`,
          headers: { cookie: citizenCookieOf(otherV), 'x-csrf-token': otherV.json().csrfToken as string }, payload: { confirmed: true }
        })
      ).json().error.code
    ).toBe('NP-CASE-0004');

    // The citizen who actually filed it disputes the resolution: reopens to IN_PROGRESS, escalation bumps.
    const dispute = await app.inject({
      method: 'POST', url: `/api/v1/case/grievances/${grievanceId}/confirm-closure`,
      headers: { cookie: cCookie, 'x-csrf-token': cCsrf }, payload: { confirmed: false, note: 'Pump is still broken.' }
    });
    expect(dispute.statusCode, dispute.body).toBe(200);
    const afterDispute = await call(dm, 'GET', `/api/v1/intake/grievances/${grievanceId}`);
    expect(afterDispute.json().status).toBe('IN_PROGRESS');
    expect(afterDispute.json().events.at(-1)).toMatchObject({ fromStatus: 'RESOLVED', toStatus: 'IN_PROGRESS', note: 'Pump is still broken.' });

    // Resolve again, let the confirmation window lapse this time, and the sweep auto-closes it.
    expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${grievanceId}/status`, { toStatus: 'RESOLVED' })).statusCode).toBe(200);
    await sweepClosureConfirmations(pools.case, 7);
    await rl.query(`UPDATE "case".closure_confirmations SET window_expires_at = now() - interval '1 day' WHERE grievance_id = $1`, [grievanceId]);
    const swept = await sweepClosureConfirmations(pools.case, 7);
    expect(swept.autoClosed).toBe(1);
    const finalState = await call(dm, 'GET', `/api/v1/intake/grievances/${grievanceId}`);
    expect(finalState.json().status).toBe('CLOSED');
    expect(finalState.json().events.at(-1)).toMatchObject({ fromStatus: 'RESOLVED', toStatus: 'CLOSED', note: 'Auto-closed: no citizen response within the confirmation window' });

    // Confirming a grievance that is not RESOLVED (it is CLOSED now) is refused.
    expect(
      (
        await app.inject({
          method: 'POST', url: `/api/v1/case/grievances/${grievanceId}/confirm-closure`,
          headers: { cookie: cCookie, 'x-csrf-token': cCsrf }, payload: { confirmed: true }
        })
      ).json().error.code
    ).toBe('NP-CASE-0003');

    await rl.end();
  });

  it('rolls up process/person KPIs, gates officer metrics on evidence, runs the due-process notice flow, fires SLA alerts, and logs a leadership pull', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1','depthead1','reviewer1','state1','nat1','clerk1','clerk2')`);

    const dm = await signIn('dm1');
    const depthead = await signIn('depthead1');
    const reviewer = await signIn('reviewer1');
    const state = await signIn('state1');
    const nat = await signIn('nat1');
    const clerk1 = await signIn('clerk1');
    const clerk2 = await signIn('clerk2');
    const clerk1Id = ids.get('clerk1')!;

    const dept = await call(dm, 'POST', '/api/v1/org/entities', { nodeId: 'D144', kind: 'DEPARTMENT', nameEn: 'Water Works', nameHi: 'जल कार्य' });
    expect(dept.statusCode, dept.body).toBe(201);
    const entityId = dept.json().id as string;

    /** Files, assigns to clerk1, and resolves one grievance for a fresh citizen; backdates its SLA as requested. */
    async function fileAndResolve(mobile: string, sla: 'MET' | 'BREACHED'): Promise<string> {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'D144' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'D144', otp } });
      const cCookie = citizenCookieOf(v);
      const cCsrf = v.json().csrfToken as string;
      const filed = await app.inject({
        method: 'POST', url: '/api/v1/intake/grievances', headers: { cookie: cCookie, 'x-csrf-token': cCsrf },
        payload: { nodeId: 'D144', areaUnsure: true, entityId, subject: 'No water supply', description: 'Dry taps for three days.', complainant: { type: 'CITIZEN' } }
      });
      expect(filed.statusCode, filed.body).toBe(201);
      const id = filed.json().id as string;
      expect((await call(dm, 'POST', '/api/v1/case/assignments', { grievanceId: id, assigneeUserId: clerk1Id })).statusCode).toBe(201);
      await rl.query(`UPDATE intake.grievances SET sla_days = 1, sla_due_at = now() ${sla === 'MET' ? '+' : '-'} interval '1 day' WHERE id = $1`, [id]);
      if (sla === 'BREACHED') expect(await escalateOverdueCases(pools.case)).toBe(1);
      expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${id}/status`, { toStatus: 'ACKNOWLEDGED' })).statusCode).toBe(200);
      expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${id}/status`, { toStatus: 'IN_PROGRESS' })).statusCode).toBe(200);
      expect((await call(dm, 'PATCH', `/api/v1/intake/grievances/${id}/status`, { toStatus: 'RESOLVED' })).statusCode).toBe(200);
      return id;
    }

    const metId = await fileAndResolve('9123459980', 'MET');
    const breachedId = await fileAndResolve('9123459981', 'BREACHED');

    // ---- Process-level metrics: always computed, visible to any staff role. ----
    // (dm1 is assigned AT D144, so it can see D144's own dashboard; clerk1 is
    // assigned below it at SUB_A, which can see SUB_A and its own subtree but
    // not its ancestor D144 -- the same upward-visibility rule every other
    // module in this codebase already follows.)
    expect(await rollupProcessMetrics(pools.accountability, 3)).toBeGreaterThan(0);
    const dash = await call(dm, 'GET', '/api/v1/accountability/dashboard?nodeId=D144');
    expect(dash.statusCode, dash.body).toBe(200);
    const totals = dash.json().rows.reduce(
      (acc: { filed: number; resolved: number; met: number; breached: number; escalated: number }, r: { filedCount: number; resolvedCount: number; slaMetCount: number; slaBreachedCount: number; escalatedCount: number }) => ({
        filed: acc.filed + r.filedCount, resolved: acc.resolved + r.resolvedCount, met: acc.met + r.slaMetCount, breached: acc.breached + r.slaBreachedCount, escalated: acc.escalated + r.escalatedCount
      }),
      { filed: 0, resolved: 0, met: 0, breached: 0, escalated: 0 }
    );
    expect(totals.resolved).toBeGreaterThanOrEqual(2);
    expect(totals.met).toBeGreaterThanOrEqual(1);
    expect(totals.breached).toBeGreaterThanOrEqual(1);
    expect(totals.escalated).toBeGreaterThanOrEqual(1);
    // Averages are numbers (or null), never Postgres numeric strings: the console calls toFixed() on them.
    for (const r of dash.json().rows as { avgTimeToResolutionHours: unknown; avgTimeToFirstAckHours: unknown }[]) {
      expect(r.avgTimeToResolutionHours === null || typeof r.avgTimeToResolutionHours === 'number').toBe(true);
      expect(r.avgTimeToFirstAckHours === null || typeof r.avgTimeToFirstAckHours === 'number').toBe(true);
    }

    // ---- Person-level metrics: evidence-gated, narrower audience. ----
    // (The rollup groups by assignee across ALL of "case".assignments within
    // the window, which also holds assignment rows from earlier tests in
    // this shared suite -- so this checks clerk1's own row, not the rollup's
    // total row count.)
    // An unreachable threshold: no row for clerk1, not even an empty/zeroed
    // one -- the gate is enforced in the computed data itself, not just
    // filtered at read time.
    await rollupPersonMetrics(pools.accountability, 30, 100, 100);
    let officers = await call(depthead, 'GET', '/api/v1/accountability/officers?nodeId=D144');
    expect(officers.json().rows.find((r: { assigneeUserId: string }) => r.assigneeUserId === clerk1Id)).toBeUndefined();
    // Evidence now met (2 resolved, 2 distinct citizens): the row appears.
    await rollupPersonMetrics(pools.accountability, 30, 2, 2);
    officers = await call(depthead, 'GET', '/api/v1/accountability/officers?nodeId=D144');
    for (const r of officers.json().rows as { avgTimeToResolutionHours: unknown }[]) {
      expect(r.avgTimeToResolutionHours === null || typeof r.avgTimeToResolutionHours === 'number').toBe(true);
    }
    const clerk1Row = officers.json().rows.find((r: { assigneeUserId: string }) => r.assigneeUserId === clerk1Id);
    expect(clerk1Row.resolvedCount).toBeGreaterThanOrEqual(2);
    expect(clerk1Row.distinctCitizens).toBeGreaterThanOrEqual(2);
    // An ordinary officer (not department-head-and-up) has no grant on this narrower feature.
    expect((await call(clerk1, 'GET', '/api/v1/accountability/officers?nodeId=D144')).json().error.code).toBe('NP-POL-0001');

    // ---- Immediate SLA alerts, idempotent per (grievance, level). ----
    expect(await fireSlaAlerts(pools.accountability)).toBeGreaterThanOrEqual(1);
    expect(await fireSlaAlerts(pools.accountability)).toBe(0);

    // ---- Due process: notice -> reply -> independent review -> appeal. ----
    // The notice is filed at SUB_A, the officer's own assignment node:
    // Lego authorizes downward (D144 -> SUB_A, for depthead/reviewer) but
    // never upward, so clerk1/clerk2 (assigned only at SUB_A) could never
    // act on a notice filed at the ancestor D144.
    const badAssignee = await call(depthead, 'POST', '/api/v1/accountability/notices', {
      assigneeUserId: '00000000-0000-0000-0000-000000000000', nodeId: 'SUB_A', metricRef: 'SLA adherence, Oct 2026', allegationSummary: 'High SLA-breach rate.'
    });
    expect(badAssignee.json().error.code).toBe('NP-ACC-0002');

    const notice = await call(depthead, 'POST', '/api/v1/accountability/notices', {
      assigneeUserId: clerk1Id, nodeId: 'SUB_A', metricRef: 'SLA adherence, Oct 2026', allegationSummary: 'One grievance breached its SLA.'
    });
    expect(notice.statusCode, notice.body).toBe(201);
    const noticeId = notice.json().id as string;

    // Reviewing before a reply exists is refused (wrong state).
    expect((await call(reviewer, 'POST', `/api/v1/accountability/notices/${noticeId}/review`, { verdict: 'UPHELD' })).json().error.code).toBe('NP-ACC-0003');
    // Only the named officer may reply.
    expect((await call(clerk2, 'POST', `/api/v1/accountability/notices/${noticeId}/reply`, { replyText: 'Not mine.' })).json().error.code).toBe('NP-ACC-0004');
    expect((await call(clerk1, 'POST', `/api/v1/accountability/notices/${noticeId}/reply`, { replyText: 'The ward had a main-line outage; evidence attached offline.' })).statusCode).toBe(200);

    expect((await call(reviewer, 'POST', `/api/v1/accountability/notices/${noticeId}/review`, { verdict: 'UPHELD', note: 'Outage does not fully explain the delay.' })).statusCode).toBe(200);
    // Only the named officer may appeal, and only once UPHELD.
    expect((await call(clerk2, 'POST', `/api/v1/accountability/notices/${noticeId}/appeal`, { appealNote: 'Not mine.' })).json().error.code).toBe('NP-ACC-0004');
    expect((await call(clerk1, 'POST', `/api/v1/accountability/notices/${noticeId}/appeal`, { appealNote: 'The outage records were not considered.' })).statusCode).toBe(200);

    const noticeDetail = await call(depthead, 'GET', `/api/v1/accountability/notices/${noticeId}`);
    expect(noticeDetail.json()).toMatchObject({ reviewStatus: 'APPEALED', reviewedBy: ids.get('reviewer1') });

    // A reply after the window has passed is refused, even though nothing else about the notice changed.
    const lapsed = await call(depthead, 'POST', '/api/v1/accountability/notices', {
      assigneeUserId: clerk1Id, nodeId: 'SUB_A', metricRef: 'Second notice', allegationSummary: 'Second allegation.', replyWindowDays: 1
    });
    await rl.query(`UPDATE accountability.notices SET reply_due_at = now() - interval '1 day' WHERE id = $1`, [lapsed.json().id]);
    expect((await call(clerk1, 'POST', `/api/v1/accountability/notices/${lapsed.json().id}/reply`, { replyText: 'Too late.' })).json().error.code).toBe('NP-ACC-0005');

    // ---- On-demand leadership pull: logged, reason-coded, state/national only. ----
    const badReason = await call(state, 'POST', '/api/v1/accountability/pulls', { nodeId: 'D144', reasonCode: 'NOT_A_REAL_REASON' });
    expect(badReason.json().error.code).toBe('NP-ACC-0006');
    const pull = await call(state, 'POST', '/api/v1/accountability/pulls', { nodeId: 'D144', reasonCode: 'ROUTINE_REVIEW', note: 'Monthly check-in.' });
    expect(pull.statusCode, pull.body).toBe(201);
    expect((await call(nat, 'POST', '/api/v1/accountability/pulls', { nodeId: 'IN', reasonCode: 'AUDIT' })).statusCode).toBe(201);
    // District-level staff cannot issue a pull -- that is leadership's own role, not district staff's.
    expect((await call(dm, 'POST', '/api/v1/accountability/pulls', { nodeId: 'D144', reasonCode: 'ROUTINE_REVIEW' })).json().error.code).toBe('NP-POL-0001');
    const pullHistory = await call(state, 'GET', '/api/v1/accountability/pulls?nodeId=D144');
    expect(pullHistory.json().pulls.some((p: { id: string }) => p.id === pull.json().id)).toBe(true);

    // ---- Monthly push: materialize + log only (no state/national hub yet). ----
    expect(typeof (await pushMonthlyRollup(pools.accountability))).toBe('number');

    expect(metId).not.toBe(breachedId);
    await rl.end();
  });

  it('runs Phase 6 federation (agg k=20/Merkle, hub ingest/checkpoints/drilldowns, mover dual-control DLQ, case transfers/partners/workload, bridge unanswered ledger, simulator & retention)', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL`);

    const n1 = await signIn('natgov1');
    const n2 = await signIn('natgov2');
    const n3 = await signIn('natgov3');
    const approveNat = async (id: string) => {
      const a = await call(n2, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' });
      return a.json().status === 'APPLIED' ? a : call(n3, 'POST', `/api/v1/change-requests/${id}/votes`, { verdict: 'APPROVE' });
    };
    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    const dm = await signIn('dm1');
    const sre = await signIn('sre1');
    const state = await signIn('state1');
    const dpo = await signIn('dpo1');

    // 1. Standalone policy simulator (F71) & custom role + pod root CRs
    const sim = await call(dm, 'POST', '/api/v1/platform/simulate', {
      nodeId: 'D144', kind: 'MODULE_SETTING', payload: { moduleId: 'bridge', state: 'ENABLED' }
    });
    expect(sim.statusCode, sim.body).toBe(200);
    expect(sim.json().simulated).toBe(true);

    const crRole = await call(n1, 'POST', '/api/v1/change-requests', {
      nodeId: 'IN', kind: 'CUSTOM_ROLE_SET', reason: 'Add GP nodal role',
      payload: { code: 'WARD_NODAL_P6', realm: 'GOVERNMENT', nameEn: 'Ward Nodal', nameHi: 'वार्ड नोडल', levels: ['DISTRICT', 'GRAM_PANCHAYAT'], sensitive: false, active: true }
    });
    expect(crRole.statusCode, crRole.body).toBe(201);
    expect((await approveNat(crRole.json().id)).json().status).toBe('APPLIED');
    const customRoles = await call(dm, 'GET', '/api/v1/platform/custom-roles?nodeId=D144');
    expect(customRoles.json().roles.some((r: { code: string }) => r.code === 'WARD_NODAL_P6')).toBe(true);

    // 2. Org canonical_code & entityLevel
    const ent = await call(dm, 'POST', '/api/v1/org/entities', {
      nodeId: 'D144', kind: 'DEPARTMENT', nameEn: 'PWD District P6', nameHi: 'लोक निर्माण P6',
      canonicalCode: 'PWD_P6', entityLevel: 'DISTRICT'
    });
    expect(ent.statusCode, ent.body).toBe(201);
    const entId = ent.json().id as string;

    // 3. Register pod keypair on BOTH platform.pod_roots and hub.pod_roster via quorum
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const kid = keyIdOf(publicKey);

    const crPod = await call(n1, 'POST', '/api/v1/change-requests', {
      nodeId: 'IN', kind: 'POD_ROOT_SET', reason: 'Register test pod peer',
      payload: { podId: 'pod-up-01', nodeId: 'D144', publicKey: pubPem, status: 'ACTIVE' }
    });
    expect((await approveNat(crPod.json().id)).json().status).toBe('APPLIED');
    const crHub = await call(n1, 'POST', '/api/v1/change-requests', {
      nodeId: 'IN', kind: 'HUB_POD_SET', reason: 'Admit pod to hub roster',
      payload: { podId: 'pod-up-01', rootNodeId: 'D144', publicKey: pubPem, keyId: kid, status: 'ACTIVE' }
    });
    expect((await approveNat(crHub.json().id)).json().status).toBe('APPLIED');
    expect((await call(n1, 'GET', '/api/v1/hub/roster?nodeId=IN')).json().pods.some((p: { podId: string }) => p.podId === 'pod-up-01')).toBe(true);

    // 4. Privacy aggregator: run window + check k=20 suppression (below 20 counts are masked null)
    const aggRun = await call(sre, 'POST', '/api/v1/agg/run', { nodeId: 'D144', periodKind: 'DAILY' });
    expect(aggRun.statusCode, aggRun.body).toBe(200);
    const cells = await call(dm, 'GET', '/api/v1/agg/cells?nodeId=D144&periodKind=DAILY');
    expect(Array.isArray(cells.json().cells)).toBe(true);
    for (const c of cells.json().cells as { suppressed: boolean; filedCount: number | null }[]) {
      if (c.suppressed) expect(c.filedCount).toBeNull();
    }
    expect(typeof (await rollupAggregates(pools.agg, { podId: 'local-pod' }))).toBe('boolean');

    // 5. Hub ingest: bad signature quarantined (NP-HUB-0002), valid Merkle + Ed25519 accepted -> vertical entity slice
    const periodStart = '2026-11-15T00:00:00.000Z';
    const ingestCells = [{
      nodeId: 'D144', entityCode: 'PWD_P6', category: 'STANDARD',
      filedCount: 30, resolvedCount: 24, overdueCount: 2, escalatedCount: 1, avgResolutionHours: 14.5, suppressed: false
    }];
    const leaf = aggCellLeafHash({
      periodStart, periodKind: 'DAILY', nodeId: 'D144', entityCode: 'PWD_P6', category: 'STANDARD',
      filedPublished: 30, resolvedPublished: 24, overduePublished: 2, escalatedPublished: 1, suppressed: false
    });
    const mRoot = merkleRoot([leaf]);
    const validSig = sign(null, batchSignMessage('pod-up-01', periodStart, 'DAILY', mRoot), privateKey);
    const badIngest = await app.inject({
      method: 'POST', url: '/api/v1/hub/ingest',
      payload: { podId: 'pod-up-01', periodStart, periodKind: 'DAILY', merkleRootHex: mRoot.toString('hex'), signatureHex: '00'.repeat(64), keyId: kid, cells: ingestCells }
    });
    expect(badIngest.json().error.code).toBe('NP-HUB-0002');
    const goodIngest = await app.inject({
      method: 'POST', url: '/api/v1/hub/ingest',
      payload: { podId: 'pod-up-01', periodStart, periodKind: 'DAILY', merkleRootHex: mRoot.toString('hex'), signatureHex: validSig.toString('hex'), keyId: kid, cells: ingestCells }
    });
    expect(goodIngest.statusCode, goodIngest.body).toBe(201);

    const vertical = await call(state, 'GET', '/api/v1/hub/dashboards/entity/PWD_P6?nodeId=UP');
    expect(vertical.json().rows).toEqual(expect.arrayContaining([expect.objectContaining({ podId: 'pod-up-01', filedCount: 30 })]));
    expect((await call(state, 'POST', '/api/v1/hub/drilldown-requests', { nodeId: 'D144', reasonCode: 'NOT_VALID' })).json().error.code).toBe('NP-ACC-0006');
    const drill = await call(state, 'POST', '/api/v1/hub/drilldown-requests', { nodeId: 'D144', reasonCode: 'ROUTINE_REVIEW', note: 'Verify PWD backlog' });
    expect(drill.statusCode).toBe(201);

    // 6. Hub transparency checkpoint anchoring
    const cpHash = createHash('sha256').update('cp-100').digest();
    const cpSig = signCheckpoint(privateKey, 100, cpHash);
    const cpRes = await app.inject({
      method: 'POST', url: '/api/v1/hub/checkpoints',
      payload: { podId: 'pod-up-01', checkpointSeq: 100, ledgerHashHex: cpHash.toString('hex'), signatureHex: cpSig.toString('hex'), keyId: kid }
    });
    expect(cpRes.statusCode, cpRes.body).toBe(201);

    // 7. Data Mover outbound + signed inbound verification + dual-control DLQ replay
    const mov = await call(sre, 'POST', '/api/v1/mover/movements', {
      contractId: 'M4', purpose: 'audit_checkpoint', receiverPod: 'pod-up-01', idempotencyKey: 'm4-p6-test-001',
      payload: { seq: 100 }
    });
    expect(mov.statusCode, mov.body).toBe(201);
    const movId = mov.json().id as string;

    // Seed a DLQ row and verify 2 distinct PLATFORM_OPERATORs must sign off (sre1 cannot approve own request -> NP-MOVER-0003)
    const dlqRow = await rl.query<{ id: string }>(
      `INSERT INTO mover.dead_letters (outbound_id, contract_id, failure_class, error_code, detail)
       VALUES ($1,'M4','TRANSIENT','NP-MOVER-0001','simulated network timeout') RETURNING id`,
      [movId]
    );
    const dlqId = dlqRow.rows[0]!.id;
    expect((await call(sre, 'POST', `/api/v1/mover/dead-letters/${dlqId}/replay`, {})).json().status).toBe('AWAITING_SECOND_OPERATOR');
    expect((await call(sre, 'POST', `/api/v1/mover/dead-letters/${dlqId}/replay`, {})).json().error.code).toBe('NP-MOVER-0003');
    // Verify invalid signature on /mover/inbound is refused
    const badInbound = await app.inject({
      method: 'POST', url: '/api/v1/mover/inbound',
      payload: {
        contractId: 'M4', senderPod: 'pod-up-01', idempotencyKey: 'in-p6-001', lineageId: mov.json().id,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        payloadHashHex: createHash('sha256').update(JSON.stringify({ x: 1 })).digest('hex'),
        signatureHex: 'ff'.repeat(64), payload: { x: 1 }
      }
    });
    expect(badInbound.json().error.code).toBe('NP-MOVER-0002');
    expect((await deliverOutboundMovements(pools.mover, undefined, { allowedHosts: [], log: createLogger('t', 'fatal') })).retried).toBeGreaterThanOrEqual(0);

    const citizenSession = async (mobile: string) => {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    };

    // 8. Case transfers (tombstone + redirect token), joint partners, workload & caseload alerts
    const cSess = await citizenSession('9123457088');
    const cGriev = await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: cSess,
      payload: { nodeId: 'SUB_A', subject: 'Bridge culvert repair P6', description: 'Needs cross-pod engineering transfer.', complainant: { type: 'CITIZEN' } }
    });
    expect(cGriev.statusCode, cGriev.body).toBe(201);
    const gId = cGriev.json().id as string;

    expect((await call(dm, 'POST', `/api/v1/case/grievances/${gId}/partners`, { entityId: entId, role: 'PARTNER', note: 'Survey culvert' })).statusCode).toBe(201);
    expect((await call(dm, 'GET', `/api/v1/case/grievances/${gId}/partners`)).json().partners).toHaveLength(1);
    expect((await call(dm, 'PATCH', `/api/v1/case/grievances/${gId}/partners/${entId}`, { status: 'RESOLVED' })).statusCode).toBe(200);

    const xfer = await call(dm, 'POST', `/api/v1/case/grievances/${gId}/transfer`, {
      toNodeId: 'D144', targetPodId: 'pod-up-01', reason: 'Jurisdiction belongs to highway division pod'
    });
    expect(xfer.statusCode, xfer.body).toBe(201);
    const redir = await app.inject({ method: 'GET', url: `/api/v1/public/transfers/redirect?token=${xfer.json().redirectToken}` });
    expect(redir.statusCode).toBe(200);
    expect(redir.json().targetPodId).toBe('pod-up-01');
    expect((await call(dm, 'GET', '/api/v1/case/workload?nodeId=D144')).statusCode).toBe(200);
    expect(typeof (await checkCaseloadAlerts(pools.case, 1))).toBe('number');

    // 9. Civic Bridge: official channel CR, consent gate, submission pack, external ref & public unanswered ledger
    const crChan = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'BRIDGE_CHANNEL_SET', reason: 'Add state CPGRAMS gateway',
      payload: { channelKind: 'CPGRAMS', addressOrUrl: 'https://pgportal.gov.in/', sourceCitation: 'DARPG OM 2026-01', active: true }
    });
    expect((await call(g2, 'POST', `/api/v1/change-requests/${crChan.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    const chans = await app.inject({ method: 'GET', url: '/api/v1/bridge/channels?nodeId=D144' });
    const chanId = chans.json().channels[0].id as string;

    const cGriev2 = (await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: cSess,
      payload: { nodeId: 'SUB_A', subject: 'Pension delay P6', description: 'Citizen carries pack to portal.', complainant: { type: 'CITIZEN' } }
    })).json().id as string;
    expect((await app.inject({
      method: 'POST', url: '/api/v1/bridge/packs', headers: cSess,
      payload: { grievanceId: cGriev2, channelId: chanId, lang: 'hi', consentConfirmed: false }
    })).json().error.code).toBe('NP-BRIDGE-0004');
    const pack = await app.inject({
      method: 'POST', url: '/api/v1/bridge/packs', headers: cSess,
      payload: { grievanceId: cGriev2, channelId: chanId, lang: 'en', consentConfirmed: true }
    });
    expect(pack.statusCode, pack.body).toBe(201);
    const ref = await app.inject({
      method: 'POST', url: `/api/v1/bridge/packs/${pack.json().id}/reference`, headers: cSess,
      payload: { officialReference: 'GOV-CPGRAMS-2026-991', submittedByKind: 'CITIZEN', statutoryDueOn: '2026-01-01' }
    });
    expect(ref.statusCode, ref.body).toBe(201);
    expect(await sweepBridgeUnanswered(pools.bridge)).toBeGreaterThanOrEqual(1);
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/unanswered?nodeId=D144' })).json().unanswered.some((u: { officialReference: string }) => u.officialReference === 'GOV-CPGRAMS-2026-991')).toBe(true);
    expect((await app.inject({ method: 'POST', url: `/api/v1/bridge/references/${ref.json().id}/reply`, headers: cSess, payload: {} })).json().status).toBe('ANSWERED');

    // 10. DPO retention schedule & crypto-shredding sweep (F138)
    const sched = await call(dpo, 'POST', '/api/v1/privacy/retention/items', {
      entityKind: 'GRIEVANCE', entityId: cGriev2, nodeId: 'SUB_A', dueAt: '2026-01-01T00:00:00.000Z'
    });
    expect(sched.statusCode, sched.body).toBe(201);
    expect((await call(dpo, 'GET', '/api/v1/privacy/retention?nodeId=D144')).json().counts.due).toBeGreaterThanOrEqual(1);

    // NP-SEC: crypto-shredding is irreversible, so the dual control in
    // /disposal-decide has to bind. The sweep on its own now shreds nothing and
    // queues the due items for an approver instead.
    const unapproved = await call(dpo, 'POST', '/api/v1/privacy/retention/sweep', { nodeId: 'D144', maxItems: 20 });
    expect(unapproved.statusCode, unapproved.body).toBe(200);
    expect(unapproved.json().shredded).toBe(0);
    expect(unapproved.json().awaitingApproval).toBeGreaterThanOrEqual(1);
    // The officer who owns the item cannot approve their own disposal.
    expect((await call(dpo, 'POST', `/api/v1/privacy/retention/${sched.json().id}/disposal-decide`, {
      approve: true, reason: 'approving my own request'
    })).json().error.code).toBe('NP-RET-0002');
    // An independent Data Protection Officer can.
    const dpo2 = await signIn('dpo2');
    expect((await call(dpo2, 'POST', `/api/v1/privacy/retention/${sched.json().id}/disposal-decide`, {
      approve: true, reason: 'retention period elapsed, no legal hold' })).statusCode).toBe(200);
    const sweep = await call(dpo, 'POST', '/api/v1/privacy/retention/sweep', { nodeId: 'D144', maxItems: 20 });
    expect(sweep.json().shredded).toBeGreaterThanOrEqual(1);

    await rl.end();
  });

  it('runs Phase 7 reach & governance (geo overlay, party watermark/consent/rep-desk, signed MCC overlay, gov VRF draw/CROSS_GROUP, forum Jan Sunwai/moderation, learn)', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL`);

    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    const eo = await signIn('eo1');
    const ea = await signIn('ea1');
    const rep = await signIn('rep1');
    const mod1 = await signIn('mod1');
    const mod2 = await signIn('mod2');
    const padmin = await signIn('padmin1');
    const pwork = await signIn('pwork1');
    const councilMember = await signIn('council1');
    const dm = await signIn('dm1');

    // 1. Geo: constituency & elected rep via CRs
    const crArea = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'GEO_AREA_SET', reason: 'Import AC delimitation',
      payload: {
        id: 'AC_61_NOIDA', kind: 'AC', code: '61', nameEn: 'Noida Assembly', nameHi: 'नोएडा विधानसभा',
        stateNodeId: 'UP', sourceRef: 'ECI 2026', active: true,
        nodes: [{ nodeId: 'SUB_A', overlapShare: 0.75 }, { nodeId: 'D144', overlapShare: 0.25 }]
      }
    });
    expect(crArea.statusCode, crArea.body).toBe(201);
    expect((await call(g2, 'POST', `/api/v1/change-requests/${crArea.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');

    const crRep = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'GEO_REP_SET', reason: 'Seat MLA rep',
      payload: {
        areaId: 'AC_61_NOIDA', nameEn: 'MLA Sample', nameHi: 'विधायक नमूना', officeTitle: 'Member of Legislative Assembly',
        partyCode: 'DEMO_P', termFrom: '2024-03-01', userId: ids.get('rep1'), sourceRef: 'ECI Affidavit', active: true
      }
    });
    expect((await call(g2, 'POST', `/api/v1/change-requests/${crRep.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    expect((await app.inject({ method: 'GET', url: '/api/v1/geo/resolve?nodeId=SUB_A' })).json().areas.some((a: { id: string }) => a.id === 'AC_61_NOIDA')).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/representatives?nodeId=SUB_A' })).json().representatives).toHaveLength(1);

    // 2. Party realm: unit CR, worker, watermarked scrubbed area-view, consent-gated contact, Rep Desk escalation
    const crUnit = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'PARTY_UNIT_SET', reason: 'Register district unit',
      payload: { partyCode: 'DEMO_P', nameEn: 'Demo Party Unit', nameHi: 'डेमो दल इकाई', status: 'ACTIVE' }
    });
    expect((await call(g2, 'POST', `/api/v1/change-requests/${crUnit.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');
    const unitId = (await call(padmin, 'GET', '/api/v1/party/units?nodeId=D144')).json().units[0].id as string;
    const workerRes = await call(padmin, 'POST', '/api/v1/party/workers', {
      nodeId: 'D144', userId: ids.get('pwork1'), affiliation: 'PARTY', unitId, agentKind: 'CADRE'
    });
    expect(workerRes.statusCode, workerRes.body).toBe(201);

    const citizenSession = async (mobile: string) => {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    };
    const cit = await citizenSession('9123458001');
    const cGriev = (await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: cit,
      payload: { nodeId: 'SUB_A', subject: 'Sewage overflow Sector 12', description: 'Call me on 9876543210.', complainant: { type: 'CITIZEN' } }
    })).json().id as string;

    const areaView = await call(pwork, 'GET', '/api/v1/party/area-view?nodeId=SUB_A&areaId=AC_61_NOIDA');
    expect(areaView.statusCode, areaView.body).toBe(200);
    expect(areaView.json().watermark.viewerId).toBe(ids.get('pwork1'));
    expect(JSON.stringify(areaView.json().issues)).not.toContain('9876543210');

    const creq = await call(pwork, 'POST', '/api/v1/party/contact-requests', {
      nodeId: 'SUB_A', grievanceId: cGriev, purpose: 'Coordinate local municipal inspection visit'
    });
    expect(creq.statusCode, creq.body).toBe(201);
    const dec = await app.inject({
      method: 'POST', url: `/api/v1/citizen/contact-requests/${creq.json().id}/decide`, headers: cit, payload: { decision: 'GRANTED' }
    });
    expect(dec.json().channelSession).toMatch(/^ch_/);

    const repEsc = await call(rep, 'POST', '/api/v1/party/escalations', {
      nodeId: 'SUB_A', areaId: 'AC_61_NOIDA', grievanceId: cGriev, actionKind: 'ESCALATE', note: 'Immediate drainage crew required.'
    });
    expect(repEsc.statusCode, repEsc.body).toBe(201);

    // 3. MCC overlay: invariant refusal + Ed25519 verified bundle + dual control activate -> blocks PARTY forum post only
    const { publicKey: mccPub, privateKey: mccPriv } = generateKeyPairSync('ed25519');
    const mccPem = mccPub.export({ type: 'spki', format: 'pem' }).toString();
    const mccKid = keyIdOf(mccPub);
    const crMccKey = await call(g1, 'POST', '/api/v1/change-requests', {
      nodeId: 'D144', kind: 'MCC_KEY_SET', reason: 'Trust DEO signing key',
      payload: { keyId: mccKid, authorityName: 'District Election Officer', publicKey: mccPem, active: true }
    });
    expect((await call(g2, 'POST', `/api/v1/change-requests/${crMccKey.json().id}/votes`, { verdict: 'APPROVE' })).json().status).toBe('APPLIED');

    const validFrom = new Date(Date.now() - 60_000).toISOString();
    const validTo = new Date(Date.now() + 86_400_000).toISOString();
    const badInvRules = [{ featureCode: 'intake.grievances', mode: 'BLOCK' as const }];
    const badInvHash = createHash('sha256').update(JSON.stringify(badInvRules)).digest('hex');
    const badInvSig = sign(null, mccBundleMessage(1, 'D144', 'ECI/2026/01', validFrom, validTo, badInvHash), mccPriv);
    expect((await call(eo, 'POST', '/api/v1/mcc/bundles', {
      bundleSeq: 1, nodeId: 'D144', orderRef: 'ECI/2026/01', validFrom, validTo, keyId: mccKid, signatureHex: badInvSig.toString('hex'), rules: badInvRules
    })).json().error.code).toBe('NP-MCC-0003');

    const mccRules = [{ featureCode: 'forum.threads', mode: 'BLOCK' as const }];
    const mccHash = createHash('sha256').update(JSON.stringify(mccRules)).digest('hex');
    const mccSig = sign(null, mccBundleMessage(2, 'D144', 'ECI/2026/02', validFrom, validTo, mccHash), mccPriv);
    const bundle = await call(eo, 'POST', '/api/v1/mcc/bundles', {
      bundleSeq: 2, nodeId: 'D144', orderRef: 'ECI/2026/02', validFrom, validTo, keyId: mccKid, signatureHex: mccSig.toString('hex'), rules: mccRules
    });
    expect(bundle.statusCode, bundle.body).toBe(201);
    const bundleId = bundle.json().id as string;
    expect((await call(ea, 'POST', `/api/v1/mcc/bundles/${bundleId}/approve`, {})).json().state).toBe('ACTIVE');

    // 4. Forum: create thread, verify MCC pauses PARTY-tagged post (NP-FORUM-0004) while citizen post succeeds, Jan Sunwai & dual-mod appeal
    const th = await app.inject({
      method: 'POST', url: '/api/v1/forum/threads', headers: cit,
      payload: { nodeId: 'SUB_A', subjectKind: 'WARD', subjectId: 'SUB_A', title: 'Sector 12 drainage discussion' }
    });
    expect(th.statusCode, th.body).toBe(201);
    const thId = th.json().id as string;
    expect((await call(pwork, 'POST', `/api/v1/forum/threads/${thId}/posts`, { body: 'Vote for us!', partyTag: 'DEMO_P', lang: 'en' })).json().error.code).toBe('NP-FORUM-0004');
    // Lift MCC and verify party post works cleanly, while citizen post always succeeds
    const cPost = await app.inject({
      method: 'POST', url: `/api/v1/forum/threads/${thId}/posts`, headers: cit,
      payload: { body: 'Drain blocked at corner near gate 2, my number 9876543210.', lang: 'en' }
    });
    expect(cPost.statusCode).toBe(201);
    expect(cPost.json().body).not.toContain('9876543210');

    const fq = await app.inject({
      method: 'POST', url: `/api/v1/forum/threads/${thId}/questions`, headers: cit,
      payload: { body: 'When will desilting start?', dueDays: 3, lang: 'en' }
    });
    expect(fq.statusCode).toBe(201);
    expect((await call(dm, 'POST', `/api/v1/forum/questions/${fq.json().id}/answer`, { body: 'Scheduled for Monday morning.', lang: 'en' })).json().ok).toBe(true);
    expect(typeof (await sweepQuestionDeadlines(pools.forum))).toBe('number');

    const repMod = await app.inject({
      method: 'POST', url: `/api/v1/forum/posts/${cPost.json().id}/report`, headers: cit, payload: { reasonCode: 'PII_DOX' }
    });
    const mcId = repMod.json().id as string;
    expect((await call(mod1, 'POST', `/api/v1/forum/moderation/cases/${mcId}/decide`, { decision: 'HIDE' })).statusCode).toBe(200);
    // Same moderator cannot hear appeal -> NP-FORUM-0002; mod2 succeeds!
    expect((await call(mod1, 'POST', `/api/v1/forum/moderation/cases/${mcId}/appeal`, { appealDecision: 'OVERTURNED' })).json().error.code).toBe('NP-FORUM-0002');
    expect((await call(mod2, 'POST', `/api/v1/forum/moderation/cases/${mcId}/appeal`, { appealDecision: 'OVERTURNED' })).statusCode).toBe(200);

    const hearing = await call(dm, 'POST', '/api/v1/forum/hearings', {
      nodeId: 'SUB_A', titleEn: 'Jan Sunwai Ward 12', titleHi: 'जन सुनवाई वार्ड 12', hostTitle: 'DM', place: 'Tehsil Hall',
      startsAt: new Date(Date.now() + 86_400_000).toISOString(), maxSlots: 20
    });
    expect(hearing.statusCode).toBe(201);
    // Speaking slot booking has been discontinued (410 Gone); citizens request Jan Sunwai with a Dept/Ministry instead
    expect((await app.inject({ method: 'POST', url: `/api/v1/forum/hearings/${hearing.json().id}/book`, headers: cit, payload: { grievanceId: cGriev } })).statusCode).toBe(410);
    const hReq = await app.inject({
      method: 'POST',
      url: '/api/v1/public/hearings/requests',
      headers: cit,
      payload: { nodeId: 'SUB_A', departmentName: 'Water Supply Dept', titleEn: 'Ward 12 Pipeline Hearing', topic: 'Discuss irregular supply timings across Sector 4' }
    });
    expect(hReq.statusCode).toBe(201);
    expect((await call(dm, 'POST', `/api/v1/forum/hearings/requests/${hReq.json().id}/approve`, { place: 'Town Hall', startsAt: new Date(Date.now() + 172_800_000).toISOString() })).statusCode).toBe(201);

    // 5. Civic Oversight Council (gov): citizen>=party seat rule, verifiable lot draw, CROSS_GROUP decision
    const co = await call(councilMember, 'POST', '/api/v1/gov/councils', { nodeId: 'D144', level: 'DISTRICT', interim: false });
    expect(co.statusCode, co.body).toBe(201);
    const coId = co.json().id as string;
    // Party seat before citizen seat -> NP-GOV-0002
    expect((await call(councilMember, 'POST', `/api/v1/gov/councils/${coId}/seats`, { seatGroup: 'PARTY', partyCode: 'DEMO_P' })).json().error.code).toBe('NP-GOV-0002');
    const sCit = (await call(councilMember, 'POST', `/api/v1/gov/councils/${coId}/seats`, { seatGroup: 'CITIZEN' })).json().id as string;
    const sParty = (await call(councilMember, 'POST', `/api/v1/gov/councils/${coId}/seats`, { seatGroup: 'PARTY', partyCode: 'DEMO_P' })).json().id as string;

    const poolRefs = ['cit-ref-alpha', 'cit-ref-beta', 'cit-ref-gamma'];
    const draw = await call(councilMember, 'POST', `/api/v1/gov/councils/${coId}/draws`, {
      seatId: sCit, candidates: poolRefs.map((ref) => ({ ref }))
    });
    expect(draw.statusCode, draw.body).toBe(201);
    expect(verifyLotDraw(draw.json().drawSeed, [...poolRefs].sort(), draw.json().winnerRef)).toBe(true);
    const mCit = draw.json().memberId as string;
    const mParty = (await call(councilMember, 'POST', `/api/v1/gov/councils/${coId}/members`, {
      seatId: sParty, personKind: 'PARTY', userId: ids.get('padmin1'), partyCode: 'DEMO_P', selectedBy: 'PARTY_NOMINATION'
    })).json().id as string;

    const decId = (await call(councilMember, 'POST', `/api/v1/gov/councils/${coId}/decisions`, {
      subjectKind: 'THRESHOLD', subjectRef: 'sla_escalation_cap', summary: 'Adopt cross-group oversight charter resolution'
    })).json().id as string;
    const v1 = await call(councilMember, 'POST', `/api/v1/gov/decisions/${decId}/votes`, { memberId: mCit, vote: 'APPROVE' });
    expect(v1.json().outcome).toBe('PENDING'); // PARTY seat group has not voted yet!
    const v2 = await call(councilMember, 'POST', `/api/v1/gov/decisions/${decId}/votes`, { memberId: mParty, vote: 'APPROVE' });
    expect(v2.json().outcome).toBe('PASSED');
    expect(typeof (await expireInterimCouncils(pools.gov)).councils).toBe('number');

    // 6. Bilingual training (learn)
    const courses = await call(pwork, 'GET', '/api/v1/learn/courses?role=PARTY_WORKER');
    expect(courses.statusCode).toBe(200);
    expect(courses.json().courses.length).toBeGreaterThanOrEqual(1);
    const sub = await call(pwork, 'POST', '/api/v1/learn/courses/COURSE_PARTY_WORKER_V1/submit', { answers: [0] });
    expect(sub.json().passed).toBe(true);
    expect((await call(pwork, 'GET', '/api/v1/learn/my-completions')).json().completions.some((x: { code: string; passed: boolean }) => x.code === 'COURSE_PARTY_WORKER_V1' && x.passed)).toBe(true);

    await rl.end();
  });

  it('runs Phase 8 trust & safety (works/contractors/DLP/debarment, ground-truthing nullifiers & reality score, integrity quarantine/labels, emergency dispatch, encrypted dropbox & files)', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL`);

    const dm = await signIn('dm1');
    const dept = await signIn('depthead1');
    const reviewer = await signIn('reviewer1');
    const whistle = await signIn('whistle1');
    const clerk = await signIn('clerk1');

    // 1. Public works + contractor + geodesic inspection + dual-control debarment (NP-WORKS-0002 / NP-WORKS-0003)
    const ctr = await call(dm, 'POST', '/api/v1/works/contractors', {
      nodeId: 'D144', legalName: 'Apex Civil Works', pan: 'ABCDE1234F', phone: '9876543211', grade: 'CLASS_A'
    });
    expect(ctr.statusCode, ctr.body).toBe(201);
    const contractorId = ctr.json().id as string;

    const wk = await call(dm, 'POST', '/api/v1/works/contracts', {
      nodeId: 'SUB_A', contractNumber: 'PWD-2026-801', titleEn: 'Drain Reconstruction Ward 4', titleHi: 'वार्ड 4 नाली निर्माण',
      contractorId, valueInr: 4500000, awardedOn: '2026-01-15', completedOn: '2026-10-15', dlpMonths: 24,
      fundSource: 'MLALAD', fundRef: 'MLA-2026-44', siteLat: 28.5355, siteLng: 77.3910, sourceRef: 'UPPWD Work Order'
    });
    expect(wk.statusCode, wk.body).toBe(201);
    const workId = wk.json().id as string;

    const insp = await call(clerk, 'POST', `/api/v1/works/contracts/${workId}/inspections`, {
      lat: 28.5360, lng: 77.3912, progressPct: 60, grade: 'SUBSTANDARD', notes: 'Concrete mix thickness below spec.'
    });
    expect(insp.statusCode, insp.body).toBe(201);
    expect(typeof insp.json().distanceM).toBe('number');

    const deb = await call(dm, 'POST', `/api/v1/works/contractors/${contractorId}/debar`, {
      orderRef: 'DM/DEBAR/2026/9', effectiveTo: '2028-12-31'
    });
    expect(deb.statusCode).toBe(201);
    // Same officer cannot approve own debarment -> NP-WORKS-0003; depthead approves!
    expect((await call(dm, 'POST', `/api/v1/works/debarments/${deb.json().id}/approve`, {})).json().error.code).toBe('NP-WORKS-0003');
    expect((await call(dept, 'POST', `/api/v1/works/debarments/${deb.json().id}/approve`, {})).json().status).toBe('ACTIVE');
    // Debarred contractor cannot win another contract -> NP-WORKS-0002
    expect((await call(dm, 'POST', '/api/v1/works/contracts', {
      nodeId: 'SUB_A', contractNumber: 'PWD-2026-802', titleEn: 'Blocked Work', titleHi: 'रोका कार्य',
      contractorId, valueInr: 100000, awardedOn: '2026-11-01', sourceRef: 'Order'
    })).json().error.code).toBe('NP-WORKS-0002');

    // 2. Ground audit tasks, 3 distinct citizen nullifier verdicts -> published RED_FLAG reality score
    const task = await call(dm, 'POST', '/api/v1/ground/tasks', {
      nodeId: 'SUB_A', subjectType: 'WORK', subjectId: workId, paperClaim: '100% drain slab completed', siteLat: 28.5355, siteLng: 77.3910
    });
    expect(task.statusCode).toBe(201);
    const taskId = task.json().id as string;

    const citizenSession = async (mobile: string) => {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    };
    const [c1, c2, c3] = await Promise.all([citizenSession('9123458101'), citizenSession('9123458102'), citizenSession('9123458103')]);
    const r1 = await app.inject({ method: 'POST', url: '/api/v1/ground/reports', headers: c1, payload: { taskId, verdict: 'GHOST', observedPct: 0, lat: 28.5356, lng: 77.3911 } });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().score.published).toBe(false);
    // Missing GPS is strictly rejected to prevent remote fraud (400)
    expect((await app.inject({ method: 'POST', url: '/api/v1/ground/reports', headers: c2, payload: { taskId, verdict: 'GHOST' } })).statusCode).toBe(400);
    // Duplicate submission from same citizen -> NP-GROUND-0002
    expect((await app.inject({ method: 'POST', url: '/api/v1/ground/reports', headers: c1, payload: { taskId, verdict: 'GHOST', lat: 28.5356, lng: 77.3911 } })).json().error.code).toBe('NP-GROUND-0002');
    await app.inject({ method: 'POST', url: '/api/v1/ground/reports', headers: c2, payload: { taskId, verdict: 'GHOST', observedPct: 10, lat: 28.5357, lng: 77.3912 } });
    const r3 = await app.inject({ method: 'POST', url: '/api/v1/ground/reports', headers: c3, payload: { taskId, verdict: 'SUBSTANDARD', observedPct: 25, lat: 28.5358, lng: 77.3913 } });
    expect(r3.json().score.published).toBe(true);
    expect(r3.json().score.alertLevel).toBe('RED_FLAG');

    // 3. Integrity: quarantine & benign release + FALSE label evidence guard (NP-INTG-0002)
    const cl = await call(reviewer, 'POST', '/api/v1/integrity/clusters', {
      nodeId: 'SUB_A', subjectKind: 'WORK', subjectId: workId, detector: 'BURST', direction: 'NEGATIVE', membersCount: 12,
      quarantineVerdictId: r1.json().id
    });
    expect(cl.statusCode).toBe(201);
    expect((await call(reviewer, 'POST', `/api/v1/integrity/clusters/${cl.json().id}/decide`, { decision: 'BENIGN' })).statusCode).toBe(200);
    expect((await call(reviewer, 'POST', '/api/v1/integrity/labels', {
      nodeId: 'SUB_A', itemKind: 'GRIEVANCE', itemId: workId, label: 'FALSE'
    })).json().error.code).toBe('NP-INTG-0002');
    const lbl = await call(reviewer, 'POST', '/api/v1/integrity/labels', {
      nodeId: 'SUB_A', itemKind: 'GRIEVANCE', itemId: workId, label: 'FALSE',
      evidenceRef: 'Inspection Log #42', replyDue: '2026-01-01T00:00:00.000Z'
    });
    expect(lbl.statusCode).toBe(201);

    // 4. Emergency fast lane dispatch & outcome
    const em = await app.inject({
      method: 'POST', url: '/api/v1/emergency/dispatch',
      payload: { nodeId: 'SUB_A', category: 'FIRE', dispatchedTo: '112', locationConsent: true, lat: 28.54, lng: 77.39, summary: 'Transformer fire near school.' }
    });
    expect(em.statusCode).toBe(201);
    expect((await call(dm, 'PATCH', `/api/v1/emergency/events/${em.json().id}`, { status: 'RESPONDED', outcome: 'Fire brigade arrived in 6m.' })).statusCode).toBe(200);

    // 5. Isolated Whistleblower Dropbox (district dm1 is blocked NP-POL-0001; whistle1 cell decrypts & replies; reporter fetches thread)
    const drop = await app.inject({
      method: 'POST', url: '/api/v1/dropbox/reports',
      payload: { category: 'CORRUPTION', scopeLevel: 'STATE', body: 'Protected disclosure: kickbacks demanded on contract PWD-2026-801.' }
    });
    expect(drop.statusCode).toBe(201);
    const dropSecret = drop.json().receiptSecret as string;
    const dropId = drop.json().id as string;
    expect((await call(dm, 'GET', '/api/v1/dropbox/cell/reports')).json().error.code).toBe('NP-POL-0001');
    expect((await call(whistle, 'GET', '/api/v1/dropbox/cell/reports')).json().reports.some((x: { id: string; body: string }) => x.id === dropId && x.body.includes('Protected disclosure'))).toBe(true);
    expect((await call(whistle, 'POST', '/api/v1/dropbox/messages', { reportId: dropId, body: 'Upload tender copy reference if safe.' })).statusCode).toBe(201);
    const thread = await app.inject({ method: 'POST', url: '/api/v1/dropbox/thread', payload: { receiptSecret: dropSecret } });
    expect(thread.json().messages).toHaveLength(1);
    expect(thread.json().messages[0].senderKind).toBe('CELL');

    // 6. Files application tracker
    const fApp = await call(clerk, 'POST', '/api/v1/files/applications', {
      sourceSystem: 'e-District', externalRef: 'EDIST-2026-9001', nodeId: 'SUB_A',
      applicantRef: 'app-ref-9001', statutoryDueAt: new Date(Date.now() + 7 * 86_400_000).toISOString()
    });
    expect(fApp.statusCode).toBe(201);
    expect((await call(clerk, 'POST', `/api/v1/files/applications/${fApp.json().id}/visits`, {
      stepName: 'Lekhpal Verification', newStatus: 'APPROVED', outcomeNote: 'Verified on spot'
    })).statusCode).toBe(201);
    expect((await call(dm, 'GET', '/api/v1/files/applications?nodeId=D144')).json().applications.some((a: { externalRef: string; deskVisitsCount: number }) => a.externalRef === 'EDIST-2026-9001' && a.deskVisitsCount === 1)).toBe(true);

    await rl.end();
  });

  it('runs Phase 9 & 10 flows end-to-end: vault, poll k=20, pub, channel, intel, crisis, case referrals, paper slips & integ webhooks', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query('DELETE FROM citizen.rate_limits; DELETE FROM intake.rate_limits; DELETE FROM vault.rate_limits; DELETE FROM poll.rate_limits');

    const nat = await signIn('nat1');
    const dm = await signIn('dm1');
    const clerk = await signIn('clerk1');
    const pollrev = await signIn('pollrev1');
    const clerkId = ids.get('clerk1')!;

    // 1. Official Career Vault (OID, hash-chained items, access-log transparency, right-of-reply, M4 transfer & HRMS feed)
    const reg = await call(nat, 'POST', '/api/v1/vault/officials', { userId: clerkId, cadre: 'UP-PCS', custodian: 'UP Personnel Dept' });
    expect(reg.statusCode, reg.body).toBe(201);
    const oid = reg.json().oid as string;

    const it1 = await call(nat, 'POST', `/api/v1/vault/officials/${oid}/items`, {
      kind: 'COMMENDATION', evidenceRef: { orderNo: 'DM/2026/77' }, summary: 'Exemplary flood relief camp coordination in SUB_A.', status: 'FINAL'
    });
    expect(it1.statusCode).toBe(201);
    const itemId = it1.json().id as string;

    const rec = await call(nat, 'GET', `/api/v1/vault/officials/${oid}/record?purpose=annual_appraisal`);
    expect(rec.statusCode).toBe(200);
    expect(rec.json().chainValid).toBe(true);
    expect(rec.json().items).toHaveLength(1);

    const alog = await call(clerk, 'GET', `/api/v1/vault/officials/${oid}/access-log`);
    expect(alog.statusCode).toBe(200);
    expect(alog.json().entries.some((e: { purpose: string }) => e.purpose === 'annual_appraisal')).toBe(true);
    expect((await call(clerk, 'POST', `/api/v1/vault/officials/${oid}/replies`, { recordItemId: itemId, replyText: 'Thank you; verified team attendance.' })).statusCode).toBe(201);

    const xfer = await call(nat, 'POST', '/api/v1/vault/transfers', { oid, toVault: 'pod-mha-01' });
    expect(xfer.statusCode).toBe(201);
    expect(xfer.json().merkleRootHex).toHaveLength(64);
    expect((await call(nat, 'POST', '/api/v1/vault/hr-feed', { recordItemId: itemId, mode: 'SHADOW', targetSystem: 'sparrow_hrms' })).statusCode).toBe(201);

    // 2. Civic Poll (neutrality sign-off, 20 distinct citizen nullifiers, duplicate rejection, close & k=20 results)
    const poll = await call(dm, 'POST', '/api/v1/polls', {
      nodeId: 'SUB_A', publisherClass: 'GOVT',
      titleEn: 'Drainage priority poll', titleHi: 'जल निकासी प्राथमिकता सर्वेक्षण',
      questions: [{ id: 'q1', qEn: 'Main issue?', qHi: 'मुख्य समस्या?', optionsEn: ['Storm drain', 'Road patch'], optionsHi: ['नाला', 'सड़क'] }],
      closesAt: new Date(Date.now() + 7 * 86_400_000).toISOString()
    });
    expect(poll.statusCode).toBe(201);
    const pollId = poll.json().id as string;
    expect((await call(pollrev, 'POST', `/api/v1/polls/${pollId}/review`, { neutralityOk: true })).statusCode).toBe(200);

    const citAuth = async (mobile: string) => {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    };
    const voter0 = await citAuth('9123469000');
    expect((await app.inject({ method: 'POST', url: `/api/v1/polls/${pollId}/responses`, headers: voter0, payload: { answers: { q1: 0 } } })).statusCode).toBe(201);
    // Replay same citizen -> NP-POLL-0003
    expect((await app.inject({ method: 'POST', url: `/api/v1/polls/${pollId}/responses`, headers: voter0, payload: { answers: { q1: 1 } } })).json().error.code).toBe('NP-POLL-0003');
    for (let i = 1; i < 20; i++) {
      const voter = await citAuth(`9123469${String(i).padStart(3, '0')}`);
      expect((await app.inject({ method: 'POST', url: `/api/v1/polls/${pollId}/responses`, headers: voter, payload: { answers: { q1: i % 2 } } })).statusCode).toBe(201);
    }
    expect((await call(dm, 'POST', `/api/v1/polls/${pollId}/close`, {})).statusCode).toBe(200);
    const res = await app.inject({ method: 'GET', url: `/api/v1/polls/${pollId}/results` });
    expect(res.statusCode).toBe(200);
    expect(res.json().totalResponses).toBe(20);

    // 3. Public Action Records & District Snapshot
    const pubAct = await call(dm, 'POST', '/api/v1/pub/action-records', {
      nodeId: 'SUB_A', sourceType: 'GRIEVANCE_CLUSTER', sourceId: randomUUID(),
      titleEn: 'Cleared Main Market Drain', titleHi: 'मुख्य बाज़ार नाली की सफ़ाई',
      summaryEn: 'Desilted 420m storm drain within 48 hours.', summaryHi: '48 घंटे में 420 मीटर नाले की सफ़ाई की गई।'
    });
    expect(pubAct.statusCode, pubAct.body).toBe(201);
    expect((await app.inject('/api/v1/public/actions?nodeId=D144')).json().actions.length).toBeGreaterThanOrEqual(1);
    expect((await app.inject('/api/v1/public/districts/D144')).json().actionRecordsPublished).toBeGreaterThanOrEqual(1);

    // 4. Omnichannel Session + Scrubbing + Emergency Trigger
    const ch = await call(dm, 'POST', '/api/v1/channel/sessions', {
      nodeId: 'SUB_A', channelKind: 'WHATSAPP', sessionRef: `wa-${Date.now()}`, locale: 'en',
      initialMessage: 'Emergency 112 fire near feeder line, contact 9876543210 immediately'
    });
    expect(ch.statusCode).toBe(201);
    expect(ch.json().state).toBe('EMERGENCY_TRANSFER');
    const msgs = await call(dm, 'GET', `/api/v1/channel/sessions/${ch.json().id}/messages?nodeId=SUB_A`);
    expect(msgs.json().messages[0].bodyScrubbed).toContain('[PHONE]');
    expect(msgs.json().messages[0].bodyScrubbed).not.toContain('9876543210');

    // 5. Grievance -> Advisory Intel -> Paper Slip -> Case External Referral / Link / Sensitive Flag
    const gr = await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: voter0,
      payload: { nodeId: 'SUB_A', areaUnsure: true, complainant: { type: 'CITIZEN' }, subject: 'Broken drinking water pipeline in Ward 4', description: 'Main water pipeline broken for 3 days near clinic.', locale: 'en' }
    });
    expect(gr.statusCode, gr.body).toBe(201);
    const gid = gr.json().id as string;

    const pred = await call(dm, 'POST', '/api/v1/intel/predict', { nodeId: 'SUB_A', grievanceId: gid });
    expect(pred.statusCode).toBe(201);
    expect(pred.json().advisoryOnly).toBe(true);
    expect(pred.json().suggestedCategory).toBe('WATER_SUPPLY');
    expect((await call(dm, 'POST', '/api/v1/intel/clusters/build', { nodeId: 'SUB_A' })).json().createdClusters.length).toBeGreaterThanOrEqual(1);

    expect((await call(clerk, 'POST', '/api/v1/intake/paper-slips', { nodeId: 'SUB_A', grievanceId: gid, ocrText: 'Slip #44: Water pipe leak Ward 4' })).statusCode).toBe(201);
    expect((await call(dm, 'POST', `/api/v1/case/grievances/${gid}/external-links`, { portal: 'CPGRAMS', externalRef: 'PMOPG/E/2026/009911', matchScore: 0.94 })).statusCode).toBe(201);
    expect((await call(dm, 'POST', `/api/v1/case/grievances/${gid}/sensitive-flags`, { kind: 'MEDICAL', routedToRole: 'DISTRICT_MAGISTRATE', privacyLevel: 'RESTRICTED' })).statusCode).toBe(200);
    expect((await call(dm, 'POST', `/api/v1/case/grievances/${gid}/external-referrals`, { targetBody: 'LOKAYUKTA', consentAt: new Date().toISOString(), consentConfirmed: true })).statusCode).toBe(201);

    // 6. Crisis Mode & Relief Dispatch
    const cr = await call(dm, 'POST', '/api/v1/crisis/activations', {
      nodeId: 'SUB_A', kind: 'FLOOD', nodeIds: ['SUB_A'], titleEn: 'Yamuna Flood Alert', titleHi: 'यमुना बाढ़ चेतावनी'
    });
    expect(cr.statusCode).toBe(201);
    const xferRes = await call(dm, 'POST', '/api/v1/crisis/resources', {
      nodeId: 'D144', activationId: cr.json().id, fromNodeId: 'D144', toNodeId: 'SUB_A', resourceKind: 'Relief Boats', quantity: 5
    });
    expect(xferRes.statusCode).toBe(201);
    expect((await call(dm, 'PATCH', `/api/v1/crisis/resources/${xferRes.json().id}`, { nodeId: 'D144', status: 'DELIVERED' })).statusCode).toBe(200);
    expect((await call(dm, 'PATCH', `/api/v1/crisis/activations/${cr.json().id}`, { nodeId: 'SUB_A', status: 'ENDED' })).statusCode).toBe(200);

    // 7. Phase 10 Government Connectors & Signed Inbound Webhooks
    const conns = await call(dm, 'GET', '/api/v1/integrations/connectors?nodeId=D144');
    expect(conns.statusCode).toBe(200);
    expect(conns.json().connectors.map((c: { code: string }) => c.code)).toEqual(
      expect.arrayContaining(['cpgrams', 'state_portal', 'eoffice', 'hrms', 'digilocker', 'lgd', 'eci'])
    );

    process.env.INTEG_WEBHOOK_SECRET_CPGRAMS = 'unit-test-hmac-secret';
    const whBody = { externalId: 'CPG-2026-1001', eventType: 'STATUS_SYNC', occurredAt: new Date().toISOString(), payload: { status: 'DISPOSED' } };
    const sigHex = createHmac('sha256', 'unit-test-hmac-secret').update(JSON.stringify(whBody)).digest('hex');

    // Invalid signature refused NP-AUTH-0002
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/cpgrams/webhook', headers: { 'x-np-signature': 'deadbeef' }, payload: whBody })).json().error.code).toBe('NP-AUTH-0002');
    // Valid signature accepted
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/cpgrams/webhook', headers: { 'x-np-signature': sigHex }, payload: whBody })).statusCode).toBe(202);
    // Malformed payload routed to dead-letter queue
    const badBody = { externalId: 'CPG-BAD-1' };
    const badSig = createHmac('sha256', 'unit-test-hmac-secret').update(JSON.stringify(badBody)).digest('hex');
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/cpgrams/webhook', headers: { 'x-np-signature': badSig }, payload: badBody })).statusCode).toBe(422);
    expect((await call(dm, 'GET', '/api/v1/integrations/dead-letters?nodeId=D144')).json().deadLetters.length).toBeGreaterThanOrEqual(1);

    await rl.end();
  });

  it('enforces Phase 6-10 security boundaries, IDORs, anonymity, sensitive isolation, and hash-chain canonicalization', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query('DELETE FROM citizen.rate_limits; DELETE FROM intake.rate_limits; DELETE FROM forum.rate_limits; DELETE FROM dropbox.rate_limits');

    const nat = await signIn('nat1');
    const dm = await signIn('dm1');
    const clerk = await signIn('clerk1');
    const whistle = await signIn('whistle1');
    const pwork = await signIn('pwork1');
    const reviewer = await signIn('reviewer1');

    // 1. Unauthenticated callers on public-wrapper endpoints cleanly receive 401 NP-AUTH-0001 (never 500)
    for (const [method, url, payload] of [
      ['POST', '/api/v1/forum/threads', { nodeId: 'SUB_A', subjectKind: 'WARD', subjectId: 'SUB_A', title: 'Test' }],
      ['POST', '/api/v1/ground/reports', { taskId: randomUUID(), verdict: 'REAL', lat: 28.5355, lng: 77.3910 }],
      ['POST', `/api/v1/polls/${randomUUID()}/responses`, { answers: { q1: 0 } }],
      ['POST', '/api/v1/pub/commendations', { nodeId: 'SUB_A', note: 'Great work' }],
      ['POST', '/api/v1/integrity/appeals', { labelId: randomUUID(), reasonText: 'Unfair label check' }]
    ] as const) {
      const r = await app.inject({ method, url, payload: payload as object });
      expect(r.statusCode, `${method} ${url}`).toBe(401);
      expect(r.json().error.code).toBe('NP-AUTH-0001');
    }

    // 2. Dropbox: hashed IPs, closed report refusal, backwards transition blocked
    const drop = await app.inject({
      method: 'POST', url: '/api/v1/dropbox/reports',
      payload: { category: 'CORRUPTION', scopeLevel: 'STATE', body: 'Anonymous tip about tender rigging in block.' }
    });
    expect(drop.statusCode).toBe(201);
    const dropId = drop.json().id as string;
    const dropSecret = drop.json().receiptSecret as string;
    expect((await call(whistle, 'PATCH', `/api/v1/dropbox/cell/reports/${dropId}`, { state: 'CLOSED' })).statusCode).toBe(200);
    expect((await call(whistle, 'PATCH', `/api/v1/dropbox/cell/reports/${dropId}`, { state: 'NEW' })).json().error.code).toBe('NP-DROP-0001');
    expect((await app.inject({ method: 'POST', url: '/api/v1/dropbox/messages', payload: { receiptSecret: dropSecret, body: 'Follow up' } })).json().error.code).toBe('NP-DROP-0001');

    // 3. Vault canonical hash-chain verification across multi-key JSONB round-trip & cross-OID reply IDOR blocked
    const natReg = await call(nat, 'POST', '/api/v1/vault/officials', { userId: ids.get('clerk2')!, cadre: 'IAS', custodian: 'DoPT' });
    expect(natReg.statusCode).toBe(201);
    const oid2 = natReg.json().oid as string;
    const multiKey = await call(nat, 'POST', `/api/v1/vault/officials/${oid2}/items`, {
      kind: 'POSTING',
      evidenceRef: { zLongestKeyName: 42, a: 1, nested: { zebra: true, alpha: 'ok' } },
      summary: 'Posted to District Office with canonical hash verification.',
      status: 'FINAL'
    });
    expect(multiKey.statusCode).toBe(201);
    const readRec = await call(nat, 'GET', `/api/v1/vault/officials/${oid2}/record?purpose=chain_check`);
    expect(readRec.statusCode, readRec.body).toBe(200);
    expect(readRec.json().chainValid).toBe(true);
    // clerk1 cannot attach reply referencing oid2's item on clerk1's own oid
    const c1Reg = await call(nat, 'POST', '/api/v1/vault/officials', { userId: ids.get('clerk1')!, cadre: 'PCS', custodian: 'UP' });
    expect((await call(clerk, 'POST', `/api/v1/vault/officials/${c1Reg.json().oid}/replies`, { recordItemId: multiKey.json().id, replyText: 'Cross-OID hijack attempt' })).json().error.code).toBe('NP-VAULT-0001');

    // 4. Works self-reporting barred in ground audit + unpublished score hidden + anonymized audit + quarantine recompute
    const ctr = await call(dm, 'POST', '/api/v1/works/contractors', { nodeId: 'SUB_A', legalName: 'Sec Test Builders' });
    expect(ctr.statusCode, ctr.body).toBe(201);
    const wk = await call(dm, 'POST', '/api/v1/works/contracts', {
      nodeId: 'SUB_A', contractNumber: `SEC-WK-${Date.now()}`, titleEn: 'Sec Culvert', titleHi: 'सुरक्षा पुलिया',
      contractorId: ctr.json().id, valueInr: 250000, awardedOn: '2026-10-01', sourceRef: 'Order-9'
    });
    expect(wk.statusCode, wk.body).toBe(201);
    const wkId = wk.json().id as string;
    // clerk1 inspects the work
    expect((await call(clerk, 'POST', `/api/v1/works/contracts/${wkId}/inspections`, { progressPct: 100, grade: 'SATISFACTORY', notes: 'Self inspection' })).statusCode).toBe(201);
    const gTask = await call(dm, 'POST', '/api/v1/ground/tasks', { nodeId: 'SUB_A', subjectType: 'WORK', subjectId: wkId, paperClaim: '100% done' });
    const gTaskId = gTask.json().id as string;
    // clerk1 is barred from self-reporting ground audit on work they inspected -> NP-GROUND-0003
    expect((await call(clerk, 'POST', '/api/v1/ground/reports', { taskId: gTaskId, verdict: 'REAL', lat: 28.5355, lng: 77.3910 })).json().error.code).toBe('NP-GROUND-0003');
    // Independent staff report (<3 verdicts) hides realityScore & writes anonymous audit entry
    const indRep = await call(dm, 'POST', '/api/v1/ground/reports', { taskId: gTaskId, verdict: 'GHOST', lat: 28.5355, lng: 77.3910 });
    expect(indRep.statusCode).toBe(201);
    expect(indRep.json().score.published).toBe(false);
    expect(indRep.json().score.realityScore).toBeNull();
    await relayAudit(relayPool);
    const auditAnon = await rl.query<{ actor_id: string | null }>("SELECT actor_id FROM audit.ledger WHERE action = 'ground.report_filed' AND target_id = $1 ORDER BY seq DESC LIMIT 1", [gTaskId]);
    expect(auditAnon.rows[0]?.actor_id).toBeNull();
    // Quarantine recomputes ground score verdictCount down to 0
    const qCluster = await call(reviewer, 'POST', '/api/v1/integrity/clusters', {
      nodeId: 'SUB_A', subjectKind: 'WORK', subjectId: wkId, detector: 'BURST', direction: 'NEGATIVE', membersCount: 3, quarantineVerdictId: indRep.json().id
    });
    expect(qCluster.statusCode).toBe(201);
    expect((await app.inject(`/api/v1/public/works/${wkId}/ground`)).json().tasks[0].verdictCount).toBe(0);
    expect((await call(reviewer, 'POST', `/api/v1/integrity/clusters/${qCluster.json().id}/decide`, { decision: 'BENIGN' })).statusCode).toBe(200);
    expect((await app.inject(`/api/v1/public/works/${wkId}/ground`)).json().tasks[0].verdictCount).toBe(1);

    // 5. Cross-jurisdiction IDORs & sensitive_flags isolation
    const citSess = await (async (mobile: string) => {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_B' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_B', otp } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    })('9123469888');
    const subBGriev = (await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: citSess,
      payload: { nodeId: 'SUB_B', areaUnsure: true, complainant: { type: 'CITIZEN' }, subject: 'Confidential POSH harassment complaint', description: 'Private report in SUB_B.', locale: 'en' }
    })).json().id as string;
    // Flag SUB_B grievance as POSH routed only to DISTRICT_MAGISTRATE
    expect((await call(dm, 'POST', `/api/v1/case/grievances/${subBGriev}/sensitive-flags`, { kind: 'POSH', routedToRole: 'DISTRICT_MAGISTRATE', privacyLevel: 'SEALED' })).statusCode).toBe(200);
    // officer clerk1 at SUB_A cannot access or triage SUB_B, and pwork1 at SUB_A cannot cross-target SUB_B grievance
    expect((await call(pwork, 'POST', '/api/v1/party/verifications', { nodeId: 'SUB_A', grievanceId: subBGriev, consentRef: 'C1', outcome: 'CONFIRMED_GENUINE' })).json().error.code).toBe('NP-POL-0001');
    expect((await call(dm, 'POST', '/api/v1/intel/predict', { nodeId: 'SUB_A', grievanceId: subBGriev })).json().error.code).toBe('NP-POL-0001');
    expect((await call(dm, 'POST', '/api/v1/crisis/activations', { nodeId: 'SUB_A', kind: 'FLOOD', nodeIds: ['SUB_B'], titleEn: 'Cross', titleHi: 'क्रॉस' })).json().error.code).toBe('NP-POL-0001');

    // Flag a SUB_A grievance as SEALED POSH -> clerk1 (OFFICER) must NOT see it in list or detail, dm1 MUST still see it
    const citSubA = await (async (mobile: string) => {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    })('9123469889');
    const subASens = (await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances', headers: citSubA,
      payload: { nodeId: 'SUB_A', areaUnsure: true, complainant: { type: 'CITIZEN' }, subject: 'Sensitive witness safety matter', description: 'Needs sealed DM handling.', locale: 'en' }
    })).json().id as string;
    await call(dm, 'POST', `/api/v1/case/grievances/${subASens}/sensitive-flags`, { kind: 'WITNESS_SAFETY', routedToRole: 'DISTRICT_MAGISTRATE', privacyLevel: 'SEALED' });
    const clerkList = await call(clerk, 'GET', '/api/v1/intake/grievances?nodeId=SUB_A');
    expect(clerkList.json().grievances.some((g: { id: string }) => g.id === subASens)).toBe(false);
    expect((await call(clerk, 'GET', `/api/v1/intake/grievances/${subASens}`)).json().error.code).toBe('NP-POL-0001');
    expect((await call(dm, 'GET', `/api/v1/intake/grievances/${subASens}`)).statusCode).toBe(200);

    // 6. Webhook secret isolation: setting only global INTEG_WEBHOOK_SECRET must NOT validate arbitrary systems without per-system key
    process.env.INTEG_WEBHOOK_SECRET = 'global-must-not-work';
    delete process.env.INTEG_WEBHOOK_SECRET_EOFFICE;
    const whRes = await app.inject({ method: 'POST', url: '/api/v1/integrations/eoffice/webhook', payload: { externalId: 'EO-1', eventType: 'SYNC', payload: {} } });
    expect(whRes.json().error.code).toBe('NP-INTEG-0002');
    delete process.env.INTEG_WEBHOOK_SECRET;

    await rl.end();
  });

  it('runs Phase 6-10 lifecycle sweepers, debarment restoration, member term expiry, mover dead-lettering, and rate-limit cleanup', async () => {
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    const dmId = ids.get('dm1')!;
    const clerkId = ids.get('clerk1')!;

    // 1. Expired gov.members row is removed on term expiry
    const co = await owner.query<{ id: string }>(
      `INSERT INTO gov.councils (level, node_id, status) VALUES ('DISTRICT', 'D144', 'ACTIVE') RETURNING id`
    );
    const councilId = co.rows[0]!.id;
    const seat = await owner.query<{ id: string }>(
      `INSERT INTO gov.seats (council_id, seat_group, term_months) VALUES ($1, 'CITIZEN', 12) RETURNING id`,
      [councilId]
    );
    const mbr = await owner.query<{ id: string }>(
      `INSERT INTO gov.members (seat_id, council_id, person_kind, selected_by, term_start, term_end)
       VALUES ($1, $2, 'CITIZEN', 'LOT', '2020-01-01', '2021-01-01') RETURNING id`,
      [seat.rows[0]!.id, councilId]
    );
    const govSweep = await expireInterimCouncils(pools.gov);
    expect(govSweep.members).toBeGreaterThanOrEqual(1);
    const mbrAfter = await owner.query<{ removed_at: string | null }>('SELECT removed_at FROM gov.members WHERE id = $1', [mbr.rows[0]!.id]);
    expect(mbrAfter.rows[0]?.removed_at).not.toBeNull();

    // 2. Overdue forum promise flips OPEN -> OVERDUE
    const pr = await owner.query<{ id: string }>(
      `INSERT INTO forum.promises (node_id, made_by_kind, made_by_ref, made_at_kind, text, due_on, status)
       VALUES ('SUB_A', 'OFFICER', 'dm1', 'HEARING', 'Repair handpump within 7 days.', '2020-01-01', 'OPEN') RETURNING id`
    );
    expect(await sweepOverduePromises(pools.forum)).toBeGreaterThanOrEqual(1);
    expect((await owner.query<{ status: string }>('SELECT status FROM forum.promises WHERE id = $1', [pr.rows[0]!.id])).rows[0]?.status).toBe('OVERDUE');

    // 3. Expired works debarment expires & restores eligible DEBARRED contractor back to ACTIVE
    const ctr = await owner.query<{ id: string }>(
      `INSERT INTO works.contractors (legal_name, status, created_by) VALUES ('Expired Debarment Co', 'DEBARRED', $1) RETURNING id`,
      [dmId]
    );
    const ctrId = ctr.rows[0]!.id;
    const deb = await owner.query<{ id: string }>(
      `INSERT INTO works.debarments (contractor_id, order_ref, effective_from, effective_to, proposed_by, approved_by, status)
       VALUES ($1, 'DEB-EXP-2021', '2020-01-01', '2021-01-01', $2, $3, 'ACTIVE') RETURNING id`,
      [ctrId, dmId, clerkId]
    );
    const debSweep = await sweepExpiredDebarments(pools.works);
    expect(debSweep.expired).toBeGreaterThanOrEqual(1);
    expect(debSweep.restored).toBeGreaterThanOrEqual(1);
    expect((await owner.query<{ status: string }>('SELECT status FROM works.debarments WHERE id = $1', [deb.rows[0]!.id])).rows[0]?.status).toBe('EXPIRED');
    expect((await owner.query<{ status: string }>('SELECT status FROM works.contractors WHERE id = $1', [ctrId])).rows[0]?.status).toBe('ACTIVE');

    // 4. Expired OPEN poll closes automatically
    const pl = await owner.query<{ id: string }>(
      `INSERT INTO poll.polls (node_id, publisher_class, title_en, title_hi, questions, closes_at, neutrality_ok, status, created_by)
       VALUES ('SUB_A', 'GOVT', 'Expired Poll', 'समाप्त सर्वेक्षण', '[{"id":"q1","qEn":"Q?","qHi":"प्र?","optionsEn":["A","B"],"optionsHi":["क","ख"]}]'::jsonb, now() - interval '1 hour', true, 'OPEN', $1) RETURNING id`,
      [dmId]
    );
    expect(await sweepExpiredPolls(pools.poll)).toBeGreaterThanOrEqual(1);
    expect((await owner.query<{ status: string }>('SELECT status FROM poll.polls WHERE id = $1', [pl.rows[0]!.id])).rows[0]?.status).toBe('CLOSED');

    // 5. Expired ACTIVE crisis activation ends automatically
    const cr = await owner.query<{ id: string }>(
      `INSERT INTO crisis.activations (kind, node_ids, title_en, title_hi, active_until, activated_by, status)
       VALUES ('FLOOD', ARRAY['SUB_A'], 'Past Flood Alert', 'पूर्व बाढ़ चेतावनी', now() - interval '1 hour', $1, 'ACTIVE') RETURNING id`,
      [dmId]
    );
    expect(await sweepExpiredCrises(pools.crisis)).toBeGreaterThanOrEqual(1);
    expect((await owner.query<{ status: string }>('SELECT status FROM crisis.activations WHERE id = $1', [cr.rows[0]!.id])).rows[0]?.status).toBe('ENDED');

    // 6. Expired mover outbound envelope dead-letters cleanly via lock-free delivery pass
    const outId = (await owner.query<{ id: string }>(
      `INSERT INTO mover.outbound (contract_id, purpose, sender_pod, receiver_pod, idempotency_key, payload_enc, payload_hash, expires_at, state)
       VALUES ('M2', 'expired_test', 'local-pod', 'peer-pod', $1, 'v1:test', '\\x00'::bytea, now() - interval '1 minute', 'PENDING') RETURNING id`,
      [`exp-worker-${Date.now()}`]
    )).rows[0]!.id;
    const mv = await deliverOutboundMovements(pools.mover, undefined, { allowedHosts: [], log: createLogger('t', 'fatal') });
    expect(mv.deadLettered).toBeGreaterThanOrEqual(1);
    expect((await owner.query<{ state: string }>('SELECT state FROM mover.outbound WHERE id = $1', [outId])).rows[0]?.state).toBe('DEAD_LETTER');

    // 7. Old Phase 6-10 module rate-limit windows are cleaned up cleanly across schemas
    for (const tbl of ['works.rate_limits', 'poll.rate_limits', 'crisis.rate_limits', 'forum.rate_limits']) {
      await owner.query(`INSERT INTO ${tbl} (bucket, window_start, hits) VALUES ($1, now() - interval '2 days', 5) ON CONFLICT (bucket) DO NOTHING`, [`stale-${Date.now()}`]);
    }
    expect(await cleanupModuleRateLimits(pools)).toBeGreaterThanOrEqual(4);

    await owner.end();
  });

  it('Layer 5: handles high-concurrency grievance bursts, chaos AI failover + A/B canary metrics, tenant isolation, and audit verification', async () => {
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query('DELETE FROM citizen.rate_limits; DELETE FROM intake.rate_limits; DELETE FROM intake.volume_counters');

    const g1 = await signIn('gov1');
    const g2 = await signIn('gov2');
    const dm = await signIn('dm1');
    const clerk = await signIn('clerk1');

    // 1. Concurrency / load burst: 15 parallel grievance submissions + 15 parallel public list reads
    const citAuth = async (mobile: string, node = 'SUB_A') => {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: node } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: node, otp } });
      return { cookie: citizenCookieOf(v), 'x-csrf-token': v.json().csrfToken as string };
    };
    const citA = await citAuth('9123499001', 'SUB_A');
    const citB = await citAuth('9123499002', 'SUB_B');

    const t0 = performance.now();
    const writes = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/intake/grievances',
          headers: citA,
          payload: {
            nodeId: 'SUB_A',
            areaUnsure: true,
            complainant: { type: 'CITIZEN' },
            subject: `Concurrent drainage burst #${i}`,
            description: `Drainage overflow reported in load burst batch item ${i}.`,
            locale: 'en'
          }
        })
      )
    );
    const writeMs = performance.now() - t0;
    expect(writes.every((r) => r.statusCode === 201)).toBe(true);
    const refCodes = new Set(writes.map((r) => r.json().referenceCode as string));
    expect(refCodes.size).toBe(15);
    expect(writeMs).toBeLessThan(15_000);

    const reads = await Promise.all(Array.from({ length: 15 }, () => app.inject('/api/v1/public/grievances?nodeId=SUB_A')));
    expect(reads.every((r) => r.statusCode === 200)).toBe(true);

    // 2. Chaos failover + Canary A/B AI binding: SUB_A uses ext_llm (unallowed/unavailable -> FALLBACK local_rules), SUB_B uses local_rules directly
    const proposeApprove = async (nodeId: string, providerCode: string, fallbackCode?: string) => {
      const cr = await call(g1, 'POST', '/api/v1/change-requests', {
        nodeId,
        kind: 'AI_BINDING_SET',
        payload: { feature: 'intake.classify', providerCode, ...(fallbackCode ? { fallbackCode } : {}) },
        reason: `Canary A/B split on ${nodeId}`
      });
      expect(cr.statusCode, cr.body).toBe(201);
      await call(g2, 'POST', `/api/v1/change-requests/${cr.json().id}/votes`, { verdict: 'APPROVE' });
    };
    await proposeApprove('SUB_A', 'ext_llm', 'local_rules');
    await proposeApprove('SUB_B', 'local_rules');

    const subARes = await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'intake.classify', nodeId: 'SUB_A', text: 'Drain blocked on main road' });
    expect(subARes.statusCode).toBe(200);
    expect(subARes.json()).toMatchObject({ outcome: 'FALLBACK', answer: 'SEWERAGE', provider: { code: 'local_rules' } });

    const subBRes = await call(dm, 'POST', '/api/v1/ai/invoke', { feature: 'intake.classify', nodeId: 'SUB_B', text: 'No drinking water in tap' });
    expect(subBRes.statusCode).toBe(200);
    expect(subBRes.json()).toMatchObject({ outcome: 'OK', answer: 'WATER', provider: { code: 'local_rules' } });

    const usage = (await call(dm, 'GET', '/api/v1/ai/usage?nodeId=D144')).json().usage as { feature: string; outcome: string; calls: number }[];
    expect(usage.some((u) => u.feature === 'intake.classify' && u.outcome === 'FALLBACK' && u.calls >= 1)).toBe(true);
    expect(usage.some((u) => u.feature === 'intake.classify' && u.outcome === 'OK' && u.calls >= 1)).toBe(true);

    // 3. Cross-tenant citizen & officer isolation
    const subBGriev = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/intake/grievances',
        headers: citB,
        payload: { nodeId: 'SUB_B', areaUnsure: true, complainant: { type: 'CITIZEN' }, subject: 'Private B complaint', description: 'Private details for citizen B only.', locale: 'en' }
      })
    ).json().id as string;
    const crossCit = await app.inject({ method: 'GET', url: `/api/v1/citizen/grievances/${subBGriev}`, headers: citA });
    expect([403, 404]).toContain(crossCit.statusCode);
    const crossOfficer = await call(clerk, 'GET', `/api/v1/intake/grievances/${subBGriev}`);
    expect(crossOfficer.statusCode).toBe(403);

    // 4. End-to-end cryptographic audit ledger integrity verification after all load/chaos operations
    await relayAudit(relayPool);
    const verify = await owner.query<{ ok: boolean; checked: string }>('SELECT * FROM audit.verify_chain()');
    expect(verify.rows[0]?.ok).toBe(true);
    expect(Number(verify.rows[0]?.checked ?? 0)).toBeGreaterThan(20);

    await owner.end();
  });

  it('runs isolated Business/MSME, BNS Crime (3 privacy tiers), Judiciary Dashboard & India Post PIN lookup cleanly', async () => {
    const dm = await signIn('dm1');
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify([
          {
            Status: 'Success',
            Message: 'Number of Post office(s) found:1',
            PostOffice: [
              {
                Name: 'Surajpur SO',
                Description: null,
                BranchType: 'Sub Post Office',
                DeliveryStatus: 'Delivery',
                Circle: 'Uttar Pradesh',
                District: 'Gautam Buddha Nagar',
                Division: 'Ghaziabad',
                Region: 'Lucknow HQ',
                Block: 'Dadri',
                State: 'Uttar Pradesh',
                Country: 'India',
                Pincode: '201306'
              }
            ]
          }
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    try {
      const badPin = await app.inject({ method: 'GET', url: '/api/v1/public/pincode/12345' });
      expect(badPin.statusCode).toBe(400);

      const pinRes = await app.inject({ method: 'GET', url: '/api/v1/public/pincode/201306' });
      expect(pinRes.statusCode, pinRes.body).toBe(200);
      expect(pinRes.json()).toMatchObject({
        pin: '201306',
        found: true,
        matchedState: { id: 'UP' },
        matchedDistrict: { id: 'D144' }
      });
    } finally {
      globalThis.fetch = origFetch;
    }

    // 1. Business & MSME isolated schema + full workflow
    const bizRes = await app.inject({
      method: 'POST',
      url: '/api/v1/business/cases',
      payload: {
        nodeId: 'SUB_A',
        anonymous: true,
        enterpriseName: 'Apex Auto Components MSME',
        enterpriseType: 'SMALL',
        category: 'TAX_GST',
        priority: 'HIGH',
        subject: 'GST ITC refund delayed beyond 60 days',
        description: 'ARN submitted with CA certificate; export refund pending.',
        financialImpactInr: 450000,
        pinCode: '201306',
        postOffice: 'Surajpur SO (Sub Post Office)',
        businessProfile: { sectorFormality: 'MSME', operatingContext: 'AUTHORITY_UNIT', udyamNumber: 'UDYAM-UP-29-0011223' }
      }
    });
    expect(bizRes.statusCode, bizRes.body).toBe(201);
    const bizBody = bizRes.json() as { id: string; referenceCode: string; receiptSecret: string };
    expect(bizBody.referenceCode.startsWith('BIZ-SUB_A-')).toBe(true);

    // Must not leak into citizen intake table
    const intakeTrack = await app.inject({ method: 'GET', url: `/api/v1/intake/grievances/lookup?referenceCode=${encodeURIComponent(bizBody.referenceCode)}` });
    expect(intakeTrack.statusCode).toBe(400);

    // Console transitions business case: SUBMITTED -> SCRUTINY -> CLARIFICATION_REQUESTED -> RESOLVED -> CLOSED
    const t1 = await call(dm, 'PATCH', `/api/v1/business/console/cases/${bizBody.id}/transition`, { toStatus: 'SCRUTINY', note: 'Assigned to GST cell' });
    expect(t1.statusCode).toBe(200);
    const t2 = await call(dm, 'PATCH', `/api/v1/business/console/cases/${bizBody.id}/transition`, {
      toStatus: 'CLARIFICATION_REQUESTED',
      clarificationPrompt: 'Upload Bank Realisation Certificate (BRC)'
    });
    expect(t2.statusCode).toBe(200);
    const replyClar = await app.inject({
      method: 'POST',
      url: `/api/v1/business/cases/${bizBody.id}/clarification`,
      payload: { receiptSecret: bizBody.receiptSecret, replyText: 'BRC #2026-99 uploaded to ICEGATE portal.' }
    });
    expect(replyClar.statusCode, replyClar.body).toBe(200);
    const t3 = await call(dm, 'PATCH', `/api/v1/business/console/cases/${bizBody.id}/transition`, {
      toStatus: 'RESOLVED',
      resolutionNote: 'Refund order RFD-06 sanctioned'
    });
    expect(t3.statusCode).toBe(200);
    const closeBiz = await app.inject({
      method: 'POST',
      url: `/api/v1/business/cases/${bizBody.id}/confirm-closure`,
      payload: { confirmed: true, receiptSecret: bizBody.receiptSecret }
    });
    expect(closeBiz.statusCode, closeBiz.body).toBe(200);
    expect(closeBiz.json().status).toBe('CLOSED');

    // 2. BNS 2023 Crime & Suspicious Activity (SEMI_ANONYMOUS sealed contact + tracking + follow-up)
    const crimeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/crime/reports',
      payload: {
        nodeId: 'SUB_A',
        targetDepartment: 'CYBER_CELL_1930',
        disclosureMode: 'SEMI_ANONYMOUS',
        bnsChapter: 'CH_VI_ORGANISED_TERROR',
        bnsSection: 'BNS 111',
        urgency: 'HIGH',
        subject: 'Organised fake OTP & mule SIM syndicate operating near Industrial Sector',
        description: 'Suspected group operating multiple SIM boxes from warehouse unit 4B at night.',
        reporterAlias: 'SectorWatch',
        reporterContact: 'sealed-signal-contact@example.test'
      }
    });
    expect(crimeRes.statusCode, crimeRes.body).toBe(201);
    const crimeBody = crimeRes.json() as { id: string; referenceCode: string; receiptSecret: string };
    expect(crimeBody.referenceCode.startsWith('BNS-SUB_A-')).toBe(true);

    // Verify SEMI_ANONYMOUS stored NULL created_by_ip and NULL reporter_name
    const oCheck = new pg.Client({ connectionString: ownerUrl });
    await oCheck.connect();
    const dbCrime = await oCheck.query('SELECT created_by_ip, reporter_name, reporter_contact_enc FROM crime.reports WHERE id = $1', [crimeBody.id]);
    expect(dbCrime.rows[0].created_by_ip).toBeNull();
    expect(dbCrime.rows[0].reporter_name).toBeNull();
    expect(typeof dbCrime.rows[0].reporter_contact_enc).toBe('string');
    await oCheck.end();

    const followRes = await app.inject({
      method: 'POST',
      url: `/api/v1/crime/reports/${crimeBody.id}/follow-up`,
      payload: { secret: crimeBody.receiptSecret, tip: 'White van UP-16-XX-0001 spotted loading cartons.' }
    });
    expect(followRes.statusCode).toBe(200);
    const dispatchRes = await call(dm, 'PATCH', `/api/v1/crime/console/reports/${crimeBody.id}/status`, {
      toStatus: 'DISPATCHED_TO_DEPARTMENT',
      assignedDepartmentRef: 'I4C-CYBER-1930-GBN-08'
    });
    expect(dispatchRes.statusCode).toBe(200);

    // 3. Citizen Judiciary Dashboard & DLSA request workflow
    const judReq = await app.inject({
      method: 'POST',
      url: '/api/v1/judiciary/requests',
      payload: {
        nodeId: 'D144',
        requestType: 'FREE_LEGAL_AID_DLSA',
        subject: 'Request panel advocate for senior citizen maintenance matter',
        description: 'Applicant qualifies under Legal Services Authorities Act Sec 12.'
      }
    });
    expect(judReq.statusCode, judReq.body).toBe(201);
    const judDash = await app.inject({ method: 'GET', url: '/api/v1/judiciary/dashboard?nodeId=D144' });
    expect(judDash.statusCode).toBe(200);
    expect(judDash.json().kpis.legalAidRequestsTotal).toBeGreaterThanOrEqual(1);
  });

  it('0041: supports Super Admin no-2FA login, Lego switchboard, City/State/National pod collection, BYO local SLM & conversational speech intake', async () => {
    // 1. Seed a password-only mfa_exempt Super Admin at IN
    const ow = new pg.Client({ connectionString: ownerUrl });
    await ow.connect();
    try {
      const r = await ow.query<{ id: string }>(
        `INSERT INTO iam.users (username, display_name, password_hash, must_change_password, mfa_exempt, status)
         VALUES ('super_no2fa', 'Super Admin Demo', $1, false, true, 'ACTIVE') RETURNING id`,
        [await hashPassword(PW)]
      );
      await ow.query(`INSERT INTO iam.role_assignments (user_id, role, node_id) VALUES ($1, 'SUPER_ADMIN', 'IN')`, [r.rows[0]!.id]);
    } finally {
      await ow.end();
    }

    const saLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'super_no2fa', password: PW } });
    expect(saLogin.statusCode, saLogin.body).toBe(200);
    expect(saLogin.json().next).toBe('READY');
    const sa = { cookie: cookieOf(saLogin), csrf: saLogin.json().csrfToken as string };

    // 2. Lego Switchboard instant toggle disables business module publicly & re-enables cleanly
    const offRes = await call(sa, 'POST', '/api/v1/platform/lego/toggle', { nodeId: 'D144', kind: 'MODULE_SETTING', key: 'business', state: 'DISABLED' });
    expect(offRes.statusCode, offRes.body).toBe(200);
    const blocked = await app.inject({ method: 'GET', url: '/api/v1/business/dashboard/public?nodeId=D144' });
    expect(blocked.statusCode).toBe(403);
    const onRes = await call(sa, 'POST', '/api/v1/platform/lego/toggle', { nodeId: 'D144', kind: 'MODULE_SETTING', key: 'business', state: 'INHERIT' });
    expect(onRes.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/business/dashboard/public?nodeId=D144' })).statusCode).toBe(200);

    // 3. Register National -> State -> District pods and collect hierarchically
    expect((await call(sa, 'POST', '/api/v1/hub/pods', { podId: 'TEST-NAT', rootNodeId: 'IN', podTier: 'NATIONAL', displayNameEn: 'India Pod', displayNameHi: 'भारत पॉड' })).statusCode).toBe(201);
    expect((await call(sa, 'POST', '/api/v1/hub/pods', { podId: 'TEST-STATE', rootNodeId: 'UP', podTier: 'STATE', parentPodId: 'TEST-NAT', displayNameEn: 'UP Pod', displayNameHi: 'यूपी पॉड' })).statusCode).toBe(201);
    expect((await call(sa, 'POST', '/api/v1/hub/pods', { podId: 'TEST-CITY', rootNodeId: 'SUB_A', podTier: 'CITY', parentPodId: 'TEST-STATE', displayNameEn: 'Sub-District City Pod', displayNameHi: 'सिटी पॉड' })).statusCode).toBe(201);
    const colNat = await call(sa, 'POST', '/api/v1/hub/collect', { nodeId: 'IN' });
    expect(colNat.statusCode, colNat.body).toBe(201);
    expect(colNat.json().governanceLevel).toBe('NATIONAL');
    expect(colNat.json().podsPolled).toBeGreaterThanOrEqual(3);

    // 4. BYO local Ollama SLM registration & direct workload assignment
    const regLocal = await call(sa, 'POST', '/api/v1/ai/providers/local', {
      nodeId: 'IN',
      code: 'it_local_ollama',
      name: 'Local Test Ollama',
      modelClass: 'SLM',
      runtimeKind: 'OLLAMA',
      endpoint: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:3b',
      isLocal: true,
      hostedInIndia: true,
      workloadTags: ['triage.route']
    });
    expect(regLocal.statusCode, regLocal.body).toBe(201);
    expect((await call(sa, 'POST', '/api/v1/ai/workloads/assign', { nodeId: 'D144', feature: 'triage.route', providerCode: 'it_local_ollama', fallbackCode: 'local_rules', maxOutputTokens: 200 })).statusCode).toBe(200);
    const aiOut = await call(sa, 'POST', '/api/v1/ai/invoke', { feature: 'triage.route', nodeId: 'D144', text: 'Streetlights dark near school road.' });
    expect(aiOut.statusCode, aiOut.body).toBe(200);
    expect(aiOut.json().outcome).toBe('FALLBACK');

    // 5. Conversational Speech Workflow Assistant multi-turn slot fill
    const t1 = await app.inject({ method: 'POST', url: '/api/v1/public/voice/converse', payload: { nodeId: 'D144', locale: 'en', workflow: 'GRIEVANCE', utterance: 'Broken water pipe in street' } });
    expect(t1.statusCode, t1.body).toBe(201);
    expect(t1.json().readyToSubmit).toBe(false);
    // NP-SEC: the session secret is handed over exactly once, at creation.
    const voiceSecret = t1.json().sessionSecret as string;
    expect(voiceSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const t2 = await app.inject({
      method: 'POST', url: '/api/v1/public/voice/converse',
      payload: { sessionId: t1.json().sessionId, sessionSecret: voiceSecret, nodeId: 'D144', locale: 'en', workflow: 'GRIEVANCE', utterance: 'PIN 201306 Dadri' }
    });
    expect(t2.statusCode, t2.body).toBe(200);
    expect(t2.json().readyToSubmit).toBe(true);
    expect(t2.json().captured.pinCode).toBe('201306');
    // A continuation returns the captured draft and the prior turns, so the id
    // alone must not be enough.
    expect((await app.inject({
      method: 'POST', url: '/api/v1/public/voice/converse',
      payload: { sessionId: t1.json().sessionId, nodeId: 'D144', locale: 'en', workflow: 'GRIEVANCE', utterance: 'who is this' }
    })).json().error.code).toBe('NP-SEC-0002');
  });

  it('0042-0043 enterprise: Hierarchy CRUD, Officers & Vacancies, Policy Simulator Compare, Council Quorum, JIT SoD, Jansunwai Slots, 5 Engines & BI Exports', async () => {
    const ow = new pg.Client({ connectionString: ownerUrl });
    await ow.connect();
    try {
      const existing = await ow.query<{ id: string }>(`SELECT id FROM iam.users WHERE username = 'super_no2fa'`);
      if (!existing.rows[0]) {
        const r = await ow.query<{ id: string }>(
          `INSERT INTO iam.users (username, display_name, password_hash, must_change_password, mfa_exempt, status)
           VALUES ('super_no2fa', 'Super Admin Demo', $1, false, true, 'ACTIVE') RETURNING id`,
          [await hashPassword(PW)]
        );
        await ow.query(`INSERT INTO iam.role_assignments (user_id, role, node_id) VALUES ($1, 'SUPER_ADMIN', 'IN')`, [r.rows[0]!.id]);
      }
    } finally {
      await ow.end();
    }
    const saLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'super_no2fa', password: PW } });
    expect(saLogin.statusCode, saLogin.body).toBe(200);
    const sa = { cookie: cookieOf(saLogin), csrf: saLogin.json().csrfToken as string };

    // 1. Expandable Administrative Hierarchy + Historical Lineage + Status Lifecycle
    const newCity = await call(sa, 'POST', '/api/v1/platform/hierarchy/nodes', {
      id: 'C_NOIDA_EXT',
      parentId: 'D144',
      level: 'CITY',
      lgdCode: '800123',
      nameEn: 'Noida Extension City',
      nameHi: 'नोएडा एक्सटेंशन नगर',
      reason: 'Urban expansion tier'
    });
    expect(newCity.statusCode, newCity.body).toBe(201);
    const hist = await call(sa, 'GET', '/api/v1/platform/hierarchy/history?nodeId=D144');
    expect(hist.statusCode).toBe(200);
    expect(hist.json().history.some((h: { entityId: string }) => h.entityId === 'C_NOIDA_EXT')).toBe(true);
    const deact = await call(sa, 'POST', '/api/v1/platform/hierarchy/nodes/C_NOIDA_EXT/status', { status: 'DEACTIVATE', reason: 'Boundary review' });
    expect(deact.statusCode).toBe(200);

    // 2. Officer Management, Multi-Queue Workload & Recruitment Vacancy Pipeline
    const offRes = await call(sa, 'POST', '/api/v1/officers', {
      employeeCode: 'PCS-UP-2026-09',
      cadre: 'STATE_CIVIL_SERVICE',
      designationEn: 'Sub-Divisional Magistrate',
      designationHi: 'उपजिलाधिकारी',
      departmentEn: 'Revenue Department',
      departmentHi: 'राजस्व विभाग',
      nodeId: 'D144',
      employmentStatus: 'ACTIVE'
    });
    expect(offRes.statusCode, offRes.body).toBe(201);
    const wDash = await call(sa, 'GET', '/api/v1/officers/workload-dashboard?nodeId=D144');
    expect(wDash.statusCode).toBe(200);
    expect(wDash.json().kpis.totalOfficers).toBeGreaterThanOrEqual(1);

    const vac = await call(sa, 'POST', '/api/v1/registry/vacancies', {
      nodeId: 'D144',
      titleEn: 'Junior Engineer Civil Recruitment',
      titleHi: 'कनिष्ठ अभियंता सिविल भर्ती',
      designation: 'Junior Engineer (Civil)',
      departmentName: 'Public Works',
      category: 'DIRECT',
      sanctionedPosts: 4,
      actualVacancies: 2,
      advertisedPosts: 2
    });
    expect(vac.statusCode, vac.body).toBe(201);
    const vacAdv = await call(sa, 'PATCH', `/api/v1/registry/vacancies/${vac.json().id}/stage`, { stage: 'EXAMINATION', note: 'Written exam notified' });
    expect(vacAdv.statusCode).toBe(200);

    // 3. Policy Simulator Persistence & Side-by-Side Comparison + Hierarchy Conflict Detector
    const simA = await call(sa, 'POST', '/api/v1/platform/simulate', {
      nodeId: 'D144', kind: 'MODULE_SETTING', title: 'Enable Bridge Pack', save: true, payload: { moduleId: 'bridge', state: 'ENABLED' }
    });
    const simB = await call(sa, 'POST', '/api/v1/platform/simulate', {
      nodeId: 'D144', kind: 'FEATURE_SETTING', title: 'Toggle Citizen Identity', save: true, payload: { featureCode: 'citizen.identity', state: 'DISABLED' }
    });
    expect(simA.statusCode, simA.body).toBe(200);
    expect(simB.statusCode, simB.body).toBe(200);
    const cmp = await call(sa, 'POST', '/api/v1/platform/simulations/compare', { ids: [simA.json().simulationId, simB.json().simulationId] });
    expect(cmp.statusCode, cmp.body).toBe(200);
    expect(cmp.json().compared).toHaveLength(2);
    expect((await call(sa, 'GET', '/api/v1/platform/conflicts?nodeId=D144')).statusCode).toBe(200);

    // 4. Access Governance: ABAC, Break-Glass JIT & Separation of Duties (Blocks Self-Approval)
    const jit = await call(sa, 'POST', '/api/v1/iam/jit-requests', {
      requestedRole: 'CAG_AUDITOR',
      nodeId: 'D144',
      durationMinutes: 60,
      reason: 'Urgent CAG financial audit trace',
      justification: 'Time-bound read audit of municipal works vouchers.',
      isBreakGlass: true
    });
    expect(jit.statusCode, jit.body).toBe(201);
    // Requester cannot self-approve (NP-JIT-0002)
    const selfApp = await call(sa, 'POST', `/api/v1/iam/jit-requests/${jit.json().id}/decide`, { approve: true, approverDesignation: 'Self' });
    expect(selfApp.json().error.code).toBe('NP-JIT-0002');
    // Independent national governor approves, then SA revokes early
    const g1 = await signIn('natgov1');
    const appJit = await call(g1, 'POST', `/api/v1/iam/jit-requests/${jit.json().id}/decide`, { approve: true, approverDesignation: 'Governor Approver' });
    expect(appJit.statusCode, appJit.body).toBe(200);
    const revJit = await call(sa, 'POST', `/api/v1/iam/jit-requests/${jit.json().id}/revoke`, { reason: 'Audit finished' });
    expect(revJit.statusCode).toBe(200);

    // 5. Jansunwai Date & Time Slot Double-Booking Guard
    const hrPast = await app.inject({
      method: 'POST', url: '/api/v1/public/hearings/requests',
      payload: { nodeId: 'D144', departmentName: 'Revenue', titleEn: 'Past Slot Reject', topic: 'Past date must fail', requestedDate: '2020-01-01', requestedTimeSlot: '11:00' }
    });
    expect(hrPast.json().error.code).toBe('NP-JAN-0001');
    const hr1 = await app.inject({
      method: 'POST', url: '/api/v1/public/hearings/requests',
      payload: { nodeId: 'D144', departmentName: 'Revenue', titleEn: 'Land Mutation Slot', titleHi: 'नामांतरण सुनवाई', topic: 'Pending mutation clearance in village cluster', requestedDate: '2026-12-20', requestedTimeSlot: '11:00' }
    });
    expect(hr1.statusCode, hr1.body).toBe(201);
    const sch1 = await call(sa, 'POST', `/api/v1/forum/hearings/requests/${hr1.json().id}/approve`, {
      place: 'SDM Court Room 2', startsAt: '2026-12-20T05:30:00Z', hearingDate: '2026-12-20', startTime: '11:00', endTime: '12:00'
    });
    expect(sch1.statusCode, sch1.body).toBe(201);
    const slots = (await app.inject({ method: 'GET', url: '/api/v1/public/hearings/slots?nodeId=D144&date=2026-12-20' })).json();
    expect(slots.slots.find((s: { start: string; available: boolean }) => s.start === '11:00')?.available).toBe(false);
    const hr2 = await app.inject({
      method: 'POST', url: '/api/v1/public/hearings/requests',
      payload: { nodeId: 'D144', departmentName: 'Revenue', titleEn: 'Duplicate Slot Test', titleHi: 'डुप्लिकेट टेस्ट', topic: 'Trying to double book 11:00', requestedDate: '2026-12-20', requestedTimeSlot: '11:00' }
    });
    expect(hr2.statusCode, hr2.body).toBe(201);
    const sch2 = await call(sa, 'POST', `/api/v1/forum/hearings/requests/${hr2.json().id}/approve`, {
      place: 'SDM Court Room 2', startsAt: '2026-12-20T05:30:00Z', hearingDate: '2026-12-20', startTime: '11:00', endTime: '12:00'
    });
    expect(sch2.json().error.code).toBe('NP-JAN-0002');

    // 6. Five Engines (MDM, DAG Workflow Cycle Reject + Valid Activate, Multi-Channel Notify, Forms) & AI Architecture Discovery
    expect((await call(sa, 'POST', '/api/v1/platform/mdm', { domain: 'DEPARTMENT', canonicalKey: 'DEPT_TEST_TAX', nameEn: 'Taxation Dept', nameHi: 'कर विभाग', ownerNodeId: 'D144' })).statusCode).toBe(201);
    const badWf = await call(sa, 'POST', '/api/v1/platform/workflows', {
      code: 'WF_BAD_CYCLE', nameEn: 'Cyclic Invalid', nameHi: 'चक्र', moduleId: 'case', nodeId: 'D144',
      nodes: [{ id: 's', label: 'Start', kind: 'START' }, { id: 'a', label: 'Loop', kind: 'APPROVAL' }],
      edges: [{ from: 's', to: 'a' }, { from: 'a', to: 's' }]
    });
    expect(badWf.statusCode).toBe(201);
    expect(badWf.json().validationOk).toBe(false);
    expect((await call(sa, 'POST', `/api/v1/platform/workflows/${badWf.json().id}/activate`, {})).json().error.code).toBe('NP-WFE-0001');

    const okWf = await call(sa, 'POST', '/api/v1/platform/workflows', {
      code: 'WF_VALID_CASE', nameEn: 'Valid Approval DAG', nameHi: 'मान्य वर्कफ़्लो', moduleId: 'case', nodeId: 'D144',
      nodes: [{ id: 's', label: 'Start', kind: 'START' }, { id: 'e', label: 'Done', kind: 'END' }],
      edges: [{ from: 's', to: 'e' }]
    });
    expect(okWf.json().validationOk).toBe(true);
    expect((await call(sa, 'POST', `/api/v1/platform/workflows/${okWf.json().id}/activate`, {})).statusCode).toBe(200);

    expect((await call(sa, 'POST', '/api/v1/platform/forms', {
      code: 'FRM_TEST_AUDIT', nameEn: 'Works Audit Sheet', nameHi: 'कार्य ऑडिट प्रपत्र', moduleId: 'works', nodeId: 'D144', podTier: 'DISTRICT',
      fields: [{ key: 'gpsLat', labelEn: 'Latitude', labelHi: 'अक्षांश', type: 'NUMBER', required: true }]
    })).statusCode).toBe(201);

    const scan = await call(sa, 'POST', '/api/v1/ai/architecture/scan', {});
    expect(scan.statusCode, scan.body).toBe(201);
    expect(scan.json().modulesCount).toBeGreaterThanOrEqual(15);

    // 7. BI Analytics Overview, 12 Top-10s & Genuine Binary XLSX/PDF/CSV/JSON Exports
    const ov = await call(sa, 'GET', '/api/v1/analytics/overview?nodeId=D144&days=30');
    expect(ov.statusCode, ov.body).toBe(200);
    expect(ov.json().kpis.totalOfficers).toBeGreaterThanOrEqual(1);
    const t10 = await call(sa, 'GET', '/api/v1/analytics/top10?nodeId=D144&metric=TOP_PERFORMING_DEPARTMENTS&order=desc');
    expect(t10.statusCode, t10.body).toBe(200);
    const expXlsx = await call(sa, 'GET', '/api/v1/analytics/export?nodeId=D144&format=XLSX');
    expect(expXlsx.statusCode).toBe(200);
    expect(expXlsx.headers['content-type']).toContain('spreadsheetml');
    expect(expXlsx.rawPayload.slice(0, 2).toString()).toBe('PK'); // Authentic OOXML ZIP header
    const expPdf = await call(sa, 'GET', '/api/v1/analytics/export?nodeId=D144&format=PDF');
    expect(expPdf.statusCode).toBe(200);
    expect(expPdf.rawPayload.slice(0, 5).toString()).toBe('%PDF-'); // Authentic PDF binary header
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/error-codes' })).json().errors.length).toBeGreaterThanOrEqual(200);
  });

  it('0050 workflow end states: walks the responder machine to CLOSED, caps escalation and extensions, and sweeps abandoned runs, uploads and queued messages to a terminal state', async () => {
    const rl = new pg.Client({ connectionString: ownerUrl });
    await rl.connect();
    await rl.query(`DELETE FROM iam.rate_limits WHERE bucket LIKE 'login-ip:%'`);
    await rl.query(`UPDATE iam.users SET status = 'ACTIVE', failed_logins = 0, locked_until = NULL WHERE username IN ('dm1','clerk1','clerk2','depthead1','state1')`);

    const dm = await signIn('dm1');
    const clerk1 = await signIn('clerk1');
    const depthead = await signIn('depthead1');
    const clerk1Id = ids.get('clerk1')!;

    /** Files a citizen complaint at SUB_A and returns its id plus that citizen's session. */
    async function fileAs(mobile: string, type: 'CITIZEN' | 'ANONYMOUS'): Promise<{ id: string; cookie: string; csrf: string }> {
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'SUB_A' } });
      const otp = otpSender.sent.get(`+91${mobile}`)!;
      const v = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'SUB_A', otp } });
      const cookie = citizenCookieOf(v);
      const csrf = v.json().csrfToken as string;
      const filed = await app.inject({
        method: 'POST', url: '/api/v1/intake/grievances', headers: { cookie, 'x-csrf-token': csrf },
        payload: { nodeId: 'SUB_A', subject: 'Street light out', description: 'Dark lane for a week near the school.', complainant: { type } }
      });
      expect(filed.statusCode, filed.body).toBe(201);
      return { id: filed.json().id as string, cookie, csrf };
    }

    const main = await fileAs('9123459970', 'CITIZEN');
    expect((await call(dm, 'POST', '/api/v1/case/assignments', { grievanceId: main.id, assigneeUserId: clerk1Id })).statusCode).toBe(201);
    const act = (s: { cookie: string; csrf: string }, body: Record<string, unknown>) =>
      call(s, 'POST', `/api/v1/case/tasks/${main.id}/action`, body);

    // ---- The transition guard. Closing is only reachable after resolving. ----
    expect((await act(dm, { actionKind: 'CLOSE', comment: 'close it now please' })).json().error.code).toBe('NP-FLOW-0004');
    // An extension cannot be approved when none was asked for.
    expect((await act(depthead, { actionKind: 'APPROVE_EXTENSION' })).json().error.code).toBe('NP-CASE-0011');

    expect((await act(clerk1, { actionKind: 'ACCEPT' })).json().workflowState).toBe('ACCEPTED');
    expect((await act(clerk1, { actionKind: 'START_PROCESSING' })).json().workflowState).toBe('IN_PROGRESS');

    // ---- Deadline extensions: separation of duties, and a ceiling. ----
    expect((await act(dm, { actionKind: 'REQUEST_EXTENSION', extendHours: 24 })).json().workflowState).toBe('AWAITING_APPROVAL');
    // The officer who asked may not grant it to themselves...
    expect((await act(dm, { actionKind: 'APPROVE_EXTENSION' })).json().error.code).toBe('NP-FLOW-0003');
    // ...an ordinary officer may not grant it at all...
    expect((await act(clerk1, { actionKind: 'APPROVE_EXTENSION' })).json().error.code).toBe('NP-POL-0001');
    // ...an independent supervisor may.
    expect((await act(depthead, { actionKind: 'APPROVE_EXTENSION' })).json().workflowState).toBe('IN_PROGRESS');
    for (let i = 0; i < 2; i++) {
      expect((await act(dm, { actionKind: 'REQUEST_EXTENSION', extendHours: 24 })).statusCode).toBe(200);
      expect((await act(depthead, { actionKind: 'APPROVE_EXTENSION' })).statusCode).toBe(200);
    }
    // Three granted; the request/approve cycle can no longer push the deadline out.
    const extTask = await call(dm, 'GET', `/api/v1/case/tasks/${main.id}`);
    expect(extTask.json().workflow.slaExtensionCount).toBe(3);
    expect((await act(dm, { actionKind: 'REQUEST_EXTENSION', extendHours: 24 })).json().error.code).toBe('NP-FLOW-0002');

    // ---- Escalation stops at the ceiling and stays visible. ----
    await rl.query(`UPDATE intake.grievances SET escalation_level = 4 WHERE id = $1`, [main.id]);
    expect((await act(clerk1, { actionKind: 'ESCALATE', comment: 'still unresolved after three extensions' })).json().error.code).toBe('NP-FLOW-0001');
    // At the ceiling it is still routed to somebody (the top rung), rather than
    // matching no step and disappearing from everyone's list.
    const topOfLadder = await call(await signIn('state1'), 'GET', '/api/v1/case/escalations/mine');
    expect(topOfLadder.statusCode, topOfLadder.body).toBe(200);
    expect(topOfLadder.json().escalations.map((e: { id: string }) => e.id)).toContain(main.id);
    await rl.query(`UPDATE intake.grievances SET escalation_level = 1 WHERE id = $1`, [main.id]);

    // The console can see both the loaded rules and what routing actually uses.
    const ladder = await call(dm, 'GET', '/api/v1/case/escalation-ladder?nodeId=SUB_A');
    expect(ladder.json().effectiveSteps.map((s: { level: number }) => s.level)).toEqual([1, 2, 3, 4]);

    // ---- RESOLVE opens the citizen's window; a dispute reopens consistently. ----
    const resolved = await act(clerk1, { actionKind: 'RESOLVE', comment: 'Lamp replaced and tested at dusk.' });
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json()).toMatchObject({ workflowState: 'REVIEWED', intakeStatus: 'RESOLVED' });
    expect((await rl.query('SELECT confirmed FROM "case".closure_confirmations WHERE grievance_id = $1', [main.id])).rows[0].confirmed).toBeNull();

    const dispute = await app.inject({
      method: 'POST', url: `/api/v1/case/grievances/${main.id}/confirm-closure`,
      headers: { cookie: main.cookie, 'x-csrf-token': main.csrf }, payload: { confirmed: false, note: 'Still dark at night.' }
    });
    expect(dispute.statusCode, dispute.body).toBe(200);
    const afterDispute = await rl.query(
      `SELECT g.status, g.escalation_level, ts.workflow_state,
              (SELECT count(*)::int FROM "case".task_actions ta WHERE ta.grievance_id = g.id AND ta.actor_role = 'CITIZEN') AS citizen_actions
         FROM intake.grievances g JOIN "case".task_states ts ON ts.grievance_id = g.id WHERE g.id = $1`,
      [main.id]
    );
    // intake and the responder inbox now agree; before, intake said
    // IN_PROGRESS while the officer's inbox still showed REVIEWED.
    expect(afterDispute.rows[0].status).toBe('IN_PROGRESS');
    expect(afterDispute.rows[0].workflow_state).toBe('IN_PROGRESS');
    expect(afterDispute.rows[0].escalation_level).toBe(2);
    expect(afterDispute.rows[0].citizen_actions).toBe(1);

    // ---- Terminal state, reached through the machine. ----
    expect((await act(clerk1, { actionKind: 'RESOLVE', comment: 'Second lamp on the pole replaced too.' })).json().intakeStatus).toBe('RESOLVED');
    // Closing needs a remark and a supervisory officer.
    expect((await act(dm, { actionKind: 'CLOSE' })).json().error.code).toBe('NP-VAL-0001');
    expect((await act(clerk1, { actionKind: 'CLOSE', comment: 'Citizen satisfied on the phone.' })).json().error.code).toBe('NP-FLOW-0005');
    const closed = await act(dm, { actionKind: 'CLOSE', comment: 'Citizen satisfied; closing on the record.' });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json()).toMatchObject({ workflowState: 'CLOSED', intakeStatus: 'CLOSED' });
    const final = await rl.query(
      `SELECT g.status, ts.workflow_state, cc.confirmed
         FROM intake.grievances g
         JOIN "case".task_states ts ON ts.grievance_id = g.id
         LEFT JOIN "case".closure_confirmations cc ON cc.grievance_id = g.id WHERE g.id = $1`,
      [main.id]
    );
    expect(final.rows[0]).toMatchObject({ status: 'CLOSED', workflow_state: 'CLOSED', confirmed: true });
    // Nothing is legal from a terminal state.
    expect((await act(dm, { actionKind: 'START_PROCESSING' })).json().error.code).toBe('NP-CASE-0011');

    // ---- An anonymous filing is never auto-closed; staff close it instead. ----
    const anon = (await app.inject({
      method: 'POST', url: '/api/v1/intake/grievances',
      payload: { nodeId: 'SUB_A', subject: 'Open drain cover', description: 'Uncovered drain beside the bus stop.', complainant: { type: 'ANONYMOUS' } }
    })).json().id as string;
    expect((await call(dm, 'POST', '/api/v1/case/assignments', { grievanceId: anon, assigneeUserId: clerk1Id })).statusCode).toBe(201);
    expect((await call(clerk1, 'POST', `/api/v1/case/tasks/${anon}/action`, { actionKind: 'ACCEPT' })).statusCode).toBe(200);
    expect((await call(clerk1, 'POST', `/api/v1/case/tasks/${anon}/action`, { actionKind: 'RESOLVE', comment: 'Drain cover refitted.' })).json().intakeStatus).toBe('RESOLVED');
    // No window is opened: there is nobody to ask.
    expect((await rl.query('SELECT 1 FROM "case".closure_confirmations WHERE grievance_id = $1', [anon])).rowCount).toBe(0);
    await sweepClosureConfirmations(pools.case, 7);
    expect((await rl.query('SELECT 1 FROM "case".closure_confirmations WHERE grievance_id = $1', [anon])).rowCount).toBe(0);
    expect((await rl.query('SELECT status FROM intake.grievances WHERE id = $1', [anon])).rows[0].status).toBe('RESOLVED');
    expect((await call(dm, 'POST', `/api/v1/case/tasks/${anon}/action`, { actionKind: 'CLOSE', comment: 'Verified on site; closing.' })).json().intakeStatus).toBe('CLOSED');

    // ---- Connector runs: a run that never reported back becomes FAILED. ----
    const run = await rl.query<{ id: string }>(
      `INSERT INTO integ.runs (connector, trigger, started_at, status) VALUES ('demo-endstate','MANUAL', now() - interval '6 hours', 'RUNNING') RETURNING id`
    );
    expect(await sweepStaleConnectorRuns(pools.integ, 120)).toBeGreaterThanOrEqual(1);
    const runRow = await rl.query('SELECT status, error_code, finished_at FROM integ.runs WHERE id = $1', [run.rows[0]!.id]);
    expect(runRow.rows[0]).toMatchObject({ status: 'FAILED', error_code: 'NP-FLOW-0006' });
    expect(runRow.rows[0].finished_at).not.toBeNull();
    expect(await sweepStaleConnectorRuns(pools.integ, 120)).toBe(0);

    // ---- Evidence: an upload that never arrived becomes REJECTED. ----
    const obj = randomUUID();
    await rl.query(
      `INSERT INTO media.objects (id, owner_kind, owner_id, purpose, mime, declared_size, created_at, upload_deadline_at)
       VALUES ($1, 'STAFF', $2, 'EVIDENCE', 'image/png', 1024, now() - interval '3 days', now() - interval '2 days')`,
      [obj, clerk1Id]
    );
    expect(await sweepStaleMediaUploads(pools.media)).toBeGreaterThanOrEqual(1);
    expect((await rl.query('SELECT status, reject_reason FROM media.objects WHERE id = $1', [obj])).rows[0]).toMatchObject({
      status: 'REJECTED', reject_reason: 'Upload window lapsed before the file arrived'
    });
    expect(await sweepStaleMediaUploads(pools.media)).toBe(0);

    // ---- Notifications: a message that was never dispatched becomes FAILED. ----
    const recipient = (await rl.query<{ id: string }>('SELECT id FROM citizen.citizens LIMIT 1')).rows[0]!.id;
    await rl.query(
      `INSERT INTO notify.outbox (recipient_id, template_code, dedupe_key, created_at, not_before)
       VALUES ($1, 'STATUS_RESOLVED', $2, now() - interval '60 days', now() + interval '365 days')`,
      [recipient, `endstate:${randomUUID()}`]
    );
    expect(await sweepUndeliverableNotifications(pools.notify, 30)).toBeGreaterThanOrEqual(1);
    expect((await rl.query(`SELECT count(*)::int AS n FROM notify.outbox WHERE status = 'QUEUED' AND created_at < now() - interval '30 days'`)).rows[0].n).toBe(0);

    // ---- Case transfers: the tombstone follows its envelope to a terminal state. ----
    const xfer = await rl.query<{ id: string; envelope_id: string }>(
      `SELECT id, envelope_id FROM "case".transfers WHERE state = 'INITIATED' ORDER BY created_at LIMIT 1`
    );
    if (xfer.rows[0]) {
      await rl.query(`UPDATE mover.outbound SET state = 'ACKED' WHERE id = $1`, [xfer.rows[0].envelope_id]);
      expect((await sweepCaseTransfers(pools.case)).completed).toBeGreaterThanOrEqual(1);
      const t = await rl.query('SELECT state, completed_at FROM "case".transfers WHERE id = $1', [xfer.rows[0].id]);
      expect(t.rows[0].state).toBe('COMPLETED');
      expect(t.rows[0].completed_at).not.toBeNull();
      expect((await sweepCaseTransfers(pools.case)).completed).toBe(0);
    }

    await rl.end();
  });

  // ---- Development-only fixed-OTP demo identities -------------------------
  // Placed last: it creates extra citizens and citizen audit events, so running it
  // earlier would change the counts the citizen and audit tests above assert on.
  it('gives the demo numbers a fixed OTP in development, refuses the facility in production, and leaves real numbers untouched', async () => {
    // 1. Production refuses to boot with the facility on, naming DEMO_OTP as the
    //    problem — the same treatment core/config.ts gives the console SMS stub.
    const prodEnv = {
      NODE_ENV: 'production', COOKIE_SECURE: 'true', PUBLIC_ORIGIN: 'https://pod.example.gov.in',
      SMS_PROVIDER: 'webhook', SMS_WEBHOOK_URL: 'https://sms.example.gov.in/send', SMS_WEBHOOK_SECRET: 'at-least-sixteen-chars',
      MEDIA_SCANNER: 'clamd', CITIZEN_LOOKUP_KEY: randomBytes(32).toString('base64'),
      FIELD_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}`, FIELD_ENCRYPTION_ACTIVE_KEY: 'v1'
    };
    const problemsOf = (env: Record<string, string>): string[] => {
      try {
        loadConfig(env);
        return [];
      } catch (e) {
        return ((e as { detail?: { problems?: string[] } }).detail?.problems ?? []);
      }
    };
    expect(problemsOf({ ...prodEnv, DEMO_OTP: 'true' })).toEqual(expect.arrayContaining([expect.stringContaining('DEMO_OTP')]));
    // Without it, DEMO_OTP is never the complaint (the per-module URLs still are).
    expect(problemsOf(prodEnv).filter((x) => x.includes('DEMO_OTP'))).toEqual([]);
    // Development accepts it.
    expect(loadConfig({ NODE_ENV: 'development', DATABASE_URL: ownerUrl, PUBLIC_ORIGIN: 'http://localhost:5173', DEMO_OTP: 'true', FIELD_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}`, FIELD_ENCRYPTION_ACTIVE_KEY: 'v1' }).DEMO_OTP).toBe(true);

    // 2. With the facility off (the suite's own app), the demo numbers are not even
    //    valid mobile numbers and the listing route does not exist.
    expect((await app.inject('/api/v1/citizen/demo-identities')).json().error.code).toBe('NP-DEMO-0001');
    const whileOff = await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: DEMO_CITIZENS[1]!.mobile, nodeId: 'D144' } });
    expect(whileOff.json().error.code).toBe('NP-CIT-0002');

    // 3. A second app with the facility on, sharing the same database. Its citizen
    //    lookup key is explicit so the seeder below hashes the demo numbers the same way.
    const lookupKey = randomBytes(32).toString('base64');
    const demoCfg = loadConfig({
      NODE_ENV: 'test', LOG_LEVEL: 'fatal', PUBLIC_ORIGIN: 'http://localhost:5173', COOKIE_SECURE: 'false',
      DATABASE_URL: ownerUrl, DEMO_OTP: 'true', CITIZEN_LOOKUP_KEY: lookupKey,
      FIELD_ENCRYPTION_KEYS: `v1:${ring.keys.get('v1')!.toString('base64')}`, FIELD_ENCRYPTION_ACTIVE_KEY: 'v1',
      MEDIA_DIR: mkdtempSync(path.join(tmpdir(), 'np-demo-media-')), RATE_LIMIT_PER_IP_PER_MIN: '100000'
    });
    const demoApp = await buildApp(
      { cfg: demoCfg, log: createLogger('demo-test', 'fatal'), pools, policy, ring, otpSender },
      registerRoutes
    );
    try {
      // The listing carries every documented number and code.
      const listed = await demoApp.inject('/api/v1/citizen/demo-identities');
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.json().identities.map((i: { mobileNumber: string; otp: string }) => [i.mobileNumber, i.otp]))
        .toEqual(DEMO_CITIZENS.map((d) => [d.mobile, d.otp]));

      // Seed the demo citizens with the same keys this app uses, so signing in
      // adopts the seeded rows rather than registering fresh ones.
      const envBefore = { k: process.env.FIELD_ENCRYPTION_KEYS, a: process.env.FIELD_ENCRYPTION_ACTIVE_KEY, l: process.env.CITIZEN_LOOKUP_KEY };
      process.env.FIELD_ENCRYPTION_KEYS = `v1:${ring.keys.get('v1')!.toString('base64')}`;
      process.env.FIELD_ENCRYPTION_ACTIVE_KEY = 'v1';
      process.env.CITIZEN_LOOKUP_KEY = lookupKey;
      const seedClient = new pg.Client({ connectionString: ownerUrl });
      await seedClient.connect();
      try {
        // The seeder attaches the demo grievances to these service codes, and files
        // the statutory appeal only when the certificate service exists — on a
        // seeded pod they come from india-ministries-services.ts, which this suite
        // does not run. source_act_en/_hi are supplied because 0055 dropped the
        // column DEFAULT that used to name an Act nobody had verified.
        for (const [code, nameEn, nameHi, dept] of [
          ['water_supply_repair', 'Drinking water supply repair', 'पेयजल आपूर्ति मरम्मत', 'Jal Nigam'],
          ['road_pothole_repair', 'Road pothole repair', 'सड़क गड्ढा मरम्मत', 'Public Works'],
          ['income_caste_domicile', 'Income, caste and domicile certificate', 'आय, जाति एवं निवास प्रमाण पत्र', 'Revenue']
        ]) {
          await seedClient.query(
            `INSERT INTO registry.services (node_id, code, name_en, name_hi, department_en, department_hi, sla_days, created_by, source_act_en, source_act_hi, source_act_verified, is_demo)
             VALUES ('D144', $1, $2, $3, $4, $4, 7, $5, 'DEMO DATA — statutory source not verified', 'डेमो डेटा — वैधानिक स्रोत असत्यापित', false, true)
             ON CONFLICT (node_id, code) DO NOTHING`,
            [code, nameEn, nameHi, dept, ids.get('dm1')]
          );
        }
        await seedDemoCitizens(seedClient, new Set(['IN', 'UP', 'D144', 'SUB_A', 'SUB_B']));
      } finally {
        await seedClient.end();
        process.env.FIELD_ENCRYPTION_KEYS = envBefore.k;
        process.env.FIELD_ENCRYPTION_ACTIVE_KEY = envBefore.a;
        if (envBefore.l === undefined) delete process.env.CITIZEN_LOOKUP_KEY;
        else process.env.CITIZEN_LOOKUP_KEY = envBefore.l;
      }

      /** Signs a demo number in on the demo app using its documented code. */
      const demoSignIn = async (mobile: string, otp: string) => {
        const rq = await demoApp.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: mobile, nodeId: 'D144' } });
        expect(rq.statusCode, rq.body).toBe(200);
        // The sender is called exactly as for a real number; only the code is fixed.
        expect(otpSender.sent.get(mobile)).toBe(otp);
        const v = await demoApp.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: mobile, nodeId: 'D144', otp } });
        expect(v.statusCode, v.body).toBe(200);
        return { cookie: citizenCookieOf(v), csrf: v.json().csrfToken as string };
      };

      // A wrong guess against a demo number is still rejected and still counted:
      // the fixed code does not bypass the attempt bookkeeping.
      const newDemo = DEMO_CITIZENS.find((d) => d.state === 'NEW')!;
      expect((await demoApp.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: newDemo.mobile, nodeId: 'D144' } })).statusCode).toBe(200);
      expect((await demoApp.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: newDemo.mobile, nodeId: 'D144', otp: '000000' } })).json().error.code).toBe('NP-CIT-0003');

      // 3a. The NEW identity registers on first verification and has no grievances.
      const sNew = await demoSignIn(newDemo.mobile, newDemo.otp);
      const mineNew = await demoApp.inject({ method: 'GET', url: '/api/v1/citizen/grievances', headers: { cookie: sNew.cookie } });
      expect(mineNew.statusCode, mineNew.body).toBe(200);
      expect(mineNew.json().grievances).toHaveLength(0);

      // 3b. Each remaining identity lands in its own documented state.
      const stateOf = async (state: string) => {
        const d = DEMO_CITIZENS.find((x) => x.state === state)!;
        const s = await demoSignIn(d.mobile, d.otp);
        const mine = await demoApp.inject({ method: 'GET', url: '/api/v1/citizen/grievances', headers: { cookie: s.cookie } });
        expect(mine.statusCode, mine.body).toBe(200);
        return (mine.json().grievances as { referenceCode: string; status: string }[])
          .map((g) => `${g.status} ${g.referenceCode}`).sort();
      };
      expect(await stateOf('OPEN_GRIEVANCES')).toEqual(['IN_PROGRESS NP-DEMO-0002-02', 'NEW NP-DEMO-0002-01']);
      expect(await stateOf('CLOSED_CONFIRMED')).toEqual(['CLOSED NP-DEMO-0003-01', 'RESOLVED NP-DEMO-0003-02']);
      expect(await stateOf('APPEAL_IN_PROGRESS')).toEqual(['REJECTED NP-DEMO-0004-01']);
      expect(await stateOf('CONSENT_WITHDRAWN')).toEqual([]);

      // The consent-withdrawn identity really has every purpose withdrawn, and the
      // appeal identity really has a first appeal listed for hearing.
      const o = new pg.Client({ connectionString: ownerUrl });
      await o.connect();
      try {
        const withdrawn = await o.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM consent.records r JOIN citizen.citizens c ON c.id = r.citizen_id
            WHERE c.display_name = $1 AND NOT r.granted`,
          [DEMO_CITIZENS.find((d) => d.state === 'CONSENT_WITHDRAWN')!.displayName]
        );
        expect(Number(withdrawn.rows[0]!.n)).toBe(3);
        const appeals = await o.query<{ status: string; hearings: string }>(
          `SELECT a.status, (SELECT count(*)::text FROM appeal.hearings h WHERE h.appeal_id = a.id) AS hearings
             FROM appeal.appeals a JOIN intake.grievances g ON g.id = a.grievance_id
            WHERE g.reference_code = 'NP-DEMO-0004-01'`
        );
        expect(appeals.rows[0]).toMatchObject({ status: 'HEARING', hearings: '1' });
        // The anonymous resolved case exists and belongs to no citizen, which is what
        // makes it the record proving the closure sweep never auto-closes it.
        const anon = await o.query<{ citizen_id: string | null; status: string }>(
          `SELECT citizen_id, status FROM intake.grievances WHERE reference_code = 'NP-DEMO-ANON-01'`
        );
        expect(anon.rows[0]).toEqual({ citizen_id: null, status: 'RESOLVED' });
      } finally {
        await o.end();
      }

      // 4. A real number on the very same app is unaffected: it still gets a random
      //    six-digit code, and it is certainly not one of the published demo codes.
      const realMobile = '+919123457777';
      expect((await demoApp.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: '9123457777', nodeId: 'D144' } })).statusCode).toBe(200);
      const realOtp = otpSender.sent.get(realMobile)!;
      expect(realOtp).toMatch(/^\d{6}$/);
      expect(DEMO_CITIZENS.map((d) => d.otp)).not.toContain(realOtp);
      expect((await demoApp.inject({ method: 'POST', url: '/api/v1/citizen/otp/verify', payload: { mobileNumber: '9123457777', nodeId: 'D144', otp: realOtp } })).statusCode).toBe(200);
    } finally {
      await demoApp.close();
    }
  });

  // =========================================================================
  // NP-SEC regression suite. Each block is written as the attack the audit
  // described, so a regression reads as "the exploit works again", not as a
  // changed expectation.
  // =========================================================================
  it('NP-SEC: refuses cross-scope writes, enumerated lookups, small cells, SSRF targets and self-escalation', async () => {
    const nat = await signIn('nat1');
    const dm = await signIn('dm1');
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();

    try {
      // ---- S1: callerNode privilege escalation --------------------------
      // An officer registered and posted at the STATE node (UP). dm1 holds
      // DISTRICT_MAGISTRATE at D144, which is BELOW UP, so dm1 is not an
      // ancestor-or-self of the record's area and must be refused. Before the
      // fix the check ran against dm1's own node and passed every time.
      const reg = await call(nat, 'POST', '/api/v1/vault/officials', {
        userId: ids.get('state1')!, cadre: 'IAS-UP', custodian: 'UP Personnel Dept'
      });
      expect(reg.statusCode, reg.body).toBe(201);
      const stateOid = reg.json().oid as string;
      await owner.query(
        `INSERT INTO vault.postings (oid, office_ref, node_id, from_date, charge_type, order_ref)
         VALUES ($1, 'UP-SECRETARIAT', 'UP', CURRENT_DATE - 30, 'SUBSTANTIVE', 'GO/UP/2026/11')`,
        [stateOid]
      );

      // The exploit: append a chain-valid adverse entry to another area's record.
      const crossWrite = await call(dm, 'POST', `/api/v1/vault/officials/${stateOid}/items`, {
        kind: 'ATTRIBUTED_REVIEW', evidenceRef: { note: 'fabricated' }, summary: 'Adverse entry written from another district.'
      });
      expect(crossWrite.statusCode).toBe(403);
      expect(['NP-POL-0001', 'NP-POL-0002']).toContain(crossWrite.json().error.code);
      // ... and reading the dossier, rewriting the asset declaration, sealing a
      // transfer and approving a tip are all the same idiom.
      expect((await call(dm, 'GET', `/api/v1/vault/officials/${stateOid}/record`)).statusCode).toBe(403);
      expect((await call(dm, 'POST', `/api/v1/vault/officials/${stateOid}/disclosures`, {
        fiscalYear: '2025-26', immovableAssetsInr: 1, movableAssetsInr: 1, annualIncomeInr: 1,
        propertySummary: 'forged', declarationRef: 'X/1'
      })).statusCode).toBe(403);
      expect((await call(dm, 'POST', '/api/v1/vault/transfers', { oid: stateOid, toVault: 'pod-elsewhere' })).statusCode).toBe(403);
      // The legitimate caller, whose assignment really does cover UP, still works.
      const okWrite = await call(nat, 'POST', `/api/v1/vault/officials/${stateOid}/items`, {
        kind: 'COMMENDATION', evidenceRef: { order: 'GO/9' }, summary: 'Flood relief coordination commended.'
      });
      expect(okWrite.statusCode, okWrite.body).toBe(201);

      // ---- S2: the unauthenticated officer surface ----------------------
      await owner.query(
        `UPDATE vault.officials SET employee_code = 'UP-HR-REAL-00042', joining_date = '2009-04-01' WHERE oid = $1`,
        [stateOid]
      );
      const dossier = await app.inject({ method: 'GET', url: `/api/v1/public/officials/${stateOid}/dossier` });
      expect(dossier.statusCode, dossier.body).toBe(200);
      const dj = dossier.json();
      // The real service-record identifiers must not be published.
      expect(dj.official.employeeCode).not.toBe('UP-HR-REAL-00042');
      expect(dj.official.employeeCode).toBe(`EMP-${stateOid.slice(0, 8).toUpperCase()}`);
      expect(dj.official.joiningDate).toBeNull();
      // An unverified third-party allegation is not published under the
      // officer's name, and the alias the tipster chose is never returned.
      const tip = await app.inject({
        method: 'POST', url: `/api/v1/public/officials/${stateOid}/tips`,
        payload: {
          targetKind: 'OFFICIAL', nodeId: 'UP', category: 'DISPROPORTIONATE_WEALTH',
          summary: 'Unverified allegation that should not be published.', reporterAlias: 'Ramesh from Ward 4',
          location: { lat: 28.612345, lng: 77.229876 }
        }
      });
      expect(tip.statusCode, tip.body).toBe(201);
      const after = (await app.inject({ method: 'GET', url: `/api/v1/public/officials/${stateOid}/dossier` })).json();
      expect(after.publicTips.some((t: { summary: string }) => t.summary.includes('Unverified allegation'))).toBe(false);
      expect(after.publicTips.every((t: { reporterAlias: null; reviewNote: null }) => t.reporterAlias === null && t.reviewNote === null)).toBe(true);
      // Staff keep the full set through the feature-gated route.
      expect((await call(nat, 'GET', '/api/v1/vault/tips?nodeId=UP')).json().tips
        .some((t: { summary: string }) => t.summary.includes('Unverified allegation'))).toBe(true);
      // S10: a structurally anonymous tip stores a village-sized cell, not a doorstep.
      const tipGps = await owner.query<{ gps_lat: number; gps_lng: number }>(
        'SELECT gps_lat, gps_lng FROM vault.public_tips WHERE id = $1', [tip.json().id]
      );
      expect(tipGps.rows[0]!.gps_lat).toBe(coarseCoord(28.612345));
      expect(tipGps.rows[0]!.gps_lng).toBe(coarseCoord(77.229876));

      // The overview no longer returns unposted officers for an arbitrary area.
      const subA = (await app.inject({ method: 'GET', url: '/api/v1/public/officials?nodeId=SUB_A' })).json();
      expect(subA.officials.some((o: { oid: string }) => o.oid === stateOid)).toBe(false);

      // ---- S3: PUBLIC grants on citizen data ----------------------------
      // Verified as the audit verified it: with a real module login role.
      const asNotify = new pg.Client({ connectionString: roleUrl('notify') });
      await asNotify.connect();
      try {
        await expect(asNotify.query('SELECT * FROM platform.form_submissions LIMIT 1')).rejects.toThrow(/permission denied/i);
        await expect(asNotify.query("INSERT INTO platform.form_submissions (form_id, form_code, form_version, node_id, fields_snapshot, values_json) VALUES (gen_random_uuid(), 'x', 1, 'D144', '{}', '{}')"))
          .rejects.toThrow(/permission denied/i);
        await expect(asNotify.query('SELECT * FROM platform.custom_roles LIMIT 1')).rejects.toThrow(/permission denied/i);
        await expect(asNotify.query('SELECT * FROM platform.lego_blocks LIMIT 1')).rejects.toThrow(/permission denied/i);
        await expect(asNotify.query('SELECT * FROM registry.pin_codes LIMIT 1')).rejects.toThrow(/permission denied/i);
      } finally {
        await asNotify.end();
      }

      // ---- S4: the citizen-data lockdown that later migrations reversed --
      for (const mod of ['crime', 'business', 'judiciary']) {
        const c = new pg.Client({ connectionString: roleUrl(mod) });
        await c.connect();
        try {
          // mobile_hash is the keyed citizen-lookup HMAC: holding it turns any
          // list of numbers into a membership test over the whole register.
          await expect(c.query('SELECT mobile_hash FROM citizen.citizens LIMIT 1')).rejects.toThrow(/permission denied/i);
          await expect(c.query('SELECT display_name FROM citizen.citizens LIMIT 1')).rejects.toThrow(/permission denied/i);
        } finally {
          await c.end();
        }
      }
      const asConsent = new pg.Client({ connectionString: roleUrl('consent') });
      await asConsent.connect();
      try {
        // Consent genuinely needs the profile for DPDP export, but not the HMAC.
        await expect(asConsent.query('SELECT mobile_hash FROM citizen.citizens LIMIT 1')).rejects.toThrow(/permission denied/i);
        await asConsent.query('SELECT id, display_name, status FROM citizen.citizens LIMIT 1');
      } finally {
        await asConsent.end();
      }

      // ---- S5: enumerable reference codes -------------------------------
      const filed = await app.inject({
        method: 'POST', url: '/api/v1/crime/reports',
        payload: {
          nodeId: 'SUB_B', targetDepartment: 'ACB_VIGILANCE', disclosureMode: 'ANONYMOUS',
          bnsChapter: 'CH_XII_XV_CORRUPTION_SAFETY', bnsSection: 'BNS 198-205 / PC Act', urgency: 'STANDARD',
          subject: 'Bribe demanded for a mutation file',
          description: 'A clerk asked for money to move the file along.',
          pinCode: '201306', postOffice: 'Dadri', addressLine: '14 Gali No 3, behind the school',
          location: { lat: 28.587654, lng: 77.512345 }
        }
      });
      expect(filed.statusCode, filed.body).toBe(201);
      const fb = filed.json() as { id: string; referenceCode: string; receiptSecret: string };

      // The exploit: walk the sequence. The code alone is no longer enough.
      expect((await app.inject({ method: 'GET', url: `/api/v1/crime/reports/lookup?referenceCode=${fb.referenceCode}` })).statusCode).toBe(400);
      const wrongSecret = 'A'.repeat(43);
      expect((await app.inject({ method: 'GET', url: `/api/v1/crime/reports/lookup?referenceCode=${fb.referenceCode}&secret=${wrongSecret}` })).json().error.code)
        .toBe('NP-SEC-0002');
      // A valid receipt for a DIFFERENT report does not open this one either.
      const other = await app.inject({
        method: 'POST', url: '/api/v1/crime/reports',
        payload: {
          nodeId: 'SUB_B', targetDepartment: 'STATE_POLICE', disclosureMode: 'ANONYMOUS',
          bnsChapter: 'CH_VI_HUMAN_BODY', bnsSection: 'BNS 115-124', subject: 'Unrelated report',
          description: 'A separate matter entirely, filed by someone else.'
        }
      });
      expect((await app.inject({ method: 'GET', url: `/api/v1/crime/reports/lookup?referenceCode=${fb.referenceCode}&secret=${other.json().receiptSecret}` })).json().error.code)
        .toBe('NP-SEC-0002');
      // The reporter's own tracking still works.
      const mine = await app.inject({ method: 'GET', url: `/api/v1/crime/reports/lookup?referenceCode=${fb.referenceCode}&secret=${fb.receiptSecret}` });
      expect(mine.statusCode, mine.body).toBe(200);
      expect(mine.json().referenceCode).toBe(fb.referenceCode);

      // ---- S10: what an ANONYMOUS report is allowed to retain -----------
      const stored = await owner.query<{ created_by_ip: string | null; address_line: string | null; location_lat: number | null; pin_code: string | null }>(
        'SELECT created_by_ip, address_line, location_lat, pin_code FROM crime.reports WHERE id = $1', [fb.id]
      );
      expect(stored.rows[0]!.created_by_ip).toBeNull();
      expect(stored.rows[0]!.address_line).toBeNull();
      expect(stored.rows[0]!.location_lat).toBe(coarseCoord(28.587654));
      expect(stored.rows[0]!.pin_code).toBe('201306'); // the postal area stays: it holds thousands of people
      // Rate-limit buckets no longer hold a reversible hash of the caller's address.
      const unkeyed = sha256('127.0.0.1').toString('hex');
      const buckets = await owner.query<{ bucket: string }>('SELECT bucket FROM crime.rate_limits');
      expect(buckets.rows.some((b) => b.bucket.includes(unkeyed))).toBe(false);

      // ---- S6: complaint bodies on a public route -----------------------
      const overview = await app.inject({ method: 'GET', url: '/api/v1/public/transparency/overview?nodeId=SUB_B' });
      expect(overview.statusCode, overview.body).toBe(200);
      expect(overview.json()).not.toHaveProperty('recentComplaints');
      expect(overview.json()).not.toHaveProperty('needs');

      // ---- S7: a below-threshold cell is suppressed ---------------------
      // Two crime reports in SUB_B is a cell of two.
      const dash = await app.inject({ method: 'GET', url: '/api/v1/crime/dashboard/public?nodeId=SUB_B' });
      expect(dash.statusCode, dash.body).toBe(200);
      expect(belowK(2)).toBe(true);
      expect(dash.json().suppressed).toBe(true);
      expect(dash.json().kpis.totalReports).toBeNull();
      expect(dash.json().kpis.urgentAlerts).toBeNull();
      expect(dash.json().kpis.protectedIdentityPct).toBeNull();
      expect(dash.json().byDepartment).toEqual([]);
      // Top issues are floored on every public caller.
      for (const url of ['/api/v1/public/transparency/overview?nodeId=SUB_B', '/api/v1/public/officials?nodeId=SUB_B']) {
        const body = (await app.inject({ method: 'GET', url })).json();
        expect((body.topIssues as { totalCount: number }[]).every((t) => t.totalCount >= 20)).toBe(true);
      }

      // ---- S8: SSRF destinations --------------------------------------
      // The cloud metadata service, even when an operator allow-lists it — and
      // refused for the right reason, the resolved address, not merely because
      // the host was missing from the list.
      await expect(assertOutboundAllowed('https://169.254.169.254/latest/meta-data', { allowedHosts: ['169.254.169.254'] }))
        .rejects.toMatchObject({ code: 'NP-SEC-0003', detail: { reason: expect.stringMatching(/private|loopback|reserved/i) } });
      // Loopback and private ranges, whichever notation is used.
      expect(isBlockedAddress('127.0.0.1')).toBe(true);
      expect(isBlockedAddress('10.1.2.3')).toBe(true);
      expect(isBlockedAddress('169.254.169.254')).toBe(true);
      expect(isBlockedAddress('::1')).toBe(true);
      expect(isBlockedAddress('0:0:0:0:0:0:0:1')).toBe(true);
      expect(isBlockedAddress('::ffff:127.0.0.1')).toBe(true);
      expect(isBlockedAddress('8.8.8.8')).toBe(false);
      // http, credentials in the URL, and a host nobody approved.
      await expect(assertOutboundAllowed('http://example.test/x', { allowedHosts: ['example.test'] }))
        .rejects.toMatchObject({ code: 'NP-SEC-0003', detail: { reason: expect.stringMatching(/https/i) } });
      await expect(assertOutboundAllowed('https://evil.test/x', { allowedHosts: ['example.test'] }))
        .rejects.toMatchObject({ code: 'NP-SEC-0003', detail: { reason: expect.stringMatching(/allow/i) } });
      // The live bug the audit named: a hostname that merely LOOKS private.
      expect(isApprovedLocalHost(new URL('http://10.attacker.example/v1'), [])).toBe(false);
      expect(isApprovedLocalHost(new URL('http://192.168.1.1.nip.io/v1'), [])).toBe(false);
      expect(isApprovedLocalHost(new URL('http://10.0.0.5:11434/v1'), [])).toBe(true);
      expect(isApprovedLocalHost(new URL('http://localhost:11434/v1'), [])).toBe(true);

      // ---- S9: the AI gateway ------------------------------------------
      // The demo Super Admin seeded by the 0041 test: holds ai.admin and
      // iam.users at the root, which is what the next two blocks need.
      const saRow = await owner.query<{ id: string }>(`SELECT id FROM iam.users WHERE username = 'super_no2fa'`);
      const saId = saRow.rows[0]!.id;
      const saLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'super_no2fa', password: PW } });
      expect(saLogin.statusCode, saLogin.body).toBe(200);
      const sa = { cookie: cookieOf(saLogin), csrf: saLogin.json().csrfToken as string };
      // `isLocal` asserted about a remote endpoint is refused: it used to buy a
      // free pass around the egress allowlist for every call to that provider.
      const fakeLocal = await call(sa, 'POST', '/api/v1/ai/providers/local', {
        nodeId: 'IN', code: 'np_sec_fake_local', name: 'Not actually local', modelClass: 'LLM',
        runtimeKind: 'HOSTED', endpoint: 'https://models.attacker.example/v1', model: 'x', isLocal: true
      });
      expect(fakeLocal.json().error.code).toBe('NP-SEC-0006');
      // A remote provider that is honest about being remote still needs the allowlist.
      expect((await call(sa, 'POST', '/api/v1/ai/providers/local', {
        nodeId: 'IN', code: 'np_sec_remote', name: 'Remote', modelClass: 'LLM',
        runtimeKind: 'HOSTED', endpoint: 'https://models.attacker.example/v1', model: 'x', isLocal: false
      })).json().error.code).toBe('NP-AI-0003');
      // A stranger's draft voice report is not readable by id alone.
      const vs = await app.inject({
        method: 'POST', url: '/api/v1/public/voice/converse',
        payload: { nodeId: 'D144', locale: 'en', workflow: 'CRIME_REPORT', utterance: 'Someone is selling drugs near my house' }
      });
      expect(vs.statusCode, vs.body).toBe(201);
      expect((await app.inject({ method: 'GET', url: `/api/v1/public/voice/session/${vs.json().sessionId}?secret=${wrongSecret}` })).json().error.code)
        .toBe('NP-SEC-0002');
      const own = await app.inject({ method: 'GET', url: `/api/v1/public/voice/session/${vs.json().sessionId}?secret=${vs.json().sessionSecret}` });
      expect(own.statusCode, own.body).toBe(200);
      // Public transcription is logged like every other AI call now that it
      // goes through run() instead of calling the provider directly. A binding
      // has to exist for anything to be attempted at all: run() refuses before
      // it logs when no provider is bound, which is the right order but means
      // the regression has to be set up deliberately. local_rules cannot serve
      // an ASR feature, so the call fails — and the point is that the failure
      // is recorded rather than happening off the books.
      await owner.query(
        `INSERT INTO ai.bindings (node_id, feature, provider_code, max_output_tokens)
         VALUES ('D144', 'voice.transcribe', 'local_rules', 400)
         ON CONFLICT (node_id, feature) DO UPDATE SET provider_code = 'local_rules'`
      );
      const beforeN = Number((await owner.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM ai.invocations WHERE feature = 'voice.transcribe' AND actor_kind = 'ANONYMOUS'"
      )).rows[0]!.n);
      const asr = await app.inject({
        method: 'POST', url: '/api/v1/public/voice/transcribe?nodeId=D144',
        headers: { 'content-type': 'audio/webm' }, payload: Buffer.alloc(200, 1)
      });
      expect(asr.statusCode, asr.body).toBe(200);
      const afterN = Number((await owner.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM ai.invocations WHERE feature = 'voice.transcribe' AND actor_kind = 'ANONYMOUS'"
      )).rows[0]!.n);
      expect(afterN).toBeGreaterThan(beforeN);
      // An anonymous invocation carries no actor id, by CHECK constraint.
      await expect(owner.query(
        `INSERT INTO ai.invocations (feature, node_id, provider_code, actor_kind, actor_id, input_chars, output_chars, latency_ms, outcome)
         VALUES ('voice.transcribe', 'D144', 'local_rules', 'ANONYMOUS', gen_random_uuid(), 1, 1, 1, 'OK')`
      )).rejects.toThrow();

      // ---- S11: metadata on anonymous evidence --------------------------
      for (const mime of ['application/pdf', 'video/mp4', 'video/webm']) {
        const declared = await app.inject({
          method: 'POST', url: '/api/v1/media/uploads',
          payload: { mime, size: 1000, purpose: 'OFFICIAL_TIP', anonymous: true }
        });
        expect(declared.json().error.code, `${mime} must be refused anonymously`).toBe('NP-SEC-0005');
      }
      // WebP is allowed because it is now genuinely cleaned.
      expect((await app.inject({
        method: 'POST', url: '/api/v1/media/uploads',
        payload: { mime: 'image/webp', size: 1000, purpose: 'OFFICIAL_TIP', anonymous: true }
      })).statusCode).toBe(201);
      // And the stripper really removes the chunk rather than reporting success.
      const vp8 = Buffer.concat([Buffer.from('VP8L'), Buffer.alloc(4), Buffer.alloc(4, 9)]);
      vp8.writeUInt32LE(4, 4);
      const exif = Buffer.concat([Buffer.from('EXIF'), Buffer.alloc(4), Buffer.from('GPSLATGPSLONG!!!')]);
      exif.writeUInt32LE(16, 4);
      const body = Buffer.concat([vp8, exif]);
      const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), body]);
      webp.writeUInt32LE(4 + body.length, 4);
      const cleaned = stripWebp(webp)!;
      expect(cleaned).not.toBeNull();
      expect(cleaned.includes('GPSLAT', 0, 'latin1')).toBe(false);
      expect(cleaned.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(cleaned.readUInt32LE(4)).toBe(cleaned.length - 8);

      // ---- S12: clearance self-escalation -------------------------------
      // The ABAC gate in @np/policy consults max_classification, so writing
      // one's own was a way to read what the gate withholds.
      const selfRaise = await call(sa, 'PUT', `/api/v1/iam/attributes/${saId}`, {
        maxClassification: 'CONFIDENTIAL', dataClassificationClearances: ['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL'],
        reason: 'raising my own clearance'
      });
      expect(selfRaise.statusCode).toBe(403);
      expect(selfRaise.json().error.code).toBe('NP-SEC-0004');
      // Raising somebody else's is still allowed: that has an audit trail and a
      // second person in it.
      expect((await call(sa, 'PUT', `/api/v1/iam/attributes/${ids.get('clerk2')!}`, {
        maxClassification: 'RESTRICTED', reason: 'posting change'
      })).statusCode).toBe(200);

      // ---- S12: CSRF must not be decided by the request body ------------
      // A citizen session present, no CSRF header: refused for every disclosure
      // mode, not just FULL_DETAILS (identity is attached for the others too).
      const citMobile = '9123459901';
      await app.inject({ method: 'POST', url: '/api/v1/citizen/otp/request', payload: { mobileNumber: citMobile, nodeId: 'SUB_B' } });
      const citLogin = await app.inject({
        method: 'POST', url: '/api/v1/citizen/otp/verify',
        payload: { mobileNumber: citMobile, nodeId: 'SUB_B', otp: otpSender.sent.get(`+91${citMobile}`)! }
      });
      expect(citLogin.statusCode, citLogin.body).toBe(200);
      const citCookie = citizenCookieOf(citLogin);
      for (const disclosureMode of ['SEMI_ANONYMOUS', 'FULL_DETAILS']) {
        const noCsrf = await app.inject({
          method: 'POST', url: '/api/v1/crime/reports', headers: { cookie: citCookie },
          payload: {
            nodeId: 'SUB_B', targetDepartment: 'STATE_POLICE', disclosureMode,
            bnsChapter: 'CH_VI_HUMAN_BODY', bnsSection: 'BNS 115-124',
            subject: 'Cross-site forged report', description: 'Filed without the per-session CSRF token.',
            reporterAlias: 'alias', reporterName: 'Name', reporterContact: '9123459901'
          }
        });
        expect(noCsrf.json().error.code, disclosureMode).toBe('NP-CSRF-0001');
      }
    } finally {
      await owner.end();
    }
  });
});
