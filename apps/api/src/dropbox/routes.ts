/**
 * Isolated Whistleblower Encrypted Dropbox (`dropbox`, Phase 8, invariant).
 *
 *   POST /api/v1/dropbox/reports             public anonymous encrypted submission -> returns 256-bit receipt secret once
 *   POST /api/v1/dropbox/messages            reporter or cell exchanges AES-256-GCM two-way messages
 *   POST /api/v1/dropbox/thread              reporter fetches decrypted thread using receipt secret
 *   GET  /api/v1/dropbox/cell/reports        WHISTLE_REVIEWER cell-only decrypted inbox
 *   PATCH /api/v1/dropbox/cell/reports/:id   WHISTLE_REVIEWER updates state (isolated from district staff)
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { actorHasRole, resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { callerScope } from '../http/scope.js';
import { decryptField, encryptField, randomToken, sha256 } from '../security/crypto.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const secretField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function registerDropboxRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);


  // Scope note: the cell routes below use `callerScope`, not a record scope, on
  // purpose. `dropbox.reports` carries a `scope_level` ('DISTRICT' | 'STATE' |
  // 'NATIONAL') and no `node_id`: the cell is pod-wide and deliberately
  // isolated from district staff, so there is no per-record area to authorise
  // against. What gates these routes is the WHISTLE_REVIEWER role grant. The
  // change here is only that the node checked is now deterministic instead of
  // whichever assignment the session's UNION happened to return first.

  app.post(
    '/api/v1/dropbox/reports',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          category: z.enum(['CORRUPTION', 'RETALIATION', 'COVERUP', 'COERCION', 'OTHER']),
          scopeLevel: z.enum(['DISTRICT', 'STATE', 'NATIONAL']).default('STATE'),
          body: z.string().trim().min(10).max(15000)
        }).strict()
      }
    },
    async (req, reply) => {
      await moduleRateLimit(pools.dropbox, 'dropbox', ipBucket(ipKey, 'drop-in', req.ip), 20, 3600);
      const secret = randomToken();
      const receiptHash = sha256(secret);
      const id = await withTx(pools.dropbox, async (c) => {
        const pre = await c.query<{ id: string }>('SELECT gen_random_uuid() AS id');
        const rid = pre.rows[0]!.id;
        await c.query(
          'INSERT INTO dropbox.reports (id, receipt_hash, category, scope_level, body_enc) VALUES ($1,$2,$3,$4,$5)',
          [rid, receiptHash, req.body.category, req.body.scopeLevel, encryptField(ring, req.body.body, `dropbox.report:${rid}`)]
        );
        await writeAudit(c, 'dropbox', {
          action: 'dropbox.report.received', actorId: null, targetType: 'dropbox_report', targetId: rid,
          ip: null, detail: { category: req.body.category, scopeLevel: req.body.scopeLevel }
        });
        return rid;
      });
      void reply.status(201);
      return { id, receiptSecret: secret };
    }
  );

  app.post(
    '/api/v1/dropbox/thread',
    {
      config: { access: { kind: 'public' } },
      schema: { body: z.object({ receiptSecret: secretField }).strict() }
    },
    async (req) => {
      await moduleRateLimit(pools.dropbox, 'dropbox', ipBucket(ipKey, 'drop-read', req.ip), 60, 3600);
      const r = await query<{ id: string; category: string; scope_level: string; state: string; body_enc: string; created_at: string }>(
        pools.dropbox,
        'SELECT id, category, scope_level, state, body_enc, created_at FROM dropbox.reports WHERE receipt_hash = $1',
        [sha256(req.body.receiptSecret)]
      );
      if (!r.rows[0]) throw new AppError('NP-DROP-0001', {});
      const rep = r.rows[0];
      const msgs = await query<{ id: string; sender_kind: string; body_enc: string; created_at: string }>(
        pools.dropbox,
        'SELECT id, sender_kind, body_enc, created_at FROM dropbox.messages WHERE report_id = $1 ORDER BY created_at ASC',
        [rep.id]
      );
      return {
        id: rep.id, category: rep.category, scopeLevel: rep.scope_level, state: rep.state, createdAt: rep.created_at,
        body: decryptField(ring, rep.body_enc, `dropbox.report:${rep.id}`),
        messages: msgs.rows.map((m) => ({
          id: m.id, senderKind: m.sender_kind, body: decryptField(ring, m.body_enc, `dropbox.msg:${rep.id}`), createdAt: m.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/dropbox/messages',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          receiptSecret: secretField.optional(),
          reportId: z.string().uuid().optional(),
          body: z.string().trim().min(2).max(8000)
        }).strict()
      }
    },
    async (req, reply) => {
      await moduleRateLimit(pools.dropbox, 'dropbox', ipBucket(ipKey, 'drop-msg', req.ip), 60, 3600);
      const b = req.body;
      let resolvedRepId = b.reportId ?? '';
      let senderKind: 'REPORTER' | 'CELL' = 'REPORTER';
      let actorId: string | null = null;

      if (b.receiptSecret) {
        const found = await query<{ id: string; state: string }>(pools.dropbox, 'SELECT id, state FROM dropbox.reports WHERE receipt_hash = $1', [sha256(b.receiptSecret)]);
        if (!found.rows[0] || found.rows[0].state === 'CLOSED') throw new AppError('NP-DROP-0001', {});
        resolvedRepId = found.rows[0].id;
      } else {
        const actor = await resolveActor(req, deps);
        if (b.reportId && actorHasRole(actor, 'WHISTLE_REVIEWER')) {
          const found = await query<{ state: string }>(pools.dropbox, 'SELECT state FROM dropbox.reports WHERE id = $1', [b.reportId]);
          if (!found.rows[0] || found.rows[0].state === 'CLOSED') throw new AppError('NP-DROP-0001', { id: b.reportId });
          senderKind = 'CELL';
          actorId = actor.kind === 'STAFF' ? actor.auth.userId : null;
        } else {
          throw new AppError('NP-POL-0001', {});
        }
      }

      const mid = await withTx(pools.dropbox, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO dropbox.messages (report_id, sender_kind, body_enc) VALUES ($1,$2,$3) RETURNING id',
          [resolvedRepId, senderKind, encryptField(ring, b.body, `dropbox.msg:${resolvedRepId}`)]
        );
        await writeAudit(c, 'dropbox', {
          action: 'dropbox.message.posted', actorId, targetType: 'dropbox_report', targetId: resolvedRepId, ip: null, detail: { senderKind }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id: mid };
    }
  );

  app.get(
    '/api/v1/dropbox/cell/reports',
    { config: { access: { kind: 'feature', feature: 'dropbox.reports', action: 'view', node: (req) => callerScope(policy, req) } } },
    async () => {
      const r = await query<{ id: string; category: string; scope_level: string; body_enc: string; state: string; created_at: string }>(
        pools.dropbox,
        'SELECT id, category, scope_level, body_enc, state, created_at FROM dropbox.reports ORDER BY created_at DESC LIMIT 100'
      );
      return {
        reports: r.rows.map((x) => ({
          id: x.id, category: x.category, scopeLevel: x.scope_level, state: x.state,
          body: decryptField(ring, x.body_enc, `dropbox.report:${x.id}`), createdAt: x.created_at
        }))
      };
    }
  );

  app.patch(
    '/api/v1/dropbox/cell/reports/:id',
    {
      config: { access: { kind: 'feature', feature: 'dropbox.reports', action: 'update', node: (req) => callerScope(policy, req) } },
      schema: { params: uuidParam, body: z.object({ state: z.enum(['NEW', 'UNDER_REVIEW', 'ESCALATED_EXTERNAL', 'CLOSED']) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const r = await withTx(pools.dropbox, async (c) => {
        const u = await c.query("UPDATE dropbox.reports SET state = $2, assigned_cell = $3, updated_at = now() WHERE id = $1 AND state <> 'CLOSED'", [
          req.params.id, req.body.state, auth.userId
        ]);
        if (!u.rowCount) throw new AppError('NP-DROP-0001', { id: req.params.id });
        await writeAudit(c, 'dropbox', {
          action: 'dropbox.report.updated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'dropbox.reports',
          targetType: 'dropbox_report', targetId: req.params.id, decision: req.decision?.decision ?? null, ip: req.ip, detail: { state: req.body.state }
        });
        return true;
      });
      void r;
      return { ok: true };
    }
  );
}
