/**
 * Sanctioned Strength, 21-Stage + 7-Exception Recruitment Vacancy Pipeline
 * & Registry Restoration Routes (`registry` schema).
 *
 * Clearly distinguishes:
 *   - Sanctioned strength vs Occupied positions vs Actual vacancies
 *   - Approved for recruitment vs Advertised vacancies
 *   - Deterministic stage transitions (no arbitrary stage skipping without exception audit)
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

export const CANONICAL_RECRUITMENT_STAGES = [
  'SANCTIONED_POSITION',
  'ACTUAL_POSITION',
  'IDENTIFIED_VACANCY',
  'RECRUITMENT_PROPOSAL',
  'ADMINISTRATIVE_APPROVAL',
  'FINANCIAL_APPROVAL',
  'RECRUITMENT_REQUISITION',
  'VACANCY_ADVERTISEMENT',
  'APPLICATION_WINDOW_OPEN',
  'APPLICATION_WINDOW_CLOSED',
  'APPLICATION_SCREENING',
  'EXAMINATION_ASSESSMENT',
  'INTERVIEW_SELECTION',
  'MERIT_LIST_APPROVAL',
  'APPOINTMENT_OFFER',
  'DOCUMENT_VERIFICATION',
  'APPOINTMENT_CONFIRMED',
  'JOINING_PENDING',
  'JOINED',
  'POSITION_FILLED',
  'RECRUITMENT_CLOSED'
] as const;

export const RECRUITMENT_EXCEPTION_STAGES = [
  'RECRUITMENT_CANCELLED',
  'RECRUITMENT_ON_HOLD',
  'RECRUITMENT_REJECTED',
  'RECRUITMENT_RE_ADVERTISED',
  'CANDIDATE_DID_NOT_JOIN',
  'WAITING_LIST_ACTIVATED',
  'PARTIALLY_FILLED'
] as const;

export const LEGACY_VACANCY_STAGES = ['ANNOUNCED', 'APPLICATION', 'EXAMINATION', 'SELECTION', 'APPOINTMENT', 'FILLED', 'CANCELLED'] as const;

export const ALL_VACANCY_STAGES = [
  ...CANONICAL_RECRUITMENT_STAGES,
  ...RECRUITMENT_EXCEPTION_STAGES,
  ...LEGACY_VACANCY_STAGES
] as const;

const LEGACY_TO_CANONICAL: Record<string, string> = {
  ANNOUNCED: 'VACANCY_ADVERTISEMENT',
  APPLICATION: 'APPLICATION_WINDOW_OPEN',
  EXAMINATION: 'EXAMINATION_ASSESSMENT',
  SELECTION: 'INTERVIEW_SELECTION',
  APPOINTMENT: 'APPOINTMENT_OFFER',
  FILLED: 'POSITION_FILLED',
  CANCELLED: 'RECRUITMENT_CANCELLED'
};

interface StageSpec {
  order: number;
  code: string;
  labelEn: string;
  labelHi: string;
  nextPermitted: string[];
  descriptionEn: string;
  responsibleRole: string;
  approvalRequired: boolean;
  mandatoryFields: string[];
}

export const STAGE_GRAPH: Record<string, StageSpec> = {
  SANCTIONED_POSITION: {
    order: 1, code: 'SANCTIONED_POSITION', labelEn: '1. Sanctioned Position', labelHi: '1. स्वीकृत पद',
    nextPermitted: ['ACTUAL_POSITION'],
    descriptionEn: 'Establish total sanctioned strength and record currently occupied seats.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: false, mandatoryFields: ['sanctionedPosts']
  },
  ACTUAL_POSITION: {
    order: 2, code: 'ACTUAL_POSITION', labelEn: '2. Actual Position', labelHi: '2. वास्तविक स्थिति',
    nextPermitted: ['IDENTIFIED_VACANCY'],
    descriptionEn: 'Reconcile occupied strength against sanctioned strength to derive net shortfall.',
    responsibleRole: 'OFFICE_HEAD', approvalRequired: false, mandatoryFields: ['occupiedPosts', 'actualVacancies']
  },
  IDENTIFIED_VACANCY: {
    order: 3, code: 'IDENTIFIED_VACANCY', labelEn: '3. Identified Vacancy', labelHi: '3. चिह्नित रिक्ति',
    nextPermitted: ['RECRUITMENT_PROPOSAL'],
    descriptionEn: 'Confirm net unfilled posts requiring recruitment action.',
    responsibleRole: 'OFFICE_HEAD', approvalRequired: false, mandatoryFields: ['actualVacancies']
  },
  RECRUITMENT_PROPOSAL: {
    order: 4, code: 'RECRUITMENT_PROPOSAL', labelEn: '4. Recruitment Proposal', labelHi: '4. भर्ती प्रस्ताव',
    nextPermitted: ['ADMINISTRATIVE_APPROVAL'],
    descriptionEn: 'Prepare recruitment mode (Direct/Promotion/Deputation/Contract) & submit for administrative sanction.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: true, mandatoryFields: ['approvedPosts', 'reason']
  },
  ADMINISTRATIVE_APPROVAL: {
    order: 5, code: 'ADMINISTRATIVE_APPROVAL', labelEn: '5. Administrative Approval', labelHi: '5. प्रशासनिक स्वीकृति',
    nextPermitted: ['FINANCIAL_APPROVAL', 'RECRUITMENT_REQUISITION'],
    descriptionEn: 'Record Administrative Approval order reference; moves to Financial Approval (if required) or direct Requisition.',
    responsibleRole: 'DISTRICT_MAGISTRATE', approvalRequired: true, mandatoryFields: ['administrativeApprovalRef']
  },
  FINANCIAL_APPROVAL: {
    order: 6, code: 'FINANCIAL_APPROVAL', labelEn: '6. Financial Approval', labelHi: '6. वित्तीय स्वीकृति',
    nextPermitted: ['RECRUITMENT_REQUISITION'],
    descriptionEn: 'Budget & Finance Department concurrence reference for recurring salary liability.',
    responsibleRole: 'STATE_DEPARTMENT_HEAD', approvalRequired: true, mandatoryFields: ['financialApprovalRef']
  },
  RECRUITMENT_REQUISITION: {
    order: 7, code: 'RECRUITMENT_REQUISITION', labelEn: '7. Recruitment Requisition', labelHi: '7. भर्ती माँगपत्र (अधियाचन)',
    nextPermitted: ['VACANCY_ADVERTISEMENT'],
    descriptionEn: 'Send validated requisition to recruiting commission/agency with roster reservation.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: false, mandatoryFields: ['requisitionRef', 'advertisedPosts']
  },
  VACANCY_ADVERTISEMENT: {
    order: 8, code: 'VACANCY_ADVERTISEMENT', labelEn: '8. Vacancy Advertisement', labelHi: '8. रिक्ति विज्ञापन',
    nextPermitted: ['APPLICATION_WINDOW_OPEN'],
    descriptionEn: 'Publish official notification number & date.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: false, mandatoryFields: ['announcementNo']
  },
  APPLICATION_WINDOW_OPEN: {
    order: 9, code: 'APPLICATION_WINDOW_OPEN', labelEn: '9. Application Window Open', labelHi: '9. आवेदन विंडो खुली',
    nextPermitted: ['APPLICATION_WINDOW_CLOSED'],
    descriptionEn: 'Accept applications within notified open/close dates.',
    responsibleRole: 'OFFICER', approvalRequired: false, mandatoryFields: []
  },
  APPLICATION_WINDOW_CLOSED: {
    order: 10, code: 'APPLICATION_WINDOW_CLOSED', labelEn: '10. Application Window Closed', labelHi: '10. आवेदन विंडो बंद',
    nextPermitted: ['APPLICATION_SCREENING'],
    descriptionEn: 'Lock applicant pool and record total applications received.',
    responsibleRole: 'OFFICER', approvalRequired: false, mandatoryFields: ['applicationsReceived']
  },
  APPLICATION_SCREENING: {
    order: 11, code: 'APPLICATION_SCREENING', labelEn: '11. Application Screening', labelHi: '11. आवेदन जाँच/स्क्रीनिंग',
    nextPermitted: ['EXAMINATION_ASSESSMENT'],
    descriptionEn: 'Verify eligibility criteria and admit qualified applicants.',
    responsibleRole: 'OFFICE_HEAD', approvalRequired: false, mandatoryFields: ['candidatesUnderAssessment']
  },
  EXAMINATION_ASSESSMENT: {
    order: 12, code: 'EXAMINATION_ASSESSMENT', labelEn: '12. Examination / Assessment', labelHi: '12. परीक्षा / मूल्यांकन',
    nextPermitted: ['INTERVIEW_SELECTION'],
    descriptionEn: 'Conduct written test, skill assessment, or CBT evaluation.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: false, mandatoryFields: ['candidatesUnderAssessment']
  },
  INTERVIEW_SELECTION: {
    order: 13, code: 'INTERVIEW_SELECTION', labelEn: '13. Interview / Selection', labelHi: '13. साक्षात्कार / चयन',
    nextPermitted: ['MERIT_LIST_APPROVAL'],
    descriptionEn: 'Board interviews & shortlist recommendations.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: false, mandatoryFields: ['candidatesSelected']
  },
  MERIT_LIST_APPROVAL: {
    order: 14, code: 'MERIT_LIST_APPROVAL', labelEn: '14. Merit List / Selection Approval', labelHi: '14. मेरिट सूची / चयन अनुमोदन',
    nextPermitted: ['APPOINTMENT_OFFER'],
    descriptionEn: 'Competent authority signs off final merit & waiting list.',
    responsibleRole: 'DISTRICT_MAGISTRATE', approvalRequired: true, mandatoryFields: ['candidatesSelected']
  },
  APPOINTMENT_OFFER: {
    order: 15, code: 'APPOINTMENT_OFFER', labelEn: '15. Appointment Offer', labelHi: '15. नियुक्ति प्रस्ताव',
    nextPermitted: ['DOCUMENT_VERIFICATION'],
    descriptionEn: 'Issue provisional appointment letters to selected candidates.',
    responsibleRole: 'OFFICE_HEAD', approvalRequired: false, mandatoryFields: ['offersIssued']
  },
  DOCUMENT_VERIFICATION: {
    order: 16, code: 'DOCUMENT_VERIFICATION', labelEn: '16. Document Verification', labelHi: '16. दस्तावेज़ सत्यापन',
    nextPermitted: ['APPOINTMENT_CONFIRMED'],
    descriptionEn: 'Verify educational, caste, police & medical fitness clearances.',
    responsibleRole: 'OFFICE_HEAD', approvalRequired: false, mandatoryFields: []
  },
  APPOINTMENT_CONFIRMED: {
    order: 17, code: 'APPOINTMENT_CONFIRMED', labelEn: '17. Appointment Confirmed', labelHi: '17. नियुक्ति पुष्ट',
    nextPermitted: ['JOINING_PENDING'],
    descriptionEn: 'Issue formal posting & joining order.',
    responsibleRole: 'DISTRICT_MAGISTRATE', approvalRequired: true, mandatoryFields: ['candidatesAwaitingJoining']
  },
  JOINING_PENDING: {
    order: 18, code: 'JOINING_PENDING', labelEn: '18. Joining Pending', labelHi: '18. कार्यभार ग्रहण लंबित',
    nextPermitted: ['JOINED', 'CANDIDATE_DID_NOT_JOIN'],
    descriptionEn: 'Await candidate reporting within statutory joining period.',
    responsibleRole: 'OFFICE_HEAD', approvalRequired: false, mandatoryFields: []
  },
  JOINED: {
    order: 19, code: 'JOINED', labelEn: '19. Joined', labelHi: '19. कार्यभार ग्रहण किया',
    nextPermitted: ['POSITION_FILLED', 'PARTIALLY_FILLED'],
    descriptionEn: 'Record actual joining count & charge Assumption Report.',
    responsibleRole: 'OFFICE_HEAD', approvalRequired: false, mandatoryFields: ['candidatesJoined']
  },
  POSITION_FILLED: {
    order: 20, code: 'POSITION_FILLED', labelEn: '20. Position Filled', labelHi: '20. पद भरा गया',
    nextPermitted: ['RECRUITMENT_CLOSED'],
    descriptionEn: 'Sync occupied_posts and reduce actual_vacancies cleanly.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: false, mandatoryFields: []
  },
  RECRUITMENT_CLOSED: {
    order: 21, code: 'RECRUITMENT_CLOSED', labelEn: '21. Recruitment Closed', labelHi: '21. भर्ती प्रक्रिया समाप्त',
    nextPermitted: [],
    descriptionEn: 'Terminal closed state for the recruitment drive.',
    responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: false, mandatoryFields: []
  }
};

function normalizeStage(s: string): string {
  return LEGACY_TO_CANONICAL[s] ?? s;
}

export function registerRegistryVacancyRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  /** Returns the canonical 21-stage + 7-exception recruitment lifecycle metadata. */
  app.get('/api/v1/registry/vacancies/lifecycle', { config: { access: { kind: 'session' } } }, async () => ({
    stages: Object.values(STAGE_GRAPH).sort((a, b) => a.order - b.order),
    exceptions: RECRUITMENT_EXCEPTION_STAGES.map((code) => ({
      code,
      labelEn: code.replace(/_/g, ' '),
      isTerminal: code === 'RECRUITMENT_CANCELLED' || code === 'RECRUITMENT_REJECTED'
    }))
  }));

  /** Lists vacancies with filters for stage, department, category, designation & open-only toggle. */
  app.get(
    '/api/v1/registry/vacancies',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          stage: z.enum(ALL_VACANCY_STAGES).optional(),
          category: z.enum(['DIRECT', 'PROMOTION', 'DEPUTATION', 'CONTRACT', 'ADDITIONAL_CHARGE']).optional(),
          department: z.string().trim().max(120).optional(),
          designation: z.string().trim().max(120).optional(),
          openOnly: z.enum(['true', 'false']).optional()
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const openOnly = req.query.openOnly === 'true';
      const r = await query(
        pools.registry,
        `SELECT id, node_id AS "nodeId", entity_id AS "entityId", office_id AS "officeId", post_id AS "postId",
                title_en AS "titleEn", title_hi AS "titleHi", designation, department_name AS "departmentName",
                ministry_name AS "ministryName", category, sanctioned_posts AS "sanctionedPosts",
                occupied_posts AS "occupiedPosts", actual_vacancies AS "actualVacancies",
                approved_posts AS "approvedPosts", advertised_posts AS "advertisedPosts",
                applications_received AS "applicationsReceived",
                candidates_under_assessment AS "candidatesUnderAssessment",
                candidates_selected AS "candidatesSelected",
                offers_issued AS "offersIssued",
                candidates_awaiting_joining AS "candidatesAwaitingJoining",
                candidates_joined AS "candidatesJoined",
                financial_approval_required AS "financialApprovalRequired",
                financial_approval_ref AS "financialApprovalRef",
                administrative_approval_ref AS "administrativeApprovalRef",
                requisition_ref AS "requisitionRef",
                responsible_officer_name AS "responsibleOfficerName",
                responsible_officer_designation AS "responsibleOfficerDesignation",
                blocked_reason AS "blockedReason",
                stage_entered_at AS "stageEnteredAt",
                announcement_no AS "announcementNo", announced_at AS "announcedAt", opens_at AS "opensAt",
                closes_at AS "closesAt", stage, supporting_media_ids AS "supportingMediaIds",
                stage_history AS "stageHistory", created_at AS "createdAt", updated_at AS "updatedAt"
           FROM registry.vacancies
          WHERE node_id = ANY($1::text[])
            AND ($2::text IS NULL OR stage = $2)
            AND ($3::text IS NULL OR category = $3)
            AND ($4::text IS NULL OR department_name ILIKE '%' || $4 || '%')
            AND ($5::text IS NULL OR designation ILIKE '%' || $5 || '%')
            AND (NOT $6::boolean OR stage NOT IN ('FILLED', 'CANCELLED', 'RECRUITMENT_CLOSED', 'RECRUITMENT_CANCELLED', 'RECRUITMENT_REJECTED'))
          ORDER BY updated_at DESC, announced_at DESC LIMIT 300`,
        [
          subtree,
          req.query.stage ?? null,
          req.query.category ?? null,
          req.query.department ?? null,
          req.query.designation ?? null,
          openOnly
        ]
      );
      return {
        vacancies: r.rows.map((row) => {
          const rObj = row as Record<string, unknown>;
          const canonical = normalizeStage(String(rObj.stage));
          const spec = STAGE_GRAPH[canonical];
          return {
            ...rObj,
            canonicalStage: canonical,
            stageLabelEn: spec?.labelEn ?? canonical.replace(/_/g, ' '),
            nextPermittedStages: spec?.nextPermitted ?? []
          };
        })
      };
    }
  );

  /** Creates a recruitment pipeline record starting at SANCTIONED_POSITION or VACANCY_ADVERTISEMENT. */
  app.post(
    '/api/v1/registry/vacancies',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          entityId: z.string().uuid().optional(),
          officeId: z.string().uuid().optional(),
          postId: z.string().uuid().optional(),
          titleEn: z.string().trim().min(3).max(220),
          titleHi: z.string().trim().min(3).max(220),
          designation: z.string().trim().min(2).max(160),
          departmentName: z.string().trim().min(2).max(200),
          ministryName: z.string().trim().max(200).optional(),
          category: z.enum(['DIRECT', 'PROMOTION', 'DEPUTATION', 'CONTRACT', 'ADDITIONAL_CHARGE']).default('DIRECT'),
          sanctionedPosts: z.number().int().min(1).max(100000),
          occupiedPosts: z.number().int().min(0).max(100000).default(0),
          actualVacancies: z.number().int().min(0).max(100000),
          approvedPosts: z.number().int().min(0).max(100000).default(0),
          advertisedPosts: z.number().int().min(0).max(100000),
          initialStage: z.enum(['SANCTIONED_POSITION', 'IDENTIFIED_VACANCY', 'VACANCY_ADVERTISEMENT']).default('SANCTIONED_POSITION'),
          financialApprovalRequired: z.boolean().default(false),
          responsibleOfficerName: z.string().trim().max(160).optional(),
          responsibleOfficerDesignation: z.string().trim().max(160).optional(),
          announcementNo: z.string().trim().max(100).optional(),
          announcedAt: z.string().date().optional(),
          opensAt: z.string().date().optional(),
          closesAt: z.string().date().optional(),
          supportingMediaIds: z.array(z.string().uuid()).max(10).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      if (b.advertisedPosts > b.sanctionedPosts || b.occupiedPosts > b.sanctionedPosts) {
        throw new AppError('NP-VAC-0002', { advertisedPosts: b.advertisedPosts, occupiedPosts: b.occupiedPosts, sanctionedPosts: b.sanctionedPosts });
      }
      if (b.opensAt && b.closesAt && b.closesAt < b.opensAt) {
        throw new AppError('NP-VAC-0002', { opensAt: b.opensAt, closesAt: b.closesAt });
      }
      const id = await withTx(pools.registry, async (c) => {
        const initHist = [{ stage: b.initialStage, at: new Date().toISOString(), by: auth.userId, note: `Initiated at ${b.initialStage}` }];
        const ins = await c.query<{ id: string }>(
          `INSERT INTO registry.vacancies
             (node_id, entity_id, office_id, post_id, title_en, title_hi, designation, department_name,
              ministry_name, category, sanctioned_posts, occupied_posts, actual_vacancies, approved_posts, advertised_posts,
              financial_approval_required, responsible_officer_name, responsible_officer_designation,
              announcement_no, announced_at, opens_at, closes_at, stage, supporting_media_ids, stage_history, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,COALESCE($20::date, CURRENT_DATE),$21::date,$22::date,$23,$24,$25::jsonb,$26)
           RETURNING id`,
          [
            b.nodeId, b.entityId ?? null, b.officeId ?? null, b.postId ?? null, b.titleEn, b.titleHi,
            b.designation, b.departmentName, b.ministryName ?? null, b.category,
            b.sanctionedPosts, b.occupiedPosts, b.actualVacancies, b.approvedPosts, b.advertisedPosts,
            b.financialApprovalRequired, b.responsibleOfficerName ?? auth.displayName,
            b.responsibleOfficerDesignation ?? (rolesOf(req)[0] ?? 'OFFICER'),
            b.announcementNo ?? null, b.announcedAt ?? null, b.opensAt ?? null, b.closesAt ?? null,
            b.initialStage, b.supportingMediaIds, JSON.stringify(initHist), auth.userId
          ]
        );
        await c.query(
          `INSERT INTO registry.vacancy_transitions
             (vacancy_id, from_stage, to_stage, transition_kind, actor_user_id, officer_name, designation, reason, approval_details)
           VALUES ($1,'NONE',$2,'ADVANCE',$3,$4,$5,'Initial vacancy pipeline record created',$6::jsonb)`,
          [ins.rows[0]!.id, b.initialStage, auth.userId, auth.displayName, rolesOf(req)[0] ?? 'OFFICER', JSON.stringify({ initial: true })]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.vacancy.published',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'registry.vacancies',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'vacancy',
          targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { designation: b.designation, initialStage: b.initialStage, sanctionedPosts: b.sanctionedPosts, advertisedPosts: b.advertisedPosts }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, stage: b.initialStage };
    }
  );

  /** Previews exact prerequisites, responsible officer, next stage(s) & blockers before advancing a vacancy. */
  app.get(
    '/api/v1/registry/vacancies/:id/advance-preview',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'view', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query<Record<string, unknown>>(pools.registry, 'SELECT * FROM registry.vacancies WHERE id = $1', [req.params.id]);
      const v = r.rows[0];
      if (!v) throw new AppError('NP-VAC-0001', { id: req.params.id });
      const currentCanonical = normalizeStage(String(v.stage));
      const spec = STAGE_GRAPH[currentCanonical] ?? {
        order: 0, code: currentCanonical, labelEn: currentCanonical.replace(/_/g, ' '), labelHi: currentCanonical,
        nextPermitted: currentCanonical === 'RECRUITMENT_ON_HOLD' || currentCanonical === 'RECRUITMENT_RE_ADVERTISED'
          ? ['VACANCY_ADVERTISEMENT', 'APPLICATION_WINDOW_OPEN'] : currentCanonical === 'CANDIDATE_DID_NOT_JOIN'
          ? ['WAITING_LIST_ACTIVATED', 'RECRUITMENT_RE_ADVERTISED'] : currentCanonical === 'WAITING_LIST_ACTIVATED'
          ? ['APPOINTMENT_OFFER'] : currentCanonical === 'PARTIALLY_FILLED' ? ['RECRUITMENT_CLOSED', 'RECRUITMENT_RE_ADVERTISED'] : [],
        descriptionEn: 'Exception or recovery workflow state.',
        responsibleRole: 'DEPARTMENT_HEAD', approvalRequired: true, mandatoryFields: []
      };
      const nextStages = spec.nextPermitted
        .filter((s) => !(currentCanonical === 'ADMINISTRATIVE_APPROVAL' && s === 'RECRUITMENT_REQUISITION' && Boolean(v.financial_approval_required)))
        .map((code) => {
          const ns = STAGE_GRAPH[code];
          return {
            code,
            labelEn: ns?.labelEn ?? code.replace(/_/g, ' '),
            labelHi: ns?.labelHi ?? code,
            descriptionEn: ns?.descriptionEn ?? 'Record exception outcome cleanly with mandatory audit reason.',
            responsibleRole: ns?.responsibleRole ?? 'DEPARTMENT_HEAD',
            approvalRequired: ns?.approvalRequired ?? true,
            mandatoryFields: ns?.mandatoryFields ?? ['reason']
          };
        });
      return {
        vacancyId: req.params.id,
        rawStage: v.stage,
        currentStage: currentCanonical,
        currentSpec: spec,
        nextStages,
        exceptionsAvailable: RECRUITMENT_EXCEPTION_STAGES.map((code) => ({ code, labelEn: code.replace(/_/g, ' ') })),
        financialApprovalRequired: Boolean(v.financial_approval_required),
        snapshot: {
          sanctionedPosts: v.sanctioned_posts,
          occupiedPosts: v.occupied_posts,
          actualVacancies: v.actual_vacancies,
          approvedPosts: v.approved_posts,
          advertisedPosts: v.advertised_posts,
          applicationsReceived: v.applications_received,
          candidatesUnderAssessment: v.candidates_under_assessment,
          candidatesSelected: v.candidates_selected,
          offersIssued: v.offers_issued,
          candidatesAwaitingJoining: v.candidates_awaiting_joining,
          candidatesJoined: v.candidates_joined
        }
      };
    }
  );

  /** Validated recruitment transition endpoint supporting ordered 21-stage progression & audited exceptions. */
  app.post(
    '/api/v1/registry/vacancies/:id/advance',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          toStage: z.enum(ALL_VACANCY_STAGES),
          reason: z.string().trim().min(3).max(1000),
          transitionKind: z.enum(['ADVANCE', 'EXCEPTION', 'APPROVAL']).default('ADVANCE'),
          officerDesignation: z.string().trim().min(2).max(160).default('Authorized Officer'),
          approvalRef: z.string().trim().max(120).optional(),
          requisitionRef: z.string().trim().max(120).optional(),
          announcementNo: z.string().trim().max(120).optional(),
          supportingDocuments: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
          occupiedPosts: z.number().int().min(0).max(100000).optional(),
          actualVacancies: z.number().int().min(0).max(100000).optional(),
          approvedPosts: z.number().int().min(0).max(100000).optional(),
          advertisedPosts: z.number().int().min(0).max(100000).optional(),
          applicationsReceived: z.number().int().min(0).max(5000000).optional(),
          candidatesUnderAssessment: z.number().int().min(0).max(5000000).optional(),
          candidatesSelected: z.number().int().min(0).max(100000).optional(),
          offersIssued: z.number().int().min(0).max(100000).optional(),
          candidatesAwaitingJoining: z.number().int().min(0).max(100000).optional(),
          candidatesJoined: z.number().int().min(0).max(100000).optional(),
          blockedReason: z.string().trim().max(500).optional(),
          isExceptionSkip: z.boolean().default(false)
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const toCanonical = normalizeStage(b.toStage);
      const isExceptionTarget = (RECRUITMENT_EXCEPTION_STAGES as readonly string[]).includes(toCanonical);

      const out = await withTx(pools.registry, async (c) => {
        const cur = await c.query<Record<string, unknown>>(
          'SELECT * FROM registry.vacancies WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        const v = cur.rows[0];
        if (!v) throw new AppError('NP-VAC-0001', { id: req.params.id });
        const fromCanonical = normalizeStage(String(v.stage));
        if (['RECRUITMENT_CLOSED', 'RECRUITMENT_CANCELLED', 'RECRUITMENT_REJECTED'].includes(fromCanonical)) {
          throw new AppError('NP-VAC-0003', { reason: `Terminal stage ${fromCanonical} cannot transition` });
        }

        const fromSpec = STAGE_GRAPH[fromCanonical];
        const allowedNext = new Set<string>(fromSpec?.nextPermitted ?? [
          'VACANCY_ADVERTISEMENT', 'APPLICATION_WINDOW_OPEN', 'APPOINTMENT_OFFER', 'RECRUITMENT_CLOSED'
        ]);
        if (
          fromCanonical === 'ADMINISTRATIVE_APPROVAL' &&
          toCanonical === 'RECRUITMENT_REQUISITION' &&
          Boolean(v.financial_approval_required) &&
          !b.isExceptionSkip
        ) {
          throw new AppError('NP-VAC-0003', { reason: 'Financial Approval is mandatory before Requisition for this drive' });
        }

        if (!isExceptionTarget && !allowedNext.has(toCanonical) && !b.isExceptionSkip) {
          await c.query(
            `INSERT INTO registry.vacancy_transitions
               (vacancy_id, from_stage, to_stage, transition_kind, actor_user_id, officer_name, designation, reason, error_detail)
             VALUES ($1,$2,$3,'ADVANCE',$4,$5,$6,$7,$8)`,
            [req.params.id, fromCanonical, toCanonical, auth.userId, auth.displayName, b.officerDesignation, b.reason, `Blocked transition ${fromCanonical} -> ${toCanonical}`]
          );
          throw new AppError('NP-VAC-0003', { from: fromCanonical, to: toCanonical, allowed: [...allowedNext] });
        }

        const targetSpec = STAGE_GRAPH[toCanonical];
        if (targetSpec?.approvalRequired && !rolesOf(req).some((r) => ['DISTRICT_MAGISTRATE', 'STATE_DEPARTMENT_HEAD', 'STATE_LEADERSHIP', 'NATIONAL_LEADERSHIP', 'DEPARTMENT_HEAD', 'REALM_GOVERNOR', 'SUPER_ADMIN'].includes(r))) {
          throw new AppError('NP-POL-0001', { requiredRole: targetSpec.responsibleRole });
        }

        const nextHist = [
          ...((v.stage_history as unknown[]) ?? []),
          { from: v.stage, stage: toCanonical, at: new Date().toISOString(), by: auth.userId, officerName: auth.displayName, designation: b.officerDesignation, reason: b.reason }
        ];
        const effectiveVac = toCanonical === 'POSITION_FILLED' || toCanonical === 'RECRUITMENT_CLOSED'
          ? Math.max(0, Number(v.actual_vacancies) - (b.candidatesJoined ?? Number(v.candidates_joined ?? 0)))
          : (b.actualVacancies ?? null);

        await c.query(
          `UPDATE registry.vacancies
              SET stage = $2,
                  occupied_posts = COALESCE($3, occupied_posts),
                  actual_vacancies = COALESCE($4, actual_vacancies),
                  approved_posts = COALESCE($5, approved_posts),
                  advertised_posts = COALESCE($6, advertised_posts),
                  applications_received = COALESCE($7, applications_received),
                  candidates_under_assessment = COALESCE($8, candidates_under_assessment),
                  candidates_selected = COALESCE($9, candidates_selected),
                  offers_issued = COALESCE($10, offers_issued),
                  candidates_awaiting_joining = COALESCE($11, candidates_awaiting_joining),
                  candidates_joined = COALESCE($12, candidates_joined),
                  administrative_approval_ref = CASE WHEN $2 = 'ADMINISTRATIVE_APPROVAL' THEN COALESCE($13, administrative_approval_ref) ELSE administrative_approval_ref END,
                  financial_approval_ref = CASE WHEN $2 = 'FINANCIAL_APPROVAL' THEN COALESCE($13, financial_approval_ref) ELSE financial_approval_ref END,
                  requisition_ref = COALESCE($14, requisition_ref),
                  announcement_no = COALESCE($15, announcement_no),
                  blocked_reason = CASE WHEN $2 = 'RECRUITMENT_ON_HOLD' THEN COALESCE($16, $17) WHEN $2 <> 'RECRUITMENT_ON_HOLD' THEN NULL ELSE blocked_reason END,
                  stage_entered_at = now(),
                  stage_history = $18::jsonb,
                  updated_at = now()
            WHERE id = $1`,
          [
            req.params.id, toCanonical, b.occupiedPosts ?? null, effectiveVac, b.approvedPosts ?? null,
            b.advertisedPosts ?? null, b.applicationsReceived ?? null, b.candidatesUnderAssessment ?? null,
            b.candidatesSelected ?? null, b.offersIssued ?? null, b.candidatesAwaitingJoining ?? null,
            b.candidatesJoined ?? null, b.approvalRef ?? null, b.requisitionRef ?? null,
            b.announcementNo ?? null, b.blockedReason ?? null, b.reason, JSON.stringify(nextHist)
          ]
        );
        await c.query(
          `INSERT INTO registry.vacancy_transitions
             (vacancy_id, from_stage, to_stage, transition_kind, actor_user_id, officer_name, designation, reason, supporting_docs, approval_details, is_exception_skip)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
          [
            req.params.id, fromCanonical, toCanonical,
            isExceptionTarget ? 'EXCEPTION' : b.transitionKind,
            auth.userId, auth.displayName, b.officerDesignation, b.reason,
            JSON.stringify(b.supportingDocuments),
            JSON.stringify({ approvalRef: b.approvalRef ?? null, role: rolesOf(req)[0] ?? null }),
            b.isExceptionSkip
          ]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.vacancy.stage_changed',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'registry.vacancies',
          scopePath: policy.pathOf(String(v.node_id)).join('.'),
          targetType: 'vacancy',
          targetId: req.params.id,
          ip: req.ip,
          detail: { from: fromCanonical, to: toCanonical, kind: isExceptionTarget ? 'EXCEPTION' : b.transitionKind, reason: b.reason }
        });
        return { id: req.params.id, fromStage: fromCanonical, stage: toCanonical };
      });
      return { ok: true, ...out };
    }
  );

  /** Backward-compatible PATCH /stage endpoint wired safely through transition validation & audit trail. */
  app.patch(
    '/api/v1/registry/vacancies/:id/stage',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          stage: z.enum(ALL_VACANCY_STAGES),
          actualVacancies: z.number().int().min(0).max(100000).optional(),
          note: z.string().trim().min(2).max(500).default('Recruitment stage updated')
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const canonical = normalizeStage(b.stage);
      await withTx(pools.registry, async (c) => {
        const cur = await c.query<{ node_id: string; stage: string; stage_history: unknown[] }>(
          'SELECT node_id, stage, stage_history FROM registry.vacancies WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-VAC-0001', { id: req.params.id });
        const fromCanonical = normalizeStage(cur.rows[0].stage);
        const isException = (RECRUITMENT_EXCEPTION_STAGES as readonly string[]).includes(canonical);
        const allowed = new Set(STAGE_GRAPH[fromCanonical]?.nextPermitted ?? []);
        if (!isException && !allowed.has(canonical) && !(LEGACY_VACANCY_STAGES as readonly string[]).includes(b.stage)) {
          throw new AppError('NP-VAC-0003', { from: fromCanonical, to: canonical });
        }
        const nextHist = [...(cur.rows[0].stage_history ?? []), { from: cur.rows[0].stage, stage: canonical, at: new Date().toISOString(), by: auth.userId, note: b.note }];
        await c.query(
          `UPDATE registry.vacancies
              SET stage = $2,
                  actual_vacancies = COALESCE($3, CASE WHEN $2 IN ('FILLED','POSITION_FILLED') THEN 0 ELSE actual_vacancies END),
                  stage_entered_at = now(),
                  stage_history = $4::jsonb,
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, canonical, b.actualVacancies ?? null, JSON.stringify(nextHist)]
        );
        await c.query(
          `INSERT INTO registry.vacancy_transitions
             (vacancy_id, from_stage, to_stage, transition_kind, actor_user_id, officer_name, designation, reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [req.params.id, fromCanonical, canonical, isException ? 'EXCEPTION' : 'ADVANCE', auth.userId, auth.displayName, rolesOf(req)[0] ?? 'OFFICER', b.note]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.vacancy.stage_changed',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'registry.vacancies',
          scopePath: policy.pathOf(cur.rows[0].node_id).join('.'),
          targetType: 'vacancy',
          targetId: req.params.id,
          ip: req.ip,
          detail: { from: cur.rows[0].stage, to: canonical, note: b.note }
        });
      });
      return { ok: true, id: req.params.id, stage: canonical };
    }
  );

  /** Full immutable recruitment transition audit ledger for a vacancy. */
  app.get(
    '/api/v1/registry/vacancies/:id/transitions',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'view', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query(
        pools.registry,
        `SELECT id, vacancy_id AS "vacancyId", from_stage AS "fromStage", to_stage AS "toStage",
                transition_kind AS "transitionKind", actor_user_id AS "actorUserId",
                officer_name AS "officerName", designation, reason, supporting_docs AS "supportingDocs",
                approval_details AS "approvalDetails", error_detail AS "errorDetail",
                is_exception_skip AS "isExceptionSkip", created_at AS "createdAt"
           FROM registry.vacancy_transitions
          WHERE vacancy_id = $1 ORDER BY created_at DESC LIMIT 200`,
        [req.params.id]
      );
      return { transitions: r.rows };
    }
  );

  /** Aggregates full recruitment pipeline KPIs, stage-wise counts/duration, bottlenecks & department breakdown. */
  app.get(
    '/api/v1/registry/vacancies/summary',
    {
      config: { access: { kind: 'feature', feature: 'registry.vacancies', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [postStrength, vacTotals, byStage, byDept] = await Promise.all([
        query<{ total_posts: string; filled_posts: string }>(
          pools.registry,
          `SELECT COUNT(DISTINCT p.id)::text AS total_posts,
                  COUNT(DISTINCT ph.post_id)::text AS filled_posts
             FROM registry.posts p
             JOIN registry.offices o ON o.id = p.office_id
             LEFT JOIN registry.post_holders ph ON ph.post_id = p.id AND ph.assigned_to IS NULL
            WHERE o.node_id = ANY($1::text[]) AND p.active AND o.active`,
          [subtree]
        ),
        query<Record<string, string>>(
          pools.registry,
          `SELECT COALESCE(SUM(sanctioned_posts), 0)::text AS sanctioned,
                  COALESCE(SUM(occupied_posts), 0)::text AS occupied,
                  COALESCE(SUM(actual_vacancies), 0)::text AS actual,
                  COALESCE(SUM(approved_posts), 0)::text AS approved,
                  COALESCE(SUM(advertised_posts), 0)::text AS advertised,
                  COALESCE(SUM(applications_received), 0)::text AS apps_received,
                  COALESCE(SUM(candidates_under_assessment), 0)::text AS under_assessment,
                  COALESCE(SUM(candidates_selected), 0)::text AS selected,
                  COALESCE(SUM(offers_issued), 0)::text AS offers_issued,
                  COALESCE(SUM(candidates_awaiting_joining), 0)::text AS awaiting_joining,
                  COALESCE(SUM(candidates_joined), 0)::text AS joined,
                  COUNT(*) FILTER (WHERE stage IN ('RECRUITMENT_ON_HOLD','CANDIDATE_DID_NOT_JOIN') OR blocked_reason IS NOT NULL OR (closes_at < CURRENT_DATE AND stage NOT IN ('FILLED','POSITION_FILLED','RECRUITMENT_CLOSED','CANCELLED','RECRUITMENT_CANCELLED')))::text AS delayed_or_blocked,
                  COUNT(*) FILTER (WHERE stage NOT IN ('FILLED','CANCELLED','POSITION_FILLED','RECRUITMENT_CLOSED','RECRUITMENT_CANCELLED','RECRUITMENT_REJECTED'))::text AS open_notices
             FROM registry.vacancies WHERE node_id = ANY($1::text[])`,
          [subtree]
        ),
        query<{ stage: string; count: string; advertised: string; avg_days: string }>(
          pools.registry,
          `SELECT stage, COUNT(*)::text AS count, COALESCE(SUM(advertised_posts), 0)::text AS advertised,
                  ROUND(AVG(EXTRACT(EPOCH FROM (now() - COALESCE(stage_entered_at, updated_at))) / 86400.0)::numeric, 1)::text AS avg_days
             FROM registry.vacancies WHERE node_id = ANY($1::text[]) GROUP BY stage ORDER BY stage`,
          [subtree]
        ),
        query<{ department_name: string; sanctioned: string; occupied: string; actual: string; advertised: string; delayed: string }>(
          pools.registry,
          `SELECT department_name,
                  COALESCE(SUM(sanctioned_posts), 0)::text AS sanctioned,
                  COALESCE(SUM(occupied_posts), 0)::text AS occupied,
                  COALESCE(SUM(actual_vacancies), 0)::text AS actual,
                  COALESCE(SUM(advertised_posts), 0)::text AS advertised,
                  COUNT(*) FILTER (WHERE stage = 'RECRUITMENT_ON_HOLD' OR blocked_reason IS NOT NULL)::text AS delayed
             FROM registry.vacancies WHERE node_id = ANY($1::text[])
            GROUP BY department_name ORDER BY SUM(actual_vacancies) DESC LIMIT 20`,
          [subtree]
        )
      ]);
      const pRow = postStrength.rows[0];
      const vRow = vacTotals.rows[0] ?? {};
      return {
        nodeId: req.query.nodeId,
        registryPostsTotal: Number(pRow?.total_posts ?? 0),
        registryPostsFilled: Number(pRow?.filled_posts ?? 0),
        registryPostsVacant: Math.max(0, Number(pRow?.total_posts ?? 0) - Number(pRow?.filled_posts ?? 0)),
        sanctionedPosts: Number(vRow.sanctioned ?? 0),
        occupiedPositions: Number(vRow.occupied ?? 0),
        actualVacancies: Number(vRow.actual ?? 0),
        vacanciesApprovedForRecruitment: Number(vRow.approved ?? 0),
        advertisedVacancies: Number(vRow.advertised ?? 0),
        applicationsReceived: Number(vRow.apps_received ?? 0),
        candidatesUnderAssessment: Number(vRow.under_assessment ?? 0),
        candidatesSelected: Number(vRow.selected ?? 0),
        offersIssued: Number(vRow.offers_issued ?? 0),
        candidatesAwaitingJoining: Number(vRow.awaiting_joining ?? 0),
        positionsFilledCount: Number(vRow.joined ?? 0),
        delayedOrBlockedCount: Number(vRow.delayed_or_blocked ?? 0),
        openNotifications: Number(vRow.open_notices ?? 0),
        byStage: byStage.rows.map((r) => ({
          stage: r.stage,
          canonicalStage: normalizeStage(r.stage),
          count: Number(r.count),
          advertised: Number(r.advertised),
          avgDaysInStage: Number(r.avg_days ?? 0)
        })),
        byDepartment: byDept.rows.map((r) => ({
          departmentName: r.department_name,
          sanctioned: Number(r.sanctioned),
          occupied: Number(r.occupied),
          actual: Number(r.actual),
          advertised: Number(r.advertised),
          delayedCount: Number(r.delayed)
        }))
      };
    }
  );

  /** Restores soft-deleted office, post, or service records cleanly. */
  app.post(
    '/api/v1/registry/:kind/:id/restore',
    {
      config: { access: { kind: 'feature', feature: 'registry.offices', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ kind: z.enum(['offices', 'posts', 'services']), id: z.string().uuid() }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const tbl = req.params.kind === 'offices' ? 'registry.offices' : req.params.kind === 'posts' ? 'registry.posts' : 'registry.services';
      await withTx(pools.registry, async (c) => {
        const up = await c.query(`UPDATE ${tbl} SET active = true, updated_at = now() WHERE id = $1`, [req.params.id]);
        if (!up.rowCount) throw new AppError('NP-REG-0001', { id: req.params.id });
        await writeAudit(c, 'registry', {
          action: `registry.${req.params.kind}.restored`,
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'registry.offices',
          targetType: req.params.kind,
          targetId: req.params.id,
          ip: req.ip
        });
      });
      return { ok: true };
    }
  );
}
