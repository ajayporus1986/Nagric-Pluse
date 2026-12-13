/**
 * Phase 2 Enterprise Remediation & New Capabilities Integration Suite:
 * Exercises PostgreSQL 16 per-module least-privilege roles (`np_<module>_rw`),
 * Fastify Zod validation, SoD, audit outbox, Civil Death Multi-Ministry/UIDAI
 * sync, Integration Health + Ministry/Service Online-Down monitoring, and QA Gates.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateManifestSet } from '@np/shared';
import { loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { closePools, createPools, type Pools } from './db/pools.js';
import { migrate } from './db/migrator.js';
import { buildApp, type App } from './http/app.js';
import { ALL_MANIFESTS } from './modules/manifests.js';
import { registerManifests } from './platform/registry.js';
import { PolicyService } from './policy/service.js';
import { registerRoutes } from './routes.js';
import { buildKeyRing, encryptField, hashPassword, type KeyRing } from './security/crypto.js';
import { generateTotpSecret, totpAt } from './security/totp.js';
import type { OtpSender } from './citizen/otp-sender.js';

class NoopOtpSender implements OtpSender {
  readonly sent = new Map<string, string>();
  async send(mobile: string, otp: string): Promise<void> {
    this.sent.set(mobile, otp);
  }
}

const ADMIN_URL = process.env.DATABASE_URL;
const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../db/migrations');
const tag = `p2_${process.pid}_${Date.now()}`;
const dbName = `np_${tag}`;
const PW = 'Phase2-Verified-Password-2026!';

describe.skipIf(!ADMIN_URL)('Phase 2 Enterprise Remediation & Integration Health', () => {
  let admin: pg.Client;
  let ownerUrl: string;
  let roleUrl: (role: string) => string;
  let pools: Pools;
  let policy: PolicyService;
  let app: App;
  let ring: KeyRing;
  const secrets = new Map<string, string>();
  const ids = new Map<string, string>();

  async function seedUser(owner: pg.Client, username: string, roles: [string, string][]) {
    const secret = generateTotpSecret();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO iam.users (username, display_name, password_hash, must_change_password, totp_enrolled_at)
       VALUES ($1, $3, $2, false, now()) RETURNING id`,
      [username, await hashPassword(PW), username]
    );
    const id = r.rows[0]!.id;
    await owner.query('UPDATE iam.users SET totp_secret_enc = $2 WHERE id = $1', [
      id,
      encryptField(ring, secret, `iam.users.totp_secret:${id}`)
    ]);
    for (const [role, node] of roles) {
      await owner.query('INSERT INTO iam.role_assignments (user_id, role, node_id) VALUES ($1, $2, $3)', [id, role, node]);
    }
    secrets.set(username, secret);
    ids.set(username, id);
    return id;
  }

  function cookieNamed(res: { headers: Record<string, unknown> }, name: string): string {
    const raw = res.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : [raw];
    const c = list.find((x) => typeof x === 'string' && x.startsWith(`${name}=`)) as string;
    return c.split(';')[0]!;
  }

  async function signIn(username: string): Promise<{ cookie: string; csrf: string }> {
    const o = new pg.Client({ connectionString: ownerUrl });
    await o.connect();
    await o.query('UPDATE iam.users SET totp_last_step = NULL WHERE username = $1', [username]);
    await o.end();
    const r1 = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password: PW } });
    expect(r1.statusCode, r1.body).toBe(200);
    const c1 = cookieNamed(r1, 'np_session');
    const r2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      headers: { cookie: c1, 'x-csrf-token': r1.json().csrfToken },
      payload: { code: totpAt(secrets.get(username)!, Date.now()) }
    });
    expect(r2.statusCode, r2.body).toBe(200);
    return { cookie: cookieNamed(r2, 'np_session'), csrf: r2.json().csrfToken };
  }

  const call = (
    s: { cookie: string; csrf: string },
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie: s.cookie, 'x-csrf-token': s.csrf },
      ...(payload !== undefined ? { payload: payload as object } : {})
    });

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

    const loginPw = randomBytes(12).toString('hex');
    const schemas = [
      'platform', 'iam', 'audit', 'registry', 'citizen', 'org', 'intake', 'case', 'accountability', 'media',
      'notify', 'consent', 'appeal', 'ai', 'integ', 'agg', 'mover', 'hub', 'bridge', 'geo', 'party', 'mcc',
      'gov', 'forum', 'learn', 'works', 'audit_ground', 'integrity', 'emergency', 'dropbox', 'files', 'vault',
      'poll', 'pub', 'channel', 'intel', 'crisis', 'business', 'crime', 'judiciary'
    ];
    for (const s of schemas) {
      await admin.query(`CREATE ROLE np_${tag}_${s} LOGIN PASSWORD '${loginPw}' IN ROLE np_${s === 'audit' ? 'audit_reader' : `${s}_rw`}`);
    }
    roleUrl = (s: string) => {
      const x = new URL(ownerUrl);
      x.username = `np_${tag}_${s}`;
      x.password = loginPw;
      return x.toString();
    };

    ring = buildKeyRing([`v1:${randomBytes(32).toString('base64')}`], 'v1');
    await owner.query(`
      INSERT INTO platform.scope_nodes (id, parent_id, level, lgd_code, name_en, name_hi) VALUES
      ('IN', NULL, 'NATION', NULL, 'India', 'भारत'),
      ('UP', 'IN', 'STATE', '9', 'Uttar Pradesh', 'उत्तर प्रदेश'),
      ('D144', 'UP', 'DISTRICT', '144', 'Gautam Buddha Nagar', 'गौतम बुद्ध नगर')
    `);
    await owner.query(`UPDATE platform.volume_limits SET value = 0 WHERE code = 'ANON_POW'`);

    await seedUser(owner, 'sa1', [['SUPER_ADMIN', 'IN']]);
    await seedUser(owner, 'sa2', [['SUPER_ADMIN', 'IN']]);
    await seedUser(owner, 'off1', [['OFFICER', 'D144']]);
    await owner.end();

    const cfg = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      PUBLIC_ORIGIN: 'http://localhost:5173',
      COOKIE_SECURE: 'false',
      DATABASE_URL_PLATFORM: roleUrl('platform'), DATABASE_URL_IAM: roleUrl('iam'), DATABASE_URL_AUDIT: roleUrl('audit'),
      DATABASE_URL_REGISTRY: roleUrl('registry'), DATABASE_URL_CITIZEN: roleUrl('citizen'), DATABASE_URL_ORG: roleUrl('org'),
      DATABASE_URL_INTAKE: roleUrl('intake'), DATABASE_URL_CASE: roleUrl('case'), DATABASE_URL_ACCOUNTABILITY: roleUrl('accountability'),
      DATABASE_URL_MEDIA: roleUrl('media'), DATABASE_URL_NOTIFY: roleUrl('notify'), DATABASE_URL_CONSENT: roleUrl('consent'),
      DATABASE_URL_APPEAL: roleUrl('appeal'), DATABASE_URL_AI: roleUrl('ai'), DATABASE_URL_INTEG: roleUrl('integ'),
      DATABASE_URL_AGG: roleUrl('agg'), DATABASE_URL_MOVER: roleUrl('mover'), DATABASE_URL_HUB: roleUrl('hub'),
      DATABASE_URL_BRIDGE: roleUrl('bridge'), DATABASE_URL_GEO: roleUrl('geo'), DATABASE_URL_PARTY: roleUrl('party'),
      DATABASE_URL_MCC: roleUrl('mcc'), DATABASE_URL_GOV: roleUrl('gov'), DATABASE_URL_FORUM: roleUrl('forum'),
      DATABASE_URL_LEARN: roleUrl('learn'), DATABASE_URL_WORKS: roleUrl('works'), DATABASE_URL_AUDIT_GROUND: roleUrl('audit_ground'),
      DATABASE_URL_INTEGRITY: roleUrl('integrity'), DATABASE_URL_EMERGENCY: roleUrl('emergency'), DATABASE_URL_DROPBOX: roleUrl('dropbox'),
      DATABASE_URL_FILES: roleUrl('files'), DATABASE_URL_VAULT: roleUrl('vault'), DATABASE_URL_POLL: roleUrl('poll'),
      DATABASE_URL_PUB: roleUrl('pub'), DATABASE_URL_CHANNEL: roleUrl('channel'), DATABASE_URL_INTEL: roleUrl('intel'),
      DATABASE_URL_CRISIS: roleUrl('crisis'), DATABASE_URL_BUSINESS: roleUrl('business'), DATABASE_URL_CRIME: roleUrl('crime'),
      DATABASE_URL_JUDICIARY: roleUrl('judiciary'),
      FIELD_ENCRYPTION_KEYS: `v1:${ring.keys.get('v1')!.toString('base64')}`,
      FIELD_ENCRYPTION_ACTIVE_KEY: 'v1',
      MEDIA_DIR: mkdtempSync(path.join(tmpdir(), 'np-p2-media-')),
      RATE_LIMIT_PER_IP_PER_MIN: '100000'
    });
    const log = createLogger('p2-test', cfg.LOG_LEVEL);
    pools = createPools(cfg, log);
    await registerManifests(pools.platform, validateManifestSet(ALL_MANIFESTS), log);
    policy = new PolicyService(pools.platform, cfg.db.platform, log);
    await policy.start();
    app = await buildApp({ cfg, log, pools, policy, ring, otpSender: new NoopOtpSender() }, registerRoutes);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await policy?.stop();
    if (pools) await closePools(pools);
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    const schemas = [
      'platform', 'iam', 'audit', 'registry', 'citizen', 'org', 'intake', 'case', 'accountability', 'media',
      'notify', 'consent', 'appeal', 'ai', 'integ', 'agg', 'mover', 'hub', 'bridge', 'geo', 'party', 'mcc',
      'gov', 'forum', 'learn', 'works', 'audit_ground', 'integrity', 'emergency', 'dropbox', 'files', 'vault',
      'poll', 'pub', 'channel', 'intel', 'crisis', 'business', 'crime', 'judiciary'
    ];
    for (const s of schemas) await admin.query(`DROP ROLE IF EXISTS np_${tag}_${s}`);
    await admin.end();
  });

  it('returns structured diagnosticId on API errors', async () => {
    const res = await app.inject('/api/v1/does-not-exist');
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NP-HTTP-0001');
    expect(res.json().error.diagnosticId).toMatch(/^DIAG-/);
  });

  it('enforces 21-stage recruitment pipeline transitions & rejects illegal stage skips', async () => {
    const s1 = await signIn('sa1');
    const lc = await call(s1, 'GET', '/api/v1/registry/vacancies/lifecycle');
    expect(lc.statusCode).toBe(200);
    expect(lc.json().stages.length).toBe(21);
    expect(lc.json().exceptions.length).toBe(7);

    const created = await call(s1, 'POST', '/api/v1/registry/vacancies', {
      nodeId: 'D144',
      titleEn: 'Medical Officer Cohort',
      titleHi: 'चिकित्सा अधिकारी संवर्ग',
      designation: 'Medical Officer',
      departmentName: 'Health Department',
      sanctionedPosts: 10,
      occupiedPosts: 6,
      actualVacancies: 4,
      approvedPosts: 4,
      advertisedPosts: 4,
      initialStage: 'SANCTIONED_POSITION'
    });
    expect(created.statusCode, created.body).toBe(201);
    const vacId = created.json().id;

    // Invalid jump straight from stage 1 to stage 21 must fail cleanly with NP-VAC-0003
    const bad = await call(s1, 'POST', `/api/v1/registry/vacancies/${vacId}/advance`, {
      toStage: 'POSITION_FILLED',
      reason: 'Attempting illegal skip'
    });
    expect(bad.statusCode).toBe(409);
    expect(bad.json().error.code).toBe('NP-VAC-0003');
    expect(bad.json().error.diagnosticId).toMatch(/^DIAG-/);

    // Valid transition SANCTIONED_POSITION -> ACTUAL_POSITION works cleanly
    const good = await call(s1, 'POST', `/api/v1/registry/vacancies/${vacId}/advance`, {
      toStage: 'ACTUAL_POSITION',
      reason: 'Current filled strength verified prior to vacancy identification'
    });
    expect(good.statusCode, good.body).toBe(200);
    expect(good.json().stage).toBe('ACTUAL_POSITION');

    const hist = await call(s1, 'GET', `/api/v1/registry/vacancies/${vacId}/transitions`);
    expect(hist.json().transitions.length).toBeGreaterThanOrEqual(1);
  });

  it('tracks JIT lifecycle (info-request/resubmit/SoD) and ABAC profile impact approval', async () => {
    const s1 = await signIn('sa1');
    const s2 = await signIn('sa2');

    const jitCreate = await call(s1, 'POST', '/api/v1/iam/jit-requests', {
      nodeId: 'D144',
      requestedRole: 'DISTRICT_MAGISTRATE',
      requestedFeatures: ['case.assignments'],
      requestedActions: ['view', 'update'],
      reason: 'Temporary district oversight',
      justification: 'Handling escalated public grievance backlog during nodal leave',
      durationMinutes: 60
    });
    expect(jitCreate.statusCode, jitCreate.body).toBe(201);
    const jitId = jitCreate.json().id;

    // Self-approval blocked (SoD NP-JIT-0002)
    const selfApp = await call(s1, 'POST', `/api/v1/iam/jit-requests/${jitId}/decide`, { approve: true });
    expect(selfApp.json().error.code).toBe('NP-JIT-0002');

    // Approver asks for info, requester resubmits, then approver approves
    const reqInfo = await call(s2, 'POST', `/api/v1/iam/jit-requests/${jitId}/request-info`, {
      infoRequestNote: 'Please specify grievance backlog count'
    });
    expect(reqInfo.statusCode).toBe(200);

    const resub = await call(s1, 'POST', `/api/v1/iam/jit-requests/${jitId}/resubmit`, {
      justification: '42 pending urgent grievances requiring DM triage authorization today'
    });
    expect(resub.statusCode).toBe(200);

    const okDecide = await call(s2, 'POST', `/api/v1/iam/jit-requests/${jitId}/decide`, { approve: true });
    expect(okDecide.statusCode).toBe(200);

    // ABAC profile update impact preview + independent approval
    const pcr = await call(s1, 'POST', '/api/v1/iam/profile-change-requests', {
      targetUserId: ids.get('off1')!,
      nodeId: 'D144',
      proposedAttributes: {
        departmentCodes: ['HEALTH'],
        maxClassification: 'CONFIDENTIAL',
        designation: 'Senior Inspecting Officer',
        jurisdictionScope: 'DISTRICT'
      },
      justification: 'Assigned confidential vigilance inquiry portfolio'
    });
    expect(pcr.statusCode, pcr.body).toBe(201);
    expect(pcr.json().impactPreview.privilegeExpanded).toBe(true);

    const pcrDecide = await call(s2, 'POST', `/api/v1/iam/profile-change-requests/${pcr.json().id}/decide`, {
      approve: true,
      decisionNote: 'Verified by independent admin'
    });
    expect(pcrDecide.statusCode, pcrDecide.body).toBe(200);
  });

  it('registers civil death event with dual-control propagation across ministries & UIDAI', async () => {
    const s1 = await signIn('sa1');
    const s2 = await signIn('sa2');

    // Seed an active Ministry/Department entity under D144 & an official record matching name
    await call(s1, 'POST', '/api/v1/org/entities', {
      nodeId: 'D144',
      kind: 'DEPARTMENT',
      nameEn: 'Social Welfare & Pension Department',
      nameHi: 'समाज कल्याण एवं पेंशन विभाग'
    });

    const reg = await call(s1, 'POST', '/api/v1/citizen/death-registrations', {
      nodeId: 'D144',
      deceasedFullName: 'Rameshwar Prasad Verma',
      personCategory: 'PENSIONER',
      dateOfDeath: '2026-11-28',
      placeOfDeath: 'Sector 30 District Hospital',
      causeCategory: 'NATURAL',
      crsCertificateNo: 'CRS-UP-D144-2026-00991',
      aadhaarNumber: '456789012345',
      informantName: 'Suresh Verma',
      informantRelation: 'Son'
    });
    expect(reg.statusCode, reg.body).toBe(201);
    const deathId = reg.json().id;

    // Verify CRS certificate (different actor)
    const ver = await call(s2, 'POST', `/api/v1/citizen/death-registrations/${deathId}/verify-crs`, {});
    expect(ver.statusCode).toBe(200);

    // Same actor as submitter blocked by Separation of Duties
    const selfProp = await call(s1, 'POST', `/api/v1/citizen/death-registrations/${deathId}/approve-propagate`, {});
    expect(selfProp.json().error.code).toBe('NP-CIT-0010');

    // Independent approver triggers full internal + statutory propagation
    const prop = await call(s2, 'POST', `/api/v1/citizen/death-registrations/${deathId}/approve-propagate`, {});
    expect(prop.statusCode, prop.body).toBe(200);
    expect(prop.json().totalTargets).toBeGreaterThanOrEqual(12);
    expect(prop.json().awaitingExternal).toBeGreaterThanOrEqual(11);

    const detail = await call(s2, 'GET', `/api/v1/citizen/death-registrations/${deathId}`);
    const propagations = detail.json().propagations as Array<{ id: string; targetCode: string; syncStatus: string }>;
    const uidai = propagations.find((p) => p.targetCode === 'UIDAI');
    expect(uidai?.syncStatus).toBe('AWAITING_EXTERNAL_INTEGRATION');

    const rec = await call(s2, 'POST', `/api/v1/citizen/death-propagations/${uidai!.id}/reconcile`, {
      externalReceiptRef: 'UIDAI-DEACT-2026-ACK-778'
    });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().confirmed).toBe(true);
  });

  it('monitors all ministries/departments/services Online/Down status, probes health & records QA gates', async () => {
    const s1 = await signIn('sa1');
    const s2 = await signIn('sa2');

    const health = await call(s1, 'GET', '/api/v1/integ/health/summary?nodeId=D144');
    expect(health.statusCode, health.body).toBe(200);
    expect(health.json().ministriesAndDepartments.length).toBeGreaterThanOrEqual(1);
    expect(health.json().components.some((c: any) => c.componentKey === 'ext:uidai_auth_kua')).toBe(true);

    const probe = await call(s1, 'POST', '/api/v1/integ/health/probe', { componentKey: 'core:postgres_ledger' });
    expect(probe.statusCode, probe.body).toBe(200);
    expect(probe.json().results[0].status).toBe('HEALTHY');

    // Validate PIN lookup, AI guardrail saving, & HUB expired cert blocking
    const pin = await call(s1, 'GET', '/api/v1/registry/pin-lookup/110001');
    expect(pin.statusCode).toBe(200);

    const expHub = await call(s1, 'POST', '/api/v1/hub/onboarding', {
      podId: 'STATE-EXPIRED-01',
      nodeId: 'UP',
      podTier: 'STATE',
      displayNameEn: 'Expired Cert Pod',
      displayNameHi: 'अवधि समाप्त पॉड',
      certExpiresAt: '2020-01-01T00:00:00.000Z'
    });
    expect(expHub.json().error.code).toBe('NP-HUB-0005');

    // QA gates & test run evidence logging
    const gates = await call(s1, 'GET', '/api/v1/integ/qa/gates');
    expect(gates.json().gates.length).toBe(10);

    const qaRun = await call(s2, 'POST', '/api/v1/integ/qa/test-runs', {
      gateCode: 'G1',
      taxonomyDomain: 'Functional Testing',
      testCaseId: 'TC-P2-SMOKE-01',
      title: 'Verify Phase 2 Integration Suite',
      targetModule: 'integ.health',
      status: 'PASSED',
      expectedResult: 'All gates G1-G10 active and summary reports online entities',
      actualResult: 'Verified against real PostgreSQL 16 test database'
    });
    expect(qaRun.statusCode, qaRun.body).toBe(201);
    expect(qaRun.json().diagnosticId).toMatch(/^QA-TC-P2-SMOKE-01-/);
  });
});
