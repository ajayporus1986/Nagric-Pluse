/**
 * Election Model Code of Conduct overlay (`mcc`, Phase 7).
 *
 *   GET  /api/v1/mcc/keys                       trusted Election Authority Ed25519 keys
 *   GET  /api/v1/mcc/bundles?nodeId=            staged/active/lifted MCC bundles in subtree
 *   POST /api/v1/mcc/bundles                    verify & stage signed election order bundle
 *   POST /api/v1/mcc/bundles/:id/approve        dual-control activation (approver != issuer)
 *   POST /api/v1/mcc/bundles/:id/lift           lift an active election order
 *   GET  /api/v1/mcc/held-items?nodeId=         items held under active MCC orders
 *   POST /api/v1/mcc/held-items/:id/release     release a held item once MCC lifts or review passes
 *
 * Invariant citizen channels (intake.*, emergency.*, dropbox.*, consent.*, case.*)
 * can NEVER be restricted by any MCC bundle (`NP-MCC-0003`).
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const INVARIANT_PREFIXES = ['intake.', 'emergency.', 'dropbox.', 'consent.', 'case.', 'appeal.'];

export function mccBundleMessage(
  bundleSeq: number,
  nodeId: string,
  orderRef: string,
  validFromIso: string,
  validToIso: string,
  orderSetHashHex: string
): Buffer {
  return Buffer.from(`np-mcc-bundle|v1|${bundleSeq}|${nodeId}|${orderRef}|${validFromIso}|${validToIso}|${orderSetHashHex}`, 'utf8');
}

const MODE_RANK: Record<'ALLOW' | 'ALLOW_AUDITED' | 'LIMIT' | 'BLOCK', number> = {
  ALLOW: 1,
  ALLOW_AUDITED: 2,
  LIMIT: 3,
  BLOCK: 4
};

/** True when an active MCC order in the node's ancestor path restricts `featureCode`. Picks strictest rule across matching active bundles. */
export async function activeMccRestriction(
  mccPool: pg.Pool,
  ancestorNodeIds: string[],
  featureCode: string
): Promise<{ bundleId: string; orderRef: string; mode: 'ALLOW' | 'ALLOW_AUDITED' | 'LIMIT' | 'BLOCK' } | null> {
  if (INVARIANT_PREFIXES.some((p) => featureCode.startsWith(p))) return null;
  const r = await query<{ id: string; order_ref: string; rules: { featureCode: string; mode: 'ALLOW' | 'ALLOW_AUDITED' | 'LIMIT' | 'BLOCK' }[] }>(
    mccPool,
    `SELECT id, order_ref, rules
       FROM mcc.bundles
      WHERE state = 'ACTIVE' AND node_id = ANY($1::text[]) AND valid_from <= now() AND valid_to > now()
      ORDER BY bundle_seq DESC`,
    [ancestorNodeIds]
  );
  let strictest: { bundleId: string; orderRef: string; mode: 'ALLOW' | 'ALLOW_AUDITED' | 'LIMIT' | 'BLOCK' } | null = null;
  for (const b of r.rows) {
    for (const rule of b.rules) {
      if (rule.featureCode === featureCode || (rule.featureCode.endsWith('.*') && featureCode.startsWith(rule.featureCode.slice(0, -1)))) {
        if (!strictest || MODE_RANK[rule.mode] > MODE_RANK[strictest.mode]) {
          strictest = { bundleId: b.id, orderRef: b.order_ref, mode: rule.mode };
        }
      }
    }
  }
  return strictest;
}

