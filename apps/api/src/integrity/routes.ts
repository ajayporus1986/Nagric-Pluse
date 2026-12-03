/**
 * Integrity, campaign detection, quarantine, labels/appeals & anti-retaliation (`integrity`, Phase 8, spec F70/F75/F106).
 *
 *   GET  /api/v1/integrity/clusters?nodeId=
 *   POST /api/v1/integrity/clusters
 *   POST /api/v1/integrity/clusters/:id/decide
 *   POST /api/v1/integrity/labels
 *   POST /api/v1/integrity/appeals
 *   POST /api/v1/integrity/appeals/:id/decide
 *   POST /api/v1/integrity/harassment
 *   POST /api/v1/retaliation/reports
 *   GET  /api/v1/integrity/retaliation?nodeId=
 *   GET  /api/v1/public/transparency/abuse?nodeId=&month=
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { recomputeGroundScore } from '../audit_ground/routes.js';
import { resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { encryptField } from '../security/crypto.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function registerIntegrityRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring } = deps;

  async function clusterNode(id: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.integrity, 'SELECT node_id FROM integrity.clusters WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-INTG-0001', { id });
    return r.rows[0].node_id;
  }

  async function integrityAppealNode(id: string): Promise<string> {
    const r = await query<{ node_id: string }>(
      pools.integrity,
      'SELECT l.node_id FROM integrity.appeals a JOIN integrity.labels l ON l.id = a.label_id WHERE a.id = $1',
      [id]
    );
    if (!r.rows[0]) throw new AppError('NP-INTG-0001', { appealId: id });
    return r.rows[0].node_id;
  }

  app.get(
    '/api/v1/integrity/clusters',
    {
      config: { access: { kind: 'feature', feature: 'integrity.clusters', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; node_id: string; subject_kind: string; subject_id: string; detector: string;
        direction: string; members_count: number; decision: string; opened_at: string; decided_at: string | null;
      }>(
        pools.integrity,
        `SELECT id, node_id, subject_kind, subject_id, detector, direction, members_count, decision, opened_at, decided_at
           FROM integrity.clusters WHERE node_id = ANY($1::text[]) ORDER BY opened_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        clusters: r.rows.map((x) => ({
          id: x.id, nodeId: x.node_id, subjectKind: x.subject_kind, subjectId: x.subject_id,
          detector: x.detector, direction: x.direction, membersCount: x.members_count,
          decision: x.decision, openedAt: x.opened_at, decidedAt: x.decided_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/integrity/clusters',
    {
      config: { access: { kind: 'feature', feature: 'integrity.clusters', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          subjectKind: z.enum(['GRIEVANCE', 'WORK', 'POST', 'OFFICER']),
          subjectId: z.string().uuid(),
          detector: z.enum(['BURST', 'TEMPLATE', 'DEVICE', 'OUTSIDER', 'POSITIVE_WAVE']),
          direction: z.enum(['NEGATIVE', 'POSITIVE']).default('NEGATIVE'),
          membersCount: z.number().int().min(1),
          quarantineVerdictId: z.string().uuid().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.integrity, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO integrity.clusters (node_id, subject_kind, subject_id, detector, direction, members_count) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [b.nodeId, b.subjectKind, b.subjectId, b.detector, b.direction, b.membersCount]
        );
        const cid = ins.rows[0]!.id;
        let quarantinedTaskId: string | null = null;
        if (b.quarantineVerdictId) {
          const vUp = await c.query<{ task_id: string }>(
            'UPDATE audit_ground.verdicts v SET quarantined = true FROM audit_ground.tasks t WHERE v.id = $1 AND t.id = v.task_id AND t.node_id = ANY($2::text[]) RETURNING v.task_id',
            [b.quarantineVerdictId, policy.subtree(b.nodeId, 5000)]
          );
          if (!vUp.rows[0]) throw new AppError('NP-INTG-0001', { quarantineVerdictId: b.quarantineVerdictId });
          quarantinedTaskId = vUp.rows[0].task_id;
          await c.query(
            "INSERT INTO integrity.quarantine (item_kind, item_id, cluster_id, reason) VALUES ('GROUND_VERDICT', $1, $2, $3)",
            [b.quarantineVerdictId, cid, `Detector ${b.detector}`]
          );
        }
        await writeAudit(c, 'integrity', {
          action: 'integrity.cluster.opened', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integrity.clusters',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'integrity_cluster', targetId: cid,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { detector: b.detector, direction: b.direction }
        });
        return { cid, quarantinedTaskId };
      });
      if (id.quarantinedTaskId) await recomputeGroundScore(pools.audit_ground, id.quarantinedTaskId);
      void reply.status(201);
      return { id: id.cid };
    }
  );

  app.post(
    '/api/v1/integrity/clusters/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'integrity.clusters', action: 'approve', node: (req) => clusterNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ decision: z.enum(['CONFIRMED_CAMPAIGN', 'BENIGN']) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const taskIds: string[] = [];
      await withTx(pools.integrity, async (c) => {
        const cur = await c.query<{ node_id: string; decision: string }>('SELECT node_id, decision FROM integrity.clusters WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-INTG-0001', { id: req.params.id });
        if (cur.rows[0].decision !== 'OPEN') throw new AppError('NP-INTG-0001', { decision: cur.rows[0].decision });
        await c.query('UPDATE integrity.clusters SET decision = $2, decided_by = $3, decided_at = now() WHERE id = $1', [
          req.params.id, req.body.decision, auth.userId
        ]);
        if (req.body.decision === 'BENIGN') {
          const rel = await c.query<{ item_kind: string; item_id: string }>(
            'UPDATE integrity.quarantine SET released_at = now(), released_by = $2 WHERE cluster_id = $1 AND released_at IS NULL RETURNING item_kind, item_id',
            [req.params.id, auth.userId]
          );
          for (const item of rel.rows) {
            if (item.item_kind === 'GROUND_VERDICT') {
              const v = await c.query<{ task_id: string }>('UPDATE audit_ground.verdicts SET quarantined = false WHERE id = $1 RETURNING task_id', [item.item_id]);
              if (v.rows[0]) taskIds.push(v.rows[0].task_id);
            }
          }
        }
        await writeAudit(c, 'integrity', {
          action: req.body.decision === 'BENIGN' ? 'integrity.quarantine_released' : 'integrity.quarantined',
          actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integrity.clusters',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'), targetType: 'integrity_cluster', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
      });
      for (const tid of new Set(taskIds)) await recomputeGroundScore(pools.audit_ground, tid);
      return { ok: true };
    }
  );

  app.post(
    '/api/v1/integrity/labels',
    {
      config: { access: { kind: 'feature', feature: 'integrity.labels', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          itemKind: z.enum(['GRIEVANCE', 'FORUM_POST', 'GROUND_VERDICT']),
          itemId: z.string().uuid(),
          label: z.enum(['SUBSTANTIATED', 'NOT_SUBSTANTIATED', 'FALSE', 'SPAM', 'DUPLICATE']),
          evidenceRef: z.string().trim().max(300).optional(),
          replyDue: z.string().datetime().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      if (b.label === 'FALSE') {
        if (!b.evidenceRef || !b.replyDue || new Date(b.replyDue).getTime() > Date.now()) {
          throw new AppError('NP-INTG-0002', {});
        }
      }
      const id = await withTx(pools.integrity, async (c) => {
        const ins = await c.query<{ id: string }>(
          'INSERT INTO integrity.labels (node_id, item_kind, item_id, label, labelled_by, evidence_ref, reply_due) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
          [b.nodeId, b.itemKind, b.itemId, b.label, auth.userId, b.evidenceRef ?? null, b.replyDue ?? null]
        );
        await writeAudit(c, 'integrity', {
          action: 'integrity.label_set', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integrity.labels',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'integrity_label', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { label: b.label, itemKind: b.itemKind }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/integrity/appeals',
    {
      config: { access: { kind: 'public' } },
      schema: { body: z.object({ labelId: z.string().uuid(), reasonText: z.string().trim().min(5).max(2000) }).strict() }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const lbl = await query(pools.integrity, 'SELECT 1 FROM integrity.labels WHERE id = $1', [req.body.labelId]);
      if (!lbl.rowCount) throw new AppError('NP-INTG-0001', { labelId: req.body.labelId });
      const r = await query<{ id: string }>(
        pools.integrity,
        'INSERT INTO integrity.appeals (label_id, person_ref, reason_text) VALUES ($1,$2,$3) RETURNING id',
        [req.body.labelId, ref, req.body.reasonText]
      );
      void reply.status(201);
      return { id: r.rows[0]!.id };
    }
  );

  app.post(
    '/api/v1/integrity/appeals/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'integrity.labels', action: 'approve', node: (req) => integrityAppealNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ outcome: z.enum(['UPHELD', 'OVERTURNED']) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.integrity, async (c) => {
        const a = await c.query<{ id: string; outcome: string; labelled_by: string; node_id: string }>(
          `SELECT a.id, a.outcome, l.labelled_by, l.node_id FROM integrity.appeals a JOIN integrity.labels l ON l.id = a.label_id WHERE a.id = $1 FOR UPDATE`,
          [req.params.id]
        );
        if (!a.rows[0]) throw new AppError('NP-INTG-0001', { appealId: req.params.id });
        if (a.rows[0].outcome !== 'PENDING') throw new AppError('NP-INTG-0001', { outcome: a.rows[0].outcome });
        if (a.rows[0].labelled_by === auth.userId) throw new AppError('NP-INTG-0003', {});
        await c.query('UPDATE integrity.appeals SET outcome = $2, decided_by = $3, decided_at = now() WHERE id = $1', [req.params.id, req.body.outcome, auth.userId]);
        await writeAudit(c, 'integrity', {
          action: 'integrity.appeal.decided', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integrity.labels',
          scopePath: policy.pathOf(a.rows[0].node_id).join('.'), targetType: 'integrity_appeal', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { outcome: req.body.outcome }
        });
      });
      return { ok: true };
    }
  );

  app.post(
    '/api/v1/integrity/harassment',
    {
      config: { access: { kind: 'feature', feature: 'integrity.labels', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          officerConsented: z.literal(true),
          itemRefs: z.array(z.string()).min(1).max(20)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const id = await withTx(pools.integrity, async (c) => {
        const r = await c.query<{ id: string }>(
          'INSERT INTO integrity.harassment_reports (node_id, officer_user_id, item_refs, officer_consented) VALUES ($1,$2,$3,$4) RETURNING id',
          [req.body.nodeId, auth.userId, JSON.stringify(req.body.itemRefs), req.body.officerConsented]
        );
        await writeAudit(c, 'integrity', {
          action: 'integrity.harassment.reported', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'integrity.labels',
          scopePath: policy.pathOf(req.body.nodeId).join('.'), targetType: 'harassment_report', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  // Encrypted retaliation protection (restricted to anti-retaliation cell).
  app.post(
    '/api/v1/retaliation/reports',
    {
      config: { access: { kind: 'public' } },
      schema: { body: z.object({ nodeId: nodeIdField, relatedCaseId: z.string().uuid().optional(), body: z.string().trim().min(10).max(5000) }).strict() }
    },
    async (req, reply) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind === 'NONE') throw new AppError('NP-AUTH-0001', {});
      const ref = actor.kind === 'CITIZEN' ? `cit:${actor.citizen.citizenId}` : `staff:${actor.auth.userId}`;
      const id = await withTx(pools.integrity, async (c) => {
        const preId = await c.query<{ id: string }>('SELECT gen_random_uuid() AS id');
        const rid = preId.rows[0]!.id;
        await c.query(
          'INSERT INTO integrity.retaliation_reports (id, node_id, person_ref, related_case_id, body_enc) VALUES ($1,$2,$3,$4,$5)',
          [rid, req.body.nodeId, ref, req.body.relatedCaseId ?? null, encryptField(ring, req.body.body, `integrity.retaliation:${rid}`)]
        );
        await writeAudit(c, 'integrity', {
          action: 'integrity.retaliation_flag', actorId: actor.kind === 'STAFF' ? actor.auth.userId : actor.citizen.citizenId,
          scopePath: policy.pathOf(req.body.nodeId).join('.'), targetType: 'retaliation_report', targetId: rid, ip: req.ip
        });
        return rid;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.get(
    '/api/v1/integrity/retaliation',
    {
      config: { access: { kind: 'feature', feature: 'integrity.retaliation', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; node_id: string; related_case_id: string | null; status: string; created_at: string }>(
        pools.integrity,
        'SELECT id, node_id, related_case_id, status, created_at FROM integrity.retaliation_reports WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100',
        [subtree]
      );
      return { reports: r.rows.map((x) => ({ id: x.id, nodeId: x.node_id, relatedCaseId: x.related_case_id, status: x.status, createdAt: x.created_at })) };
    }
  );

  app.get(
    '/api/v1/public/transparency/abuse',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [clusters, labels] = await Promise.all([
        query<{ detector: string; decision: string; n: string }>(
          pools.integrity,
          `SELECT detector, decision, count(*)::text AS n FROM integrity.clusters
            WHERE node_id = ANY($1::text[]) AND to_char(opened_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = $2
            GROUP BY detector, decision`,
          [subtree, req.query.month]
        ),
        query<{ label: string; n: string }>(
          pools.integrity,
          `SELECT label, count(*)::text AS n FROM integrity.labels
            WHERE node_id = ANY($1::text[]) AND to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = $2
            GROUP BY label`,
          [subtree, req.query.month]
        )
      ]);
      return {
        nodeId: req.query.nodeId, month: req.query.month,
        clusters: clusters.rows.map((c) => ({ detector: c.detector, decision: c.decision, count: Number(c.n) })),
        labels: labels.rows.map((l) => ({ label: l.label, count: Number(l.n) }))
      };
    }
  );
}
