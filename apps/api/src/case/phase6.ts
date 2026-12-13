/**
 * Case engine Phase 6 extensions:
 *   - M3 / F37 Cross-pod & hub case transfers with signed redirect tombstone
 *   - F119 Joint cases across multiple partner departments
 *   - F122 Vacancy & officer caseload panel + F123 caseload alerts
 */
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { randomToken, sha256 } from '../security/crypto.js';
import { encryptEnvelope } from '../mover/envelope.js';
import { keyIdOf } from '../audit/checkpoint.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerPhase6CaseRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg, ring } = deps;

  async function grievanceNode(id: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.case, 'SELECT node_id FROM intake.grievances WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-CASE-0001', { id });
    return r.rows[0].node_id;
  }

  async function podKey() {
    const file = cfg.FEDERATION_SIGNING_KEY_FILE ?? process.env.AUDIT_SIGNING_KEY_FILE;
    if (!file) return null;
    try {
      const k = createPrivateKey(await readFile(file, 'utf8'));
      // keyIdOf requires a public-key export (spki/der): a PrivateKeyObject
      // cannot be exported that way and throws ERR_INVALID_ARG_VALUE, so the
      // public key must be derived from the private key first.
      return k.asymmetricKeyType === 'ed25519' ? { privateKey: k, keyId: keyIdOf(createPublicKey(k)) } : null;
    } catch {
      return null;
    }
  }

  // ===== F37 / M3 Case transfer ============================================
  app.post(
    '/api/v1/case/grievances/:id/transfer',
    {
      config: { access: { kind: 'feature', feature: 'case.transfers', action: 'create', node: (req) => grievanceNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          toNodeId: nodeIdField,
          targetPodId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/),
          reason: z.string().trim().min(5).max(1000)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.toNodeId);
      const key = await podKey();
      const redirectToken = randomToken();
      const redirectHash = sha256(redirectToken);

      const out = await withTx(pools.case, async (c) => {
        const gRes = await c.query<{
          id: string; reference_code: string; node_id: string; status: string; subtype: string;
          sla_due_at: string | null; escalation_level: number;
        }>(
          `SELECT id, reference_code, node_id, status, subtype, sla_due_at, escalation_level
             FROM intake.grievances WHERE id = $1 FOR UPDATE`,
          [req.params.id]
        );
        const g = gRes.rows[0];
        if (!g) throw new AppError('NP-CASE-0001', { id: req.params.id });
        if (['CLOSED', 'REJECTED', 'MERGED', 'TRANSFERRED'].includes(g.status)) {
          throw new AppError('NP-CASE-0008', { status: g.status });
        }
        if (g.node_id === b.toNodeId) throw new AppError('NP-CASE-0009', {});

        const podRow = await c.query<{ endpoint_url: string | null }>(
          'SELECT endpoint_url FROM platform.pod_roots WHERE pod_id = $1 AND status = $2',
          [b.targetPodId, 'ACTIVE']
        );
        if (!podRow.rows[0]) throw new AppError('NP-MOVER-0004', { targetPodId: b.targetPodId });
        const idempKey = `M3:${g.id}:${b.targetPodId}`;
        const m3Payload = {
          sourcePodId: cfg.FEDERATION_POD_ID,
          sourceCaseId: g.id,
          referenceCode: g.reference_code,
          fromNodeId: g.node_id,
          toNodeId: b.toNodeId,
          subtype: g.subtype,
          slaDueAt: g.sla_due_at,
          escalationLevel: g.escalation_level,
          reason: b.reason
        };
        const sealed = encryptEnvelope(ring, 'M3', idempKey, m3Payload, key?.privateKey ?? null);
        const env = await c.query<{ id: string }>(
          `INSERT INTO mover.outbound
             (contract_id, purpose, sender_pod, receiver_pod, receiver_url, idempotency_key, payload_enc, payload_hash, signature, key_id, expires_at, created_by)
           VALUES ('M3','case_transfer',$1,$2,$3,$4,$5,$6,$7,$8, now() + interval '24 hours',$9)
           RETURNING id`,
          [cfg.FEDERATION_POD_ID, b.targetPodId, podRow.rows[0]?.endpoint_url ?? null, idempKey, sealed.payloadEnc, sealed.payloadHash, sealed.signature, key?.keyId ?? null, auth.userId]
        );
        const envelopeId = env.rows[0]!.id;

        const tr = await c.query<{ id: string }>(
          `INSERT INTO "case".transfers (grievance_id, from_node_id, to_node_id, target_pod_id, reason, envelope_id, redirect_token_hash, state, initiated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'INITIATED',$8) RETURNING id`,
          [g.id, g.node_id, b.toNodeId, b.targetPodId, b.reason, envelopeId, redirectHash, auth.userId]
        );
        await c.query(
          `INSERT INTO mover.sagas (saga_kind, subject_id, state, steps) VALUES ('CASE_TRANSFER', $1, 'STARTED', $2)`,
          [tr.rows[0]!.id, JSON.stringify([{ step: 'tombstone_created', at: new Date().toISOString() }, { step: 'envelope_queued', envelopeId }])]
        );
        await c.query('UPDATE "case".assignments SET unassigned_at = now() WHERE grievance_id = $1 AND unassigned_at IS NULL', [g.id]);
        await c.query(
          `UPDATE intake.grievances
              SET status = 'TRANSFERRED', transferred_to_node = $2, transfer_envelope_id = $3, redirect_token_hash = $4, updated_at = now()
            WHERE id = $1`,
          [g.id, b.toNodeId, envelopeId, redirectHash]
        );
        await c.query(
          `INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, actor_user_id, note)
           VALUES ($1,$2,'TRANSFERRED',$3,$4)`,
          [g.id, g.status, auth.userId, `Transferred to ${b.targetPodId} (${b.toNodeId}): ${b.reason}`]
        );
        await writeAudit(c, 'case', {
          action: 'case.transfer.initiated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.transfers',
          scopePath: policy.pathOf(g.node_id).join('.'), targetType: 'grievance', targetId: g.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { toNodeId: b.toNodeId, targetPodId: b.targetPodId, envelopeId }
        });
        return { transferId: tr.rows[0]!.id, envelopeId };
      });
      void reply.status(201);
      return { ...out, redirectToken, status: 'TRANSFERRED' };
    }
  );

  // Public redirect follow so a citizen's transfer link works across tiers without leaking PII.
  app.get(
    '/api/v1/public/transfers/redirect',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict() }
    },
    async (req) => {
      const h = sha256(req.query.token);
      const r = await query<{
        grievance_id: string; from_node_id: string; to_node_id: string; target_pod_id: string;
        envelope_id: string; state: string; created_at: string;
      }>(
        pools.case,
        `SELECT grievance_id, from_node_id, to_node_id, target_pod_id, envelope_id, state, created_at
           FROM "case".transfers WHERE redirect_token_hash = $1`,
        [h]
      );
      if (!r.rows[0]) throw new AppError('NP-CASE-0001', {});
      const t = r.rows[0];
      return {
        grievanceId: t.grievance_id, fromNodeId: t.from_node_id, toNodeId: t.to_node_id,
        targetPodId: t.target_pod_id, envelopeId: t.envelope_id, state: t.state, createdAt: t.created_at
      };
    }
  );

  // ===== F119 Joint cases across partner departments =======================
  app.get(
    '/api/v1/case/grievances/:id/partners',
    {
      config: { access: { kind: 'feature', feature: 'case.partners', action: 'view', node: (req) => grievanceNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query<{
        entity_id: string; name_en: string; name_hi: string; role: string; sla_due_at: string | null; status: string; note: string | null;
      }>(
        pools.case,
        `SELECT cp.entity_id, e.name_en, e.name_hi, cp.role, cp.sla_due_at, cp.status, cp.note
           FROM "case".case_partners cp JOIN org.entities e ON e.id = cp.entity_id
          WHERE cp.grievance_id = $1 ORDER BY cp.role, cp.created_at`,
        [req.params.id]
      );
      return {
        partners: r.rows.map((x) => ({
          entityId: x.entity_id, nameEn: x.name_en, nameHi: x.name_hi, role: x.role,
          slaDueAt: x.sla_due_at, status: x.status, note: x.note
        }))
      };
    }
  );

  app.post(
    '/api/v1/case/grievances/:id/partners',
    {
      config: { access: { kind: 'feature', feature: 'case.partners', action: 'create', node: (req) => grievanceNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          entityId: z.string().uuid(),
          role: z.enum(['LEAD', 'PARTNER']).default('PARTNER'),
          slaDueAt: z.string().datetime().optional(),
          note: z.string().trim().max(1000).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.case, async (c) => {
        const g = await c.query<{ node_id: string; status: string }>('SELECT node_id, status FROM intake.grievances WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!g.rows[0]) throw new AppError('NP-CASE-0001', { id: req.params.id });
        if (['CLOSED', 'REJECTED', 'MERGED', 'TRANSFERRED'].includes(g.rows[0].status)) throw new AppError('NP-CASE-0008', {});
        const ent = await c.query('SELECT 1 FROM org.entities WHERE id = $1 AND active', [b.entityId]);
        if (!ent.rowCount) throw new AppError('NP-ORG-0001', { id: b.entityId });
        const dup = await c.query('SELECT 1 FROM "case".case_partners WHERE grievance_id = $1 AND entity_id = $2', [req.params.id, b.entityId]);
        if (dup.rowCount) throw new AppError('NP-CASE-0010', {});
        if (b.role === 'LEAD') {
          const leadExists = await c.query('SELECT 1 FROM "case".case_partners WHERE grievance_id = $1 AND role = $2', [req.params.id, 'LEAD']);
          if (leadExists.rowCount) throw new AppError('NP-CASE-0010', { role: 'LEAD' });
        }
        await c.query(
          `INSERT INTO "case".case_partners (grievance_id, entity_id, role, sla_due_at, note, added_by)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [req.params.id, b.entityId, b.role, b.slaDueAt ?? null, b.note ?? null, auth.userId]
        );
        await writeAudit(c, 'case', {
          action: 'case.partner.added', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.partners',
          scopePath: policy.pathOf(g.rows[0].node_id).join('.'), targetType: 'grievance', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { entityId: b.entityId, role: b.role }
        });
      });
      void reply.status(201);
      return { ok: true };
    }
  );

  app.patch(
    '/api/v1/case/grievances/:id/partners/:entityId',
    {
      config: { access: { kind: 'feature', feature: 'case.partners', action: 'update', node: (req) => grievanceNode((req.params as { id: string }).id) } },
      schema: {
        params: z.object({ id: z.string().uuid(), entityId: z.string().uuid() }).strict(),
        body: z.object({ status: z.enum(['OPEN', 'RESOLVED']), note: z.string().trim().max(1000).optional() }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.case, async (c) => {
        const g = await c.query<{ node_id: string; status: string }>('SELECT node_id, status FROM intake.grievances WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!g.rows[0]) throw new AppError('NP-CASE-0001', { id: req.params.id });
        if (['CLOSED', 'REJECTED', 'MERGED', 'TRANSFERRED'].includes(g.rows[0].status)) throw new AppError('NP-CASE-0008', { status: g.rows[0].status });
        const u = await c.query(
          `UPDATE "case".case_partners SET status = $3, note = coalesce($4, note), updated_at = now()
            WHERE grievance_id = $1 AND entity_id = $2`,
          [req.params.id, req.params.entityId, req.body.status, req.body.note ?? null]
        );
        if (!u.rowCount) throw new AppError('NP-CASE-0001', {});
        await writeAudit(c, 'case', {
          action: 'case.partner.updated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.partners',
          scopePath: policy.pathOf(g.rows[0].node_id).join('.'), targetType: 'grievance', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { entityId: req.params.entityId, status: req.body.status }
        });
      });
      return { ok: true };
    }
  );

  // ===== F122 / F123 Vacancy & officer workload panel ======================
  app.get(
    '/api/v1/case/workload',
    {
      config: { access: { kind: 'feature', feature: 'case.workload', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const loads = await query<{
        user_id: string; display_name: string; open_cases: string; overdue_cases: string;
      }>(
        pools.case,
        `SELECT a.assignee_user_id AS user_id, u.display_name,
                count(*)::text AS open_cases,
                count(*) FILTER (WHERE g.sla_due_at IS NOT NULL AND g.sla_due_at < now())::text AS overdue_cases
           FROM "case".assignments a
           JOIN intake.grievances g ON g.id = a.grievance_id
           JOIN iam.users u ON u.id = a.assignee_user_id
          WHERE a.unassigned_at IS NULL AND g.node_id = ANY($1::text[]) AND g.status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS')
          GROUP BY a.assignee_user_id, u.display_name ORDER BY open_cases DESC LIMIT 200`,
        [subtree]
      );
      const vacancies = await query<{ vacant_posts: string; total_posts: string }>(
        pools.case,
        `SELECT count(*) FILTER (WHERE ph.post_id IS NULL)::text AS vacant_posts, count(*)::text AS total_posts
           FROM registry.posts p
           JOIN registry.offices o ON o.id = p.office_id
           LEFT JOIN registry.post_holders ph ON ph.post_id = p.id AND ph.assigned_to IS NULL
          WHERE p.active AND o.node_id = ANY($1::text[])`,
        [subtree]
      );
      const alerts = await query<{
        id: string; assignee_user_id: string; node_id: string; open_count: number; overdue_count: number; threshold: number; alert_date: string;
      }>(
        pools.case,
        `SELECT id, assignee_user_id, node_id, open_count, overdue_count, threshold, alert_date::text
           FROM "case".caseload_alerts WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100`,
        [subtree]
      );
      return {
        officers: loads.rows.map((x) => ({
          userId: x.user_id, displayName: x.display_name, openCases: Number(x.open_cases), overdueCases: Number(x.overdue_cases)
        })),
        posts: { total: Number(vacancies.rows[0]?.total_posts ?? 0), vacant: Number(vacancies.rows[0]?.vacant_posts ?? 0) },
        alerts: alerts.rows.map((a) => ({
          id: a.id, assigneeUserId: a.assignee_user_id, nodeId: a.node_id,
          openCount: a.open_count, overdueCount: a.overdue_count, threshold: a.threshold, alertDate: a.alert_date
        }))
      };
    }
  );
}
