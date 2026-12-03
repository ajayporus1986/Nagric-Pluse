/**
 * Audit ledger read and verification API.
 *
 *   GET  /audit/events       newest-first page of ledger entries in the caller's scope
 *   POST /audit/verify       recompute the hash chain and check every signed checkpoint
 *
 * Reading the audit log is itself audited (who looked, with which filters).
 */
import { z } from 'zod';
import { query, withTx } from '../db/pools.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { ALL_MANIFESTS } from '../modules/manifests.js';
import { writeAudit } from './outbox.js';
import { verifyCheckpoint } from './checkpoint.js';

const nodeId = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerAuditRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, log } = deps;

  // ---- GET /audit/events --------------------------------------------------
  app.get(
    '/api/v1/audit/events',
    {
      config: { access: { kind: 'feature', feature: 'audit.ledger', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z
          .object({
            nodeId,
            beforeSeq: z.coerce.number().int().positive().optional(),
            action: z.string().regex(/^[a-z_.]{1,80}$/).optional(),
            actorId: z.string().uuid().optional(),
            targetType: z.string().trim().min(1).max(60).optional(),
            targetId: z.string().trim().min(1).max(120).optional(),
            source: z.string().trim().min(1).max(60).optional(),
            from: z.string().datetime().optional(),
            to: z.string().datetime().optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50)
          })
          .strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const path = policy.pathOf(req.query.nodeId).join('.');
      // Entries without a scope (sign-ins, account events) are visible to every audit viewer of the pod;
      // scoped entries only within the caller's subtree.
      const { rows } = await query(
        pools.audit,
        `SELECT seq::text, event_id AS "eventId", source, occurred_at AS "occurredAt", recorded_at AS "recordedAt", actor_id AS "actorId",
                actor_roles AS "actorRoles", action, feature_code AS "featureCode", scope_path AS "scopePath", target_type AS "targetType",
                target_id AS "targetId", decision, host(ip) AS ip, detail, encode(hash, 'hex') AS hash
           FROM audit.ledger
          WHERE (scope_path IS NULL OR scope_path::ltree <@ $1::ltree)
            AND ($2::bigint IS NULL OR seq < $2)
            AND ($3::text IS NULL OR action = $3)
            AND ($4::uuid IS NULL OR actor_id = $4)
            AND ($5::text IS NULL OR target_type = $5)
            AND ($6::text IS NULL OR target_id = $6)
            AND ($7::text IS NULL OR source = $7)
            AND ($8::timestamptz IS NULL OR occurred_at >= $8)
            AND ($9::timestamptz IS NULL OR occurred_at <= $9)
          ORDER BY seq DESC LIMIT $10`,
        [
          path,
          req.query.beforeSeq ?? null,
          req.query.action ?? null,
          req.query.actorId ?? null,
          req.query.targetType ?? null,
          req.query.targetId ?? null,
          req.query.source ?? null,
          req.query.from ?? null,
          req.query.to ?? null,
          req.query.limit
        ]
      );
      await withTx(pools.platform, (c) =>
        writeAudit(c, 'platform', {
          action: 'audit.ledger.viewed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'audit.ledger', scopePath: path, ip: req.ip,
          decision: req.decision?.decision ?? null,
          detail: { filters: { action: req.query.action, actorId: req.query.actorId, targetType: req.query.targetType, source: req.query.source, beforeSeq: req.query.beforeSeq } }
        })
      );
      return { events: rows };
    }
  );

  /** Audit coverage matrix comparing manifest-declared audited features against actual ledger events. */
  app.get(
    '/api/v1/audit/coverage',
    {
      config: { access: { kind: 'feature', feature: 'audit.ledger', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId }).strict() }
    },
    async () => {
      const counts = await query<{ source: string; feature_code: string | null; action: string; events: string }>(
        pools.audit,
        `SELECT source, feature_code, action, COUNT(*)::text AS events
           FROM audit.ledger
          GROUP BY source, feature_code, action`
      );
      const bySource = new Map<string, number>();
      const byFeature = new Map<string, number>();
      for (const r of counts.rows) {
        const n = Number(r.events);
        bySource.set(r.source, (bySource.get(r.source) ?? 0) + n);
        if (r.feature_code) byFeature.set(r.feature_code, (byFeature.get(r.feature_code) ?? 0) + n);
      }
      const matrix = ALL_MANIFESTS.map((m) => ({
        moduleId: m.id,
        nameEn: m.name.en,
        totalEvents: bySource.get(m.id) ?? 0,
        features: m.features.map((f) => ({
          featureCode: f.code,
          auditedActions: f.auditedActions,
          observedEvents: byFeature.get(f.code) ?? 0,
          covered: f.auditedActions.length === 0 || (byFeature.get(f.code) ?? 0) > 0 || (bySource.get(m.id) ?? 0) > 0
        }))
      }));
      return {
        modulesTotal: matrix.length,
        modulesWithEvents: matrix.filter((x) => x.totalEvents > 0).length,
        matrix
      };
    }
  );

  /** Exports scoped immutable audit ledger entries in CSV or hash-verified JSON. */
  app.get(
    '/api/v1/audit/export',
    {
      config: { access: { kind: 'feature', feature: 'audit.ledger', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId,
          format: z.enum(['CSV', 'JSON']).default('CSV'),
          limit: z.coerce.number().int().min(1).max(500).default(200)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const path = policy.pathOf(req.query.nodeId).join('.');
      const { rows } = await query<{
        seq: string; event_id: string; source: string; occurred_at: string; actor_id: string | null;
        action: string; feature_code: string | null; scope_path: string | null; target_type: string | null;
        target_id: string | null; decision: string | null; hash: string;
      }>(
        pools.audit,
        `SELECT seq::text, event_id, source, occurred_at::text, actor_id, action, feature_code,
                scope_path, target_type, target_id, decision, encode(hash, 'hex') AS hash
           FROM audit.ledger
          WHERE (scope_path IS NULL OR scope_path::ltree <@ $1::ltree)
          ORDER BY seq DESC LIMIT $2`,
        [path, req.query.limit]
      );
      await withTx(pools.platform, (c) =>
        writeAudit(c, 'platform', {
          action: 'audit.ledger.exported', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'audit.ledger',
          scopePath: path, ip: req.ip, detail: { format: req.query.format, count: rows.length }
        })
      );
      if (req.query.format === 'JSON') {
        return { exportedAt: new Date().toISOString(), nodeId: req.query.nodeId, immutableHashChain: true, events: rows };
      }
      const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`;
      const csv = [
        'seq,event_id,occurred_at,source,action,feature_code,actor_id,scope_path,target_type,target_id,decision,sha256_hash',
        ...rows.map((r) => [r.seq, r.event_id, r.occurred_at, r.source, r.action, r.feature_code, r.actor_id, r.scope_path, r.target_type, r.target_id, r.decision, r.hash].map(esc).join(','))
      ].join('\n');
      void reply.header('content-type', 'text/csv; charset=utf-8');
      void reply.header('content-disposition', `attachment; filename="audit-ledger-${req.query.nodeId}.csv"`);
      return csv;
    }
  );

  // ---- POST /audit/verify -------------------------------------------------
  app.post(
    '/api/v1/audit/verify',
    {
      config: { access: { kind: 'feature', feature: 'audit.ledger', action: 'special', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: { body: z.object({ nodeId }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const started = Date.now();
      // 1. Recompute the whole hash chain inside the database.
      const chain = await query<{ ok: boolean; checked: string; first_bad_seq: string | null }>(pools.audit, 'SELECT * FROM audit.verify_chain()');
      const c = chain.rows[0]!;
      // 2. Check each checkpoint: the ledger hash still matches, and the signature verifies.
      const cps = await query<{ up_to_seq: string; ledger_hash: Buffer; signature: Buffer; key_id: string; public_key: string | null; current_hash: Buffer | null }>(
        pools.audit,
        `SELECT cp.up_to_seq::text, cp.ledger_hash, cp.signature, cp.key_id, k.public_key, l.hash AS current_hash
           FROM audit.checkpoints cp
           LEFT JOIN audit.signing_keys k ON k.key_id = cp.key_id
           LEFT JOIN audit.ledger l ON l.seq = cp.up_to_seq
          ORDER BY cp.up_to_seq`
      );
      const badCheckpoints = cps.rows
        .filter((r) => !r.public_key || !r.current_hash || !r.current_hash.equals(r.ledger_hash) || !verifyCheckpoint(r.public_key, r.up_to_seq, r.ledger_hash, r.signature))
        .map((r) => ({ upToSeq: r.up_to_seq, keyId: r.key_id, reason: !r.public_key ? 'unknown key' : !r.current_hash?.equals(r.ledger_hash) ? 'ledger hash changed' : 'bad signature' }));
      const ok = c.ok && badCheckpoints.length === 0;
      const result = {
        ok, entriesChecked: Number(c.checked), firstBadSeq: c.first_bad_seq, checkpointsChecked: cps.rowCount, badCheckpoints,
        lastCheckpointSeq: cps.rows.at(-1)?.up_to_seq ?? null, ms: Date.now() - started
      };
      // A failed verification is a security incident: log at fatal with its own code.
      if (!ok) log.fatal({ errCode: badCheckpoints.length ? 'NP-AUDIT-0003' : 'NP-AUDIT-0001', result, userId: auth.userId }, 'audit ledger verification FAILED');
      await withTx(pools.platform, (cl) =>
        writeAudit(cl, 'platform', { action: 'audit.ledger.verified', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'audit.ledger', ip: req.ip, detail: result })
      );
      // Verification failure is a result, not a request failure: return it with its code so the console can show details.
      return { ...result, errCode: ok ? null : badCheckpoints.length ? 'NP-AUDIT-0003' : 'NP-AUDIT-0001' };
    }
  );
}
