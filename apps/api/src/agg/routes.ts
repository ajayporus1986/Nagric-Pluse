/**
 * Privacy-preserving aggregator (`agg`, Phase 6, spec F80 / M2).
 *
 *   POST /api/v1/agg/run        compute k=20 suppressed, Laplace-noised, Merkle-signed batch
 *   GET  /api/v1/agg/cells      read suppressed/noised cells in the caller's subtree
 *   GET  /api/v1/agg/batches    list sealed aggregate batches
 *
 * Raw grievance text, citizen ids and officer names are never read or emitted.
 */
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type pg from 'pg';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { aggCellLeafHash, batchSignMessage, merkleRoot } from './merkle.js';
import { DEFAULT_EPSILON, publishCell } from './privacy.js';
import { keyIdOf } from '../audit/checkpoint.js';
import { encryptEnvelope, sealEnvelopeHybrid } from '../mover/envelope.js';
import { hybridSign } from '../security/pqc.js';
import { loadPodHybridKeyFile } from '../security/pqc-keyfile.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export interface AggRunResult {
  batchId: string;
  periodStart: string;
  periodKind: '15M' | 'DAILY';
  rowCount: number;
  suppressedCount: number;
  merkleRootHex: string;
  signed: boolean;
}

/** Loads optional Ed25519 signing key for aggregate batches/envelopes. */
async function loadPodKey(keyFile: string | undefined) {
  if (!keyFile) return null;
  try {
    const pem = await readFile(keyFile, 'utf8');
    const privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== 'ed25519') return null;
    // keyIdOf requires a public-key export (spki/der): a PrivateKeyObject
    // cannot be exported that way and throws ERR_INVALID_ARG_VALUE, so the
    // public key must be derived from the private key first.
    const keyId = keyIdOf(createPublicKey(privateKey));
    return { privateKey, keyId };
  } catch {
    return null;
  }
}

/**
 * Computes one aggregate window from anonymized intake metadata, writes the
 * k=20 suppressed + Laplace-noised cells, seals them with a Merkle root, and
 * optionally signs with the pod's Ed25519 key.
 */
