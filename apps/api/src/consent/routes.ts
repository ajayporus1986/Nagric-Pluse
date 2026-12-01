/**
 * Consent and data rights (Phase 5, spec F12; DPDP Act, 2023).
 *
 * Citizen (signed in):
 *   GET  /privacy/notice                 current privacy notice (public)
 *   GET  /privacy/consents               my consent per purpose
 *   PUT  /privacy/consents               give or withdraw consent, against the notice version I read
 *   GET  /privacy/export                 everything held about me (right of access), logged as a completed request
 *   POST /privacy/requests               correction, erasure, nominee, or a grievance to the DPO
 *   GET  /privacy/requests               my requests and their outcome
 * Anonymous filer (receipt secret):
 *   POST /privacy/receipt/export         what is held for that complaint
 *   POST /privacy/receipt/erase          erase its text and files now (nothing else identifies them)
 * DPO:
 *   GET  /privacy/dsr?nodeId=&status=    queue with due dates
 *   POST /privacy/dsr/:id/decide         approve (erasure is then carried out) or reject, with reasons
 *   POST /privacy/notices                publish a new notice version
 * Complaints about the platform (F18), never routed to an office:
 *   POST /platform-complaints            anyone (signed in or not)
 *   GET  /platform-complaints/mine       a signed-in citizen's own, with answers
 *   GET  /platform-complaints?nodeId=    operator / DPO queue
 *   POST /platform-complaints/:id/answer answer and close
 *
 * Erasure crypto-shreds: the mobile number is replaced, sessions revoked,
 * complaint text replaced, media keys destroyed. What remains (area, service,
 * dates, statuses, scrubbed title) cannot identify the person and keeps the
 * public record of how offices performed.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { resolveActor } from '../http/actor.js';
import { bucketKey } from '../iam/rate-limit.js';
import { mobileAad } from '../citizen/routes.js';
import { decryptField, encryptField, sha256 } from '../security/crypto.js';
import { eraseMedia } from '../media/routes.js';
import { scrubPersonalData } from '../intake/scrub.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const secretBody = z.object({ secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
const ERASED_TEXT = '[erased at the request of the person who filed it]';
type Purpose = { code: string; required: boolean; en: string; hi: string };

export function registerConsentRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring, cfg } = deps;

  async function notice() {
    const r = await query<{ version: number; text_en: string; text_hi: string; purposes: Purpose[]; published_at: string }>(
      pools.consent, 'SELECT version, text_en, text_hi, purposes, published_at FROM consent.notices ORDER BY version DESC LIMIT 1'
    );
    if (!r.rows[0]) throw new AppError('NP-CONSENT-0001', {});
    return r.rows[0];
  }
  async function citizenOf(req: Parameters<typeof resolveActor>[0]) {
    const a = await resolveActor(req, deps);
    if (a.kind !== 'CITIZEN') throw new AppError('NP-CIT-0008', {});
    return a.citizen.citizenId;
  }

  app.get('/api/v1/privacy/notice', { config: { access: { kind: 'public' } } }, async () => {
    const n = await notice();
    return { version: n.version, textEn: n.text_en, textHi: n.text_hi, purposes: n.purposes, publishedAt: n.published_at };
  });

  app.get('/api/v1/privacy/consents', { config: { access: { kind: 'public' } } }, async (req) => {
    const me = await citizenOf(req);
    const n = await notice();
    const r = await query<{ purpose: string; granted: boolean; notice_version: number; created_at: string }>(
      pools.consent,
      'SELECT DISTINCT ON (purpose) purpose, granted, notice_version, created_at FROM consent.records WHERE citizen_id = $1 ORDER BY purpose, id DESC',
      [me]
    );
    const byCode = new Map(r.rows.map((x) => [x.purpose, x]));
    return {
      noticeVersion: n.version,
      consents: n.purposes.map((p) => {
        const x = byCode.get(p.code);
        return { code: p.code, required: p.required, en: p.en, hi: p.hi, granted: x?.granted ?? null, givenAt: x?.created_at ?? null, onNoticeVersion: x?.notice_version ?? null };
      })
    };
  });

  app.put(
    '/api/v1/privacy/consents',
    { config: { access: { kind: 'public' } }, schema: { body: z.object({ noticeVersion: z.number().int(), decisions: z.record(z.string(), z.boolean()) }).strict() } },
    async (req) => {
      const me = await citizenOf(req);
      const n = await notice();
      if (req.body.noticeVersion !== n.version) throw new AppError('NP-CONSENT-0006', { current: n.version });
      const codes = new Set(n.purposes.map((p) => p.code));
      for (const k of Object.keys(req.body.decisions)) if (!codes.has(k)) throw new AppError('NP-CONSENT-0002', { purpose: k });
      await withTx(pools.consent, async (c) => {
        for (const [purpose, granted] of Object.entries(req.body.decisions)) {
          await c.query('INSERT INTO consent.records (citizen_id, purpose, granted, notice_version) VALUES ($1,$2,$3,$4)', [me, purpose, granted, n.version]);
        }
        await writeAudit(c, 'consent', { action: 'consent.recorded', actorId: me, targetType: 'citizen', targetId: me, ip: req.ip, detail: { noticeVersion: n.version, decisions: req.body.decisions } });
      });
      return { ok: true };
    }
  );

  /** Everything held about a citizen, in one document (right of access). */
  async function exportFor(citizenId: string) {
    const c = await query<{ id: string; mobile_number_enc: string; display_name: string | null; preferred_locale: string; status: string; created_at: string }>(
      pools.consent, 'SELECT id, mobile_number_enc, display_name, preferred_locale, status, created_at FROM citizen.citizens WHERE id = $1', [citizenId]
    );
    const me = c.rows[0]!;
    const g = await query<{ id: string; reference_code: string; node_id: string; subject: string; description: string; status: string; created_at: string }>(
      pools.consent, 'SELECT id, reference_code, node_id, subject, description, status, created_at FROM intake.grievances WHERE citizen_id = $1 ORDER BY created_at', [citizenId]
    );
    const ev = await query<{ grievance_id: string; to_status: string; created_at: string }>(
      pools.consent, 'SELECT grievance_id, to_status, created_at FROM intake.grievance_events WHERE grievance_id = ANY($1::uuid[]) ORDER BY created_at', [g.rows.map((x) => x.id)]
    );
    const m = await query<{ id: string; grievance_id: string | null; purpose: string; mime: string; size: number | null; status: string; created_at: string }>(
      pools.consent, `SELECT id, grievance_id, purpose, mime, size, status, created_at FROM media.objects WHERE owner_kind = 'CITIZEN' AND owner_id = $1`, [citizenId]
    );
    const a = await query<{ id: string; grievance_id: string; level: number; status: string; grounds: string; created_at: string }>(
      pools.consent, 'SELECT id, grievance_id, level, status, grounds, created_at FROM appeal.appeals WHERE citizen_id = $1', [citizenId]
    );
    const cons = await query<{ purpose: string; granted: boolean; notice_version: number; created_at: string }>(
      pools.consent, 'SELECT purpose, granted, notice_version, created_at FROM consent.records WHERE citizen_id = $1 ORDER BY id', [citizenId]
    );
    let mobile: string | null = null;
    try { mobile = me.status === 'ACTIVE' ? decryptField(ring, me.mobile_number_enc, mobileAad(me.id)) : null; } catch { mobile = null; }
    return {
      generatedAt: new Date().toISOString(),
      profile: { mobile, displayName: me.display_name, preferredLocale: me.preferred_locale, registeredAt: me.created_at },
      complaints: g.rows.map((x) => ({
        referenceCode: x.reference_code, area: policy.node(x.node_id).nameEn, subject: x.subject, description: x.description, status: x.status, filedAt: x.created_at,
        history: ev.rows.filter((e) => e.grievance_id === x.id).map((e) => ({ status: e.to_status, at: e.created_at }))
      })),
      files: m.rows.map((x) => ({ id: x.id, purpose: x.purpose, type: x.mime, size: x.size, status: x.status, uploadedAt: x.created_at })),
      appeals: a.rows.map((x) => ({ level: x.level, status: x.status, grounds: x.grounds, filedAt: x.created_at })),
      consents: cons.rows.map((x) => ({ purpose: x.purpose, granted: x.granted, noticeVersion: x.notice_version, at: x.created_at })),
      sharedWith: 'The government office responsible for each complaint and the officers who supervise it. Never sold, never used for campaign targeting.'
    };
  }

  const dueAt = () => new Date(Date.now() + cfg.DSR_DUE_DAYS * 86_400_000);

  app.get('/api/v1/privacy/export', { config: { access: { kind: 'public' } } }, async (req) => {
    const me = await citizenOf(req);
    await moduleRateLimit(pools.consent, 'consent', bucketKey('dsr-export', me), 10, 86_400);
    const data = await exportFor(me);
    await withTx(pools.consent, async (c) => {
      await c.query(`INSERT INTO consent.dsr_requests (citizen_id, kind, status, due_at, outcome, decided_at) VALUES ($1, 'ACCESS', 'DONE', now(), 'export provided', now())`, [me]);
      await writeAudit(c, 'consent', { action: 'dsr.access.provided', actorId: me, targetType: 'citizen', targetId: me, ip: req.ip });
    });
    return data;
  });

  app.post(
    '/api/v1/privacy/requests',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          kind: z.enum(['CORRECTION', 'ERASURE', 'NOMINEE', 'GRIEVANCE']),
          detail: z.string().trim().max(4000).optional(),
          nominee: z.object({ name: z.string().trim().min(2).max(200), mobile: z.string().regex(/^[6-9]\d{9}$/) }).strict().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const me = await citizenOf(req);
      const b = req.body;
      if (b.kind === 'NOMINEE' && !b.nominee) throw new AppError('NP-VAL-0001', { field: 'nominee' });
      if ((b.kind === 'CORRECTION' || b.kind === 'GRIEVANCE') && !b.detail) throw new AppError('NP-VAL-0001', { field: 'detail' });
      const id = await withTx(pools.consent, async (c) => {
        if (b.kind !== 'NOMINEE') {
          const open = await c.query("SELECT 1 FROM consent.dsr_requests WHERE citizen_id = $1 AND kind = $2 AND status = 'OPEN'", [me, b.kind]);
          if (open.rowCount) throw new AppError('NP-CONSENT-0005', {});
        }
        const rid = (await c.query<{ id: string }>('SELECT gen_random_uuid() AS id')).rows[0]!.id;
        // A nominee is recorded at once (encrypted); everything else goes to the DPO with a due date.
        const nominee = b.nominee ? encryptField(ring, JSON.stringify(b.nominee), `consent.dsr.nominee:${rid}`) : null;
        await c.query(
          `INSERT INTO consent.dsr_requests (id, citizen_id, kind, detail, nominee_enc, status, due_at, outcome, decided_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [rid, me, b.kind, b.detail ?? null, nominee, b.kind === 'NOMINEE' ? 'DONE' : 'OPEN', dueAt(), b.kind === 'NOMINEE' ? 'nominee recorded' : null, b.kind === 'NOMINEE' ? new Date() : null]
        );
        await writeAudit(c, 'consent', { action: 'dsr.requested', actorId: me, targetType: 'dsr', targetId: rid, ip: req.ip, detail: { kind: b.kind } });
        return rid;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.get('/api/v1/privacy/requests', { config: { access: { kind: 'public' } } }, async (req) => {
    const me = await citizenOf(req);
    const r = await query<{ id: string; kind: string; status: string; due_at: string; outcome: string | null; created_at: string; decided_at: string | null }>(
      pools.consent, 'SELECT id, kind, status, due_at, outcome, created_at, decided_at FROM consent.dsr_requests WHERE citizen_id = $1 ORDER BY created_at DESC', [me]
    );
    return { requests: r.rows.map((x) => ({ id: x.id, kind: x.kind, status: x.status, dueAt: x.due_at, outcome: x.outcome, createdAt: x.created_at, decidedAt: x.decided_at })) };
  });

  // ----- receipt holders (anonymous filings) --------------------------------
  async function byReceipt(secret: string) {
    const r = await query<{ id: string; reference_code: string; node_id: string; subject: string; description: string; status: string; created_at: string }>(
      pools.consent, 'SELECT id, reference_code, node_id, subject, description, status, created_at FROM intake.grievances WHERE receipt_hash = $1', [sha256(secret)]
    );
    if (!r.rows[0]) throw new AppError('NP-INTAKE-0008', {});
    return r.rows[0];
  }
  app.post('/api/v1/privacy/receipt/export', { config: { access: { kind: 'public' } }, schema: { body: secretBody } }, async (req) => {
    await moduleRateLimit(pools.consent, 'consent', bucketKey('dsr-receipt-ip', req.ip), 30, 3600);
    const g = await byReceipt(req.body.secret);
    const m = await query<{ id: string; mime: string; size: number | null; status: string }>(pools.consent, 'SELECT id, mime, size, status FROM media.objects WHERE grievance_id = $1', [g.id]);
    return {
      complaint: { referenceCode: g.reference_code, area: policy.node(g.node_id).nameEn, subject: g.subject, description: g.description, status: g.status, filedAt: g.created_at },
      files: m.rows, heldAboutYou: 'Nothing else: no name, mobile number or IP address was kept for this complaint.'
    };
  });
  app.post('/api/v1/privacy/receipt/erase', { config: { access: { kind: 'public' } }, schema: { body: secretBody } }, async (req) => {
    await moduleRateLimit(pools.consent, 'consent', bucketKey('dsr-receipt-ip', req.ip), 30, 3600);
    const g = await byReceipt(req.body.secret);
    const media = await query<{ id: string }>(pools.consent, "SELECT id FROM media.objects WHERE grievance_id = $1 AND status <> 'ERASED'", [g.id]);
    await withTx(pools.consent, async (c) => {
      await c.query('UPDATE intake.grievances SET description = $2, subject = $3 WHERE id = $1', [g.id, ERASED_TEXT, scrubPersonalData(g.subject).scrubbed]);
      await c.query(`INSERT INTO consent.dsr_requests (receipt_hash, kind, status, due_at, outcome, decided_at) VALUES ($1, 'ERASURE', 'DONE', now(), 'complaint text and files erased', now())`, [sha256(req.body.secret)]);
      await writeAudit(c, 'consent', { action: 'dsr.erasure.receipt', actorId: null, targetType: 'grievance', targetId: g.id, ip: null, detail: { files: media.rows.length } });
    });
    await eraseMedia(pools, cfg.MEDIA_DIR, ring, media.rows.map((x) => x.id));
    return { ok: true, filesErased: media.rows.length };
  });

  // ----- DPO -----------------------------------------------------------------
  app.get(
    '/api/v1/privacy/dsr',
    {
      config: { access: { kind: 'feature', feature: 'consent.requests', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/), status: z.enum(['OPEN', 'DONE', 'REJECTED']).optional() }).strict() }
    },
    async (req) => {
      const r = await query<{ id: string; kind: string; status: string; detail: string | null; due_at: string; outcome: string | null; created_at: string; anonymous: boolean }>(
        pools.consent,
        `SELECT id, kind, status, detail, due_at, outcome, created_at, citizen_id IS NULL AS anonymous FROM consent.dsr_requests
          WHERE ($1::text IS NULL OR status = $1) ORDER BY (status = 'OPEN') DESC, due_at LIMIT 500`,
        [req.query.status ?? null]
      );
      return { requests: r.rows.map((x) => ({ id: x.id, kind: x.kind, status: x.status, detail: x.detail, dueAt: x.due_at, outcome: x.outcome, createdAt: x.created_at, anonymous: x.anonymous, overdue: x.status === 'OPEN' && new Date(x.due_at).getTime() < Date.now() })) };
    }
  );

  /** Erasure of a citizen: identity replaced, sessions revoked, complaint text replaced, files crypto-shredded. */
  async function eraseCitizen(citizenId: string, dpoId: string, ip: string): Promise<{ complaints: number; files: number }> {
    const media = await query<{ id: string }>(pools.consent, `SELECT id FROM media.objects WHERE owner_kind = 'CITIZEN' AND owner_id = $1 AND status <> 'ERASED'`, [citizenId]);
    const out = await withTx(pools.consent, async (c) => {
      await c.query(
        `UPDATE citizen.citizens SET mobile_hash = $2, mobile_number_enc = $3, display_name = NULL, status = 'DISABLED' WHERE id = $1`,
        [citizenId, randomBytes(32), encryptField(ring, 'ERASED', mobileAad(citizenId))]
      );
      await c.query("UPDATE citizen.sessions SET revoked_at = now(), revoke_reason = 'data erased' WHERE citizen_id = $1 AND revoked_at IS NULL", [citizenId]);
      const g = await c.query<{ id: string; subject: string }>('SELECT id, subject FROM intake.grievances WHERE citizen_id = $1', [citizenId]);
      for (const x of g.rows) await c.query('UPDATE intake.grievances SET description = $2, subject = $3 WHERE id = $1', [x.id, ERASED_TEXT, scrubPersonalData(x.subject).scrubbed]);
      await writeAudit(c, 'consent', { action: 'dsr.erasure.executed', actorId: dpoId, featureCode: 'consent.requests', targetType: 'citizen', targetId: citizenId, ip, detail: { complaints: g.rows.length, files: media.rows.length } });
      return g.rows.length;
    });
    await eraseMedia(pools, cfg.MEDIA_DIR, ring, media.rows.map((x) => x.id));
    return { complaints: out, files: media.rows.length };
  }

  app.post(
    '/api/v1/privacy/dsr/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'consent.requests', action: 'update', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { params: uuidParam, querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional() }).strict(), body: z.object({ approve: z.boolean(), outcome: z.string().trim().min(3).max(4000) }).strict() }
    },
    async (req) => {
      const auth = req.auth!;
      const r = await query<{ id: string; kind: string; status: string; citizen_id: string | null }>(pools.consent, 'SELECT id, kind, status, citizen_id FROM consent.dsr_requests WHERE id = $1', [req.params.id]);
      const d = r.rows[0];
      if (!d) throw new AppError('NP-CONSENT-0003', {});
      if (d.status !== 'OPEN') throw new AppError('NP-CONSENT-0004', {});
      let result: object = {};
      if (req.body.approve && d.kind === 'ERASURE' && d.citizen_id) result = await eraseCitizen(d.citizen_id, auth.userId, req.ip);
      await withTx(pools.consent, async (c) => {
        const u = await c.query("UPDATE consent.dsr_requests SET status = $2, outcome = $3, decided_by = $4, decided_at = now() WHERE id = $1 AND status = 'OPEN'", [d.id, req.body.approve ? 'DONE' : 'REJECTED', req.body.outcome, auth.userId]);
        if (!u.rowCount) throw new AppError('NP-CONSENT-0004', {});
        await writeAudit(c, 'consent', { action: 'dsr.decided', actorId: auth.userId, featureCode: 'consent.requests', targetType: 'dsr', targetId: d.id, ip: req.ip, detail: { kind: d.kind, approve: req.body.approve } });
      });
      return { status: req.body.approve ? 'DONE' : 'REJECTED', ...result };
    }
  );

  app.post(
    '/api/v1/privacy/notices',
    {
      config: { access: { kind: 'feature', feature: 'consent.notices', action: 'create', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional() }).strict(),
        body: z.object({
          textEn: z.string().trim().min(50).max(20000), textHi: z.string().trim().min(50).max(20000),
          purposes: z.array(z.object({ code: z.string().regex(/^[A-Z][A-Z_]{2,40}$/), required: z.boolean(), en: z.string().min(3).max(300), hi: z.string().min(3).max(300) }).strict()).min(1).max(20)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = req.auth!;
      const v = await withTx(pools.consent, async (c) => {
        const next = (await c.query<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM consent.notices')).rows[0]!.v;
        await c.query('INSERT INTO consent.notices (version, text_en, text_hi, purposes, published_by) VALUES ($1,$2,$3,$4,$5)', [next, req.body.textEn, req.body.textHi, JSON.stringify(req.body.purposes), auth.userId]);
        await writeAudit(c, 'consent', { action: 'consent.notice.published', actorId: auth.userId, featureCode: 'consent.notices', targetType: 'notice', targetId: String(next), ip: req.ip });
        return next;
      });
      void reply.status(201);
      return { version: v };
    }
  );

  // ----- F18 complaints about the platform ----------------------------------
  app.post(
    '/api/v1/platform-complaints',
    { config: { access: { kind: 'public' } }, schema: { body: z.object({ category: z.enum(['BUG', 'ACCESS', 'MISUSE', 'PRIVACY', 'OTHER']), text: z.string().trim().min(10).max(4000) }).strict() } },
    async (req, reply) => {
      const a = await resolveActor(req, deps);
      await moduleRateLimit(pools.consent, 'consent', bucketKey('platform-complaint-ip', req.ip), 10, 3600);
      const citizenId = a.kind === 'CITIZEN' ? a.citizen.citizenId : null;
      const id = await withTx(pools.consent, async (c) => {
        const r = await c.query<{ id: string }>('INSERT INTO consent.platform_complaints (citizen_id, category, text) VALUES ($1,$2,$3) RETURNING id', [citizenId, req.body.category, req.body.text]);
        await writeAudit(c, 'consent', { action: 'platform_complaint.filed', actorId: citizenId, targetType: 'platform_complaint', targetId: r.rows[0]!.id, ip: citizenId ? req.ip : null, detail: { category: req.body.category } });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );
  app.get('/api/v1/platform-complaints/mine', { config: { access: { kind: 'public' } } }, async (req) => {
    const me = await citizenOf(req);
    const r = await query<{ id: string; category: string; text: string; status: string; response: string | null; created_at: string; answered_at: string | null }>(
      pools.consent, 'SELECT id, category, text, status, response, created_at, answered_at FROM consent.platform_complaints WHERE citizen_id = $1 ORDER BY created_at DESC', [me]
    );
    return { complaints: r.rows.map((x) => ({ id: x.id, category: x.category, text: x.text, status: x.status, response: x.response, createdAt: x.created_at, answeredAt: x.answered_at })) };
  });
  app.get(
    '/api/v1/platform-complaints',
    {
      config: { access: { kind: 'feature', feature: 'consent.platform_complaints', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/), status: z.enum(['OPEN', 'ANSWERED', 'CLOSED']).optional() }).strict() }
    },
    async (req) => {
      const r = await query<{ id: string; category: string; text: string; status: string; response: string | null; created_at: string; signed_in: boolean }>(
        pools.consent,
        `SELECT id, category, text, status, response, created_at, citizen_id IS NOT NULL AS signed_in FROM consent.platform_complaints
          WHERE ($1::text IS NULL OR status = $1) ORDER BY (status = 'OPEN') DESC, created_at LIMIT 500`,
        [req.query.status ?? null]
      );
      return { complaints: r.rows.map((x) => ({ id: x.id, category: x.category, text: x.text, status: x.status, response: x.response, createdAt: x.created_at, signedIn: x.signed_in })) };
    }
  );
  app.post(
    '/api/v1/platform-complaints/:id/answer',
    {
      config: { access: { kind: 'feature', feature: 'consent.platform_complaints', action: 'update', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { params: uuidParam, querystring: z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional() }).strict(), body: z.object({ response: z.string().trim().min(3).max(4000), close: z.boolean().default(true) }).strict() }
    },
    async (req) => {
      const auth = req.auth!;
      await withTx(pools.consent, async (c) => {
        const u = await c.query(
          "UPDATE consent.platform_complaints SET response = $2, status = $3, answered_by = $4, answered_at = now() WHERE id = $1 AND status <> 'CLOSED'",
          [req.params.id, req.body.response, req.body.close ? 'CLOSED' : 'ANSWERED', auth.userId]
        );
        if (!u.rowCount) throw new AppError('NP-CONSENT-0007', {});
        await writeAudit(c, 'consent', { action: 'platform_complaint.answered', actorId: auth.userId, featureCode: 'consent.platform_complaints', targetType: 'platform_complaint', targetId: req.params.id, ip: req.ip });
      });
      return { ok: true };
    }
  );

  // ----- F116 compliance desk -------------------------------------------------
  const nodeQ = z.object({ nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/) });
  app.post(
    '/api/v1/compliance/orders',
    {
      config: { access: { kind: 'feature', feature: 'consent.compliance', action: 'update', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: nodeQ.strict(),
        body: z.object({
          kind: z.enum(['TAKEDOWN', 'INFORMATION', 'BLOCKING', 'PRESERVATION']), issuingAuthority: z.string().trim().min(3).max(300),
          legalBasis: z.string().trim().min(3).max(500), referenceNo: z.string().trim().min(1).max(200), targetRef: z.string().trim().min(1).max(500),
          receivedAt: z.string().datetime(), dueAt: z.string().datetime(), gag: z.boolean().default(false)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = req.auth!;
      const b = req.body;
      if (new Date(b.dueAt) <= new Date(b.receivedAt)) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'dueAt', message: 'after receipt' }] });
      const id = await withTx(pools.consent, async (c) => {
        const ch = await c.query<{ v: number }>('SELECT max(version) AS v FROM platform.charter_versions');
        const r = await c.query<{ id: string }>(
          `INSERT INTO consent.legal_orders (kind, issuing_authority, legal_basis, reference_no, target_ref, received_at, due_at, gag, charter_version, recorded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [b.kind, b.issuingAuthority, b.legalBasis, b.referenceNo, b.targetRef, b.receivedAt, b.dueAt, b.gag, ch.rows[0]!.v, auth.userId]
        );
        await writeAudit(c, 'consent', { action: 'compliance.order.recorded', actorId: auth.userId, featureCode: 'consent.compliance', targetType: 'legal_order', targetId: r.rows[0]!.id, ip: req.ip, detail: { kind: b.kind, referenceNo: b.referenceNo } });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );
  app.get(
    '/api/v1/compliance/orders',
    {
      config: { access: { kind: 'feature', feature: 'consent.compliance', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: nodeQ.extend({ status: z.enum(['RECEIVED', 'COMPLIED', 'PARTLY_COMPLIED', 'CHALLENGED', 'REJECTED']).optional() }).strict() }
    },
    async (req) => {
      const r = await query<{ id: string; kind: string; issuing_authority: string; legal_basis: string; reference_no: string; target_ref: string; received_at: string; due_at: string; gag: boolean; status: string; action_note: string | null; counter_notice: string | null; decided_at: string | null }>(
        pools.consent,
        `SELECT id, kind, issuing_authority, legal_basis, reference_no, target_ref, received_at, due_at, gag, status, action_note, counter_notice, decided_at
           FROM consent.legal_orders WHERE ($1::text IS NULL OR status = $1) ORDER BY (status = 'RECEIVED') DESC, due_at LIMIT 500`,
        [req.query.status ?? null]
      );
      return {
        orders: r.rows.map((o) => ({
          id: o.id, kind: o.kind, issuingAuthority: o.issuing_authority, legalBasis: o.legal_basis, referenceNo: o.reference_no, targetRef: o.target_ref,
          receivedAt: o.received_at, dueAt: o.due_at, gag: o.gag, status: o.status, actionNote: o.action_note, counterNotice: o.counter_notice, decidedAt: o.decided_at,
          overdue: o.status === 'RECEIVED' && new Date(o.due_at).getTime() < Date.now()
        }))
      };
    }
  );
  app.post(
    '/api/v1/compliance/orders/:id/outcome',
    {
      config: { access: { kind: 'feature', feature: 'consent.compliance', action: 'update', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        params: uuidParam, querystring: nodeQ.strict(),
        body: z.object({ status: z.enum(['COMPLIED', 'PARTLY_COMPLIED', 'CHALLENGED', 'REJECTED']), actionNote: z.string().trim().min(3).max(4000), counterNotice: z.string().trim().max(4000).optional() }).strict()
      }
    },
    async (req) => {
      const auth = req.auth!;
      await withTx(pools.consent, async (c) => {
        const u = await c.query(
          "UPDATE consent.legal_orders SET status = $2, action_note = $3, counter_notice = $4, decided_by = $5, decided_at = now() WHERE id = $1 AND status = 'RECEIVED' RETURNING id",
          [req.params.id, req.body.status, req.body.actionNote, req.body.counterNotice ?? null, auth.userId]
        );
        if (!u.rowCount) {
          const e = await c.query('SELECT 1 FROM consent.legal_orders WHERE id = $1', [req.params.id]);
          throw new AppError(e.rowCount ? 'NP-CONSENT-0009' : 'NP-CONSENT-0008', {});
        }
        await writeAudit(c, 'consent', { action: 'compliance.order.outcome', actorId: auth.userId, featureCode: 'consent.compliance', targetType: 'legal_order', targetId: req.params.id, ip: req.ip, detail: { status: req.body.status } });
      });
      return { ok: true };
    }
  );
  // Public monthly compliance report: counts only, never targets or references.
  app.get(
    '/api/v1/public/compliance-report',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict() } },
    async (req) => {
      const r = await query<{ kind: string; status: string; n: number; on_time: number }>(
        pools.consent,
        `SELECT kind, status, count(*)::int AS n, count(*) FILTER (WHERE decided_at IS NOT NULL AND decided_at <= due_at)::int AS on_time
           FROM consent.legal_orders WHERE to_char(received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = $1 GROUP BY kind, status ORDER BY kind, status`,
        [req.query.month]
      );
      return { month: req.query.month, rows: r.rows.map((x) => ({ kind: x.kind, status: x.status, count: x.n, decidedOnTime: x.on_time })) };
    }
  );
}
