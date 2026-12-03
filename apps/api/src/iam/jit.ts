/**
 * Just-In-Time (JIT) Emergency Access, Break-Glass Governance, ABAC Attributes
 * & Unified Access Approval Register (`iam` schema).
 *
 * Security invariants enforced:
 *   1. Reason, business justification, target scope, and expiry (15m–24h) are mandatory (`NP-JIT-0001`).
 *   2. Strict separation of duties: requesters cannot approve their own JIT or break-glass request (`NP-JIT-0002`).
 *   3. Approver full name, designation, role, timestamp, and exact `expires_at` are recorded immutably.
 *   4. `loadSession()` enforces `expires_at > now()` live on every request; `worker` sweeps expired entries.
 *   5. Mandatory post-access review queue for both JIT grants and Break-Glass activations.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerIamJitRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Reads or updates ABAC attributes (departments/entities/clearance) for a staff account. */
  app.get(
    '/api/v1/iam/attributes/:id',
    {
      config: { access: { kind: 'feature', feature: 'iam.users', action: 'view', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query(
        pools.iam,
        `SELECT user_id AS "userId", entity_ids AS "entityIds", department_codes AS "departmentCodes",
                max_classification AS "maxClassification", designation, employee_code AS "employeeCode",
                updated_at AS "updatedAt"
           FROM iam.user_attributes WHERE user_id = $1`,
        [req.params.id]
      );
      return {
        attributes: r.rows[0] ?? {
          userId: req.params.id,
          entityIds: [],
          departmentCodes: [],
          maxClassification: 'RESTRICTED',
          designation: null,
          employeeCode: null
        }
      };
    }
  );

  app.put(
    '/api/v1/iam/attributes/:id',
    {
      config: { access: { kind: 'feature', feature: 'iam.users', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          entityIds: z.array(z.string().uuid()).max(50).default([]),
          departmentCodes: z.array(z.string().trim().min(2).max(60)).max(50).default([]),
          maxClassification: z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL']).default('RESTRICTED'),
          designation: z.string().trim().max(160).optional(),
          employeeCode: z.string().trim().max(60).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.iam, async (c) => {
        await c.query(
          `INSERT INTO iam.user_attributes (user_id, entity_ids, department_codes, max_classification, designation, employee_code, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,now())
           ON CONFLICT (user_id) DO UPDATE SET
             entity_ids = EXCLUDED.entity_ids,
             department_codes = EXCLUDED.department_codes,
             max_classification = EXCLUDED.max_classification,
             designation = COALESCE(EXCLUDED.designation, iam.user_attributes.designation),
             employee_code = COALESCE(EXCLUDED.employee_code, iam.user_attributes.employee_code),
             updated_at = now()`,
          [req.params.id, b.entityIds, b.departmentCodes, b.maxClassification, b.designation ?? null, b.employeeCode ?? null]
        );
        await writeAudit(c, 'iam', {
          action: 'iam.abac_attributes.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'iam.users',
          targetType: 'user_attributes',
          targetId: req.params.id,
          ip: req.ip,
          detail: b
        });
      });
      return { ok: true, userId: req.params.id };
    }
  );

  /** Lists JIT & Break-Glass access requests scoped to nodeId subtree (requesters also see their own requests). */
  app.get(
    '/api/v1/iam/jit-requests',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional(), status: z.string().optional() }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.iam,
        `SELECT j.id, j.requester_id AS "requesterId", u.display_name AS "requesterName", u.username AS "requesterUsername",
                j.requested_role AS "requestedRole", j.requested_features AS "requestedFeatures",
                j.node_id AS "nodeId", j.entity_id AS "entityId", j.duration_minutes AS "durationMinutes",
                j.reason, j.justification, j.is_break_glass AS "isBreakGlass", j.status,
                j.approver_id AS "approverId", j.approver_name AS "approverName",
                j.approver_designation AS "approverDesignation", j.approver_role AS "approverRole",
                j.approved_at AS "approvedAt", j.activated_at AS "activatedAt", j.expires_at AS "expiresAt",
                j.revoked_at AS "revokedAt", j.post_review_required AS "postReviewRequired",
                j.post_reviewed_by AS "postReviewedBy", j.post_review_note AS "postReviewNote",
                j.post_reviewed_at AS "postReviewedAt", j.created_at AS "createdAt"
           FROM iam.jit_requests j
           JOIN iam.users u ON u.id = j.requester_id
          WHERE (j.node_id = ANY($1::text[]) OR j.requester_id = $2)
            AND ($3::text IS NULL OR j.status = $3)
          ORDER BY j.created_at DESC LIMIT 150`,
        [subtree, auth.userId, req.query.status ?? null]
      );
      return { requests: r.rows };
    }
  );

  /** Submits a temporary JIT or Break-Glass elevated access request with mandatory justification & expiry. */
  app.post(
    '/api/v1/iam/jit-requests',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          requestedRole: z.string().min(2).max(60),
          requestedFeatures: z.array(z.string().min(3).max(80)).max(30).default([]),
          nodeId: nodeIdField,
          entityId: z.string().uuid().optional(),
          durationMinutes: z.number().int().min(15).max(1440).default(120),
          reason: z.string().trim().min(5).max(500),
          justification: z.string().trim().min(10).max(2000),
          isBreakGlass: z.boolean().default(false)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const roleMeta = policy.roleOf(b.requestedRole);
      if (!roleMeta || !roleMeta.staff) {
        throw new AppError('NP-JIT-0001', { requestedRole: b.requestedRole });
      }
      const id = await withTx(pools.iam, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO iam.jit_requests
             (requester_id, requested_role, requested_features, node_id, entity_id, duration_minutes, reason, justification, is_break_glass)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [auth.userId, b.requestedRole, b.requestedFeatures, b.nodeId, b.entityId ?? null, b.durationMinutes, b.reason, b.justification, b.isBreakGlass]
        );
        await writeAudit(c, 'iam', {
          action: b.isBreakGlass ? 'iam.break_glass.requested' : 'iam.jit.requested',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'iam.jit',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'jit_request',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { requestedRole: b.requestedRole, durationMinutes: b.durationMinutes, isBreakGlass: b.isBreakGlass, reason: b.reason }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'PENDING', postReviewRequired: true };
    }
  );

  /** Approves or rejects a JIT / Break-Glass request (enforces separation of duties: `approver !== requester`). */
  app.post(
    '/api/v1/iam/jit-requests/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'approve', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          approve: z.boolean(),
          approverDesignation: z.string().trim().min(2).max(160).default('Authorised Approver'),
          note: z.string().trim().max(500).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.iam, async (c) => {
        const cur = await c.query<{
          requester_id: string; requested_role: string; node_id: string;
          duration_minutes: number; justification: string; is_break_glass: boolean; status: string;
        }>(
          'SELECT requester_id, requested_role, node_id, duration_minutes, justification, is_break_glass, status FROM iam.jit_requests WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-JIT-0003', { id: req.params.id });
        if (cur.rows[0].status !== 'PENDING') throw new AppError('NP-JIT-0003', { status: cur.rows[0].status });
        if (cur.rows[0].requester_id === auth.userId) {
          throw new AppError('NP-JIT-0002', { requesterId: auth.userId });
        }

        const primaryRole = auth.assignments[0]?.role ?? 'SUPER_ADMIN';
        if (b.approve) {
          const expiresAt = new Date(Date.now() + cur.rows[0].duration_minutes * 60_000).toISOString();
          await c.query(
            `UPDATE iam.jit_requests
                SET status = 'ACTIVE', approver_id = $2, approver_name = $3, approver_designation = $4,
                    approver_role = $5, approved_at = now(), activated_at = now(), expires_at = $6::timestamptz
              WHERE id = $1`,
            [req.params.id, auth.userId, auth.displayName, b.approverDesignation, primaryRole, expiresAt]
          );
          await c.query(
            `INSERT INTO iam.access_approval_register
               (event_kind, requester_id, target_user_id, permissions_summary, justification, approver_id,
                approver_name, approver_designation, approval_status, node_id, expires_at)
             VALUES ($1,$2,$2,$3,$4,$5,$6,$7,'APPROVED',$8,$9::timestamptz)`,
            [
              cur.rows[0].is_break_glass ? 'BREAK_GLASS' : 'JIT_GRANT',
              cur.rows[0].requester_id,
              `JIT role ${cur.rows[0].requested_role} for ${cur.rows[0].duration_minutes}m`,
              cur.rows[0].justification,
              auth.userId,
              auth.displayName,
              b.approverDesignation,
              cur.rows[0].node_id,
              expiresAt
            ]
          );
          await writeAudit(c, 'iam', {
            action: cur.rows[0].is_break_glass ? 'iam.break_glass.activated' : 'iam.jit.approved',
            actorId: auth.userId,
            actorRoles: rolesOf(req),
            featureCode: 'iam.jit',
            scopePath: policy.pathOf(cur.rows[0].node_id).join('.'),
            targetType: 'jit_request',
            targetId: req.params.id,
            ip: req.ip,
            detail: { expiresAt, approverName: auth.displayName, approverDesignation: b.approverDesignation }
          });
          return { status: 'ACTIVE', expiresAt };
        }
        await c.query(
          `UPDATE iam.jit_requests
              SET status = 'REJECTED', approver_id = $2, approver_name = $3, approver_designation = $4, approver_role = $5, approved_at = now()
            WHERE id = $1`,
          [req.params.id, auth.userId, auth.displayName, b.approverDesignation, primaryRole]
        );
        await c.query(
          `INSERT INTO iam.access_approval_register
             (event_kind, requester_id, target_user_id, permissions_summary, justification, approver_id,
              approver_name, approver_designation, approval_status, node_id)
           VALUES ('JIT_GRANT',$1,$1,$2,$3,$4,$5,$6,'REJECTED',$7)`,
          [cur.rows[0].requester_id, cur.rows[0].requested_role, cur.rows[0].justification, auth.userId, auth.displayName, b.approverDesignation, cur.rows[0].node_id]
        );
        await writeAudit(c, 'iam', {
          action: 'iam.jit.rejected',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'iam.jit',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'),
          targetType: 'jit_request',
          targetId: req.params.id,
          ip: req.ip,
          detail: { note: b.note }
        });
        return { status: 'REJECTED', expiresAt: null };
      });
      return out;
    }
  );

  /** Revokes an active JIT grant immediately or submits mandatory post-access review. */
  app.post(
    '/api/v1/iam/jit-requests/:id/revoke',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'approve', node: () => policy.rootId() } },
      schema: { params: uuidParam, body: z.object({ reason: z.string().trim().min(3).max(500) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.iam, async (c) => {
        const up = await c.query<{ requester_id: string; requested_role: string; node_id: string }>(
          `UPDATE iam.jit_requests SET status = 'REVOKED', revoked_at = now()
            WHERE id = $1 AND status IN ('APPROVED','ACTIVE') RETURNING requester_id, requested_role, node_id`,
          [req.params.id]
        );
        if (!up.rows[0]) throw new AppError('NP-JIT-0003', { id: req.params.id });
        await c.query(
          `INSERT INTO iam.access_approval_register
             (event_kind, target_user_id, permissions_summary, justification, approver_id, approver_name, approval_status, node_id, revoked_at, revocation_reason)
           VALUES ('JIT_REVOKE',$1,$2,$3,$4,$5,'REVOKED',$6,now(),$3)`,
          [up.rows[0].requester_id, up.rows[0].requested_role, req.body.reason, auth.userId, auth.displayName, up.rows[0].node_id]
        );
        await writeAudit(c, 'iam', {
          action: 'iam.jit.revoked',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'iam.jit',
          targetType: 'jit_request',
          targetId: req.params.id,
          ip: req.ip,
          detail: req.body
        });
      });
      return { ok: true, status: 'REVOKED' };
    }
  );

  app.post(
    '/api/v1/iam/jit-requests/:id/post-review',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'approve', node: () => policy.rootId() } },
      schema: { params: uuidParam, body: z.object({ reviewNote: z.string().trim().min(5).max(2000) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.iam, async (c) => {
        const cur = await c.query<{ requester_id: string }>('SELECT requester_id FROM iam.jit_requests WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-JIT-0003', { id: req.params.id });
        if (cur.rows[0].requester_id === auth.userId) throw new AppError('NP-JIT-0002', { reason: 'post-access reviewer must be independent' });
        await c.query(
          `UPDATE iam.jit_requests SET status = 'REVIEWED', post_reviewed_by = $2, post_review_note = $3, post_reviewed_at = now() WHERE id = $1`,
          [req.params.id, auth.userId, req.body.reviewNote]
        );
        await writeAudit(c, 'iam', {
          action: 'iam.jit.post_reviewed',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'iam.jit',
          targetType: 'jit_request',
          targetId: req.params.id,
          ip: req.ip,
          detail: req.body
        });
      });
      return { ok: true, status: 'REVIEWED' };
    }
  );

  /** Lists centralized Access Approval Register (grants, delegations, JIT, overrides, revocations). */
  app.get(
    '/api/v1/iam/approval-register',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.iam,
        `SELECT id, event_kind AS "eventKind", requester_id AS "requesterId", target_user_id AS "targetUserId",
                permissions_summary AS "permissionsSummary", justification, approver_id AS "approverId",
                approver_name AS "approverName", approver_designation AS "approverDesignation",
                approval_status AS "approvalStatus", node_id AS "nodeId", effective_at AS "effectiveAt",
                expires_at AS "expiresAt", revoked_at AS "revokedAt", revocation_reason AS "revocationReason",
                created_at AS "createdAt"
           FROM iam.access_approval_register
          WHERE node_id = ANY($1::text[])
          ORDER BY created_at DESC LIMIT 200`,
        [subtree]
      );
      return { entries: r.rows };
    }
  );
}