export async function runAggregationWindow(
  aggPool: pg.Pool,
  opts: {
    podId: string; periodStart: Date; periodEnd: Date; periodKind: '15M' | 'DAILY'; signingKeyFile?: string; actorId?: string | null;
    hubPodId?: string; hubUrl?: string; ring?: import('../security/crypto.js').KeyRing;
    /** Hybrid ML-DSA-65+Ed25519 signing / ML-KEM-768+X25519 KEM key file (security/pqc.ts). Optional -- a pod without one keeps signing/sealing with Ed25519/AES-256-GCM alone. */
    pqcKeyFile?: string;
  }
): Promise<AggRunResult> {
  const key = await loadPodKey(opts.signingKeyFile);
  const ownHybridKeys = await loadPodHybridKeyFile(opts.pqcKeyFile);
  const startIso = opts.periodStart.toISOString();
  const endIso = opts.periodEnd.toISOString();

  return withTx(aggPool, async (c) => {
    const raw = await c.query<{
      node_id: string;
      entity_code: string;
      category: string;
      filed: string;
      resolved: string;
      overdue: string;
      escalated: string;
      avg_h: string | null;
    }>(
      `SELECT g.node_id,
              coalesce(e.canonical_code, 'UNASSIGNED') AS entity_code,
              coalesce(g.subtype, 'STANDARD') AS category,
              count(*)::text AS filed,
              count(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED'))::text AS resolved,
              count(*) FILTER (WHERE g.status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS') AND g.sla_due_at IS NOT NULL AND g.sla_due_at < now())::text AS overdue,
              count(*) FILTER (WHERE g.escalation_level > 0)::text AS escalated,
              avg(EXTRACT(EPOCH FROM (g.resolved_at - g.created_at)) / 3600.0) FILTER (WHERE g.resolved_at IS NOT NULL)::text AS avg_h
         FROM intake.grievances g
         LEFT JOIN org.entities e ON e.id = g.entity_id
        WHERE g.created_at >= $1 AND g.created_at < $2
        GROUP BY g.node_id, coalesce(e.canonical_code, 'UNASSIGNED'), coalesce(g.subtype, 'STANDARD')
        ORDER BY g.node_id, entity_code, category`,
      [startIso, endIso]
    );

    const prepared = raw.rows.map((r) => {
      const filedRaw = Number(r.filed);
      const pub = publishCell({
        filed: filedRaw,
        resolved: Number(r.resolved),
        overdue: Number(r.overdue),
        escalated: Number(r.escalated),
        avgResolutionHours: r.avg_h === null ? null : Number(r.avg_h)
      }, DEFAULT_EPSILON);
      const leafHash = aggCellLeafHash({
        periodStart: startIso,
        periodKind: opts.periodKind,
        nodeId: r.node_id,
        entityCode: r.entity_code,
        category: r.category,
        filedPublished: pub.filedPublished,
        resolvedPublished: pub.resolvedPublished,
        overduePublished: pub.overduePublished,
        escalatedPublished: pub.escalatedPublished,
        suppressed: pub.suppressed
      });
      return {
        nodeId: r.node_id,
        entityCode: r.entity_code,
        category: r.category,
        filedRaw,
        ...pub,
        leafHash
      };
    });

    const root = merkleRoot(prepared.map((x) => x.leafHash));
    const sig = key ? sign(null, batchSignMessage(opts.podId, startIso, opts.periodKind, root), key.privateKey) : null;
    const sigPqc = ownHybridKeys
      ? Buffer.from(hybridSign(batchSignMessage(opts.podId, startIso, opts.periodKind, root), ownHybridKeys.sig.secretKey), 'utf8')
      : null;

    const batchRes = await c.query<{ id: string }>(
      `INSERT INTO agg.batches (period_start, period_end, period_kind, merkle_root, signature, key_id, signature_pqc, row_count)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (period_start, period_kind) DO UPDATE
         SET period_end = EXCLUDED.period_end, merkle_root = EXCLUDED.merkle_root, signature = EXCLUDED.signature,
             key_id = EXCLUDED.key_id, signature_pqc = EXCLUDED.signature_pqc, row_count = EXCLUDED.row_count
       RETURNING id`,
      [startIso, endIso, opts.periodKind, root, sig, key?.keyId ?? null, sigPqc, prepared.length]
    );
    const batchId = batchRes.rows[0]!.id;

    await c.query('DELETE FROM agg.cells WHERE batch_id = $1', [batchId]);
    for (const cell of prepared) {
      await c.query(
        `INSERT INTO agg.cells
           (batch_id, period_start, period_kind, node_id, entity_code, category, filed_raw,
            filed_published, resolved_published, overdue_published, escalated_published, avg_resolution_hours,
            suppressed, epsilon, leaf_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          batchId, startIso, opts.periodKind, cell.nodeId, cell.entityCode, cell.category, cell.filedRaw,
          cell.filedPublished, cell.resolvedPublished, cell.overduePublished, cell.escalatedPublished, cell.avgResolutionHours,
          cell.suppressed, DEFAULT_EPSILON, cell.leafHash
        ]
      );
    }

    if (opts.ring && opts.hubPodId && prepared.length > 0) {
      const payload = {
        podId: opts.podId,
        periodStart: startIso,
        periodKind: opts.periodKind,
        merkleRootHex: root.toString('hex'),
        signatureHex: sig?.toString('hex') ?? null,
        keyId: key?.keyId ?? null,
        cells: prepared.map((x) => ({
          nodeId: x.nodeId,
          entityCode: x.entityCode,
          category: x.category,
          filedCount: x.filedPublished,
          resolvedCount: x.resolvedPublished,
          overdueCount: x.overduePublished,
          escalatedCount: x.escalatedPublished,
          avgResolutionHours: x.avgResolutionHours,
          suppressed: x.suppressed
        }))
      };
      const idempKey = `M2:${opts.podId}:${opts.periodKind}:${startIso}`;
      const sealed = encryptEnvelope(opts.ring, 'M2', idempKey, payload, key?.privateKey ?? null);
      // The hub's verification route is POST /api/v1/hub/ingest, never
      // /api/v1/mover/inbound (that generic envelope endpoint has no route
      // for the flat, plaintext-but-signed Merkle-batch body hub/ingest
      // expects). opts.hubUrl is only the hub pod's bare base URL (set from
      // FEDERATION_HUB_URL, e.g. "http://pod-IN-NATIONAL-api:8080"), so the
      // ingest path must be appended here before the URL is stored as
      // mover.outbound.receiver_url -- storing the bare host, as earlier code
      // did, made every real M2 delivery attempt 404 against the hub.
      const hubIngestUrl = opts.hubUrl ? `${opts.hubUrl.replace(/\/+$/, '')}/api/v1/hub/ingest` : null;

      let kemWrapped: string | null = null;
      let payloadEncPqc: string | null = null;
      let signaturePqc: Buffer | null = null;
      if (ownHybridKeys) {
        const hubRow = await c.query<{ pqc_kem_public_key: string | null }>(
          'SELECT pqc_kem_public_key FROM platform.pod_roots WHERE pod_id = $1', [opts.hubPodId]
        );
        const hubKemPub = hubRow.rows[0]?.pqc_kem_public_key;
        if (hubKemPub) {
          const hybridSealed = sealEnvelopeHybrid(opts.podId, opts.hubPodId!, 'M2', idempKey, payload, hubKemPub, ownHybridKeys.sig.secretKey);
          kemWrapped = hybridSealed.kemWrapped;
          payloadEncPqc = hybridSealed.payloadCiphertext;
          signaturePqc = hybridSealed.signaturePqc;
        }
      }

      const out = await c.query<{ id: string }>(
        `INSERT INTO mover.outbound
           (contract_id, version, purpose, sender_pod, receiver_pod, receiver_url, idempotency_key, payload_enc, payload_hash, signature, key_id, kem_wrapped, payload_enc_pqc, signature_pqc, expires_at, created_by)
         VALUES ('M2','1.0','aggregate_rollup',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + interval '24 hours',$12)
         ON CONFLICT (idempotency_key) DO UPDATE
           SET receiver_url = EXCLUDED.receiver_url, payload_enc = EXCLUDED.payload_enc, payload_hash = EXCLUDED.payload_hash,
               signature = EXCLUDED.signature, key_id = EXCLUDED.key_id, kem_wrapped = EXCLUDED.kem_wrapped,
               payload_enc_pqc = EXCLUDED.payload_enc_pqc, signature_pqc = EXCLUDED.signature_pqc,
               expires_at = now() + interval '24 hours', updated_at = now()
         RETURNING id`,
        [
          opts.podId, opts.hubPodId, hubIngestUrl, idempKey, sealed.payloadEnc, sealed.payloadHash, sealed.signature, key?.keyId ?? null,
          kemWrapped, payloadEncPqc, signaturePqc, opts.actorId ?? null
        ]
      );
      await c.query('UPDATE agg.batches SET envelope_id = $2 WHERE id = $1', [batchId, out.rows[0]!.id]);
    }

    await writeAudit(c, 'agg', {
      action: 'agg.batch.sealed',
      actorId: opts.actorId ?? null,
      featureCode: 'agg.metrics',
      targetType: 'agg_batch',
      targetId: batchId,
      detail: { periodStart: startIso, periodKind: opts.periodKind, rowCount: prepared.length, signed: Boolean(sig) }
    });

    return {
      batchId,
      periodStart: startIso,
      periodKind: opts.periodKind,
      rowCount: prepared.length,
      suppressedCount: prepared.filter((x) => x.suppressed).length,
      merkleRootHex: root.toString('hex'),
      signed: Boolean(sig)
    };
  });
}

export function registerAggRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg, ring } = deps;

  app.post(
    '/api/v1/agg/run',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'create', node: (req) => (req.body as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        body: z.object({
          nodeId: nodeIdField.optional(),
          periodKind: z.enum(['15M', 'DAILY']).default('DAILY'),
          periodStart: z.string().datetime().optional(),
          periodEnd: z.string().datetime().optional(),
          hubPodId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).optional(),
          hubUrl: z.string().url().optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      if (b.hubUrl) {
        let u: URL;
        try {
          u = new URL(b.hubUrl);
        } catch {
          throw new AppError('NP-MOVER-0004', { url: b.hubUrl });
        }
        const allowedHosts = cfg.FEDERATION_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean);
        if ((u.protocol !== 'https:' || allowedHosts.length === 0) && cfg.NODE_ENV === 'production') {
          throw new AppError('NP-MOVER-0004', { url: b.hubUrl });
        }
        if (allowedHosts.length > 0 && !allowedHosts.includes(u.host)) {
          throw new AppError('NP-MOVER-0004', { host: u.host });
        }
      }
      const periodEnd = b.periodEnd ? new Date(b.periodEnd) : new Date();
      const periodStart = b.periodStart
        ? new Date(b.periodStart)
        : new Date(periodEnd.getTime() - (b.periodKind === '15M' ? 15 * 60_000 : 86_400_000));
      const res = await runAggregationWindow(pools.agg, {
        podId: cfg.FEDERATION_POD_ID,
        periodStart,
        periodEnd,
        periodKind: b.periodKind,
        signingKeyFile: cfg.FEDERATION_SIGNING_KEY_FILE ?? process.env.AUDIT_SIGNING_KEY_FILE,
        pqcKeyFile: cfg.FEDERATION_PQC_KEY_FILE,
        actorId: auth.userId,
        hubPodId: b.hubPodId,
        hubUrl: b.hubUrl,
        ring
      });
      await withTx(pools.agg, (c) =>
        writeAudit(c, 'agg', {
          action: 'agg.run.manual', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'agg.metrics',
          scopePath: policy.pathOf(b.nodeId ?? policy.rootId()).join('.'), targetType: 'agg_batch', targetId: res.batchId,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { rowCount: res.rowCount, suppressedCount: res.suppressedCount }
        })
      );
      return res;
    }
  );

  app.get(
    '/api/v1/agg/cells',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, periodKind: z.enum(['15M', 'DAILY']).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; period_start: string; period_kind: string; node_id: string; entity_code: string; category: string;
        filed_published: number | null; resolved_published: number | null; overdue_published: number | null; escalated_published: number | null;
        avg_resolution_hours: string | null; suppressed: boolean; epsilon: string;
      }>(
        pools.agg,
        `SELECT id, period_start, period_kind, node_id, entity_code, category,
                filed_published, resolved_published, overdue_published, escalated_published,
                avg_resolution_hours, suppressed, epsilon
           FROM agg.cells
          WHERE node_id = ANY($1::text[]) AND ($2::text IS NULL OR period_kind = $2)
          ORDER BY period_start DESC, node_id LIMIT 500`,
        [subtree, req.query.periodKind ?? null]
      );
      return {
        cells: r.rows.map((x) => ({
          id: x.id, periodStart: x.period_start, periodKind: x.period_kind, nodeId: x.node_id, entityCode: x.entity_code, category: x.category,
          filedCount: x.suppressed ? null : x.filed_published,
          resolvedCount: x.suppressed ? null : x.resolved_published,
          overdueCount: x.suppressed ? null : x.overdue_published,
          escalatedCount: x.suppressed ? null : x.escalated_published,
          avgResolutionHours: x.suppressed || x.avg_resolution_hours === null ? null : Number(x.avg_resolution_hours),
          suppressed: x.suppressed, epsilon: Number(x.epsilon)
        }))
      };
    }
  );

  app.get(
    '/api/v1/agg/batches',
    {
      config: { access: { kind: 'feature', feature: 'agg.metrics', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; period_start: string; period_end: string; period_kind: string; merkle_root: Buffer; key_id: string | null; row_count: number; envelope_id: string | null; sent_at: string | null }>(
        pools.agg,
        `SELECT DISTINCT b.id, b.period_start, b.period_end, b.period_kind, b.merkle_root, b.key_id, b.row_count, b.envelope_id, b.sent_at
           FROM agg.batches b
          WHERE b.row_count = 0 OR EXISTS (SELECT 1 FROM agg.cells c WHERE c.batch_id = b.id AND c.node_id = ANY($1::text[]))
          ORDER BY b.period_start DESC LIMIT 100`,
        [subtree]
      );
      return {
        batches: r.rows.map((b) => ({
          id: b.id, periodStart: b.period_start, periodEnd: b.period_end, periodKind: b.period_kind,
          merkleRootHex: b.merkle_root.toString('hex'), keyId: b.key_id, rowCount: b.row_count, envelopeId: b.envelope_id, sentAt: b.sent_at
        }))
      };
    }
  );
}
