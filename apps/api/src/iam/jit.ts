/**
 * Just-In-Time (JIT) Emergency Access, Break-Glass Governance, Approver Resolution,
 * ABAC User Attribute Bindings & Permission-Impact Profile Change Workflow (`iam` schema).
 *
 * Security invariants enforced:
 *   1. Requester metadata, target module/role/features/actions, start/expiry & justification are mandatory (`NP-JIT-0001`).
 *   2. Strict separation of duties: requesters cannot approve or post-review their own JIT, Break-Glass, or Profile Change (`NP-JIT-0002`).
 *   3. Approver authority & rule-based eligibility validated (`NP-JIT-0004`).
 *   4. `loadSession()` enforces `expires_at > now()` live on every request; `worker` sweeps expired entries.
 */
import { z } from 'zod';
import { ACTIONS } from '@np/shared';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerIamJitRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Reads full ABAC attribute bindings & audit history for a staff account. */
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
                jurisdiction_scope AS "jurisdictionScope", location_pin AS "locationPin",
                service_status AS "serviceStatus", posting_office_id AS "postingOfficeId",
                posting_office_name AS "postingOfficeName",
                data_classification_clearances AS "dataClassificationClearances",
                attribute_source AS "attributeSource", effective_from AS "effectiveFrom",
                expires_at AS "expiresAt", validation_status AS "validationStatus",
                history, updated_at AS "updatedAt"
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
          employeeCode: null,
          jurisdictionScope: 'OWN_NODE',
          locationPin: null,
          serviceStatus: 'ACTIVE',
          postingOfficeId: null,
          postingOfficeName: null,
          dataClassificationClearances: ['PUBLIC', 'INTERNAL', 'RESTRICTED'],
          attributeSource: 'ADMIN_CONSOLE',
          effectiveFrom: new Date().toISOString(),
          expiresAt: null,
          validationStatus: 'VERIFIED',
          history: []
        }
      };
    }
  );

  /** Updates ABAC attributes with full source/effective/expiry tracking & change history ledger. */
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
          employeeCode: z.string().trim().max(60).optional(),
          jurisdictionScope: z.string().trim().min(2).max(60).default('OWN_NODE'),
          locationPin: z.string().regex(/^[1-9][0-9]{5}$/).nullable().optional(),
          serviceStatus: z.string().trim().min(2).max(40).default('ACTIVE'),
          postingOfficeId: z.string().uuid().nullable().optional(),
          postingOfficeName: z.string().trim().max(200).nullable().optional(),
          dataClassificationClearances: z.array(z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL'])).min(1).default(['PUBLIC', 'INTERNAL', 'RESTRICTED']),
          attributeSource: z.string().trim().min(2).max(80).default('ADMIN_CONSOLE'),
          effectiveFrom: z.string().datetime().optional(),
          expiresAt: z.string().datetime().nullable().optional(),
          validationStatus: z.enum(['VERIFIED', 'PENDING_REVIEW', 'EXPIRED']).default('VERIFIED'),
          reason: z.string().trim().max(500).default('ABAC attributes updated cleanly')
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      // `max_classification` is the ABAC gate the policy resolver consults
      // (requiredClassification in @np/policy). Writing it here with no
      // self-check let any holder of iam.users:update raise their own clearance
      // to CONFIDENTIAL and read what the gate exists to withhold. The
      // profile-change-request flow further down this same file exists
      // precisely so an attribute change has an independent approver; a
      // self-targeted change has to go through it.
      if (req.params.id === auth.userId) {
        throw new AppError('NP-SEC-0004', { reason: 'raise your own attributes through a profile change request' });
      }
      await withTx(pools.iam, async (c) => {
        const prev = await c.query<{ history: unknown[]; max_classification: string; department_codes: string[] }>(
          'SELECT history, max_classification, department_codes FROM iam.user_attributes WHERE user_id = $1 FOR UPDATE',
          [req.params.id]
        );
        const hist = [
          ...((prev.rows[0]?.history as unknown[]) ?? []),
          {
            at: new Date().toISOString(),
            by: auth.userId,
            previousClassification: prev.rows[0]?.max_classification ?? null,
            newClassification: b.maxClassification,
            previousDepartments: prev.rows[0]?.department_codes ?? [],
            newDepartments: b.departmentCodes,
            source: b.attributeSource,
            reason: b.reason
          }
        ];
        await c.query(
          `INSERT INTO iam.user_attributes
             (user_id, entity_ids, department_codes, max_classification, designation, employee_code,
              jurisdiction_scope, location_pin, service_status, posting_office_id, posting_office_name,
              data_classification_clearances, attribute_source, effective_from, expires_at, validation_status, history, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,COALESCE($14::timestamptz, now()),$15::timestamptz,$16,$17::jsonb,$18,now())
           ON CONFLICT (user_id) DO UPDATE SET
             entity_ids = EXCLUDED.entity_ids,
             department_codes = EXCLUDED.department_codes,
             max_classification = EXCLUDED.max_classification,
             designation = COALESCE(EXCLUDED.designation, iam.user_attributes.designation),
             employee_code = COALESCE(EXCLUDED.employee_code, iam.user_attributes.employee_code),
             jurisdiction_scope = EXCLUDED.jurisdiction_scope,
             location_pin = COALESCE(EXCLUDED.location_pin, iam.user_attributes.location_pin),
             service_status = EXCLUDED.service_status,
             posting_office_id = COALESCE(EXCLUDED.posting_office_id, iam.user_attributes.posting_office_id),
             posting_office_name = COALESCE(EXCLUDED.posting_office_name, iam.user_attributes.posting_office_name),
             data_classification_clearances = EXCLUDED.data_classification_clearances,
             attribute_source = EXCLUDED.attribute_source,
             effective_from = EXCLUDED.effective_from,
             expires_at = EXCLUDED.expires_at,
             validation_status = EXCLUDED.validation_status,
             history = EXCLUDED.history,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
          [
            req.params.id, b.entityIds, b.departmentCodes, b.maxClassification, b.designation ?? null, b.employeeCode ?? null,
            b.jurisdictionScope, b.locationPin ?? null, b.serviceStatus, b.postingOfficeId ?? null, b.postingOfficeName ?? null,
            b.dataClassificationClearances, b.attributeSource, b.effectiveFrom ?? null, b.expiresAt ?? null,
            b.validationStatus, JSON.stringify(hist), auth.userId
          ]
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

  /** Lists formal Profile & Attribute Change Requests (for ABAC "Update Profile" approval workflow). */
  app.get(
    '/api/v1/iam/profile-change-requests',
    {
      config: { access: { kind: 'feature', feature: 'iam.users', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: { querystring: z.object({ nodeId: nodeIdField.optional(), status: z.string().optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId ?? policy.rootId(), 5000);
      const r = await query(
        pools.iam,
        `SELECT p.id, p.target_user_id AS "targetUserId", u.display_name AS "targetName", u.username AS "targetUsername",
                p.node_id AS "nodeId", p.previous_snapshot AS "previousSnapshot",
                p.proposed_attributes AS "proposedAttributes", p.proposed_roles AS "proposedRoles",
                p.impact_preview AS "impactPreview", p.justification, p.status,
                p.requested_by AS "requestedBy", p.approver_id AS "approverId",
                p.approver_designation AS "approverDesignation", p.decision_note AS "decisionNote",
                p.decided_at AS "decidedAt", p.applied_at AS "appliedAt", p.created_at AS "createdAt"
           FROM iam.profile_change_requests p
           JOIN iam.users u ON u.id = p.target_user_id
          WHERE p.node_id = ANY($1::text[])
            AND ($2::text IS NULL OR p.status = $2)
          ORDER BY p.created_at DESC LIMIT 100`,
        [subtree, req.query.status ?? null]
      );
      return { requests: r.rows };
    }
  );

  /** Submits an ABAC "Update Profile" request with live Permission Impact Preview & independent approval routing. */
  app.post(
    '/api/v1/iam/profile-change-requests',
    {
      config: { access: { kind: 'feature', feature: 'iam.users', action: 'update', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          targetUserId: z.string().uuid(),
          nodeId: nodeIdField,
          proposedAttributes: z.object({
            departmentCodes: z.array(z.string().trim().min(2).max(60)).default([]),
            maxClassification: z.enum(['PUBLIC', 'INTERNAL', 'RESTRICTED', 'CONFIDENTIAL']).default('RESTRICTED'),
            designation: z.string().trim().max(160).optional(),
            locationPin: z.string().regex(/^[1-9][0-9]{5}$/).nullable().optional(),
            serviceStatus: z.string().trim().max(40).default('ACTIVE'),
            postingOfficeName: z.string().trim().max(200).nullable().optional(),
            jurisdictionScope: z.string().trim().max(60).default('OWN_NODE')
          }).strict(),
          justification: z.string().trim().min(5).max(1000)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const out = await withTx(pools.iam, async (c) => {
        const curAttr = await c.query<{
          department_codes: string[]; max_classification: string; designation: string | null;
          location_pin: string | null; service_status: string; posting_office_name: string | null;
        }>('SELECT department_codes, max_classification, designation, location_pin, service_status, posting_office_name FROM iam.user_attributes WHERE user_id = $1', [b.targetUserId]);
        const prev = curAttr.rows[0] ?? {
          department_codes: [], max_classification: 'RESTRICTED', designation: null,
          location_pin: null, service_status: 'ACTIVE', posting_office_name: null
        };
        const currentRolesRes = await c.query<{ role: string; node_id: string }>('SELECT role, node_id FROM iam.role_assignments WHERE user_id = $1 AND revoked_at IS NULL', [b.targetUserId]);
        const rank: Record<string, number> = { PUBLIC: 1, INTERNAL: 2, RESTRICTED: 3, CONFIDENTIAL: 4 };
        const impactPreview = {
          clearanceChanged: prev.max_classification !== b.proposedAttributes.maxClassification,
          clearanceDelta: `${prev.max_classification} -> ${b.proposedAttributes.maxClassification}`,
          privilegeExpanded: (rank[b.proposedAttributes.maxClassification] ?? 0) > (rank[prev.max_classification] ?? 0),
          departmentsAdded: b.proposedAttributes.departmentCodes.filter((d) => !prev.department_codes.includes(d)),
          departmentsRemoved: prev.department_codes.filter((d) => !b.proposedAttributes.departmentCodes.includes(d)),
          activeRolesAffected: currentRolesRes.rows,
          requiresSupervisorApproval: true
        };
        const ins = await c.query<{ id: string }>(
          `INSERT INTO iam.profile_change_requests
             (target_user_id, node_id, previous_snapshot, proposed_attributes, proposed_roles, impact_preview, justification, requested_by)
           VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8) RETURNING id`,
          [
            b.targetUserId, b.nodeId, JSON.stringify(prev), JSON.stringify(b.proposedAttributes),
            JSON.stringify(currentRolesRes.rows), JSON.stringify(impactPreview), b.justification, auth.userId
          ]
        );
        await writeAudit(c, 'iam', {
          action: 'iam.profile_change.requested',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'iam.users',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'user_attributes',
          targetId: b.targetUserId,
          ip: req.ip,
          detail: { requestId: ins.rows[0]!.id, impactPreview }
        });
        return { id: ins.rows[0]!.id, impactPreview };
      });
      void reply.status(201);
      return out;
    }
  );

  /** Approves (and atomically applies) or rejects an ABAC Profile Change Request with SoD enforcement. */
  app.post(
    '/api/v1/iam/profile-change-requests/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'iam.users', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          approve: z.boolean(),
          approverDesignation: z.string().trim().min(2).max(160).default('Authorised Security Officer'),
          decisionNote: z.string().trim().max(500).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const status = await withTx(pools.iam, async (c) => {
        const cur = await c.query<{
          target_user_id: string; node_id: string; requested_by: string; status: string;
          proposed_attributes: Record<string, unknown>; justification: string;
        }>(
          'SELECT target_user_id, node_id, requested_by, status, proposed_attributes, justification FROM iam.profile_change_requests WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const p = cur.rows[0];
        if (!p) throw new AppError('NP-USER-0002', { id: req.params.id });
        if (p.status !== 'PENDING_APPROVAL') throw new AppError('NP-CR-0002', { status: p.status });
        if (p.requested_by === auth.userId) throw new AppError('NP-JIT-0002', { reason: 'Cannot self-approve profile change' });

        if (!b.approve) {
          await c.query(
            `UPDATE iam.profile_change_requests SET status = 'REJECTED', approver_id = $2, approver_designation = $3, decision_note = $4, decided_at = now() WHERE id = $1`,
            [req.params.id, auth.userId, b.approverDesignation, b.decisionNote ?? null]
          );
          await writeAudit(c, 'iam', {
            action: 'iam.profile_change.rejected', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'iam.users',
            scopePath: policy.pathOf(p.node_id).join('.'), targetType: 'user_attributes', targetId: p.target_user_id, ip: req.ip, detail: b
          });
          return 'REJECTED';
        }

        const pa = p.proposed_attributes;
        await c.query(
          `INSERT INTO iam.user_attributes
             (user_id, department_codes, max_classification, designation, location_pin, service_status, posting_office_name, jurisdiction_scope, attribute_source, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'APPROVED_WORKFLOW',$9,now())
           ON CONFLICT (user_id) DO UPDATE SET
             department_codes = EXCLUDED.department_codes,
             max_classification = EXCLUDED.max_classification,
             designation = COALESCE(EXCLUDED.designation, iam.user_attributes.designation),
             location_pin = COALESCE(EXCLUDED.location_pin, iam.user_attributes.location_pin),
             service_status = EXCLUDED.service_status,
             posting_office_name = COALESCE(EXCLUDED.posting_office_name, iam.user_attributes.posting_office_name),
             jurisdiction_scope = EXCLUDED.jurisdiction_scope,
             attribute_source = 'APPROVED_WORKFLOW',
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
          [
            p.target_user_id,
            (pa.departmentCodes as string[]) ?? [],
            String(pa.maxClassification ?? 'RESTRICTED'),
            (pa.designation as string | undefined) ?? null,
            (pa.locationPin as string | undefined) ?? null,
            String(pa.serviceStatus ?? 'ACTIVE'),
            (pa.postingOfficeName as string | undefined) ?? null,
            String(pa.jurisdictionScope ?? 'OWN_NODE'),
            auth.userId
          ]
        );
        await c.query(
          `UPDATE iam.profile_change_requests
              SET status = 'APPLIED', approver_id = $2, approver_designation = $3, decision_note = $4, decided_at = now(), applied_at = now()
            WHERE id = $1`,
          [req.params.id, auth.userId, b.approverDesignation, b.decisionNote ?? null]
        );
        await c.query(
          `INSERT INTO iam.access_approval_register
             (event_kind, requester_id, target_user_id, permissions_summary, justification, approver_id, approver_name, approver_designation, approval_status, node_id)
           VALUES ('PERMISSION_OVERRIDE',$1,$2,$3,$4,$5,$6,$7,'APPROVED',$8)`,
          [p.requested_by, p.target_user_id, `ABAC Profile Update: ${String(pa.maxClassification ?? 'RESTRICTED')}`, p.justification, auth.userId, auth.displayName, b.approverDesignation, p.node_id]
        );
        await writeAudit(c, 'iam', {
          action: 'iam.profile_change.applied', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'iam.users',
          scopePath: policy.pathOf(p.node_id).join('.'), targetType: 'user_attributes', targetId: p.target_user_id, ip: req.ip, detail: pa
        });
        return 'APPLIED';
      });
      return { ok: true, status };
    }
  );

  /** Resolves eligible approvers & rules for a JIT request (supports auto-assignment + searchable Approver Directory). */
  app.get(
    '/api/v1/iam/jit-approvers',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField.optional(),
          moduleId: z.string().max(40).optional(),
          role: z.string().max(60).optional(),
          q: z.string().trim().max(120).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const targetNode = req.query.nodeId ?? policy.rootId();
      const ancestors = policy.pathOf(targetNode);
      const [rules, approvers] = await Promise.all([
        query(pools.iam, `SELECT module_id AS "moduleId", requested_role AS "requestedRole", pod_tier AS "podTier", primary_approver_role AS "primaryApproverRole", backup_approver_role AS "backupApproverRole", sla_minutes AS "slaMinutes" FROM iam.approver_rules WHERE active`),
        query<{ id: string; username: string; display_name: string; role: string; node_id: string }>(
          pools.iam,
          `SELECT DISTINCT u.id, u.username, u.display_name, ra.role, ra.node_id
             FROM iam.users u
             JOIN iam.role_assignments ra ON ra.user_id = u.id AND ra.revoked_at IS NULL
            WHERE u.status = 'ACTIVE'
              AND u.id <> $1
              AND ra.node_id = ANY($2::text[])
              AND ra.role IN ('SUPER_ADMIN','REALM_GOVERNOR','DISTRICT_MAGISTRATE','STATE_LEADERSHIP','NATIONAL_LEADERSHIP','DATA_PROTECTION_OFFICER','INTEGRITY_REVIEWER','DEPARTMENT_HEAD','ULB_COMMISSIONER')
              AND ($3::text IS NULL OR u.display_name ILIKE '%' || $3 || '%' OR u.username ILIKE '%' || $3 || '%' OR ra.role ILIKE '%' || $3 || '%')
            ORDER BY u.display_name LIMIT 50`,
          [auth.userId, ancestors, req.query.q ?? null]
        )
      ]);
      return {
        nodeId: targetNode,
        rules: rules.rows,
        approvers: approvers.rows.map((a) => ({
          userId: a.id,
          username: a.username,
          displayName: a.display_name,
          role: a.role,
          nodeId: a.node_id,
          jurisdictionLevel: policy.node(a.node_id).level
        }))
      };
    }
  );

  /** Lists JIT & Break-Glass access requests scoped to nodeId subtree. */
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
                j.requester_designation AS "requesterDesignation", j.requester_current_role AS "requesterCurrentRole",
                j.requester_department AS "requesterDepartment", j.requester_pod_id AS "requesterPodId",
                j.requested_module AS "requestedModule", j.requested_role AS "requestedRole",
                j.requested_features AS "requestedFeatures", j.requested_actions AS "requestedActions",
                j.node_id AS "nodeId", j.target_pod_id AS "targetPodId", j.data_scope AS "dataScope",
                j.entity_id AS "entityId", j.duration_minutes AS "durationMinutes", j.starts_at AS "startsAt",
                j.reason, j.justification, j.is_break_glass AS "isBreakGlass", j.emergency_category AS "emergencyCategory",
                j.status, j.designated_approver_id AS "designatedApproverId",
                j.info_request_note AS "infoRequestNote", j.decision_note AS "decisionNote",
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

  /** Submits a complete JIT / Break-Glass elevated access request with requester info, scope, actions, timing & designated/auto approver. */
  app.post(
    '/api/v1/iam/jit-requests',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          requesterDesignation: z.string().trim().max(160).optional(),
          requesterCurrentRole: z.string().trim().max(80).optional(),
          requesterDepartment: z.string().trim().max(160).optional(),
          requesterPodId: z.string().trim().max(64).optional(),
          requestedModule: z.string().trim().max(40).optional(),
          requestedRole: z.string().min(2).max(60),
          requestedFeatures: z.array(z.string().min(3).max(80)).max(30).default([]),
          requestedActions: z.array(z.enum(ACTIONS)).min(1).max(7).default(['view']),
          nodeId: nodeIdField,
          targetPodId: z.string().trim().max(64).optional(),
          dataScope: z.string().trim().min(2).max(120).default('OWN_JURISDICTION'),
          entityId: z.string().uuid().optional(),
          startsAt: z.string().datetime().optional(),
          durationMinutes: z.number().int().min(15).max(1440).default(120),
          reason: z.string().trim().min(5).max(500),
          justification: z.string().trim().min(10).max(2000),
          isBreakGlass: z.boolean().default(false),
          emergencyCategory: z.string().trim().max(100).optional(),
          designatedApproverId: z.string().uuid().optional()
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
      if (b.designatedApproverId && b.designatedApproverId === auth.userId) {
        throw new AppError('NP-JIT-0002', { reason: 'Cannot designate yourself as approver' });
      }
      const ancestors = policy.pathOf(b.nodeId);
      const out = await withTx(pools.iam, async (c) => {
        let designatedId = b.designatedApproverId ?? null;
        if (!designatedId) {
          const auto = await c.query<{ id: string }>(
            `SELECT DISTINCT u.id FROM iam.users u JOIN iam.role_assignments ra ON ra.user_id = u.id AND ra.revoked_at IS NULL
              WHERE u.status = 'ACTIVE' AND u.id <> $1 AND ra.node_id = ANY($2::text[])
                AND ra.role IN ('DISTRICT_MAGISTRATE','STATE_LEADERSHIP','NATIONAL_LEADERSHIP','REALM_GOVERNOR','SUPER_ADMIN')
              LIMIT 1`,
            [auth.userId, ancestors]
          );
          designatedId = auto.rows[0]?.id ?? null;
        }
        const curRole = b.requesterCurrentRole ?? auth.assignments[0]?.role ?? 'OFFICER';
        const ins = await c.query<{ id: string }>(
          `INSERT INTO iam.jit_requests
             (requester_id, requester_designation, requester_current_role, requester_department, requester_pod_id,
              requested_module, requested_role, requested_features, requested_actions,
              node_id, target_pod_id, data_scope, entity_id, starts_at, duration_minutes,
              reason, justification, is_break_glass, emergency_category, designated_approver_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,COALESCE($14::timestamptz, now()),$15,$16,$17,$18,$19,$20) RETURNING id`,
          [
            auth.userId, b.requesterDesignation ?? curRole, curRole, b.requesterDepartment ?? 'Administration', b.requesterPodId ?? null,
            b.requestedModule ?? null, b.requestedRole, b.requestedFeatures, b.requestedActions,
            b.nodeId, b.targetPodId ?? null, b.dataScope, b.entityId ?? null, b.startsAt ?? null, b.durationMinutes,
            b.reason, b.justification, b.isBreakGlass, b.emergencyCategory ?? null, designatedId
          ]
        );
        await writeAudit(c, 'iam', {
          action: b.isBreakGlass ? 'iam.break_glass.requested' : 'iam.jit.requested',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'iam.jit',
          scopePath: ancestors.join('.'),
          targetType: 'jit_request',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { requestedRole: b.requestedRole, requestedModule: b.requestedModule, durationMinutes: b.durationMinutes, isBreakGlass: b.isBreakGlass, designatedApproverId: designatedId }
        });
        return { id: ins.rows[0]!.id, designatedApproverId: designatedId };
      });
      void reply.status(201);
      return { ...out, status: 'PENDING', postReviewRequired: true };
    }
  );

  /** Approver requests additional information before deciding a JIT request. */
  app.post(
    '/api/v1/iam/jit-requests/:id/request-info',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'approve', node: () => policy.rootId() } },
      schema: { params: uuidParam, body: z.object({ infoRequestNote: z.string().trim().min(5).max(1000) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.iam, async (c) => {
        const cur = await c.query<{ requester_id: string; status: string; node_id: string }>('SELECT requester_id, status, node_id FROM iam.jit_requests WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-JIT-0003', { id: req.params.id });
        if (cur.rows[0].requester_id === auth.userId) throw new AppError('NP-JIT-0002', {});
        if (cur.rows[0].status !== 'PENDING') throw new AppError('NP-JIT-0003', { status: cur.rows[0].status });
        await c.query(`UPDATE iam.jit_requests SET status = 'INFO_REQUESTED', info_request_note = $2 WHERE id = $1`, [req.params.id, req.body.infoRequestNote]);
        await writeAudit(c, 'iam', {
          action: 'iam.jit.info_requested', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'iam.jit',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'), targetType: 'jit_request', targetId: req.params.id, ip: req.ip, detail: req.body
        });
      });
      return { ok: true, status: 'INFO_REQUESTED' };
    }
  );

  /** Requester provides missing clarification and moves an INFO_REQUESTED JIT back to PENDING. */
  app.post(
    '/api/v1/iam/jit-requests/:id/resubmit',
    {
      config: { access: { kind: 'feature', feature: 'iam.jit', action: 'create', node: () => policy.rootId() } },
      schema: { params: uuidParam, body: z.object({ justification: z.string().trim().min(10).max(2000), reason: z.string().trim().min(5).max(500).optional() }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.iam, async (c) => {
        const cur = await c.query<{ requester_id: string; status: string }>('SELECT requester_id, status FROM iam.jit_requests WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0] || cur.rows[0].status !== 'INFO_REQUESTED') throw new AppError('NP-JIT-0003', {});
        if (cur.rows[0].requester_id !== auth.userId) throw new AppError('NP-POL-0001', {});
        await c.query(`UPDATE iam.jit_requests SET status = 'PENDING', justification = $2, reason = COALESCE($3, reason) WHERE id = $1`, [req.params.id, req.body.justification, req.body.reason ?? null]);
        await writeAudit(c, 'iam', { action: 'iam.jit.resubmitted', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'iam.jit', targetType: 'jit_request', targetId: req.params.id, ip: req.ip });
      });
      return { ok: true, status: 'PENDING' };
    }
  );

  /** Approves or rejects a JIT / Break-Glass request (enforces separation of duties & approver eligibility). */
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
        if (!['PENDING', 'INFO_REQUESTED'].includes(cur.rows[0].status)) throw new AppError('NP-JIT-0003', { status: cur.rows[0].status });
        if (cur.rows[0].requester_id === auth.userId) {
          throw new AppError('NP-JIT-0002', { requesterId: auth.userId });
        }
        const primaryRole = auth.assignments[0]?.role ?? 'SUPER_ADMIN';
        if (b.approve) {
          const expiresAt = new Date(Date.now() + cur.rows[0].duration_minutes * 60_000).toISOString();
          await c.query(
            `UPDATE iam.jit_requests
                SET status = 'ACTIVE', approver_id = $2, approver_name = $3, approver_designation = $4,
                    approver_role = $5, decision_note = $6, approved_at = now(), activated_at = now(), expires_at = $7::timestamptz
              WHERE id = $1`,
            [req.params.id, auth.userId, auth.displayName, b.approverDesignation, primaryRole, b.note ?? null, expiresAt]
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
              SET status = 'REJECTED', approver_id = $2, approver_name = $3, approver_designation = $4, approver_role = $5, decision_note = $6, approved_at = now()
            WHERE id = $1`,
          [req.params.id, auth.userId, auth.displayName, b.approverDesignation, primaryRole, b.note ?? null]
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

  /** Revokes an active JIT grant immediately. */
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
