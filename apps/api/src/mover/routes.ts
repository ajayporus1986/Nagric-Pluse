/**
 * Data Mover & Federation routes (`mover`, Phase 6, spec F79 / M2–M10).
 *
 *   POST /api/v1/mover/movements                   create & seal an outbound movement envelope
 *   GET  /api/v1/mover/movements/:id               inspect movement status & lineage
 *   GET  /api/v1/mover/dead-letters                list dead-letter failures
 *   POST /api/v1/mover/dead-letters/:id/replay     dual-control dead-letter replay (2 distinct operators)
 *   POST /api/v1/mover/inbound                     verified inter-pod/hub envelope receiver (public, Ed25519 verified)
 */
import { createHash, createPrivateKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';
import { callerScope } from '../http/scope.js';
import { encryptEnvelope, verifyEnvelopeSignature } from './envelope.js';
import { keyIdOf } from '../audit/checkpoint.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerMoverRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg, ring } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);


  // Scope note: `mover.outbound` and `mover.dead_letters` are pod-wide
  // federation records with no `node_id`, so there is no record scope to check
  // and `callerScope` is the honest answer. It is used here only to make the
  // node deterministic; the real gate is the mover feature grant.
  const allowedHosts = cfg.FEDERATION_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean);

  async function signingKey() {
    const file = cfg.FEDERATION_SIGNING_KEY_FILE ?? process.env.AUDIT_SIGNING_KEY_FILE;
    if (!file) return null;
    try {
      const k = createPrivateKey(await readFile(file, 'utf8'));
      return k.asymmetricKeyType === 'ed25519' ? { privateKey: k, keyId: keyIdOf(k) } : null;
    } catch {
      return null;
    }
  }

  app.post(
    '/api/v1/mover/movements',
    {
      config: { access: { kind: 'feature', feature: 'mover.movements', action: 'create', node: (req) => callerScope(policy, req) } },
      schema: {
        body: z.object({
          contractId: z.enum(['M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10']),
          purpose: z.string().trim().min(2).max(120),
          receiverPod: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          receiverUrl: z.string().url().optional(),
          idempotencyKey: z.string().min(8).max(200),
          expiresInMinutes: z.number().int().min(1).max(10080).default(60),
          payload: z.record(z.string(), z.unknown())
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      if (b.receiverUrl) {
        let host = '';
        try {
          const u = new URL(b.receiverUrl);
          if (u.protocol !== 'https:' && cfg.NODE_ENV === 'production') throw new AppError('NP-MOVER-0004', { url: b.receiverUrl });
          host = u.host;
        } catch {
          throw new AppError('NP-MOVER-0004', { url: b.receiverUrl });
        }
        if ((allowedHosts.length === 0 && cfg.NODE_ENV === 'production') || (allowedHosts.length > 0 && !allowedHosts.includes(host))) {
          throw new AppError('NP-MOVER-0004', { host });
        }
      }
      const key = await signingKey();
      const sealed = encryptEnvelope(ring, b.contractId, b.idempotencyKey, b.payload, key?.privateKey ?? null);

      const id = await withTx(pools.mover, async (c) => {
        const existing = await c.query<{ id: string }>('SELECT id FROM mover.outbound WHERE idempotency_key = $1', [b.idempotencyKey]);
        if (existing.rows[0]) return existing.rows[0].id;
        const r = await c.query<{ id: string }>(
          `INSERT INTO mover.outbound
             (contract_id, purpose, sender_pod, receiver_pod, receiver_url, idempotency_key, payload_enc, payload_hash, signature, key_id, expires_at, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + make_interval(mins => $11), $12)
           RETURNING id`,
          [b.contractId, b.purpose, cfg.FEDERATION_POD_ID, b.receiverPod, b.receiverUrl ?? null, b.idempotencyKey, sealed.payloadEnc, sealed.payloadHash, sealed.signature, key?.keyId ?? null, b.expiresInMinutes, auth.userId]
        );
        await writeAudit(c, 'mover', {
          action: 'mover.envelope.queued', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'mover.movements',
          scopePath: policy.pathOf(policy.rootId()).join('.'), targetType: 'mover_outbound', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { contractId: b.contractId, receiverPod: b.receiverPod }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id, idempotencyKey: b.idempotencyKey, payloadHashHex: sealed.payloadHash.toString('hex'), signed: Boolean(sealed.signature) };
    }
  );

  app.get(
    '/api/v1/mover/movements/:id',
    {
      config: { access: { kind: 'feature', feature: 'mover.movements', action: 'view', node: (req) => callerScope(policy, req) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query<{
        id: string; contract_id: string; purpose: string; sender_pod: string; receiver_pod: string; idempotency_key: string;
        lineage_id: string; payload_hash: Buffer; expires_at: string; state: string; attempts: number; last_error_code: string | null;
        receipt: unknown; created_at: string;
      }>(
        pools.mover,
        `SELECT id, contract_id, purpose, sender_pod, receiver_pod, idempotency_key, lineage_id, payload_hash, expires_at,
                state, attempts, last_error_code, receipt, created_at
           FROM mover.outbound WHERE id = $1`,
        [req.params.id]
      );
      if (!r.rows[0]) throw new AppError('NP-MOVER-0001', { id: req.params.id });
      const m = r.rows[0];
      return {
        id: m.id, contractId: m.contract_id, purpose: m.purpose, senderPod: m.sender_pod, receiverPod: m.receiver_pod,
        idempotencyKey: m.idempotency_key, lineageId: m.lineage_id, payloadHashHex: m.payload_hash.toString('hex'),
        expiresAt: m.expires_at, state: m.state, attempts: m.attempts, lastErrorCode: m.last_error_code, receipt: m.receipt, createdAt: m.created_at
      };
    }
  );

  app.get(
    '/api/v1/mover/dead-letters',
    { config: { access: { kind: 'feature', feature: 'mover.dead_letters', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? callerScope(policy, req) } } },
    async () => {
      const r = await query<{
        id: string; outbound_id: string | null; contract_id: string; failure_class: string; error_code: string; detail: string | null;
        replayed_by: string | null; approved_by: string | null; replayed_at: string | null; created_at: string;
      }>(pools.mover, 'SELECT id, outbound_id, contract_id, failure_class, error_code, detail, replayed_by, approved_by, replayed_at, created_at FROM mover.dead_letters ORDER BY created_at DESC LIMIT 200');
      return {
        deadLetters: r.rows.map((d) => ({
          id: d.id, outboundId: d.outbound_id, contractId: d.contract_id, failureClass: d.failure_class, errorCode: d.error_code,
          detail: d.detail, replayedBy: d.replayed_by, approvedBy: d.approved_by, replayedAt: d.replayed_at, createdAt: d.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/mover/dead-letters/:id/replay',
    {
      config: { access: { kind: 'feature', feature: 'mover.dead_letters', action: 'approve', node: (req) => callerScope(policy, req) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.mover, async (c) => {
        const cur = await c.query<{ id: string; outbound_id: string | null; replayed_by: string | null; approved_by: string | null; replayed_at: string | null }>(
          'SELECT id, outbound_id, replayed_by, approved_by, replayed_at FROM mover.dead_letters WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const dl = cur.rows[0];
        if (!dl) throw new AppError('NP-MOVER-0001', { id: req.params.id });
        if (dl.replayed_at) return { status: 'REPLAYED', replayedAt: dl.replayed_at };

        if (!dl.replayed_by) {
          await c.query('UPDATE mover.dead_letters SET replayed_by = $2 WHERE id = $1', [dl.id, auth.userId]);
          await writeAudit(c, 'mover', {
            action: 'mover.dlq.replay_requested', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'mover.dead_letters',
            targetType: 'dead_letter', targetId: dl.id, decision: req.decision?.decision ?? null, ip: req.ip
          });
          return { status: 'AWAITING_SECOND_OPERATOR' };
        }
        if (dl.replayed_by === auth.userId) throw new AppError('NP-MOVER-0003', {});

        await c.query('UPDATE mover.dead_letters SET approved_by = $2, replayed_at = now() WHERE id = $1', [dl.id, auth.userId]);
        if (dl.outbound_id) {
          await c.query(
            "UPDATE mover.outbound SET state = 'PENDING', attempts = 0, last_error_code = NULL, expires_at = GREATEST(expires_at, now() + interval '24 hours'), next_attempt_at = now(), updated_at = now() WHERE id = $1",
            [dl.outbound_id]
          );
        }
        await writeAudit(c, 'mover', {
          action: 'mover.dlq.replayed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'mover.dead_letters',
          targetType: 'dead_letter', targetId: dl.id, decision: req.decision?.decision ?? null, ip: req.ip,
          detail: { outboundId: dl.outbound_id, initiatedBy: dl.replayed_by }
        });
        return { status: 'REPLAYED' };
      });
    }
  );

  // Verified inter-pod/hub receiver (protected by active pod roster + Ed25519 signature + expiry)
  app.post(
    '/api/v1/mover/inbound',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          contractId: z.enum(['M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10']),
          senderPod: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          idempotencyKey: z.string().min(8).max(200),
          lineageId: z.string().uuid(),
          expiresAt: z.string().datetime(),
          payloadHashHex: z.string().regex(/^[0-9a-f]{64}$/),
          signatureHex: z.string().regex(/^[0-9a-f]+$/),
          payload: z.record(z.string(), z.unknown())
        }).strict()
      }
    },
    async (req) => {
      await moduleRateLimit(pools.mover, 'mover', ipBucket(ipKey, 'mover-in', req.ip), 300, 60);
      const b = req.body;
      if (new Date(b.expiresAt).getTime() <= Date.now()) throw new AppError('NP-MOVER-0002', { reason: 'expired' });
      const computed = createHash('sha256').update(JSON.stringify(b.payload), 'utf8').digest();
      if (!computed.equals(Buffer.from(b.payloadHashHex, 'hex'))) throw new AppError('NP-MOVER-0002', { reason: 'hash mismatch' });

      const pod = await query<{ public_key: string | null; status: string }>(
        pools.mover,
        'SELECT public_key, status FROM platform.pod_roots WHERE pod_id = $1',
        [b.senderPod]
      );
      if (!pod.rows[0] || pod.rows[0].status !== 'ACTIVE' || !pod.rows[0].public_key) {
        throw new AppError('NP-MOVER-0002', { senderPod: b.senderPod });
      }
      const sigOk = verifyEnvelopeSignature(
        pod.rows[0].public_key, b.contractId, b.idempotencyKey, computed, Buffer.from(b.signatureHex, 'hex')
      );
      if (!sigOk) throw new AppError('NP-MOVER-0002', { reason: 'bad signature' });

      const receipt = { accepted: true, contractId: b.contractId, idempotencyKey: b.idempotencyKey, receivedAt: new Date().toISOString() };
      await withTx(pools.mover, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO mover.inbound (idempotency_key, contract_id, sender_pod, lineage_id, payload_hash, receipt)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (idempotency_key) DO NOTHING
           RETURNING id`,
          [b.idempotencyKey, b.contractId, b.senderPod, b.lineageId, computed, receipt]
        );
        if (!ins.rows[0]) return;
        // Dispatch M3 federated case transfers cleanly into hub.transferred_cases when payload contains case metadata.
        if (b.contractId === 'M3' && typeof b.payload.referenceCode === 'string' && typeof b.payload.targetNodeId === 'string') {
          await query(
            pools.hub,
            `INSERT INTO hub.transferred_cases (source_pod, target_node_id, reference_code, lineage_id, status, payload)
             VALUES ($1,$2,$3,$4,'OPEN',$5::jsonb)
             ON CONFLICT (reference_code) DO NOTHING`,
            [b.senderPod, b.payload.targetNodeId, b.payload.referenceCode, b.lineageId, JSON.stringify(b.payload)]
          ).catch(() => undefined);
        }
        await writeAudit(c, 'mover', {
          action: 'mover.envelope.received', actorId: null, targetType: 'mover_inbound', targetId: b.lineageId,
          ip: req.ip, detail: { senderPod: b.senderPod, contractId: b.contractId }
        });
      });
      return receipt;
    }
  );
}
