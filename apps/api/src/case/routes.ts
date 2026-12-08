/**
 * Case engine module (Phase 3 + Phase 2 Responder Action & Response Lifecycle):
 *
 *   POST /case/assignments                        assign/reassign a grievance to a staff member (Lego-gated)
 *   GET  /case/assignments/:grievanceId            current assignee + history (Lego-gated)
 *   GET  /case/inbox?nodeId=                       responder inbox: mine + unassigned + active task workflow state
 *   GET  /case/tasks/:id                           full task detail + responder action timeline + intake status + geofence
 *   POST /case/tasks/:id/action                    responder actions (Accept, Acknowledge, Process, Request Info, Forward, Escalate, Request/Approve Extension, Submit Response, Resolve w/ Geofence, Return/Reject, Close)
 *   POST /case/grievances/:id/confirm-closure      citizen confirms or disputes a RESOLVED grievance
 *
 * The responder state machine itself (which action is legal from which state,
 * the escalation ceiling, the extension ceiling and who may approve or close)
 * lives in ./workflow.ts, and docs/workflow-state-machines.md describes it.
 * Every action here is checked against it: before, `prevState` was read and
 * recorded but never enforced, so ASSIGNED -> CLOSED was one call away and
 * skipped both the geofence check and the citizen's confirmation window.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { citizenCookieName, csrfValid, loadCitizenSession } from '../citizen/sessions.js';
import { bucketKey, dbRateLimit } from './rate-limit.js';
import { haversineMeters } from '../works/routes.js';
import {
  ACTION_ALLOWED_FROM, ACTION_TO_STATE, MAX_ESCALATION_LEVEL, MAX_SLA_EXTENSIONS,
  SUPERVISORY_ROLES, TERMINAL_TASK_STATES, type TaskState
} from './workflow.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

const assignBody = z.object({ grievanceId: z.string().uuid(), assigneeUserId: z.string().uuid() }).strict();
const confirmClosureBody = z.object({ confirmed: z.boolean(), note: z.string().trim().max(2000).optional() }).strict();

const TASK_ACTION_KINDS = [
  'ACCEPT',
  'ACKNOWLEDGE',
  'START_PROCESSING',
  'REQUEST_INFO',
  'FORWARD',
  'ESCALATE',
  'REQUEST_EXTENSION',
  'APPROVE_EXTENSION',
  'SUBMIT_RESPONSE',
  'RESOLVE',
  'RETURN_REJECT',
  'CLOSE'
] as const;

export function registerCaseRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg } = deps;
  const cookieName = citizenCookieName(cfg.COOKIE_SECURE);
  const times = { idleMinutes: cfg.CITIZEN_SESSION_IDLE_MINUTES, absoluteHours: cfg.CITIZEN_SESSION_ABSOLUTE_HOURS };

  /** Node of an existing grievance (404 NP-CASE-0001 if unknown). */
  async function grievanceNode(id: string): Promise<{ nodeId: string; status: string }> {
    const r = await query<{ node_id: string; status: string }>(pools.case, 'SELECT node_id, status FROM intake.grievances WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-CASE-0001', { id });
    return { nodeId: r.rows[0].node_id, status: r.rows[0].status };
  }

  // ===== POST /case/assignments (staff) ======================================
  app.post(
    '/api/v1/case/assignments',
    {
      config: { access: { kind: 'feature', feature: 'case.assignments', action: 'update', node: async (req) => (await grievanceNode((req.body as { grievanceId: string }).grievanceId)).nodeId } },
      schema: { body: assignBody }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;

      const id = await withTx(pools.case, async (c) => {
        const g = await c.query<{ node_id: string; status: string }>(
          'SELECT node_id, status FROM intake.grievances WHERE id = $1 FOR UPDATE',
          [b.grievanceId]
        );
        if (!g.rows[0]) throw new AppError('NP-CASE-0001', { id: b.grievanceId });
        if (['CLOSED', 'REJECTED', 'MERGED', 'TRANSFERRED'].includes(g.rows[0].status)) {
          throw new AppError('NP-CASE-0003', { status: g.rows[0].status });
        }
        const nodeId = g.rows[0].node_id;

        const u = await c.query<{ status: string }>('SELECT status FROM iam.users WHERE id = $1', [b.assigneeUserId]);
        if (!u.rows[0] || u.rows[0].status !== 'ACTIVE') throw new AppError('NP-CASE-0002', { assigneeUserId: b.assigneeUserId });

        await c.query('UPDATE "case".assignments SET unassigned_at = now() WHERE grievance_id = $1 AND unassigned_at IS NULL', [b.grievanceId]);
        const r = await c.query<{ id: string }>(
          'INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by) VALUES ($1,$2,$3,$4) RETURNING id',
          [b.grievanceId, nodeId, b.assigneeUserId, auth.userId]
        );
        await c.query(
          `INSERT INTO "case".task_states (grievance_id, node_id, workflow_state, current_owner_id, last_action_at)
           VALUES ($1,$2,'ASSIGNED',$3,now())
           ON CONFLICT (grievance_id) DO UPDATE SET workflow_state = 'ASSIGNED', current_owner_id = $3, last_action_at = now()`,
          [b.grievanceId, nodeId, b.assigneeUserId]
        );
        await c.query(
          `INSERT INTO "case".task_actions (grievance_id, node_id, action_kind, to_state, actor_user_id, actor_name, actor_role, target_user_id, comment)
           VALUES ($1,$2,'ASSIGN','ASSIGNED',$3,$4,$5,$6,'Assigned in Responder Inbox')`,
          [b.grievanceId, nodeId, auth.userId, auth.displayName, rolesOf(req)[0] ?? 'OFFICER', b.assigneeUserId]
        );
        await writeAudit(c, 'case', {
          action: 'case.assignment.changed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.assignments', ip: req.ip,
          scopePath: policy.pathOf(nodeId).join('.'), targetType: 'grievance', targetId: b.grievanceId,
          decision: req.decision?.decision ?? null, detail: { assigneeUserId: b.assigneeUserId }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  // ===== GET /case/assignments/:grievanceId (staff) ==========================
  app.get(
    '/api/v1/case/assignments/:grievanceId',
    {
      config: { access: { kind: 'feature', feature: 'case.assignments', action: 'view', node: async (req) => (await grievanceNode((req.params as { grievanceId: string }).grievanceId)).nodeId } },
      schema: { params: z.object({ grievanceId: z.string().uuid() }).strict() }
    },
    async (req) => {
      const { rows } = await query<{ id: string; assignee_user_id: string; display_name: string; assigned_by: string; assigned_at: string; unassigned_at: string | null }>(
        pools.case,
        `SELECT a.id, a.assignee_user_id, u.display_name, a.assigned_by, a.assigned_at, a.unassigned_at
           FROM "case".assignments a JOIN iam.users u ON u.id = a.assignee_user_id
           WHERE a.grievance_id = $1 ORDER BY a.assigned_at DESC`,
        [req.params.grievanceId]
      );
      return {
        history: rows.map((r) => ({
          id: r.id, assigneeUserId: r.assignee_user_id, assigneeName: r.display_name, assignedBy: r.assigned_by, assignedAt: r.assigned_at, unassignedAt: r.unassigned_at
        })),
        current: rows.find((r) => !r.unassigned_at)?.assignee_user_id ?? null
      };
    }
  );

  // ===== GET /case/inbox (staff) ==============================================
  app.get(
    '/api/v1/case/inbox',
    {
      config: { access: { kind: 'feature', feature: 'case.inbox', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const cols = `g.id, g.reference_code, g.node_id, g.subject, g.status, g.escalation_level, g.sla_due_at, g.created_at,
                    COALESCE(ts.workflow_state, CASE WHEN g.status = 'ACKNOWLEDGED' THEN 'ACKNOWLEDGED' WHEN g.status = 'IN_PROGRESS' THEN 'IN_PROGRESS' ELSE 'ASSIGNED' END) AS workflow_state,
                    ts.latest_response_summary, ts.sla_extension_count`;

      const [mine, unassigned, teamActive] = await Promise.all([
        query(
          pools.case,
          `SELECT ${cols} FROM intake.grievances g
             JOIN "case".assignments a ON a.grievance_id = g.id AND a.unassigned_at IS NULL
             LEFT JOIN "case".task_states ts ON ts.grievance_id = g.id
             WHERE g.node_id = ANY($1::text[]) AND g.status NOT IN ('CLOSED','REJECTED','MERGED','TRANSFERRED') AND a.assignee_user_id = $2
             ORDER BY g.escalation_level DESC, g.sla_due_at ASC NULLS LAST LIMIT 500`,
          [subtree, auth.userId]
        ),
        query(
          pools.case,
          `SELECT ${cols} FROM intake.grievances g
             LEFT JOIN "case".task_states ts ON ts.grievance_id = g.id
             WHERE g.node_id = ANY($1::text[]) AND g.status NOT IN ('CLOSED','REJECTED','MERGED','TRANSFERRED')
               AND NOT EXISTS (SELECT 1 FROM "case".assignments a WHERE a.grievance_id = g.id AND a.unassigned_at IS NULL)
             ORDER BY g.escalation_level DESC, g.sla_due_at ASC NULLS LAST LIMIT 500`,
          [subtree]
        ),
        query(
          pools.case,
          `SELECT ${cols}, u.display_name AS assignee_name FROM intake.grievances g
             JOIN "case".assignments a ON a.grievance_id = g.id AND a.unassigned_at IS NULL
             JOIN iam.users u ON u.id = a.assignee_user_id
             LEFT JOIN "case".task_states ts ON ts.grievance_id = g.id
             WHERE g.node_id = ANY($1::text[]) AND g.status NOT IN ('CLOSED','REJECTED','MERGED','TRANSFERRED') AND a.assignee_user_id <> $2
             ORDER BY g.escalation_level DESC, g.sla_due_at ASC NULLS LAST LIMIT 500`,
          [subtree, auth.userId]
        )
      ]);
      const shape = (rows: Array<Record<string, unknown>>) =>
        rows.map((r) => ({
          id: r.id, referenceCode: r.reference_code, nodeId: r.node_id, subject: r.subject, status: r.status,
          workflowState: r.workflow_state, latestResponseSummary: r.latest_response_summary ?? null,
          slaExtensionCount: Number(r.sla_extension_count ?? 0), assigneeName: r.assignee_name ?? null,
          escalationLevel: r.escalation_level, slaDueAt: r.sla_due_at, createdAt: r.created_at
        }));
      return { mine: shape(mine.rows), unassigned: shape(unassigned.rows), teamActive: shape(teamActive.rows) };
    }
  );

  // ===== GET /case/tasks/:id (Full task detail + response timeline + staff list) =====
  app.get(
    '/api/v1/case/tasks/:id',
    {
      config: { access: { kind: 'feature', feature: 'case.inbox', action: 'view', node: async (req) => (await grievanceNode((req.params as { id: string }).id)).nodeId } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const gRes = await query<Record<string, unknown>>(
        pools.case,
        `SELECT g.id, g.reference_code AS "referenceCode", g.node_id AS "nodeId", g.service_id AS "serviceId",
                g.entity_id AS "entityId", g.subject, g.summary_scrubbed AS "summaryScrubbed",
                g.status, g.subtype, g.escalation_level AS "escalationLevel",
                g.sla_due_at AS "slaDueAt", g.sla_paused_at AS "slaPausedAt", g.resolved_at AS "resolvedAt",
                g.location_lat AS "locationLat", g.location_lng AS "locationLng", g.created_at AS "createdAt",
                s.name_en AS "serviceNameEn", s.geofence_radius_m AS "geofenceRadiusM",
                COALESCE(s.geofence_enforce, false) AS "geofenceEnforce",
                COALESCE(s.geofence_allow_exception, true) AS "geofenceAllowException",
                s.geofence_center_lat AS "geofenceCenterLat", s.geofence_center_lng AS "geofenceCenterLng"
           FROM intake.grievances g
           LEFT JOIN registry.services s ON s.id = g.service_id
          WHERE g.id = $1`,
        [req.params.id]
      );
      const task = gRes.rows[0];
      if (!task) throw new AppError('NP-CASE-0001', { id: req.params.id });
      const [stateRes, actionsRes, assignRes, geofenceRes] = await Promise.all([
        query(pools.case, `SELECT workflow_state AS "workflowState", current_owner_id AS "currentOwnerId", sla_extension_count AS "slaExtensionCount", pending_info_prompt AS "pendingInfoPrompt", latest_response_summary AS "latestResponseSummary", extension_requested_until AS "extensionRequestedUntil", escalation_reason AS "escalationReason", last_action_at AS "lastActionAt" FROM "case".task_states WHERE grievance_id = $1`, [req.params.id]),
        query(pools.case, `SELECT id, action_kind AS "actionKind", from_state AS "fromState", to_state AS "toState", actor_user_id AS "actorUserId", actor_name AS "actorName", actor_role AS "actorRole", target_user_id AS "targetUserId", target_entity_id AS "targetEntityId", comment, evidence_media_ids AS "evidenceMediaIds", extended_sla_due_at AS "extendedSlaDueAt", created_at AS "createdAt" FROM "case".task_actions WHERE grievance_id = $1 ORDER BY created_at DESC LIMIT 100`, [req.params.id]),
        query(pools.case, `SELECT a.id, a.assignee_user_id AS "assigneeUserId", u.display_name AS "assigneeName", a.assigned_by AS "assignedBy", a.assigned_at AS "assignedAt", a.unassigned_at AS "unassignedAt" FROM "case".assignments a JOIN iam.users u ON u.id = a.assignee_user_id WHERE a.grievance_id = $1 ORDER BY a.assigned_at DESC`, [req.params.id]),
        query(pools.case, `SELECT id, distance_m AS "distanceM", radius_m AS "radiusM", within_geofence AS "withinGeofence", exception_requested AS "exceptionRequested", exception_reason AS "exceptionReason", exception_status AS "exceptionStatus", created_at AS "createdAt" FROM registry.closure_geofence_events WHERE grievance_id = $1 ORDER BY created_at DESC LIMIT 10`, [req.params.id])
      ]);
      return {
        task,
        workflow: stateRes.rows[0] ?? {
          workflowState: task.status === 'RESOLVED' ? 'REVIEWED' : task.status === 'CLOSED' ? 'CLOSED' : 'ASSIGNED',
          currentOwnerId: assignRes.rows.find((x) => !(x as { unassignedAt: string | null }).unassignedAt)?.assigneeUserId ?? null,
          slaExtensionCount: 0, pendingInfoPrompt: null, latestResponseSummary: null, extensionRequestedUntil: null, escalationReason: null
        },
        timeline: actionsRes.rows,
        assignments: assignRes.rows,
        geofenceEvents: geofenceRes.rows
      };
    }
  );

  // ===== POST /case/tasks/:id/action (Responder Task Action & Response Lifecycle) =====
  app.post(
    '/api/v1/case/tasks/:id/action',
    {
      config: { access: { kind: 'feature', feature: 'case.assignments', action: 'update', node: async (req) => (await grievanceNode((req.params as { id: string }).id)).nodeId } },
      schema: {
        params: uuidParam,
        body: z.object({
          actionKind: z.enum(TASK_ACTION_KINDS),
          comment: z.string().trim().max(4000).optional(),
          targetUserId: z.string().uuid().optional(),
          targetEntityId: z.string().uuid().optional(),
          extendHours: z.number().int().min(1).max(720).optional(),
          evidenceMediaIds: z.array(z.string().uuid()).max(10).default([]),
          officerLat: z.number().min(-90).max(90).optional(),
          officerLng: z.number().min(-180).max(180).optional(),
          exceptionReason: z.string().trim().max(500).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const primaryRole = rolesOf(req)[0] ?? 'OFFICER';

      const result = await withTx(pools.case, async (c) => {
        const gRes = await c.query<{
          id: string; reference_code: string; node_id: string; status: string; citizen_id: string | null;
          service_id: string | null; escalation_level: number; sla_due_at: string | null; sla_paused_at: string | null;
          location_lat: string | null; location_lng: string | null;
        }>(
          `SELECT id, reference_code, node_id, status, citizen_id, service_id, escalation_level, sla_due_at, sla_paused_at, location_lat, location_lng
             FROM intake.grievances WHERE id = $1 FOR UPDATE`,
          [req.params.id]
        );
        const g = gRes.rows[0];
        if (!g) throw new AppError('NP-CASE-0001', { id: req.params.id });
        if (['CLOSED', 'MERGED', 'TRANSFERRED'].includes(g.status)) {
          throw new AppError('NP-CASE-0011', { status: g.status, actionKind: b.actionKind });
        }

        const curStateRes = await c.query<{ workflow_state: string; sla_extension_count: number; extension_requested_until: string | null; extension_requested_by: string | null }>(
          'SELECT workflow_state, sla_extension_count, extension_requested_until, extension_requested_by FROM "case".task_states WHERE grievance_id = $1 FOR UPDATE',
          [req.params.id]
        );
        const prevState = (curStateRes.rows[0]?.workflow_state ?? 'ASSIGNED') as TaskState;
        const extensionCount = Number(curStateRes.rows[0]?.sla_extension_count ?? 0);

        // The transition guard. Until now `prevState` was read and recorded
        // but never checked, and the switch below was driven purely by
        // actionKind -- so ASSIGNED -> CLOSED was reachable in one call,
        // skipping RESOLVE and with it the geofence check and the citizen's
        // confirmation window.
        if (TERMINAL_TASK_STATES.includes(prevState)) {
          throw new AppError('NP-CASE-0011', { status: prevState, actionKind: b.actionKind });
        }
        const allowedFrom = ACTION_ALLOWED_FROM[b.actionKind] ?? [];
        if (!allowedFrom.includes(prevState)) {
          if (b.actionKind === 'CLOSE') throw new AppError('NP-FLOW-0004', { workflowState: prevState, intakeStatus: g.status });
          throw new AppError('NP-CASE-0011', { workflowState: prevState, actionKind: b.actionKind, allowedFrom });
        }

        const nextState: TaskState = ACTION_TO_STATE[b.actionKind] ?? prevState;
        let nextIntakeStatus = g.status;
        let extendedDue: string | null = null;
        let nextOwner: string | null = auth.userId;

        switch (b.actionKind) {
          case 'ACCEPT':
            await c.query('UPDATE "case".assignments SET unassigned_at = now() WHERE grievance_id = $1 AND unassigned_at IS NULL AND assignee_user_id <> $2', [req.params.id, auth.userId]);
            await c.query(
              `INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by)
               SELECT $1,$2,$3,$3 WHERE NOT EXISTS (SELECT 1 FROM "case".assignments WHERE grievance_id = $1 AND assignee_user_id = $3 AND unassigned_at IS NULL)`,
              [req.params.id, g.node_id, auth.userId]
            );
            if (g.status === 'NEW') nextIntakeStatus = 'ACKNOWLEDGED';
            break;
          case 'ACKNOWLEDGE':
            if (g.status === 'NEW') nextIntakeStatus = 'ACKNOWLEDGED';
            break;
          case 'START_PROCESSING':
            if (['NEW', 'ACKNOWLEDGED'].includes(g.status)) nextIntakeStatus = 'IN_PROGRESS';
            break;
          case 'REQUEST_INFO':
            if (!b.comment || b.comment.length < 5) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'comment', message: 'Specify what information or document is requested (min 5 chars).' }] });
            }
            if (g.citizen_id && !g.sla_paused_at && ['ACKNOWLEDGED', 'IN_PROGRESS'].includes(g.status)) {
              await c.query('INSERT INTO intake.sla_pauses (grievance_id, documents, paused_by) VALUES ($1,$2,$3)', [req.params.id, b.comment, auth.userId]);
              await c.query('UPDATE intake.grievances SET sla_paused_at = now() WHERE id = $1', [req.params.id]);
            }
            break;
          case 'FORWARD':
            if (!b.targetUserId && !b.targetEntityId) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'targetUserId', message: 'Select a target officer or department to forward.' }] });
            }
            if (b.targetUserId) {
              const u = await c.query<{ status: string }>('SELECT status FROM iam.users WHERE id = $1', [b.targetUserId]);
              if (!u.rows[0] || u.rows[0].status !== 'ACTIVE') throw new AppError('NP-CASE-0002', { assigneeUserId: b.targetUserId });
              await c.query('UPDATE "case".assignments SET unassigned_at = now() WHERE grievance_id = $1 AND unassigned_at IS NULL', [req.params.id]);
              await c.query('INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by) VALUES ($1,$2,$3,$4)', [req.params.id, g.node_id, b.targetUserId, auth.userId]);
              nextOwner = b.targetUserId;
            }
            if (b.targetEntityId) {
              await c.query('UPDATE intake.grievances SET entity_id = $2 WHERE id = $1', [req.params.id, b.targetEntityId]);
            }
            break;
          case 'ESCALATE':
            if (!b.comment || b.comment.length < 5) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'comment', message: 'Provide escalation reason.' }] });
            }
            // The ladder has MAX_ESCALATION_LEVEL rungs. Above the top rung a
            // case used to drop out of /case/escalations/mine entirely, so
            // the ceiling is enforced here rather than left to run away.
            if (g.escalation_level >= MAX_ESCALATION_LEVEL) {
              throw new AppError('NP-FLOW-0001', { level: g.escalation_level, maxLevel: MAX_ESCALATION_LEVEL });
            }
            await c.query(
              `INSERT INTO "case".sla_escalations (grievance_id, from_level, to_level) VALUES ($1,$2,$3)
               ON CONFLICT (grievance_id, to_level) DO NOTHING`,
              [req.params.id, g.escalation_level, g.escalation_level + 1]
            );
            await c.query('UPDATE intake.grievances SET escalation_level = LEAST(escalation_level + 1, $2::int), updated_at = now() WHERE id = $1', [req.params.id, MAX_ESCALATION_LEVEL]);
            break;
          case 'REQUEST_EXTENSION':
            if (extensionCount >= MAX_SLA_EXTENSIONS) {
              throw new AppError('NP-FLOW-0002', { count: extensionCount, maxExtensions: MAX_SLA_EXTENSIONS });
            }
            extendedDue = new Date((g.sla_due_at ? new Date(g.sla_due_at).getTime() : Date.now()) + (b.extendHours ?? 48) * 3600_000).toISOString();
            break;
          case 'APPROVE_EXTENSION': {
            if (!rolesOf(req).some((r) => SUPERVISORY_ROLES.includes(r))) {
              throw new AppError('NP-POL-0001', { action: 'APPROVE_EXTENSION' });
            }
            // Separation of duties: the officer who asked for the extension
            // may not grant it to themselves.
            if (curStateRes.rows[0]?.extension_requested_by === auth.userId) {
              throw new AppError('NP-FLOW-0003', { action: 'APPROVE_EXTENSION' });
            }
            if (extensionCount >= MAX_SLA_EXTENSIONS) {
              throw new AppError('NP-FLOW-0002', { count: extensionCount, maxExtensions: MAX_SLA_EXTENSIONS });
            }
            const baseTime = curStateRes.rows[0]?.extension_requested_until
              ? new Date(curStateRes.rows[0].extension_requested_until).getTime()
              : (g.sla_due_at ? new Date(g.sla_due_at).getTime() : Date.now()) + (b.extendHours ?? 48) * 3600_000;
            extendedDue = new Date(baseTime).toISOString();
            await c.query('UPDATE intake.grievances SET sla_due_at = $2::timestamptz, updated_at = now() WHERE id = $1', [req.params.id, extendedDue]);
            break;
          }
          case 'SUBMIT_RESPONSE':
            if (!b.comment || b.comment.length < 5) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'comment', message: 'Action taken / official response text is mandatory.' }] });
            }
            if (['NEW', 'ACKNOWLEDGED'].includes(g.status)) nextIntakeStatus = 'IN_PROGRESS';
            break;
          case 'RESOLVE': {
            if (!b.comment || b.comment.length < 5) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'comment', message: 'Resolution remark is required.' }] });
            }
            // Enhanced Geofence verification if configured on service
            if (g.service_id) {
              const svcRes = await c.query<{ geofence_radius_m: number | null; geofence_enforce: boolean; geofence_allow_exception: boolean; geofence_center_lat: string | null; geofence_center_lng: string | null }>(
                'SELECT geofence_radius_m, geofence_enforce, geofence_allow_exception, geofence_center_lat, geofence_center_lng FROM registry.services WHERE id = $1',
                [g.service_id]
              );
              const svc = svcRes.rows[0];
              if (svc?.geofence_radius_m) {
                const targetLat = g.location_lat ? Number(g.location_lat) : svc.geofence_center_lat ? Number(svc.geofence_center_lat) : null;
                const targetLng = g.location_lng ? Number(g.location_lng) : svc.geofence_center_lng ? Number(svc.geofence_center_lng) : null;
                let distanceM: number | null = null;
                let within = true;
                if (targetLat !== null && targetLng !== null && b.officerLat !== undefined && b.officerLng !== undefined) {
                  distanceM = Math.round(haversineMeters(targetLat, targetLng, b.officerLat, b.officerLng));
                  within = distanceM <= svc.geofence_radius_m;
                } else if (svc.geofence_enforce && (b.officerLat === undefined || b.officerLng === undefined)) {
                  within = false;
                }
                const excReq = !within && Boolean(b.exceptionReason);
                await c.query(
                  `INSERT INTO registry.closure_geofence_events
                     (grievance_id, service_id, node_id, officer_id, target_lat, target_lng, officer_lat, officer_lng, radius_m, distance_m, within_geofence, exception_requested, exception_reason, exception_status)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                  [
                    req.params.id, g.service_id, g.node_id, auth.userId, targetLat, targetLng,
                    b.officerLat ?? null, b.officerLng ?? null, svc.geofence_radius_m, distanceM, within,
                    excReq, b.exceptionReason ?? null, excReq ? 'PENDING' : 'NONE'
                  ]
                );
                if (svc.geofence_enforce && !within) {
                  throw new AppError('NP-REG-0007', { distanceM, radiusM: svc.geofence_radius_m });
                }
              }
            }
            nextIntakeStatus = 'RESOLVED';
            await c.query('UPDATE intake.grievances SET resolved_at = now(), sla_paused_at = NULL WHERE id = $1', [req.params.id]);
            // A confirmation window only means something when there is
            // somebody to ask. An anonymous or business filing has no
            // citizen_id, so it used to get a window that no one could ever
            // answer and the worker then auto-closed it -- exactly what the
            // worker's own header promises never happens. The window length
            // is the one setting both sides read.
            //
            // A grievance can be resolved more than once (a dispute reopens
            // it), so a window whose previous cycle already concluded is
            // replaced rather than skipped: with DO NOTHING, a re-resolved
            // case kept its old `confirmed = false` row and the citizen was
            // never asked a second time. Same upsert as the worker's
            // sweepClosureConfirmations, so the two cannot disagree.
            if (g.citizen_id) {
              await c.query(
                `INSERT INTO "case".closure_confirmations (grievance_id, window_expires_at)
                 VALUES ($1, now() + make_interval(days => $2::int))
                 ON CONFLICT (grievance_id) DO UPDATE SET
                   window_expires_at = excluded.window_expires_at, confirmed = NULL, confirmed_at = NULL,
                   dispute_note = NULL, auto_closed = false
                 WHERE "case".closure_confirmations.confirmed IS NOT NULL`,
                [req.params.id, cfg.CASE_CLOSURE_CONFIRMATION_WINDOW_DAYS]
              );
            }
            break;
          }
          case 'RETURN_REJECT':
            if (!b.comment || b.comment.length < 5) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'comment', message: 'Return / rejection reason is mandatory.' }] });
            }
            nextIntakeStatus = 'REJECTED';
            break;
          case 'CLOSE':
            // Closing is the terminal act: it needs a reason on the record and
            // a supervisory officer, and (via the transition guard above) a
            // case that has already been resolved or returned.
            if (!b.comment || b.comment.length < 5) {
              throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'comment', message: 'Closing remark is required.' }] });
            }
            if (!rolesOf(req).some((r) => SUPERVISORY_ROLES.includes(r))) {
              throw new AppError('NP-FLOW-0005', { action: 'CLOSE' });
            }
            if (!['RESOLVED', 'REJECTED'].includes(g.status)) {
              throw new AppError('NP-FLOW-0004', { workflowState: prevState, intakeStatus: g.status });
            }
            nextIntakeStatus = 'CLOSED';
            // Nothing is left to confirm once staff have closed it by hand.
            await c.query(
              `UPDATE "case".closure_confirmations SET confirmed = true, confirmed_at = now()
                WHERE grievance_id = $1 AND confirmed IS NULL`,
              [req.params.id]
            );
            break;
        }

        if (nextIntakeStatus !== g.status) {
          await c.query('UPDATE intake.grievances SET status = $2, updated_at = now() WHERE id = $1', [req.params.id, nextIntakeStatus]);
          await c.query('INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note, actor_user_id) VALUES ($1,$2,$3,$4,$5)', [
            req.params.id, g.status, nextIntakeStatus, b.comment ?? b.actionKind, auth.userId
          ]);
        }

        await c.query(
          `INSERT INTO "case".task_states
             (grievance_id, node_id, workflow_state, current_owner_id, sla_extension_count, pending_info_prompt, latest_response_summary, extension_requested_until, escalation_reason, last_action_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9,now())
           ON CONFLICT (grievance_id) DO UPDATE SET
             workflow_state = EXCLUDED.workflow_state,
             current_owner_id = COALESCE(EXCLUDED.current_owner_id, "case".task_states.current_owner_id),
             sla_extension_count = LEAST("case".task_states.sla_extension_count + CASE WHEN $10 = 'APPROVE_EXTENSION' THEN 1 ELSE 0 END, $12::int),
             pending_info_prompt = CASE WHEN $10 = 'REQUEST_INFO' THEN $6 ELSE "case".task_states.pending_info_prompt END,
             latest_response_summary = CASE WHEN $10 IN ('SUBMIT_RESPONSE','RESOLVE') THEN $7 ELSE "case".task_states.latest_response_summary END,
             extension_requested_until = CASE WHEN $10 = 'REQUEST_EXTENSION' THEN $8::timestamptz WHEN $10 = 'APPROVE_EXTENSION' THEN NULL ELSE "case".task_states.extension_requested_until END,
             extension_requested_by = CASE WHEN $10 = 'REQUEST_EXTENSION' THEN $11::uuid WHEN $10 = 'APPROVE_EXTENSION' THEN NULL ELSE "case".task_states.extension_requested_by END,
             extension_approved_by = CASE WHEN $10 = 'APPROVE_EXTENSION' THEN $11::uuid ELSE "case".task_states.extension_approved_by END,
             escalation_reason = CASE WHEN $10 = 'ESCALATE' THEN $9 ELSE "case".task_states.escalation_reason END,
             last_action_at = now()`,
          [
            req.params.id, g.node_id, nextState, nextOwner, b.actionKind === 'APPROVE_EXTENSION' ? 1 : 0,
            b.actionKind === 'REQUEST_INFO' ? b.comment ?? null : null,
            ['SUBMIT_RESPONSE', 'RESOLVE'].includes(b.actionKind) ? b.comment ?? null : null,
            b.actionKind === 'REQUEST_EXTENSION' ? extendedDue : null,
            b.actionKind === 'ESCALATE' ? b.comment ?? null : null,
            b.actionKind, auth.userId, MAX_SLA_EXTENSIONS
          ]
        );

        await c.query(
          `INSERT INTO "case".task_actions
             (grievance_id, node_id, action_kind, from_state, to_state, actor_user_id, actor_name, actor_role, target_user_id, target_entity_id, comment, evidence_media_ids, extended_sla_due_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::timestamptz)`,
          [
            req.params.id, g.node_id, b.actionKind, prevState, nextState,
            auth.userId, auth.displayName, primaryRole, b.targetUserId ?? null, b.targetEntityId ?? null,
            b.comment ?? null, b.evidenceMediaIds, extendedDue
          ]
        );

        await writeAudit(c, 'case', {
          action: `case.task.${b.actionKind.toLowerCase()}`,
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'case.assignments',
          scopePath: policy.pathOf(g.node_id).join('.'),
          targetType: 'grievance',
          targetId: req.params.id,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { fromState: prevState, toState: nextState, intakeStatus: nextIntakeStatus, comment: b.comment ?? null }
        });

        return { ok: true, id: req.params.id, referenceCode: g.reference_code, workflowState: nextState, intakeStatus: nextIntakeStatus };
      });
      return result;
    }
  );

  // ===== POST /case/grievances/:id/confirm-closure (citizen, public) =========
  app.post(
    '/api/v1/case/grievances/:id/confirm-closure',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam, body: confirmClosureBody } },
    async (req) => {
      const token = req.cookies[cookieName];
      if (!token) throw new AppError('NP-CIT-0008', {});
      const citizen = await loadCitizenSession(pools.citizen, token, times);
      const header = req.headers['x-csrf-token'];
      if (!csrfValid(citizen.token, typeof header === 'string' ? header : undefined)) throw new AppError('NP-CSRF-0001', {});

      await dbRateLimit(pools.case, bucketKey('case-confirm-ip', req.ip), 20, 3600);

      const b = req.body;
      await withTx(pools.case, async (c) => {
        const g = await c.query<{ status: string; citizen_id: string | null; node_id: string; escalation_level: number }>(
          'SELECT status, citizen_id, node_id, escalation_level FROM intake.grievances WHERE id = $1 FOR UPDATE', [req.params.id]
        );
        if (!g.rows[0]) throw new AppError('NP-CASE-0001', { id: req.params.id });
        if (g.rows[0].citizen_id !== citizen.citizenId) throw new AppError('NP-CASE-0004', {});
        if (g.rows[0].status !== 'RESOLVED') throw new AppError('NP-CASE-0003', {});

        const conf = await c.query<{ window_expires_at: string; confirmed: boolean | null }>(
          'SELECT window_expires_at, confirmed FROM "case".closure_confirmations WHERE grievance_id = $1 FOR UPDATE', [req.params.id]
        );
        if (!conf.rows[0] || conf.rows[0].confirmed !== null) throw new AppError('NP-CASE-0003', {});
        if (new Date(conf.rows[0].window_expires_at).getTime() < Date.now()) throw new AppError('NP-CASE-0005', {});

        const toStatus = b.confirmed ? 'CLOSED' : 'IN_PROGRESS';
        // A dispute raises the escalation level, capped: it used to increment
        // without a ceiling, and a case above the top rung of the ladder fell
        // out of /case/escalations/mine for everybody.
        //
        // sla_due_at is deliberately not moved. The statutory deadline does
        // not restart because the office reported a fix the citizen says is
        // not a fix: the case stays overdue, and the escalation sweep (which
        // paces itself off "case".sla_escalations, not off this column)
        // carries on raising it one rung per step interval.
        await c.query(
          `UPDATE intake.grievances SET status = $2, updated_at = now(),
             resolved_at = CASE WHEN $2 = 'CLOSED' THEN resolved_at ELSE NULL END,
             escalation_level = CASE WHEN $2 = 'IN_PROGRESS' THEN LEAST(escalation_level + 1, $3::int) ELSE escalation_level END
           WHERE id = $1`,
          [req.params.id, toStatus, MAX_ESCALATION_LEVEL]
        );
        await c.query('INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note) VALUES ($1, $2, $3, $4)', [
          req.params.id, 'RESOLVED', toStatus, b.confirmed ? 'Citizen confirmed resolution' : (b.note || 'Citizen disputed resolution')
        ]);
        await c.query('UPDATE "case".closure_confirmations SET confirmed = $2, confirmed_at = now(), dispute_note = $3 WHERE grievance_id = $1', [
          req.params.id, b.confirmed, b.confirmed ? null : (b.note || null)
        ]);
        // The responder inbox reads "case".task_states, which this route never
        // touched: a confirmed case still showed REVIEWED to the officer while
        // intake said CLOSED, and a disputed one showed REVIEWED while intake
        // said IN_PROGRESS. Both now move with the citizen's answer, and the
        // timeline records who caused it.
        const taskState = b.confirmed ? 'CLOSED' : 'IN_PROGRESS';
        const upd = await c.query(
          `UPDATE "case".task_states SET workflow_state = $2, last_action_at = now() WHERE grievance_id = $1`,
          [req.params.id, taskState]
        );
        if (upd.rowCount) {
          await c.query(
            `INSERT INTO "case".task_actions
               (grievance_id, node_id, action_kind, from_state, to_state, actor_user_id, actor_name, actor_role, comment)
             VALUES ($1,$2,$3,'REVIEWED',$4,$5,'Citizen','CITIZEN',$6)`,
            [
              req.params.id, g.rows[0]!.node_id, b.confirmed ? 'CLOSE' : 'RETURN_REJECT', taskState,
              citizen.citizenId, b.confirmed ? 'Citizen confirmed resolution' : (b.note || 'Citizen disputed resolution')
            ]
          );
        }
        await writeAudit(c, 'case', {
          action: 'case.closure.confirmed', actorId: citizen.citizenId, featureCode: 'case.assignments', ip: req.ip,
          scopePath: policy.pathOf(g.rows[0]!.node_id).join('.'), targetType: 'grievance', targetId: req.params.id,
          detail: { confirmed: b.confirmed, toStatus, workflowState: taskState }
        });
      });
      return { ok: true };
    }
  );
}
