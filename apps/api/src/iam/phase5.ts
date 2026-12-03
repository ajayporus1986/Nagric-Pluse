/**
 * IAM, Phase 5.
 *
 * F35 delegation and acting charge:
 *   GET    /iam/delegations                 mine (given and received)
 *   POST   /iam/delegations                 hand one of my roles to a colleague for a period
 *   POST   /iam/delegations/:id/revoke      end it early (the delegator, or the delegate)
 * Rules: only a role you hold yourself, at the node you hold it (so never above
 * your own rank); never to someone who has delegated to you (no loops); a
 * delegated role cannot be passed on; at most 90 days; every action taken with
 * it is tagged "acting for" in the audit ledger.
 *
 * F73 passkeys (WebAuthn), as the second factor instead of the authenticator code:
 *   POST   /auth/passkeys/register/options  (signed in)  → creation options
 *   POST   /auth/passkeys/register/verify   (signed in)  → store the passkey
 *   GET    /auth/passkeys                   my passkeys
 *   DELETE /auth/passkeys/:id               remove one
 *   POST   /auth/passkeys/auth/options      (after password) → request options
 *   POST   /auth/passkeys/auth/verify       (after password) → session becomes MFA-verified
 * Clone detection: a signature counter that does not increase revokes the passkey.
 */
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse
} from '@simplewebauthn/server';
import { z } from 'zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf } from '../http/app.js';
import { bucketKey, dbRateLimit } from './rate-limit.js';
import { createSession, csrfFor, revokeSession, sessionCookieName } from './sessions.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerIamPhase5Routes(app: App, deps: AppDeps): void {
  const { pools, cfg, policy } = deps;
  const origin = cfg.PUBLIC_ORIGIN;
  const rpID = new URL(origin).hostname;
  const cookieName = sessionCookieName(cfg.COOKIE_SECURE);
  const times = { idleMinutes: cfg.SESSION_IDLE_MINUTES, absoluteHours: cfg.SESSION_ABSOLUTE_HOURS };

  // ===== F35 delegations =====================================================
  app.get('/api/v1/iam/delegations', { config: { access: { kind: 'session' } } }, async (req) => {
    const me = authOf(req).userId;
    const r = await query<{ id: string; from_user: string; to_user: string; from_name: string; to_name: string; role: string; node_id: string; starts_at: string; ends_at: string; reason: string; revoked_at: string | null }>(
      pools.iam,
      `SELECT d.id, d.from_user, d.to_user, f.display_name AS from_name, t.display_name AS to_name, d.role, d.node_id, d.starts_at, d.ends_at, d.reason, d.revoked_at
         FROM iam.delegations d JOIN iam.users f ON f.id = d.from_user JOIN iam.users t ON t.id = d.to_user
        WHERE (d.from_user = $1 OR d.to_user = $1) ORDER BY d.created_at DESC LIMIT 100`,
      [me]
    );
    return {
      delegations: r.rows.map((d) => ({
        id: d.id, direction: d.from_user === me ? 'GIVEN' : 'RECEIVED', fromName: d.from_name, toName: d.to_name, role: d.role, nodeId: d.node_id,
        startsAt: d.starts_at, endsAt: d.ends_at, reason: d.reason, revokedAt: d.revoked_at,
        active: !d.revoked_at && new Date(d.starts_at).getTime() <= Date.now() && new Date(d.ends_at).getTime() > Date.now()
      }))
    };
  });

  app.post(
    '/api/v1/iam/delegations',
    {
      config: { access: { kind: 'session' } },
      schema: {
        body: z.object({
          toUsername: z.string().trim().min(1).max(64), role: z.string().min(1).max(40), nodeId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
          startsAt: z.string().datetime(), endsAt: z.string().datetime(), reason: z.string().trim().min(5).max(500)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      // Never above your own rank: only a role you hold directly (not by delegation), at that node.
      if (!auth.assignments.some((a) => a.role === b.role && a.nodeId === b.nodeId && !a.actingFor)) throw new AppError('NP-POL-0001', { reason: 'not your own role at that node' });
      const start = new Date(b.startsAt).getTime();
      const end = new Date(b.endsAt).getTime();
      if (end <= start || end - start > 90 * 86_400_000 || end <= Date.now()) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'endsAt', message: 'after the start, in the future, at most 90 days' }] });
      }
      const to = await query<{ id: string; status: string }>(pools.iam, 'SELECT id, status FROM iam.users WHERE username = $1', [b.toUsername]);
      const target = to.rows[0];
      if (!target || target.status !== 'ACTIVE' || target.id === auth.userId) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'toUsername', message: 'not an active colleague' }] });
      const id = await withTx(pools.iam, async (c) => {
        // No loops: the delegate must not have delegated anything to you that is still running.
        const loop = await c.query('SELECT 1 FROM iam.delegations WHERE from_user = $1 AND to_user = $2 AND revoked_at IS NULL AND ends_at > now()', [target.id, auth.userId]);
        if (loop.rowCount) throw new AppError('NP-POL-0001', { reason: 'delegation loop' });
        const r = await c.query<{ id: string }>(
          'INSERT INTO iam.delegations (from_user, to_user, role, node_id, starts_at, ends_at, reason) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
          [auth.userId, target.id, b.role, b.nodeId, b.startsAt, b.endsAt, b.reason]
        );
        await writeAudit(c, 'iam', {
          action: 'iam.delegation.created', actorId: auth.userId, scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'user', targetId: target.id, ip: req.ip,
          detail: { role: b.role, startsAt: b.startsAt, endsAt: b.endsAt }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post('/api/v1/iam/delegations/:id/revoke', { config: { access: { kind: 'session' } }, schema: { params: uuidParam } }, async (req) => {
    const auth = authOf(req);
    await withTx(pools.iam, async (c) => {
      const u = await c.query('UPDATE iam.delegations SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL AND (from_user = $2 OR to_user = $2)', [req.params.id, auth.userId]);
      if (!u.rowCount) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'id', message: 'no running delegation of yours' }] });
      await writeAudit(c, 'iam', { action: 'iam.delegation.revoked', actorId: auth.userId, targetType: 'delegation', targetId: req.params.id, ip: req.ip });
    });
    return { ok: true };
  });

  // ===== F73 passkeys =========================================================
  async function saveChallenge(userId: string, purpose: 'REGISTER' | 'AUTHENTICATE', challenge: string) {
    await query(
      pools.iam,
      `INSERT INTO iam.webauthn_challenges (user_id, purpose, challenge, expires_at) VALUES ($1,$2,$3, now() + interval '5 minutes')
       ON CONFLICT (user_id, purpose) DO UPDATE SET challenge = $3, expires_at = now() + interval '5 minutes'`,
      [userId, purpose, challenge]
    );
  }
  async function takeChallenge(userId: string, purpose: 'REGISTER' | 'AUTHENTICATE'): Promise<string> {
    const r = await query<{ challenge: string }>(pools.iam, 'DELETE FROM iam.webauthn_challenges WHERE user_id = $1 AND purpose = $2 AND expires_at > now() RETURNING challenge', [userId, purpose]);
    if (!r.rows[0]) throw new AppError('NP-MFA-0003', { reason: 'no passkey challenge' });
    return r.rows[0].challenge;
  }

  app.post('/api/v1/auth/passkeys/register/options', { config: { access: { kind: 'session' } } }, async (req) => {
    const auth = authOf(req);
    const existing = await query<{ credential_id: string }>(pools.iam, 'SELECT credential_id FROM iam.passkeys WHERE user_id = $1 AND revoked_at IS NULL', [auth.userId]);
    const opts = await generateRegistrationOptions({
      rpName: 'Nagrik Pulse', rpID, userName: auth.username, userDisplayName: auth.displayName, userID: new TextEncoder().encode(auth.userId),
      attestationType: 'none', excludeCredentials: existing.rows.map((x) => ({ id: x.credential_id })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' }
    });
    await saveChallenge(auth.userId, 'REGISTER', opts.challenge);
    return opts;
  });

  app.post(
    '/api/v1/auth/passkeys/register/verify',
    { config: { access: { kind: 'session' } }, schema: { body: z.object({ name: z.string().trim().min(1).max(60), response: z.record(z.string(), z.unknown()) }).strict() } },
    async (req, reply) => {
      const auth = authOf(req);
      const expectedChallenge = await takeChallenge(auth.userId, 'REGISTER');
      let v;
      try {
        v = await verifyRegistrationResponse({ response: req.body.response as never, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
      } catch (e) {
        throw new AppError('NP-MFA-0003', { reason: (e as Error).message.slice(0, 120) });
      }
      if (!v.verified || !v.registrationInfo) throw new AppError('NP-MFA-0003', { reason: 'registration not verified' });
      const cred = v.registrationInfo.credential;
      const id = await withTx(pools.iam, async (c) => {
        const r = await c.query<{ id: string }>(
          'INSERT INTO iam.passkeys (user_id, credential_id, public_key, counter, transports, name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [auth.userId, cred.id, Buffer.from(cred.publicKey), cred.counter, cred.transports ?? [], req.body.name]
        );
        await writeAudit(c, 'iam', { action: 'iam.passkey.registered', actorId: auth.userId, targetType: 'passkey', targetId: r.rows[0]!.id, ip: req.ip });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.get('/api/v1/auth/passkeys', { config: { access: { kind: 'session' } } }, async (req) => {
    const r = await query<{ id: string; name: string; created_at: string; last_used_at: string | null; revoked_at: string | null; revoke_reason: string | null }>(
      pools.iam, 'SELECT id, name, created_at, last_used_at, revoked_at, revoke_reason FROM iam.passkeys WHERE user_id = $1 ORDER BY created_at', [authOf(req).userId]
    );
    return { passkeys: r.rows.map((p) => ({ id: p.id, name: p.name, createdAt: p.created_at, lastUsedAt: p.last_used_at, revokedAt: p.revoked_at, revokeReason: p.revoke_reason })) };
  });

  app.delete('/api/v1/auth/passkeys/:id', { config: { access: { kind: 'session' } }, schema: { params: uuidParam } }, async (req) => {
    const auth = authOf(req);
    await withTx(pools.iam, async (c) => {
      const u = await c.query("UPDATE iam.passkeys SET revoked_at = now(), revoke_reason = 'user' WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL", [req.params.id, auth.userId]);
      if (!u.rowCount) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'id', message: 'not your passkey' }] });
      await writeAudit(c, 'iam', { action: 'iam.passkey.removed', actorId: auth.userId, targetType: 'passkey', targetId: req.params.id, ip: req.ip });
    });
    return { ok: true };
  });

  app.post('/api/v1/auth/passkeys/auth/options', { config: { access: { kind: 'session', allowIncomplete: true } } }, async (req) => {
    const auth = authOf(req);
    if (auth.mustChangePassword) throw new AppError('NP-AUTH-0005');
    const r = await query<{ credential_id: string; transports: string[] }>(pools.iam, 'SELECT credential_id, transports FROM iam.passkeys WHERE user_id = $1 AND revoked_at IS NULL', [auth.userId]);
    if (!r.rows.length) throw new AppError('NP-MFA-0002', { reason: 'no passkey' });
    const opts = await generateAuthenticationOptions({
      rpID, userVerification: 'required', allowCredentials: r.rows.map((x) => ({ id: x.credential_id, transports: x.transports as never }))
    });
    await saveChallenge(auth.userId, 'AUTHENTICATE', opts.challenge);
    return opts;
  });

  app.post(
    '/api/v1/auth/passkeys/auth/verify',
    { config: { access: { kind: 'session', allowIncomplete: true } }, schema: { body: z.object({ response: z.record(z.string(), z.unknown()) }).strict() } },
    async (req: FastifyRequest<{ Body: { response: Record<string, unknown> } }>, reply: FastifyReply) => {
      const auth = authOf(req);
      if (auth.mustChangePassword) throw new AppError('NP-AUTH-0005');
      await dbRateLimit(pools.iam, bucketKey('mfa', auth.userId), 5, 300);
      const credId = String(req.body.response.id ?? '');
      const pk = await query<{ id: string; public_key: Buffer; counter: string; transports: string[] }>(
        pools.iam, 'SELECT id, public_key, counter, transports FROM iam.passkeys WHERE user_id = $1 AND credential_id = $2 AND revoked_at IS NULL', [auth.userId, credId]
      );
      const p = pk.rows[0];
      if (!p) throw new AppError('NP-MFA-0003', { reason: 'unknown passkey' });
      const expectedChallenge = await takeChallenge(auth.userId, 'AUTHENTICATE');
      let v;
      try {
        v = await verifyAuthenticationResponse({
          response: req.body.response as never, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
          credential: { id: credId, publicKey: new Uint8Array(p.public_key), counter: Number(p.counter), transports: p.transports as never }
        });
      } catch (e) {
        const msg = (e as Error).message;
        // The library refuses a counter that did not increase: a cloned authenticator. Cut it off.
        if (/counter/i.test(msg)) {
          await withTx(pools.iam, async (c) => {
            await c.query("UPDATE iam.passkeys SET revoked_at = now(), revoke_reason = 'clone_suspected' WHERE id = $1", [p.id]);
            await writeAudit(c, 'iam', { action: 'iam.passkey.clone_suspected', actorId: auth.userId, targetType: 'passkey', targetId: p.id, ip: req.ip });
          });
        }
        throw new AppError('NP-MFA-0003', { reason: msg.slice(0, 120) });
      }
      if (!v.verified) throw new AppError('NP-MFA-0003', { reason: 'not verified' });
      const { token } = await withTx(pools.iam, async (c) => {
        await c.query('UPDATE iam.passkeys SET counter = $2, last_used_at = now() WHERE id = $1', [p.id, v.authenticationInfo.newCounter]);
        await revokeSession(c, auth.sessionId, 'mfa_upgrade');
        const s = await createSession(c, auth.userId, { ...times, mfaVerified: true, ip: req.ip, userAgent: req.headers['user-agent']?.slice(0, 300) ?? null });
        await writeAudit(c, 'iam', { action: 'iam.mfa.verified', actorId: auth.userId, ip: req.ip, targetType: 'session', targetId: s.sessionId, detail: { method: 'passkey' } });
        return s;
      });
      void reply.setCookie(cookieName, token, { path: '/', httpOnly: true, sameSite: 'strict', secure: cfg.COOKIE_SECURE, maxAge: cfg.SESSION_ABSOLUTE_HOURS * 3600 });
      return { csrfToken: csrfFor(token), next: 'READY' as const };
    }
  );
}