export function registerMccRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  async function mccBundleNode(id: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.mcc, 'SELECT node_id FROM mcc.bundles WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-MCC-0001', { id });
    return r.rows[0].node_id;
  }

  async function heldItemNode(id: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.mcc, 'SELECT node_id FROM mcc.held_items WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-MCC-0001', { id });
    return r.rows[0].node_id;
  }

  app.get(
    '/api/v1/mcc/keys',
    { config: { access: { kind: 'feature', feature: 'mcc.orders', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? req.auth?.assignments[0]?.nodeId ?? policy.rootId() } } },
    async () => {
      const r = await query<{ key_id: string; authority_name: string; active: boolean; created_at: string }>(
        pools.mcc,
        'SELECT key_id, authority_name, active, created_at FROM mcc.signer_keys ORDER BY created_at DESC'
      );
      return { keys: r.rows.map((k) => ({ keyId: k.key_id, authorityName: k.authority_name, active: k.active, createdAt: k.created_at })) };
    }
  );

  app.get(
    '/api/v1/mcc/bundles',
    {
      config: { access: { kind: 'feature', feature: 'mcc.orders', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query<{
        id: string; bundle_seq: string; node_id: string; order_ref: string; rules: unknown;
        valid_from: string; valid_to: string; key_id: string; state: string; issued_by: string | null; approved_by: string | null;
      }>(
        pools.mcc,
        `SELECT id, bundle_seq::text, node_id, order_ref, rules, valid_from, valid_to, key_id, state, issued_by, approved_by
           FROM mcc.bundles WHERE node_id = ANY($1::text[]) ORDER BY bundle_seq DESC LIMIT 200`,
        [subtree]
      );
      return {
        bundles: r.rows.map((b) => ({
          id: b.id, bundleSeq: Number(b.bundle_seq), nodeId: b.node_id, orderRef: b.order_ref, rules: b.rules,
          validFrom: b.valid_from, validTo: b.valid_to, keyId: b.key_id, state: b.state,
          issuedBy: b.issued_by, approvedBy: b.approved_by
        }))
      };
    }
  );

  app.post(
    '/api/v1/mcc/bundles',
    {
      config: { access: { kind: 'feature', feature: 'mcc.orders', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          bundleSeq: z.number().int().min(1),
          nodeId: nodeIdField,
          orderRef: z.string().trim().min(2).max(120),
          validFrom: z.string().datetime(),
          validTo: z.string().datetime(),
          keyId: z.string().min(4).max(64),
          signatureHex: z.string().regex(/^[0-9a-f]+$/),
          rules: z.array(z.object({
            featureCode: z.string().min(3).max(80),
            mode: z.enum(['ALLOW', 'ALLOW_AUDITED', 'LIMIT', 'BLOCK']),
            limitPerHour: z.number().int().min(1).optional()
          }).strict()).min(1).max(100)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      for (const rule of b.rules) {
        if (
          rule.featureCode === '*' ||
          INVARIANT_PREFIXES.some((p) => rule.featureCode.startsWith(p) || (rule.featureCode.endsWith('.*') && p.startsWith(rule.featureCode.slice(0, -1))))
        ) {
          throw new AppError('NP-MCC-0003', { featureCode: rule.featureCode });
        }
      }
      const fromIso = new Date(b.validFrom).toISOString();
      const toIso = new Date(b.validTo).toISOString();
      if (new Date(toIso).getTime() <= new Date(fromIso).getTime()) {
        throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'validTo', message: 'validTo must be after validFrom' }] });
      }
      const orderSetHash = createHash('sha256').update(JSON.stringify(b.rules), 'utf8').digest();

      const sk = await query<{ public_key: string; active: boolean }>(pools.mcc, 'SELECT public_key, active FROM mcc.signer_keys WHERE key_id = $1', [b.keyId]);
      if (!sk.rows[0] || !sk.rows[0].active) throw new AppError('NP-MCC-0001', { keyId: b.keyId });

      const sigBuf = Buffer.from(b.signatureHex, 'hex');
      let verified = false;
      try {
        verified = verify(null, mccBundleMessage(b.bundleSeq, b.nodeId, b.orderRef, fromIso, toIso, orderSetHash.toString('hex')), createPublicKey(sk.rows[0].public_key), sigBuf);
      } catch {
        verified = false;
      }
      if (!verified) throw new AppError('NP-MCC-0001', { bundleSeq: b.bundleSeq });

      const id = await withTx(pools.mcc, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO mcc.bundles (bundle_seq, node_id, order_ref, order_set_hash, rules, valid_from, valid_to, key_id, signature, state, issued_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'STAGED',$10) RETURNING id`,
          [b.bundleSeq, b.nodeId, b.orderRef, orderSetHash, JSON.stringify(b.rules), fromIso, toIso, b.keyId, sigBuf, auth.userId]
        );
        await writeAudit(c, 'mcc', {
          action: 'mcc.bundle.staged', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'mcc.orders',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'mcc_bundle', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { bundleSeq: b.bundleSeq, orderRef: b.orderRef }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, state: 'STAGED' };
    }
  );

  app.post(
    '/api/v1/mcc/bundles/:id/approve',
    {
      config: { access: { kind: 'feature', feature: 'mcc.orders', action: 'approve', node: (req) => mccBundleNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.mcc, async (c) => {
        const r = await c.query<{ id: string; node_id: string; state: string; issued_by: string | null }>(
          'SELECT id, node_id, state, issued_by FROM mcc.bundles WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const cur = r.rows[0];
        if (!cur) throw new AppError('NP-MCC-0001', { id: req.params.id });
        if (cur.state !== 'STAGED') throw new AppError('NP-MCC-0001', { state: cur.state });
        if (cur.issued_by && cur.issued_by === auth.userId) {
          throw new AppError('NP-CR-0004', { reason: 'approver must differ from issuer' });
        }
        await c.query("UPDATE mcc.bundles SET state = 'ACTIVE', approved_by = $2 WHERE id = $1", [cur.id, auth.userId]);
        await writeAudit(c, 'mcc', {
          action: 'mcc.order.activated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'mcc.orders',
          scopePath: policy.pathOf(cur.node_id).join('.'), targetType: 'mcc_bundle', targetId: cur.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return { ok: true, state: 'ACTIVE' };
      });
    }
  );

  app.post(
    '/api/v1/mcc/bundles/:id/lift',
    {
      config: { access: { kind: 'feature', feature: 'mcc.orders', action: 'special', node: (req) => mccBundleNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.mcc, async (c) => {
        const r = await c.query<{ node_id: string }>("UPDATE mcc.bundles SET state = 'LIFTED' WHERE id = $1 AND state = 'ACTIVE' RETURNING node_id", [req.params.id]);
        if (!r.rows[0]) throw new AppError('NP-MCC-0001', { id: req.params.id });
        await c.query("UPDATE mcc.held_items SET state = 'RELEASED', released_at = now() WHERE bundle_id = $1 AND state = 'HELD'", [req.params.id]);
        await writeAudit(c, 'mcc', {
          action: 'mcc.order.lifted', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'mcc.orders',
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'mcc_bundle', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return { ok: true, state: 'LIFTED' };
      });
    }
  );

  app.get(
    '/api/v1/mcc/held-items',
    {
      config: { access: { kind: 'feature', feature: 'mcc.held_items', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query<{
        id: string; bundle_id: string; feature_code: string; node_id: string; payload_ref: string; payload: unknown; state: string; created_at: string;
      }>(
        pools.mcc,
        `SELECT id, bundle_id, feature_code, node_id, payload_ref, payload, state, created_at
           FROM mcc.held_items WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        heldItems: r.rows.map((h) => ({
          id: h.id, bundleId: h.bundle_id, featureCode: h.feature_code, nodeId: h.node_id,
          payloadRef: h.payload_ref, payload: h.payload, state: h.state, createdAt: h.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/mcc/held-items/:id/release',
    {
      config: { access: { kind: 'feature', feature: 'mcc.held_items', action: 'approve', node: (req) => heldItemNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.mcc, async (c) => {
        const r = await c.query<{ node_id: string }>(
          "UPDATE mcc.held_items SET state = 'RELEASED', released_at = now() WHERE id = $1 AND state = 'HELD' RETURNING node_id",
          [req.params.id]
        );
        if (!r.rows[0]) throw new AppError('NP-MCC-0001', { id: req.params.id });
        await writeAudit(c, 'mcc', {
          action: 'mcc.held_item.released', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'mcc.held_items',
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'mcc_held_item', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return { ok: true, state: 'RELEASED' };
      });
    }
  );
}
