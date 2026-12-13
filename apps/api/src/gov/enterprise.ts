/**
 * Governance Registry & Expanded Civic Oversight Councils (`gov` schema).
 *
 * Implements:
 *   1. Centralized Governance Registry (Policies, Rules, Regulations, Orders, Circulars,
 *      Notifications, Schemes, Decisions) with search, version history, review dates & archival.
 *   2. Council Member updates, Meeting listing & scheduling details (venue/virtual/chairperson),
 *      Attendance recording with automatic quorum calculation (configurable rule),
 *      Decision validity gated strictly by quorum_achieved (`NP-COC-0001`),
 *      Immutable vote correction log (`gov.vote_corrections`), and
 *      Follow-up Implementation Action Tracker (`gov.decision_actions`).
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerGovEnterpriseRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  // =========================================================================
  // 1. Governance Registry
  // =========================================================================

  /** Lists and filters governance instruments across jurisdiction subtree. */
  app.get(
    '/api/v1/gov/registry',
    {
      config: { access: { kind: 'feature', feature: 'gov.registry', action: 'view', node: (req) => (req.query as { nodeId?: string }).nodeId ?? policy.rootId() } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField.optional(),
          itemKind: z.enum(['POLICY', 'RULE', 'REGULATION', 'ORDER', 'CIRCULAR', 'NOTIFICATION', 'SCHEME', 'DECISION']).optional(),
          status: z.enum(['DRAFT', 'ACTIVE', 'UNDER_REVIEW', 'SUPERSEDED', 'ARCHIVED']).optional(),
          q: z.string().trim().max(120).optional()
        }).strict()
      }
    },
    async (req) => {
      const targetNode = req.query.nodeId ?? policy.rootId();
      const scopeNodes = [...new Set([...policy.pathOf(targetNode), ...policy.subtree(targetNode, 5000)])];
      const r = await query(
        pools.gov,
        `SELECT id, node_id AS "nodeId", item_kind AS "itemKind", code, title_en AS "titleEn", title_hi AS "titleHi",
                summary, entity_id AS "entityId", department_name AS "departmentName", applicable_levels AS "applicableLevels",
                status, current_version AS "currentVersion", effective_date AS "effectiveDate", review_date AS "reviewDate",
                supporting_media_ids AS "supportingMediaIds", created_at AS "createdAt", updated_at AS "updatedAt"
           FROM gov.registry_items
          WHERE node_id = ANY($1::text[])
            AND ($2::text IS NULL OR item_kind = $2)
            AND ($3::text IS NULL OR status = $3)
            AND ($4::text IS NULL OR title_en ILIKE '%' || $4 || '%' OR code ILIKE '%' || $4 || '%' OR summary ILIKE '%' || $4 || '%')
          ORDER BY updated_at DESC LIMIT 200`,
        [scopeNodes, req.query.itemKind ?? null, req.query.status ?? null, req.query.q ?? null]
      );
      return { items: r.rows };
    }
  );

  /** Registers a new governance policy/order/circular/scheme with initial version 1 snapshot. */
  app.post(
    '/api/v1/gov/registry',
    {
      config: { access: { kind: 'feature', feature: 'gov.registry', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          itemKind: z.enum(['POLICY', 'RULE', 'REGULATION', 'ORDER', 'CIRCULAR', 'NOTIFICATION', 'SCHEME', 'DECISION']),
          code: z.string().trim().min(3).max(80),
          titleEn: z.string().trim().min(3).max(260),
          titleHi: z.string().trim().min(3).max(260),
          summary: z.string().trim().min(5).max(4000),
          entityId: z.string().uuid().optional(),
          departmentName: z.string().trim().min(2).max(200).default('General Administration'),
          applicableLevels: z.array(z.string().min(2).max(40)).min(1).default(['DISTRICT']),
          status: z.enum(['DRAFT', 'ACTIVE', 'UNDER_REVIEW']).default('ACTIVE'),
          effectiveDate: z.string().date().optional(),
          reviewDate: z.string().date().optional(),
          supportingMediaIds: z.array(z.string().uuid()).max(10).default([]),
          content: z.record(z.string(), z.unknown()).default({})
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const id = await withTx(pools.gov, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO gov.registry_items
             (node_id, item_kind, code, title_en, title_hi, summary, entity_id, department_name,
              applicable_levels, status, effective_date, review_date, supporting_media_ids, created_by, approved_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11::date, CURRENT_DATE),$12::date,$13,$14,$14)
           RETURNING id`,
          [
            b.nodeId, b.itemKind, b.code, b.titleEn, b.titleHi, b.summary, b.entityId ?? null,
            b.departmentName, b.applicableLevels, b.status, b.effectiveDate ?? null, b.reviewDate ?? null,
            b.supportingMediaIds, auth.userId
          ]
        );
        const itemId = ins.rows[0]!.id;
        await c.query(
          `INSERT INTO gov.registry_versions (item_id, version_no, change_summary, content, created_by)
           VALUES ($1, 1, 'Initial governance instrument registered', $2::jsonb, $3)`,
          [itemId, JSON.stringify({ ...b.content, summary: b.summary }), auth.userId]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.registry.created',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.registry',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'gov_registry_item',
          targetId: itemId,
          ip: req.ip,
          detail: { itemKind: b.itemKind, code: b.code, status: b.status }
        });
        return itemId;
      });
      void reply.status(201);
      return { id, code: b.code, version: 1 };
    }
  );

  /** Updates a governance instrument, increments its immutable version history, or archives it. */
  app.patch(
    '/api/v1/gov/registry/:id',
    {
      config: { access: { kind: 'feature', feature: 'gov.registry', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          titleEn: z.string().trim().min(3).max(260).optional(),
          summary: z.string().trim().min(5).max(4000).optional(),
          status: z.enum(['DRAFT', 'ACTIVE', 'UNDER_REVIEW', 'SUPERSEDED', 'ARCHIVED']).optional(),
          reviewDate: z.string().date().optional(),
          changeSummary: z.string().trim().min(3).max(500).default('Governance record updated'),
          content: z.record(z.string(), z.unknown()).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const version = await withTx(pools.gov, async (c) => {
        const cur = await c.query<{ node_id: string; current_version: number; summary: string }>(
          'SELECT node_id, current_version, summary FROM gov.registry_items WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-GOV-0001', { id: req.params.id });
        const nextVer = cur.rows[0].current_version + 1;
        await c.query(
          `UPDATE gov.registry_items
              SET title_en = COALESCE($2, title_en),
                  summary = COALESCE($3, summary),
                  status = COALESCE($4, status),
                  review_date = COALESCE($5::date, review_date),
                  current_version = $6,
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, b.titleEn ?? null, b.summary ?? null, b.status ?? null, b.reviewDate ?? null, nextVer]
        );
        await c.query(
          `INSERT INTO gov.registry_versions (item_id, version_no, change_summary, content, created_by)
           VALUES ($1,$2,$3,$4::jsonb,$5)`,
          [req.params.id, nextVer, b.changeSummary, JSON.stringify({ ...(b.content ?? {}), summary: b.summary ?? cur.rows[0].summary }), auth.userId]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.registry.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.registry',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'),
          targetType: 'gov_registry_item',
          targetId: req.params.id,
          ip: req.ip,
          detail: { version: nextVer, status: b.status, changeSummary: b.changeSummary }
        });
        return nextVer;
      });
      return { ok: true, id: req.params.id, version };
    }
  );

  /** Fetches full version history of a governance registry instrument. */
  app.get(
    '/api/v1/gov/registry/:id/versions',
    {
      config: { access: { kind: 'feature', feature: 'gov.registry', action: 'view', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query(
        pools.gov,
        `SELECT version_no AS "versionNo", change_summary AS "changeSummary", content, created_by AS "createdBy", created_at AS "createdAt"
           FROM gov.registry_versions WHERE item_id = $1 ORDER BY version_no DESC`,
        [req.params.id]
      );
      return { versions: r.rows };
    }
  );

  // =========================================================================
  // 2. Expanded Civic Oversight Councils (Attendance, Quorum, Votes, Actions)
  // =========================================================================

  /** Lists meetings, appeals & appointments for a council (remediates missing GET endpoints). */
  app.get(
    '/api/v1/gov/councils/:id/operations',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'view', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const [meetings, appeals, appointments, actions] = await Promise.all([
        query(
          pools.gov,
          `SELECT id, council_id AS "councilId", title, reference_no AS "referenceNo", held_at AS "heldAt",
                  meeting_date AS "meetingDate", start_time AS "startTime", end_time AS "endTime",
                  venue, virtual_link AS "virtualLink", agenda, topics, supporting_media_ids AS "supportingMediaIds",
                  eligible_members AS "eligibleMembers", required_quorum AS "requiredQuorum",
                  present_count AS "presentCount", absent_count AS "absentCount",
                  virtual_count AS "virtualCount", substitute_count AS "substituteCount",
                  quorum_achieved AS "quorumAchieved", attendance_confirmed AS "attendanceConfirmed",
                  minutes_text AS "minutesText", published_at AS "publishedAt"
             FROM gov.meetings WHERE council_id = $1 ORDER BY held_at DESC`,
          [req.params.id]
        ),
        query(
          pools.gov,
          `SELECT id, subject_kind AS "subjectKind", subject_id AS "subjectId", appellant_kind AS "appellantKind",
                  decision, reasons, decided_at AS "decidedAt", created_at AS "createdAt"
             FROM gov.appeals WHERE council_id = $1 ORDER BY created_at DESC`,
          [req.params.id]
        ),
        query(
          pools.gov,
          `SELECT id, role, user_id AS "userId", decision_id AS "decisionId", term_end AS "termEnd", revoked_at AS "revokedAt", created_at AS "createdAt"
             FROM gov.appointments WHERE council_id = $1 ORDER BY created_at DESC`,
          [req.params.id]
        ),
        query(
          pools.gov,
          `SELECT a.id, a.decision_id AS "decisionId", a.title, a.assigned_officer_user_id AS "assignedOfficerUserId",
                  a.assigned_officer_name AS "assignedOfficerName", a.deadline_at AS "deadlineAt",
                  a.progress_pct AS "progressPct", a.status, a.evidence_media_ids AS "evidenceMediaIds",
                  a.closure_note AS "closureNote", a.updated_at AS "updatedAt"
             FROM gov.decision_actions a
             JOIN gov.decisions d ON d.id = a.decision_id
            WHERE d.council_id = $1 ORDER BY a.updated_at DESC`,
          [req.params.id]
        )
      ]);
      return {
        meetings: meetings.rows,
        appeals: appeals.rows,
        appointments: appointments.rows,
        actions: actions.rows
      };
    }
  );

  /** Updates council member details or deactivates/removes a member cleanly with audit log. */
  app.patch(
    '/api/v1/gov/members/:id',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          memberName: z.string().trim().min(2).max(160).optional(),
          designation: z.string().trim().max(160).optional(),
          organisation: z.string().trim().max(200).optional(),
          membershipType: z.enum(['VOTING', 'NON_VOTING', 'EX_OFFICIO', 'SPECIAL_INVITEE']).optional(),
          active: z.boolean().optional(),
          removalReason: z.string().trim().min(3).max(500).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.gov, async (c) => {
        const cur = await c.query<{ council_id: string }>('SELECT council_id FROM gov.members WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!cur.rows[0]) throw new AppError('NP-COC-0002', { id: req.params.id });
        await c.query(
          `UPDATE gov.members
              SET member_name = COALESCE($2, member_name),
                  designation = COALESCE($3, designation),
                  organisation = COALESCE($4, organisation),
                  membership_type = COALESCE($5, membership_type),
                  removed_at = CASE WHEN $6 = false THEN now() WHEN $6 = true THEN NULL ELSE removed_at END,
                  removal_reason = COALESCE($7, removal_reason)
            WHERE id = $1`,
          [req.params.id, b.memberName ?? null, b.designation ?? null, b.organisation ?? null, b.membershipType ?? null, b.active ?? null, b.removalReason ?? null]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.member.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.councils',
          targetType: 'gov_member',
          targetId: req.params.id,
          ip: req.ip,
          detail: b
        });
      });
      return { ok: true, id: req.params.id };
    }
  );

  /** Records structured meeting attendance & automatically computes quorum against council rules. */
  app.post(
    '/api/v1/gov/meetings/:id/attendance',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          entries: z.array(
            z.object({
              memberId: z.string().uuid(),
              status: z.enum(['PRESENT', 'ABSENT', 'VIRTUAL', 'SUBSTITUTE']),
              substituteName: z.string().trim().max(160).optional(),
              substituteAuthority: z.string().trim().max(160).optional()
            }).strict()
          ).min(1),
          confirmAttendance: z.boolean().default(true)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const summary = await withTx(pools.gov, async (c) => {
        const mt = await c.query<{ council_id: string }>('SELECT council_id FROM gov.meetings WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!mt.rows[0]) throw new AppError('NP-COC-0002', { meetingId: req.params.id });
        const council = await c.query<{ quorum_fraction: string; quorum_min_members: number }>(
          'SELECT quorum_fraction::text, quorum_min_members FROM gov.councils WHERE id = $1',
          [mt.rows[0].council_id]
        );
        const eligible = await c.query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM gov.members WHERE council_id = $1 AND removed_at IS NULL AND membership_type IN ('VOTING','EX_OFFICIO')",
          [mt.rows[0].council_id]
        );
        const eligibleCount = Math.max(Number(eligible.rows[0]?.count ?? 0), b.entries.length);
        const qFrac = Number(council.rows[0]?.quorum_fraction ?? 0.5);
        const qMin = council.rows[0]?.quorum_min_members ?? 3;
        const requiredQuorum = Math.min(eligibleCount, Math.max(qMin, Math.ceil(eligibleCount * qFrac)));

        for (const e of b.entries) {
          await c.query(
            `INSERT INTO gov.meeting_attendance (meeting_id, member_id, status, substitute_name, substitute_authority, confirmed_by)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (meeting_id, member_id) DO UPDATE
               SET status = EXCLUDED.status, substitute_name = EXCLUDED.substitute_name,
                   substitute_authority = EXCLUDED.substitute_authority, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = now()`,
            [req.params.id, e.memberId, e.status, e.substituteName ?? null, e.substituteAuthority ?? null, auth.userId]
          );
        }

        const counts = await c.query<{ status: string; n: string }>(
          'SELECT status, COUNT(*)::text AS n FROM gov.meeting_attendance WHERE meeting_id = $1 GROUP BY status',
          [req.params.id]
        );
        let present = 0;
        let absent = 0;
        let virtual = 0;
        let substitute = 0;
        for (const row of counts.rows) {
          if (row.status === 'PRESENT') present = Number(row.n);
          else if (row.status === 'ABSENT') absent = Number(row.n);
          else if (row.status === 'VIRTUAL') virtual = Number(row.n);
          else if (row.status === 'SUBSTITUTE') substitute = Number(row.n);
        }
        const attendingTotal = present + virtual + substitute;
        const quorumAchieved = eligibleCount > 0 && attendingTotal >= requiredQuorum;

        await c.query(
          `UPDATE gov.meetings
              SET eligible_members = $2,
                  required_quorum = $3,
                  present_count = $4,
                  absent_count = $5,
                  virtual_count = $6,
                  substitute_count = $7,
                  quorum_achieved = $8,
                  attendance_confirmed = $9
            WHERE id = $1`,
          [req.params.id, eligibleCount, requiredQuorum, present, absent, virtual, substitute, quorumAchieved, b.confirmAttendance]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.meeting.attendance_recorded',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.councils',
          targetType: 'gov_meeting',
          targetId: req.params.id,
          ip: req.ip,
          detail: { eligibleCount, requiredQuorum, attendingTotal, quorumAchieved }
        });
        return { eligibleCount, requiredQuorum, present, absent, virtual, substitute, quorumAchieved };
      });
      return summary;
    }
  );

  /** Updates a decision status/details ONLY if linked meeting achieved mandatory quorum (`NP-COC-0001`). */
  app.patch(
    '/api/v1/gov/decisions/:id',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'approve', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          decisionStatus: z.enum(['PROPOSED', 'APPROVED', 'IN_PROGRESS', 'IMPLEMENTED', 'REJECTED', 'DEFERRED']),
          discussionSummary: z.string().trim().max(4000).optional(),
          recommendations: z.string().trim().max(4000).optional(),
          responsibleDepartment: z.string().trim().max(200).optional(),
          deadlineAt: z.string().date().optional(),
          dissentingOpinions: z.string().trim().max(2000).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.gov, async (c) => {
        const cur = await c.query<{ meeting_id: string | null }>(
          'SELECT meeting_id FROM gov.decisions WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-GOV-0001', { decisionId: req.params.id });
        if ((b.decisionStatus === 'APPROVED' || b.decisionStatus === 'IMPLEMENTED') && cur.rows[0].meeting_id) {
          const mt = await c.query<{ quorum_achieved: boolean }>('SELECT quorum_achieved FROM gov.meetings WHERE id = $1', [cur.rows[0].meeting_id]);
          if (mt.rows[0] && !mt.rows[0].quorum_achieved) {
            throw new AppError('NP-COC-0001', { decisionId: req.params.id, meetingId: cur.rows[0].meeting_id });
          }
        }
        await c.query(
          `UPDATE gov.decisions
              SET decision_status = $2,
                  discussion_summary = COALESCE($3, discussion_summary),
                  recommendations = COALESCE($4, recommendations),
                  responsible_department = COALESCE($5, responsible_department),
                  deadline_at = COALESCE($6::date, deadline_at),
                  dissenting_opinions = COALESCE($7, dissenting_opinions)
            WHERE id = $1`,
          [
            req.params.id, b.decisionStatus, b.discussionSummary ?? null, b.recommendations ?? null,
            b.responsibleDepartment ?? null, b.deadlineAt ?? null, b.dissentingOpinions ?? null
          ]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.decision.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.councils',
          targetType: 'gov_decision',
          targetId: req.params.id,
          ip: req.ip,
          detail: b
        });
      });
      return { ok: true, decisionId: req.params.id, decisionStatus: b.decisionStatus };
    }
  );

  /** Records an authorized, audited vote correction record without silently erasing vote history. */
  app.post(
    '/api/v1/gov/decisions/:id/votes/correct',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'approve', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          memberId: z.string().uuid(),
          newVote: z.enum(['APPROVE', 'REJECT', 'ABSTAIN']),
          reason: z.string().trim().min(5).max(1000)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const correctionId = await withTx(pools.gov, async (c) => {
        const cur = await c.query<{ vote: 'APPROVE' | 'REJECT' | 'ABSTAIN' }>(
          'SELECT vote FROM gov.votes WHERE decision_id = $1 AND member_id = $2 FOR UPDATE',
          [req.params.id, b.memberId]
        );
        if (!cur.rows[0]) throw new AppError('NP-COC-0002', { decisionId: req.params.id, memberId: b.memberId });
        const ins = await c.query<{ id: string }>(
          `INSERT INTO gov.vote_corrections (decision_id, member_id, previous_vote, new_vote, reason, approved_by)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [req.params.id, b.memberId, cur.rows[0].vote, b.newVote, b.reason, auth.userId]
        );
        await c.query('UPDATE gov.votes SET vote = $3, voted_at = now() WHERE decision_id = $1 AND member_id = $2', [req.params.id, b.memberId, b.newVote]);
        await writeAudit(c, 'gov', {
          action: 'gov.vote.corrected_audited',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.councils',
          targetType: 'gov_vote_correction',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { decisionId: req.params.id, memberId: b.memberId, previousVote: cur.rows[0].vote, newVote: b.newVote, reason: b.reason }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id: correctionId, decisionId: req.params.id };
    }
  );

  /** Creates or updates a council decision implementation follow-up action item. */
  app.post(
    '/api/v1/gov/decisions/:id/actions',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'create', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          title: z.string().trim().min(3).max(300),
          assignedOfficerUserId: z.string().uuid().optional(),
          assignedOfficerName: z.string().trim().max(160).optional(),
          deadlineAt: z.string().date().optional(),
          progressPct: z.number().int().min(0).max(100).default(0),
          status: z.enum(['OPEN', 'IN_PROGRESS', 'COMPLETED', 'OVERDUE', 'BLOCKED']).default('OPEN'),
          evidenceMediaIds: z.array(z.string().uuid()).max(10).default([]),
          closureNote: z.string().trim().max(1000).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.gov, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO gov.decision_actions
             (decision_id, title, assigned_officer_user_id, assigned_officer_name, deadline_at,
              progress_pct, status, evidence_media_ids, closure_note)
           VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9) RETURNING id`,
          [
            req.params.id, b.title, b.assignedOfficerUserId ?? null, b.assignedOfficerName ?? null,
            b.deadlineAt ?? null, b.progressPct, b.status, b.evidenceMediaIds, b.closureNote ?? null
          ]
        );
        await writeAudit(c, 'gov', {
          action: 'gov.decision_action.created',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.councils',
          targetType: 'gov_decision_action',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { decisionId: req.params.id, status: b.status }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: b.status };
    }
  );

  app.patch(
    '/api/v1/gov/actions/:id',
    {
      config: { access: { kind: 'feature', feature: 'gov.councils', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          progressPct: z.number().int().min(0).max(100).optional(),
          status: z.enum(['OPEN', 'IN_PROGRESS', 'COMPLETED', 'OVERDUE', 'BLOCKED']).optional(),
          closureNote: z.string().trim().max(1000).optional(),
          evidenceMediaIds: z.array(z.string().uuid()).max(10).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.gov, async (c) => {
        const up = await c.query(
          `UPDATE gov.decision_actions
              SET progress_pct = COALESCE($2, progress_pct),
                  status = COALESCE($3, status),
                  closure_note = COALESCE($4, closure_note),
                  evidence_media_ids = COALESCE($5, evidence_media_ids),
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, b.progressPct ?? null, b.status ?? null, b.closureNote ?? null, b.evidenceMediaIds ?? null]
        );
        if (!up.rowCount) throw new AppError('NP-COC-0002', { actionId: req.params.id });
        await writeAudit(c, 'gov', {
          action: 'gov.decision_action.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'gov.councils',
          targetType: 'gov_decision_action',
          targetId: req.params.id,
          ip: req.ip,
          detail: b
        });
      });
      return { ok: true, id: req.params.id };
    }
  );
}
