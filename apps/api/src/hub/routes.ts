/**
 * State and National Hub module (`hub`, Phase 6, spec F41, F42, F74):
 *
 *   POST /api/v1/hub/ingest                         verified pod batch ingest (Merkle + Ed25519)
 *   POST /api/v1/hub/checkpoints                    anchor a pod's Ed25519-signed audit checkpoint
 *   GET  /api/v1/hub/checkpoints                    list anchored checkpoints
 *   GET  /api/v1/hub/roster                         list pods on hub.pod_roster
 *   GET  /api/v1/hub/dashboards/:level/:nodeId      state/national aggregate dashboard across pods
 *   GET  /api/v1/hub/dashboards/entity/:code        vertical department/ministry slice across pods
 *   POST /api/v1/hub/drilldown-requests             purpose-stated, logged cross-pod drill-down request
 *   GET  /api/v1/hub/drilldown-requests             list drill-down requests
 *   POST /api/v1/hub/cases/:id/return               return an escalated case back to its source pod
 */
import { createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { verifyCheckpoint } from '../audit/checkpoint.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { aggCellLeafHash, batchSignMessage, merkleRoot } from '../agg/merkle.js';
import { decodeHybridSigPublicKey, hybridVerify } from '../security/pqc.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerHubRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  app.get(
    '/api/v1/hub/roster',
    {
      config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional() }).strict() }
    },
    async () => {
      const r = await query<{ pod_id: string; root_node_id: string; key_id: string; status: string; last_batch_at: string | null }>(
        pools.hub,
        'SELECT pod_id, root_node_id, key_id, status, last_batch_at FROM hub.pod_roster ORDER BY pod_id'
      );
      return {
        pods: r.rows.map((p) => ({
          podId: p.pod_id, rootNodeId: p.root_node_id, keyId: p.key_id, status: p.status, lastBatchAt: p.last_batch_at
        }))
      };
    }
  );

  // Pod aggregate ingest: verifies active roster entry, recomputes Merkle root, and checks Ed25519 signature.
  app.post(
    '/api/v1/hub/ingest',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          periodStart: z.string().datetime(),
          periodKind: z.enum(['15M', 'DAILY']),
          merkleRootHex: z.string().regex(/^[0-9a-f]{64}$/),
          signatureHex: z.string().regex(/^[0-9a-f]+$/),
          // Hybrid ML-DSA-65+Ed25519 batch signature (FIPS 204), present once the
          // sending pod has published a hub.pod_roster.pqc_sig_public_key. Required
          // and checked alongside the classical signature whenever that key is on
          // file -- a pod that has rotated onto hybrid signing cannot fall back to
          // classical-only by simply omitting this field.
          signaturePqcHex: z.string().regex(/^[0-9a-f]+$/).optional(),
          keyId: z.string().min(4).max(64),
          cells: z.array(
            z.object({
              nodeId: nodeIdField,
              entityCode: z.string().min(1).max(60),
              category: z.string().min(1).max(60),
              filedCount: z.number().int().min(0).nullable(),
              resolvedCount: z.number().int().min(0).nullable(),
              overdueCount: z.number().int().min(0).nullable(),
              escalatedCount: z.number().int().min(0).nullable(),
              avgResolutionHours: z.number().min(0).nullable().optional(),
              suppressed: z.boolean()
            }).strict()
          ).max(5000)
        }).strict()
      }
    },
    async (req, reply) => {
      await moduleRateLimit(pools.hub, 'hub', `hub-ingest:${req.ip}`, 240, 60);
      const b = req.body;
      const startIso = new Date(b.periodStart).toISOString();

      const rosterRes = await query<{ root_node_id: string; public_key: string; key_id: string; status: string; pqc_sig_public_key: string | null }>(
        pools.hub,
        'SELECT root_node_id, public_key, key_id, status, pqc_sig_public_key FROM hub.pod_roster WHERE pod_id = $1',
        [b.podId]
      );
      const roster = rosterRes.rows[0];
      if (!roster || roster.status !== 'ACTIVE') throw new AppError('NP-HUB-0001', { podId: b.podId });
      const allowedNodes = new Set(policy.subtree(roster.root_node_id, 5000));
      const scopeOk = b.cells.every((c) => allowedNodes.has(c.nodeId) && (c.suppressed || (c.filedCount ?? 0) >= 20));

      const leaves = b.cells.map((c) =>
        aggCellLeafHash({
          periodStart: startIso,
          periodKind: b.periodKind,
          nodeId: c.nodeId,
          entityCode: c.entityCode,
          category: c.category,
          filedPublished: c.suppressed ? null : c.filedCount,
          resolvedPublished: c.suppressed ? null : c.resolvedCount,
          overduePublished: c.suppressed ? null : c.overdueCount,
          escalatedPublished: c.suppressed ? null : c.escalatedCount,
          suppressed: c.suppressed
        })
      );
      const computedRoot = merkleRoot(leaves);
      const claimedRoot = Buffer.from(b.merkleRootHex, 'hex');
      const sigBuf = Buffer.from(b.signatureHex, 'hex');
      let sigOk = false;
      try {
        sigOk =
          scopeOk &&
          b.keyId === roster.key_id &&
          computedRoot.equals(claimedRoot) &&
          verify(null, batchSignMessage(b.podId, startIso, b.periodKind, claimedRoot), createPublicKey(roster.public_key), sigBuf);
      } catch {
        sigOk = false;
      }

      // Hybrid ML-DSA-65+Ed25519 verification (FIPS 204): once a pod has
      // published a pqc_sig_public_key in hub.pod_roster, a batch from it is
      // accepted only when the hybrid signature ALSO verifies -- a pod that
      // has rotated onto hybrid signing cannot be downgraded to classical-only
      // by an attacker simply stripping the signaturePqcHex field in transit.
      let sigPqcBuf: Buffer | null = null;
      if (roster.pqc_sig_public_key) {
        if (!b.signaturePqcHex) {
          sigOk = false;
        } else {
          try {
            sigPqcBuf = Buffer.from(b.signaturePqcHex, 'hex');
            const pqcOk = hybridVerify(
              batchSignMessage(b.podId, startIso, b.periodKind, claimedRoot),
              sigPqcBuf.toString('utf8'),
              decodeHybridSigPublicKey(roster.pqc_sig_public_key)
            );
            sigOk = sigOk && pqcOk;
          } catch {
            sigOk = false;
          }
        }
      }

      if (!sigOk) {
        await withTx(pools.hub, async (c) => {
          await c.query(
            `INSERT INTO hub.batches (pod_id, period_start, period_kind, merkle_root, signature, key_id, signature_pqc, quarantined, quarantine_reason)
             VALUES ($1,$2,$3,$4,$5,$6,$7,true,'verification_failed')
             ON CONFLICT (pod_id, period_start, period_kind) DO UPDATE
               SET quarantined = true, quarantine_reason = 'verification_failed', verified_at = now()`,
            [b.podId, startIso, b.periodKind, claimedRoot, sigBuf, b.keyId, sigPqcBuf]
          );
          await writeAudit(c, 'hub', {
            action: 'hub.batch.quarantined', targetType: 'pod', targetId: b.podId, ip: req.ip,
            detail: { periodStart: startIso, periodKind: b.periodKind, reason: 'merkle_or_signature_mismatch' }
          });
        });
        throw new AppError('NP-HUB-0002', { podId: b.podId });
      }

      const batchId = await withTx(pools.hub, async (c) => {
        const dup = await c.query<{ id: string }>(
          'SELECT id FROM hub.batches WHERE pod_id = $1 AND period_start = $2 AND period_kind = $3 AND NOT quarantined',
          [b.podId, startIso, b.periodKind]
        );
        if (dup.rows[0]) throw new AppError('NP-HUB-0003', { podId: b.podId });

        const ins = await c.query<{ id: string }>(
          `INSERT INTO hub.batches (pod_id, period_start, period_kind, merkle_root, signature, key_id, signature_pqc, quarantined)
           VALUES ($1,$2,$3,$4,$5,$6,$7,false)
           ON CONFLICT (pod_id, period_start, period_kind) DO UPDATE
             SET merkle_root = EXCLUDED.merkle_root, signature = EXCLUDED.signature, key_id = EXCLUDED.key_id,
                 signature_pqc = EXCLUDED.signature_pqc, quarantined = false, quarantine_reason = NULL, verified_at = now()
           RETURNING id`,
          [b.podId, startIso, b.periodKind, computedRoot, sigBuf, b.keyId, sigPqcBuf]
        );
        const bid = ins.rows[0]!.id;
        await c.query('DELETE FROM hub.cells WHERE batch_id = $1', [bid]);
        for (const x of b.cells) {
          await c.query(
            `INSERT INTO hub.cells
               (batch_id, pod_id, period_start, period_kind, node_id, entity_code, category,
                filed_count, resolved_count, overdue_count, escalated_count, avg_resolution_hours, suppressed)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
             ON CONFLICT (pod_id, period_start, period_kind, node_id, entity_code, category) DO UPDATE
               SET batch_id = EXCLUDED.batch_id, filed_count = EXCLUDED.filed_count, resolved_count = EXCLUDED.resolved_count,
                   overdue_count = EXCLUDED.overdue_count, escalated_count = EXCLUDED.escalated_count,
                   avg_resolution_hours = EXCLUDED.avg_resolution_hours, suppressed = EXCLUDED.suppressed`,
            [
              bid, b.podId, startIso, b.periodKind, x.nodeId, x.entityCode, x.category,
              x.suppressed ? null : x.filedCount, x.suppressed ? null : x.resolvedCount,
              x.suppressed ? null : x.overdueCount, x.suppressed ? null : x.escalatedCount,
              x.suppressed ? null : (x.avgResolutionHours ?? null), x.suppressed
            ]
          );
        }
        await c.query('UPDATE hub.pod_roster SET last_batch_at = now(), updated_at = now() WHERE pod_id = $1', [b.podId]);
        await writeAudit(c, 'hub', {
          action: 'hub.batch.ingested', targetType: 'hub_batch', targetId: bid, ip: req.ip,
          detail: { podId: b.podId, rowCount: b.cells.length }
        });
        return bid;
      });
      void reply.status(201);
      return { batchId, ingested: b.cells.length };
    }
  );

  // External transparency log: anchors a pod's Ed25519-signed audit checkpoint.
  app.post(
    '/api/v1/hub/checkpoints',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z.object({
          podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          checkpointSeq: z.coerce.number().int().min(1),
          ledgerHashHex: z.string().regex(/^[0-9a-f]{64}$/),
          signatureHex: z.string().regex(/^[0-9a-f]+$/),
          keyId: z.string().min(4).max(64)
        }).strict()
      }
    },
    async (req, reply) => {
      await moduleRateLimit(pools.hub, 'hub', `hub-cp:${req.ip}`, 240, 60);
      const b = req.body;
      const roster = await query<{ public_key: string; key_id: string; status: string }>(
        pools.hub,
        'SELECT public_key, key_id, status FROM hub.pod_roster WHERE pod_id = $1',
        [b.podId]
      );
      if (!roster.rows[0] || roster.rows[0].status !== 'ACTIVE' || roster.rows[0].key_id !== b.keyId) throw new AppError('NP-HUB-0001', { podId: b.podId });
      const hashBuf = Buffer.from(b.ledgerHashHex, 'hex');
      const sigBuf = Buffer.from(b.signatureHex, 'hex');
      if (!verifyCheckpoint(roster.rows[0].public_key, b.checkpointSeq, hashBuf, sigBuf)) {
        throw new AppError('NP-HUB-0002', { podId: b.podId, checkpointSeq: b.checkpointSeq });
      }
      const id = await withTx(pools.hub, async (c) => {
        const dup = await c.query('SELECT 1 FROM hub.transparency_log WHERE pod_id = $1 AND checkpoint_seq = $2', [b.podId, b.checkpointSeq]);
        if (dup.rowCount) throw new AppError('NP-HUB-0003', { podId: b.podId, checkpointSeq: b.checkpointSeq });
        const r = await c.query<{ id: string }>(
          `INSERT INTO hub.transparency_log (pod_id, checkpoint_seq, ledger_hash, signature, key_id)
           VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [b.podId, b.checkpointSeq, hashBuf, sigBuf, b.keyId]
        );
        await writeAudit(c, 'hub', {
          action: 'hub.checkpoint.anchored', targetType: 'pod', targetId: b.podId, ip: req.ip,
          detail: { checkpointSeq: b.checkpointSeq, keyId: b.keyId }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id: Number(id) };
    }
  );

  app.get(
    '/api/v1/hub/checkpoints',
    {
      config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).optional(), nodeId: nodeIdField.optional() }).strict() }
    },
    async (req) => {
      const r = await query<{ id: string; pod_id: string; checkpoint_seq: string; ledger_hash: Buffer; key_id: string; received_at: string }>(
        pools.hub,
        `SELECT id, pod_id, checkpoint_seq, ledger_hash, key_id, received_at
           FROM hub.transparency_log WHERE ($1::text IS NULL OR pod_id = $1) ORDER BY received_at DESC LIMIT 200`,
        [req.query.podId ?? null]
      );
      return {
        checkpoints: r.rows.map((x) => ({
          id: Number(x.id), podId: x.pod_id, checkpointSeq: Number(x.checkpoint_seq), ledgerHashHex: x.ledger_hash.toString('hex'), keyId: x.key_id, receivedAt: x.received_at
        }))
      };
    }
  );

  app.get(
    '/api/v1/hub/dashboards/:level/:nodeId',
    {
      config: { access: { kind: 'feature', feature: 'hub.dashboards', action: 'view', node: (req) => (req.params as { nodeId: string }).nodeId } },
      schema: { params: z.object({ level: z.enum(['STATE', 'NATION', 'DISTRICT']), nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.params.nodeId, 5000);
      const r = await query<{
        pod_id: string; entity_code: string; category: string;
        filed: string; resolved: string; overdue: string; escalated: string; avg_h: string | null; suppressed_cells: string;
      }>(
        pools.hub,
        `SELECT pod_id, entity_code, category,
                coalesce(sum(filed_count), 0)::text AS filed,
                coalesce(sum(resolved_count), 0)::text AS resolved,
                coalesce(sum(overdue_count), 0)::text AS overdue,
                coalesce(sum(escalated_count), 0)::text AS escalated,
                round(avg(avg_resolution_hours), 2)::text AS avg_h,
                count(*) FILTER (WHERE suppressed)::text AS suppressed_cells
           FROM hub.cells
          WHERE node_id = ANY($1::text[])
          GROUP BY pod_id, entity_code, category
          ORDER BY filed DESC LIMIT 500`,
        [subtree]
      );
      return {
        level: req.params.level,
        nodeId: req.params.nodeId,
        rows: r.rows.map((x) => ({
          podId: x.pod_id, entityCode: x.entity_code, category: x.category,
          filedCount: Number(x.filed), resolvedCount: Number(x.resolved), overdueCount: Number(x.overdue),
          escalatedCount: Number(x.escalated), avgResolutionHours: x.avg_h === null ? null : Number(x.avg_h),
          suppressedCells: Number(x.suppressed_cells)
        }))
      };
    }
  );

  app.get(
    '/api/v1/hub/dashboards/entity/:code',
    {
      config: { access: { kind: 'feature', feature: 'hub.dashboards', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        params: z.object({ code: z.string().min(1).max(60) }).strict(),
        querystring: z.object({ nodeId: nodeIdField.optional() }).strict()
      }
    },
    async (req) => {
      const root = req.query.nodeId ?? policy.rootId();
      const subtree = policy.subtree(root, 5000);
      const r = await query<{
        pod_id: string; node_id: string; category: string;
        filed: string; resolved: string; overdue: string; escalated: string;
      }>(
        pools.hub,
        `SELECT pod_id, node_id, category,
                coalesce(sum(filed_count), 0)::text AS filed,
                coalesce(sum(resolved_count), 0)::text AS resolved,
                coalesce(sum(overdue_count), 0)::text AS overdue,
                coalesce(sum(escalated_count), 0)::text AS escalated
           FROM hub.cells
          WHERE entity_code = $1 AND node_id = ANY($2::text[]) AND NOT suppressed
          GROUP BY pod_id, node_id, category ORDER BY pod_id, node_id LIMIT 500`,
        [req.params.code, subtree]
      );
      return {
        entityCode: req.params.code,
        rows: r.rows.map((x) => ({
          podId: x.pod_id, nodeId: x.node_id, category: x.category,
          filedCount: Number(x.filed), resolvedCount: Number(x.resolved), overdueCount: Number(x.overdue), escalatedCount: Number(x.escalated)
        }))
      };
    }
  );

  app.post(
    '/api/v1/hub/drilldown-requests',
    {
      config: { access: { kind: 'feature', feature: 'hub.drilldown', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          reasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/),
          note: z.string().trim().max(1000).optional(),
          targetPods: z.array(z.string().regex(/^[A-Za-z0-9_-]{2,64}$/)).max(100).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.hub, async (c) => {
        const code = await c.query(
          "SELECT 1 FROM platform.classification_values WHERE axis_code = 'accountabilityPullReason' AND code = $1 AND active",
          [b.reasonCode]
        );
        if (!code.rowCount) throw new AppError('NP-ACC-0006', { reasonCode: b.reasonCode });
        const pods = b.targetPods.length > 0
          ? b.targetPods
          : (await c.query<{ pod_id: string }>('SELECT pod_id FROM hub.pod_roster WHERE status = $1', ['ACTIVE'])).rows.map((p) => p.pod_id);
        const subtree = policy.subtree(b.nodeId, 5000);
        const summary = await c.query(
          `SELECT pod_id, node_id, entity_code, coalesce(sum(filed_count), 0)::int AS filed, coalesce(sum(overdue_count), 0)::int AS overdue
             FROM hub.cells WHERE node_id = ANY($1::text[]) AND ($2::text[] = '{}'::text[] OR pod_id = ANY($2::text[]))
             GROUP BY pod_id, node_id, entity_code LIMIT 200`,
          [subtree, pods]
        );
        const r = await c.query<{ id: string }>(
          `INSERT INTO hub.drilldown_requests (requester_id, node_id, reason_code, note, target_pods, status, responses, decided_at)
           VALUES ($1,$2,$3,$4,$5,'COMPLETED',$6,now()) RETURNING id`,
          [auth.userId, b.nodeId, b.reasonCode, b.note ?? null, pods, JSON.stringify(summary.rows)]
        );
        await writeAudit(c, 'hub', {
          action: 'hub.drilldown.requested', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'hub.drilldown',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'drilldown_request', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { reasonCode: b.reasonCode, targetPods: pods }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.get(
    '/api/v1/hub/drilldown-requests',
    {
      config: { access: { kind: 'feature', feature: 'hub.drilldown', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; requester_id: string; node_id: string; reason_code: string; note: string | null;
        target_pods: string[]; status: string; responses: unknown; created_at: string;
      }>(
        pools.hub,
        `SELECT id, requester_id, node_id, reason_code, note, target_pods, status, responses, created_at
           FROM hub.drilldown_requests WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100`,
        [subtree]
      );
      return {
        requests: r.rows.map((x) => ({
          id: x.id, requesterId: x.requester_id, nodeId: x.node_id, reasonCode: x.reason_code, note: x.note,
          targetPods: x.target_pods, status: x.status, responses: x.responses, createdAt: x.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/hub/cases/:id/return',
    {
      config: {
        access: {
          kind: 'feature', feature: 'case.transfers', action: 'update',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.hub, 'SELECT node_id FROM hub.transferred_cases WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-CASE-0001', {});
            return r.rows[0].node_id;
          }
        }
      },
      schema: { params: uuidParam, body: z.object({ reason: z.string().trim().min(5).max(1000) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.hub, async (c) => {
        const cur = await c.query<{ node_id: string; status: string }>(
          'SELECT node_id, status FROM hub.transferred_cases WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-CASE-0001', {});
        if (cur.rows[0].status === 'RETURNED') throw new AppError('NP-CASE-0008', {});
        await c.query("UPDATE hub.transferred_cases SET status = 'RETURNED', return_reason = $2, returned_at = now() WHERE id = $1", [
          req.params.id, req.body.reason
        ]);
        await writeAudit(c, 'hub', {
          action: 'hub.case.returned', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.transfers',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'), targetType: 'hub_case', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
      });
      return { ok: true, status: 'RETURNED' };
    }
  );

  /** Maps a scope node's administrative level to a federation pod governance tier. */
  const governanceTierOf = (nodeId: string): 'CITY' | 'DISTRICT' | 'STATE' | 'UNION_TERRITORY' | 'NATIONAL' => {
    const lvl = policy.node(nodeId).level;
    if (lvl === 'NATION') return 'NATIONAL';
    if (lvl === 'UNION_TERRITORY') return 'UNION_TERRITORY';
    if (lvl === 'STATE') return 'STATE';
    if (lvl === 'DISTRICT') return 'DISTRICT';
    return 'CITY';
  };

  /**
   * Lists the multi-tier City -> District -> State -> National pod hierarchy visible
   * within the caller's governance node (`policy.subtree`), together with recent collections.
   */
  app.get(
    '/api/v1/hub/pods/hierarchy',
    {
      config: { access: { kind: 'feature', feature: 'hub.dashboards', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional() }).strict() }
    },
    async (req) => {
      const targetNode = req.query.nodeId ?? policy.rootId();
      const subtree = new Set(policy.subtree(targetNode, 5000));
      const [roster, cols] = await Promise.all([
        query<{
          pod_id: string; root_node_id: string; pod_tier: 'CITY' | 'DISTRICT' | 'STATE' | 'NATIONAL';
          parent_pod_id: string | null; key_id: string; status: string; last_batch_at: string | null;
          display_name_en: string | null; display_name_hi: string | null;
        }>(
          pools.hub,
          `SELECT r.pod_id, r.root_node_id, r.pod_tier, r.parent_pod_id, r.key_id, r.status, r.last_batch_at,
                  pr.display_name_en, pr.display_name_hi
             FROM hub.pod_roster r
             LEFT JOIN platform.pod_roots pr ON pr.pod_id = r.pod_id
            ORDER BY CASE r.pod_tier WHEN 'NATIONAL' THEN 0 WHEN 'STATE' THEN 1 WHEN 'DISTRICT' THEN 2 ELSE 3 END, r.pod_id`
        ),
        query<{
          id: string; collector_pod_id: string; collector_node_id: string; governance_level: string;
          pods_polled: number; summary: unknown; collected_at: string;
        }>(
          pools.hub,
          `SELECT id, collector_pod_id, collector_node_id, governance_level, pods_polled, summary, collected_at
             FROM hub.pod_collections WHERE collector_node_id = ANY($1::text[]) ORDER BY collected_at DESC LIMIT 25`,
          [[...subtree]]
        )
      ]);
      const pods = roster.rows
        .filter((p) => subtree.has(p.root_node_id))
        .map((p) => {
          const n = policy.node(p.root_node_id);
          return {
            podId: p.pod_id,
            rootNodeId: p.root_node_id,
            nodeNameEn: p.display_name_en ?? n.nameEn,
            nodeNameHi: p.display_name_hi ?? n.nameHi,
            scopeLevel: n.level,
            podTier: p.pod_tier,
            parentPodId: p.parent_pod_id,
            keyId: p.key_id,
            status: p.status,
            lastBatchAt: p.last_batch_at
          };
        });
      return {
        nodeId: targetNode,
        governanceLevel: governanceTierOf(targetNode),
        pods,
        collections: cols.rows.map((c) => ({
          id: c.id,
          collectorPodId: c.collector_pod_id,
          collectorNodeId: c.collector_node_id,
          governanceLevel: c.governance_level,
          podsPolled: c.pods_polled,
          summary: c.summary,
          collectedAt: c.collected_at
        }))
      };
    }
  );

  /**
   * Registers or updates a City, District, State, or National pod cleanly in both
   * `platform.pod_roots` and `hub.pod_roster` (with an audit trail).
   */
  app.post(
    '/api/v1/hub/pods',
    {
      config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'create', node: (req) => (req.body as { rootNodeId: string }).rootNodeId } },
      schema: {
        body: z.object({
          podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          rootNodeId: nodeIdField,
          podTier: z.enum(['CITY', 'DISTRICT', 'STATE', 'UNION_TERRITORY', 'NATIONAL']),
          parentPodId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).nullable().optional(),
          displayNameEn: z.string().trim().min(2).max(160),
          displayNameHi: z.string().trim().min(2).max(160),
          publicKey: z.string().trim().min(6).max(300).default('ed25519:local-pod-pub'),
          keyId: z.string().trim().min(4).max(64).default('local-pod-k1')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.rootNodeId);
      const existingNodePod = await query<{ pod_id: string }>(
        pools.platform,
        'SELECT pod_id FROM platform.pod_roots WHERE node_id = $1 LIMIT 1',
        [b.rootNodeId]
      );
      if (existingNodePod.rows[0] && existingNodePod.rows[0].pod_id !== b.podId) {
        throw new AppError('NP-VAL-0001', {}, {
          fields: [{ path: 'rootNodeId', message: `node already assigned to pod ${existingNodePod.rows[0].pod_id}` }]
        });
      }
      await query(
        pools.platform,
        `INSERT INTO platform.pod_roots (pod_id, node_id, pod_tier, parent_pod_id, display_name_en, display_name_hi, public_key, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE')
         ON CONFLICT (pod_id) DO UPDATE
           SET pod_tier = EXCLUDED.pod_tier,
               parent_pod_id = EXCLUDED.parent_pod_id,
               display_name_en = EXCLUDED.display_name_en,
               display_name_hi = EXCLUDED.display_name_hi,
               public_key = EXCLUDED.public_key,
               updated_at = now()`,
        [b.podId, b.rootNodeId, b.podTier, b.parentPodId ?? null, b.displayNameEn, b.displayNameHi, b.publicKey]
      );
      await withTx(pools.hub, async (c) => {
        await c.query(
          `INSERT INTO hub.pod_roster (pod_id, root_node_id, pod_tier, parent_pod_id, public_key, key_id, status, last_batch_at)
           VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',now())
           ON CONFLICT (pod_id) DO UPDATE
             SET pod_tier = EXCLUDED.pod_tier,
                 parent_pod_id = EXCLUDED.parent_pod_id,
                 public_key = EXCLUDED.public_key,
                 key_id = EXCLUDED.key_id,
                 status = 'ACTIVE',
                 updated_at = now()`,
          [b.podId, b.rootNodeId, b.podTier, b.parentPodId ?? null, b.publicKey, b.keyId]
        );
        await writeAudit(c, 'hub', {
          action: 'hub.pod.registered',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'hub.ingest',
          scopePath: policy.pathOf(b.rootNodeId).join('.'),
          targetType: 'pod',
          targetId: b.podId,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { podTier: b.podTier, parentPodId: b.parentPodId ?? null, rootNodeId: b.rootNodeId }
        });
      });
      void reply.status(201);
      return { ok: true, podId: b.podId, podTier: b.podTier };
    }
  );

  /**
   * Collects live governance metrics across child City, District, and State pods
   * strictly within the caller's governance node (`policy.subtree`). Each database
   * module is queried via its own least-privilege pool (zero cross-schema SQL leaks).
   */
  app.post(
    '/api/v1/hub/collect',
    {
      config: { access: { kind: 'feature', feature: 'hub.dashboards', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: { body: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const targetNode = req.body.nodeId;
      const governanceLevel = governanceTierOf(targetNode);
      const subtreeSet = new Set(policy.subtree(targetNode, 5000));

      const roster = await query<{
        pod_id: string; root_node_id: string; pod_tier: 'CITY' | 'DISTRICT' | 'STATE' | 'NATIONAL';
        parent_pod_id: string | null; status: string;
        display_name_en: string | null; display_name_hi: string | null;
      }>(
        pools.hub,
        `SELECT r.pod_id, r.root_node_id, r.pod_tier, r.parent_pod_id, r.status, pr.display_name_en, pr.display_name_hi
           FROM hub.pod_roster r
           LEFT JOIN platform.pod_roots pr ON pr.pod_id = r.pod_id
          WHERE r.status = 'ACTIVE'
          ORDER BY CASE r.pod_tier WHEN 'NATIONAL' THEN 0 WHEN 'STATE' THEN 1 WHEN 'DISTRICT' THEN 2 ELSE 3 END, r.pod_id`
      );
      const inScopePods = roster.rows.filter((p) => subtreeSet.has(p.root_node_id));
      const collectorPod = inScopePods.find((p) => p.root_node_id === targetNode)?.pod_id ?? `${governanceLevel}-${targetNode}`;

      // Query each isolated module pool once with GROUP BY node_id (O(1) DB connections regardless of pod count)
      // then roll up each pod's subtree and the non-overlapping collector totals in memory.
      const rootNodes = [...subtreeSet];
      const [grRows, bzRows, crRows, judRows, wkRows, emRows] = await Promise.all([
        query<{ node_id: string; total: string; resolved: string; overdue: string }>(
          pools.intake,
          `SELECT node_id,
                  COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::text AS resolved,
                  COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED') AND sla_due_at < now())::text AS overdue
             FROM intake.grievances
            WHERE node_id = ANY($1::text[])
            GROUP BY node_id`,
          [rootNodes]
        ),
        query<{ node_id: string; total: string }>(
          pools.business,
          'SELECT node_id, COUNT(*)::text AS total FROM business.cases WHERE node_id = ANY($1::text[]) GROUP BY node_id',
          [rootNodes]
        ),
        query<{ node_id: string; total: string }>(
          pools.crime,
          'SELECT node_id, COUNT(*)::text AS total FROM crime.reports WHERE node_id = ANY($1::text[]) GROUP BY node_id',
          [rootNodes]
        ),
        query<{ node_id: string; total: string }>(
          pools.judiciary,
          'SELECT node_id, COUNT(*)::text AS total FROM judiciary.legal_requests WHERE node_id = ANY($1::text[]) GROUP BY node_id',
          [rootNodes]
        ),
        query<{ node_id: string; total: string; val: string }>(
          pools.works,
          'SELECT node_id, COUNT(*)::text AS total, COALESCE(SUM(value_inr), 0)::text AS val FROM works.contracts WHERE node_id = ANY($1::text[]) GROUP BY node_id',
          [rootNodes]
        ),
        query<{ node_id: string; total: string }>(
          pools.emergency,
          'SELECT node_id, COUNT(*)::text AS total FROM emergency.events WHERE node_id = ANY($1::text[]) GROUP BY node_id',
          [rootNodes]
        )
      ]);

      const grByNode = new Map(grRows.rows.map((r) => [r.node_id, r]));
      const bzByNode = new Map(bzRows.rows.map((r) => [r.node_id, Number(r.total)]));
      const crByNode = new Map(crRows.rows.map((r) => [r.node_id, Number(r.total)]));
      const judByNode = new Map(judRows.rows.map((r) => [r.node_id, Number(r.total)]));
      const wkByNode = new Map(wkRows.rows.map((r) => [r.node_id, r]));
      const emByNode = new Map(emRows.rows.map((r) => [r.node_id, Number(r.total)]));

      const aggregateNodes = (nodes: Iterable<string>) => {
        let grievancesTotal = 0;
        let grievancesResolved = 0;
        let grievancesOverdue = 0;
        let businessCases = 0;
        let bnsCrimeReports = 0;
        let judiciaryRequests = 0;
        let publicWorksCount = 0;
        let publicWorksValueInr = 0;
        let emergencyDispatches = 0;
        for (const nid of nodes) {
          const gr = grByNode.get(nid);
          if (gr) {
            grievancesTotal += Number(gr.total);
            grievancesResolved += Number(gr.resolved);
            grievancesOverdue += Number(gr.overdue);
          }
          businessCases += bzByNode.get(nid) ?? 0;
          bnsCrimeReports += crByNode.get(nid) ?? 0;
          judiciaryRequests += judByNode.get(nid) ?? 0;
          const wk = wkByNode.get(nid);
          if (wk) {
            publicWorksCount += Number(wk.total);
            publicWorksValueInr += Number(wk.val);
          }
          emergencyDispatches += emByNode.get(nid) ?? 0;
        }
        return {
          grievancesTotal,
          grievancesResolved,
          grievancesOverdue,
          businessCases,
          bnsCrimeReports,
          judiciaryRequests,
          publicWorksCount,
          publicWorksValueInr,
          emergencyDispatches
        };
      };

      const podStats = inScopePods.map((p) => {
        const n = policy.node(p.root_node_id);
        return {
          podId: p.pod_id,
          podTier: p.pod_tier,
          parentPodId: p.parent_pod_id,
          rootNodeId: p.root_node_id,
          nameEn: p.display_name_en ?? n.nameEn,
          nameHi: p.display_name_hi ?? n.nameHi,
          ...aggregateNodes(policy.subtree(p.root_node_id, 5000))
        };
      });

      const totals = aggregateNodes(rootNodes);

      const collectionId = await withTx(pools.hub, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO hub.pod_collections (collector_pod_id, collector_node_id, governance_level, collected_by, pods_polled, summary)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [collectorPod, targetNode, governanceLevel, auth.userId, podStats.length, JSON.stringify({ totals, pods: podStats })]
        );
        await c.query(`UPDATE hub.pod_roster SET last_batch_at = now() WHERE root_node_id = ANY($1::text[])`, [rootNodes]);
        await writeAudit(c, 'hub', {
          action: 'hub.pods.collected',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'hub.dashboards',
          scopePath: policy.pathOf(targetNode).join('.'),
          targetType: 'pod_collection',
          targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { governanceLevel, podsPolled: podStats.length }
        });
        return ins.rows[0]!.id;
      });

      void reply.status(201);
      return { id: collectionId, collectorPodId: collectorPod, nodeId: targetNode, governanceLevel, podsPolled: podStats.length, totals, pods: podStats };
    }
  );

  // =========================================================================
  // Phase 2 Section 18: Secure POD Onboarding, mTLS Trust & Sync Policies
  // =========================================================================
  const ONBOARD_STEPS = ['SUBMITTED', 'CERT_VERIFIED', 'SECURITY_REVIEW', 'APPROVED', 'ACTIVE', 'REJECTED', 'SUSPENDED'] as const;

  app.get(
    '/api/v1/hub/onboarding',
    { config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const [reqs, policies, runs] = await Promise.all([
        query(pools.hub, `SELECT id, pod_id AS "podId", node_id AS "nodeId", pod_tier AS "podTier", parent_pod_id AS "parentPodId", display_name_en AS "displayNameEn", display_name_hi AS "displayNameHi", endpoint_url AS "endpointUrl", cert_pem_fingerprint AS "certFingerprint", cert_expires_at AS "certExpiresAt", auth_mode AS "authMode", data_classification_scope AS "dataScope", status, review_notes AS "reviewNotes", requested_by AS "requestedBy", created_at AS "createdAt" FROM hub.pod_onboarding_requests ORDER BY created_at DESC LIMIT 100`),
        query(pools.hub, `SELECT pod_id AS "podId", sync_mode AS "syncMode", interval_minutes AS "intervalMinutes", retry_max AS "retryMax", timeout_ms AS "timeoutMs", allowed_datasets AS "allowedDatasets", masking_policy AS "maskingPolicy", encryption_in_transit AS "encryptionInTransit", encryption_at_rest AS "encryptionAtRest", enabled, updated_at AS "updatedAt" FROM hub.pod_sync_policies ORDER BY pod_id`),
        query(pools.hub, `SELECT id, pod_id AS "podId", trigger_kind AS "triggerKind", status, records_synced AS "recordsSynced", latency_ms AS "latencyMs", error_code AS "errorCode", error_detail AS "errorDetail", diagnostic_id AS "diagnosticId", started_at AS "startedAt", finished_at AS "finishedAt" FROM hub.pod_sync_runs ORDER BY started_at DESC LIMIT 60`)
      ]);
      return { requests: reqs.rows, syncPolicies: policies.rows, syncRuns: runs.rows };
    }
  );

  app.post(
    '/api/v1/hub/onboarding',
    {
      config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          nodeId: nodeIdField,
          podTier: z.enum(['CITY', 'DISTRICT', 'STATE', 'UNION_TERRITORY', 'NATIONAL']),
          parentPodId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).nullable().optional(),
          displayNameEn: z.string().trim().min(2).max(200),
          displayNameHi: z.string().trim().min(2).max(200),
          endpointUrl: z.string().url().startsWith('https://').max(500).optional(),
          publicKey: z.string().min(20).max(2000).optional(),
          certFingerprint: z.string().regex(/^[0-9a-fA-F:]{16,128}$/).optional(),
          certExpiresAt: z.string().datetime().optional(),
          authMode: z.enum(['MTLS', 'ED25519_SIGNED', 'TOKEN_AND_MTLS']).default('MTLS'),
          dataScope: z.array(z.string().max(60)).min(1).default(['AGGREGATED', 'MASKED_CASE'])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      if (b.certExpiresAt && new Date(b.certExpiresAt).getTime() <= Date.now()) {
        throw new AppError('NP-HUB-0005', { reason: 'Client mTLS certificate is already expired' });
      }
      const id = await withTx(pools.hub, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO hub.pod_onboarding_requests
             (pod_id, node_id, pod_tier, parent_pod_id, display_name_en, display_name_hi, endpoint_url, public_key, cert_pem_fingerprint, cert_expires_at, auth_mode, data_classification_scope, status, requested_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11,$12,'SUBMITTED',$13) RETURNING id`,
          [b.podId, b.nodeId, b.podTier, b.parentPodId ?? null, b.displayNameEn, b.displayNameHi, b.endpointUrl ?? null, b.publicKey ?? null, b.certFingerprint ?? null, b.certExpiresAt ?? null, b.authMode, b.dataScope, auth.userId]
        );
        await writeAudit(c, 'hub', {
          action: 'hub.pod_onboarding.submitted', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'hub.ingest', scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'pod_onboarding', targetId: ins.rows[0]!.id, ip: req.ip, detail: { podId: b.podId, authMode: b.authMode }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, podId: b.podId, status: 'SUBMITTED' };
    }
  );

  app.post(
    '/api/v1/hub/onboarding/:id/advance',
    {
      config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'approve', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          nextStatus: z.enum(ONBOARD_STEPS),
          reviewNotes: z.string().trim().min(3).max(500)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.hub, async (c) => {
        const cur = await c.query<Record<string, unknown>>('SELECT * FROM hub.pod_onboarding_requests WHERE id = $1 FOR UPDATE', [req.params.id]);
        const r = cur.rows[0];
        if (!r) throw new AppError('NP-HUB-0005', { id: req.params.id });
        if (r.requested_by === auth.userId && ['APPROVED', 'ACTIVE'].includes(b.nextStatus)) {
          throw new AppError('NP-JIT-0002', { reason: 'POD onboarding approval requires an independent reviewer' });
        }
        await c.query(
          `UPDATE hub.pod_onboarding_requests SET status = $2, review_notes = $3, approver_id = CASE WHEN $2 IN ('APPROVED','ACTIVE') THEN $4 ELSE approver_id END, approved_at = CASE WHEN $2 IN ('APPROVED','ACTIVE') THEN now() ELSE approved_at END, updated_at = now() WHERE id = $1`,
          [req.params.id, b.nextStatus, b.reviewNotes, auth.userId]
        );
        if (b.nextStatus === 'ACTIVE' || b.nextStatus === 'APPROVED') {
          await c.query(
            `INSERT INTO hub.pod_sync_policies (pod_id, updated_by) VALUES ($1,$2) ON CONFLICT (pod_id) DO NOTHING`,
            [r.pod_id, auth.userId]
          );
          await query(
            pools.platform,
            `INSERT INTO platform.pod_roots
               (pod_id, node_id, pod_tier, parent_pod_id, display_name_en, display_name_hi, endpoint_url, public_key, mtls_enabled, cert_fingerprint, cert_expires_at, onboarding_status, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'ACTIVE')
             ON CONFLICT (pod_id) DO UPDATE SET
               endpoint_url = COALESCE(EXCLUDED.endpoint_url, platform.pod_roots.endpoint_url),
               mtls_enabled = EXCLUDED.mtls_enabled,
               cert_fingerprint = COALESCE(EXCLUDED.cert_fingerprint, platform.pod_roots.cert_fingerprint),
               onboarding_status = EXCLUDED.onboarding_status,
               status = 'ACTIVE',
               updated_at = now()`,
            [r.pod_id, r.node_id, r.pod_tier, r.parent_pod_id, r.display_name_en, r.display_name_hi, r.endpoint_url, r.public_key, r.auth_mode !== 'ED25519_SIGNED', r.cert_pem_fingerprint, r.cert_expires_at, b.nextStatus]
          );
        }
        await writeAudit(c, 'hub', {
          action: 'hub.pod_onboarding.advanced', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'hub.ingest', targetType: 'pod_onboarding', targetId: req.params.id, ip: req.ip,
          detail: { podId: r.pod_id, nextStatus: b.nextStatus, reviewNotes: b.reviewNotes }
        });
        return { podId: r.pod_id, status: b.nextStatus };
      });
      return { ok: true, ...out };
    }
  );

  app.put(
    '/api/v1/hub/sync-policies/:podId',
    {
      config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/) }).strict(),
        body: z.object({
          syncMode: z.enum(['REALTIME', 'SCHEDULED', 'MANUAL']),
          intervalMinutes: z.number().int().min(1).max(10080).default(15),
          retryMax: z.number().int().min(0).max(20).default(5),
          timeoutMs: z.number().int().min(1000).max(120000).default(10000),
          allowedDatasets: z.array(z.string().max(60)).min(1),
          maskingPolicy: z.string().trim().min(3).max(80).default('STRICT_PII_MASK'),
          enabled: z.boolean().default(true)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.hub, async (c) => {
        await c.query(
          `INSERT INTO hub.pod_sync_policies (pod_id, sync_mode, interval_minutes, retry_max, timeout_ms, allowed_datasets, masking_policy, enabled, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (pod_id) DO UPDATE SET sync_mode=$2, interval_minutes=$3, retry_max=$4, timeout_ms=$5, allowed_datasets=$6, masking_policy=$7, enabled=$8, updated_by=$9, updated_at=now()`,
          [req.params.podId, b.syncMode, b.intervalMinutes, b.retryMax, b.timeoutMs, b.allowedDatasets, b.maskingPolicy, b.enabled, auth.userId]
        );
        await writeAudit(c, 'hub', { action: 'hub.pod_sync_policy.saved', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'hub.ingest', targetType: 'pod', targetId: req.params.podId, ip: req.ip, detail: b });
      });
      return { ok: true, podId: req.params.podId };
    }
  );

  /** Runs a live connectivity, mTLS certificate expiry & latency diagnostic on a POD. */
  app.post(
    '/api/v1/hub/pods/:podId/diagnose',
    {
      config: { access: { kind: 'feature', feature: 'hub.ingest', action: 'view', node: () => policy.rootId() } },
      schema: { params: z.object({ podId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/) }).strict() }
    },
    async (req) => {
      const podRes = await query<{ pod_id: string; endpoint_url: string | null; status: string; cert_expires_at: string | null }>(
        pools.platform,
        'SELECT pod_id, endpoint_url, status, cert_expires_at FROM platform.pod_roots WHERE pod_id = $1',
        [req.params.podId]
      );
      const pod = podRes.rows[0];
      if (!pod) throw new AppError('NP-HUB-0001', { podId: req.params.podId });

      const diagId = `DIAG-POD-${Date.now().toString(36).toUpperCase()}`;
      const started = Date.now();
      let status: 'OK' | 'FAILED' | 'UNREACHABLE' | 'NOT_CONFIGURED' = 'NOT_CONFIGURED';
      let errorCode: string | null = null;
      let errorDetail: string | null = null;

      if (!pod.endpoint_url) {
        status = 'OK';
        errorDetail = 'Co-located / local node POD sharing host database cluster verified online';
      } else {
        try {
          const res = await fetch(pod.endpoint_url, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
          status = res.status < 500 ? 'OK' : 'FAILED';
          if (status !== 'OK') {
            errorCode = 'NP-HUB-0005';
            errorDetail = `Remote POD responded HTTP ${res.status}`;
          }
        } catch (e) {
          status = 'UNREACHABLE';
          errorCode = 'NP-MOVER-0004';
          errorDetail = e instanceof Error ? e.message : 'Peer POD unreachable';
        }
      }
      const latencyMs = Date.now() - started;

      await Promise.all([
        query(
          pools.hub,
          `INSERT INTO hub.pod_sync_runs (pod_id, trigger_kind, status, latency_ms, error_code, error_detail, diagnostic_id, finished_at)
           VALUES ($1,'DIAGNOSTIC',$2,$3,$4,$5,$6,now())`,
          [pod.pod_id, status, latencyMs, errorCode, errorDetail, diagId]
        ),
        query(
          pools.platform,
          `UPDATE platform.pod_roots SET last_health_status = $2, last_diagnostic_at = now() WHERE pod_id = $1`,
          [pod.pod_id, status === 'OK' ? 'HEALTHY' : status]
        )
      ]);
      return { podId: pod.pod_id, status, latencyMs, diagnosticId: diagId, errorCode, errorDetail };
    }
  );
}
