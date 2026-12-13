/**
 * Dedicated Business & MSME Ease-of-Doing-Business Portal (`business` schema).
 *
 * Completely separated from citizen civic grievances at the PostgreSQL schema,
 * least-privilege role (`np_business_rw`), workflow, and UI level:
 *   SUBMITTED -> SCRUTINY -> DEPARTMENT_ACTION -> INSPECTION_SCHEDULED
 *             -> CLARIFICATION_REQUESTED -> RESOLVED -> CLOSED / REJECTED
 *
 *   GET  /api/v1/business/meta                   enterprise types, categories, SLAs
 *   GET  /api/v1/business/dashboard/public       public aggregate Ease-of-Doing-Business KPIs
 *   GET  /api/v1/business/profiles               citizen's registered business/MSME profiles
 *   POST /api/v1/business/profiles               register or update a business/MSME profile
 *   POST /api/v1/business/cases                  file a Business/MSME grievance or clearance issue
 *   GET  /api/v1/business/cases/lookup           public tracker by referenceCode (BIZ-...)
 *   POST /api/v1/business/receipts/lookup        track anonymous business case by secret receipt
 *   GET  /api/v1/business/my-cases               signed-in citizen's business cases
 *   GET  /api/v1/business/my-cases/:id           detailed view of own business case
 *   POST /api/v1/business/cases/:id/clarification  filer answers CLARIFICATION_REQUESTED
 *   POST /api/v1/business/cases/:id/confirm-closure filer confirms/disputes RESOLVED closure
 *   GET  /api/v1/business/console/dashboard      staff console KPIs (financial impact, SLA, category split)
 *   GET  /api/v1/business/console/cases          staff subtree queue
 *   GET  /api/v1/business/console/cases/:id      staff full detail
 *   PATCH /api/v1/business/console/cases/:id/transition  staff workflow transition & assignment
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { citizenCookieName, csrfValid, loadCitizenSession, type CitizenAuthContext } from '../citizen/sessions.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { verifyPow } from '../intake/limits.js';
import { randomToken, safeEqual, sha256 } from '../security/crypto.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';
import { businessProfileSchema, frictionReportSchema } from '@np/shared';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const refCodeField = z.string().regex(/^BIZ-[A-Za-z0-9_]{1,64}-\d{6,}$/);
const secretField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const ENTERPRISE_TYPES = [
  'MICRO', 'SMALL', 'MEDIUM', 'STARTUP', 'TRADER',
  'STREET_VENDOR', 'COOPERATIVE', 'LARGE_INDUSTRY', 'OTHER'
] as const;

export const BUSINESS_CATEGORIES = [
  'TAX_GST', 'INCOME_TAX_TDS', 'CUSTOMS_DGFT', 'MUNICIPAL_LICENSE',
  'POLLUTION_NOC', 'FIRE_NOC', 'LAND_INDUSTRIAL_ESTATE', 'POWER_LOAD',
  'LABOUR_EPFO_ESIC', 'SUBSIDY_INCENTIVE', 'PAYMENT_DELAY_MSEFC',
  'INSPECTION_HARASSMENT', 'ROC_MCA', 'OTHER'
] as const;

export const BUSINESS_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;

export const BUSINESS_STATUSES = [
  'SUBMITTED', 'SCRUTINY', 'DEPARTMENT_ACTION', 'INSPECTION_SCHEDULED',
  'CLARIFICATION_REQUESTED', 'RESOLVED', 'CLOSED', 'REJECTED'
] as const;

const BUSINESS_TRANSITIONS: Record<string, readonly string[]> = {
  SUBMITTED: ['SCRUTINY', 'DEPARTMENT_ACTION', 'REJECTED'],
  SCRUTINY: ['DEPARTMENT_ACTION', 'CLARIFICATION_REQUESTED', 'INSPECTION_SCHEDULED', 'REJECTED'],
  DEPARTMENT_ACTION: ['INSPECTION_SCHEDULED', 'CLARIFICATION_REQUESTED', 'RESOLVED', 'REJECTED'],
  INSPECTION_SCHEDULED: ['DEPARTMENT_ACTION', 'CLARIFICATION_REQUESTED', 'RESOLVED', 'REJECTED'],
  CLARIFICATION_REQUESTED: ['DEPARTMENT_ACTION', 'RESOLVED', 'REJECTED'],
  RESOLVED: ['CLOSED', 'DEPARTMENT_ACTION'],
  CLOSED: [],
  REJECTED: []
};

const CATEGORY_SLA_DAYS: Record<(typeof BUSINESS_CATEGORIES)[number], number> = {
  TAX_GST: 15,
  INCOME_TAX_TDS: 21,
  CUSTOMS_DGFT: 10,
  MUNICIPAL_LICENSE: 15,
  POLLUTION_NOC: 30,
  FIRE_NOC: 15,
  LAND_INDUSTRIAL_ESTATE: 30,
  POWER_LOAD: 15,
  LABOUR_EPFO_ESIC: 15,
  SUBSIDY_INCENTIVE: 30,
  PAYMENT_DELAY_MSEFC: 45,
  INSPECTION_HARASSMENT: 7,
  ROC_MCA: 15,
  OTHER: 15
};

const CATEGORY_META = [
  { code: 'TAX_GST', slaDays: 15, en: 'GST Registration, ITC / Refund & State Tax', hi: 'जीएसटी पंजीकरण, आईटीसी / रिफंड एवं राज्य कर' },
  { code: 'INCOME_TAX_TDS', slaDays: 21, en: 'Income Tax Assessment, TDS / PAN & CBDT Refund', hi: 'आयकर निर्धारण, टीडीएस / पैन एवं रिफंड' },
  { code: 'CUSTOMS_DGFT', slaDays: 10, en: 'Customs Clearance, IEC & DGFT Export-Import', hi: 'सीमा शुल्क निकासी, आईईसी एवं डीजीएफटी निर्यात-आयात' },
  { code: 'MUNICIPAL_LICENSE', slaDays: 15, en: 'Municipal Trade License, Property Tax & Shop Act', hi: 'नगर व्यापार लाइसेंस, संपत्ति कर एवं दुकान अधिनियम' },
  { code: 'POLLUTION_NOC', slaDays: 30, en: 'Pollution Board CTO / CTE Consent & Environmental NOC', hi: 'प्रदूषण बोर्ड सहमति (CTE/CTO) एवं पर्यावरण एनओसी' },
  { code: 'FIRE_NOC', slaDays: 15, en: 'Fire Safety Inspection & Provisional/Final NOC', hi: 'अग्निशमन सुरक्षा निरीक्षण एवं एनओसी' },
  { code: 'LAND_INDUSTRIAL_ESTATE', slaDays: 30, en: 'UPSIDA / SIDCUL / Industrial Plot Allotment & Building Plan', hi: 'औद्योगिक भूखंड आवंटन एवं भवन मानचित्र स्वीकृति' },
  { code: 'POWER_LOAD', slaDays: 15, en: 'Industrial Electricity Connection, Load Enhancement & Feeder', hi: 'औद्योगिक विद्युत कनेक्शन एवं लोड वृद्धि' },
  { code: 'LABOUR_EPFO_ESIC', slaDays: 15, en: 'Labour Laws, Factories Act, EPFO & ESIC Compliance', hi: 'श्रम कानून, कारखाना अधिनियम, ईपीएफओ व ईएसआईसी' },
  { code: 'SUBSIDY_INCENTIVE', slaDays: 30, en: 'MSME Capital Subsidy, ODOP & Interest Subvention', hi: 'एमएसएमई पूंजी सब्सिडी, ओडीओपी व ब्याज अनुदान' },
  { code: 'PAYMENT_DELAY_MSEFC', slaDays: 45, en: 'MSME Delayed Payment (MSEFC Samadhaan — 45 Day Act)', hi: 'एमएसएमई विलंबित भुगतान (MSEFC समाधान)' },
  { code: 'INSPECTION_HARASSMENT', slaDays: 7, en: 'Unlawful Raid, Bribery / Coercion by Inspectors', hi: 'अवैध निरीक्षण, उत्पीड़न या रिश्वत की माँग' },
  { code: 'ROC_MCA', slaDays: 15, en: 'MCA / ROC Company & LLP Filings', hi: 'एमसीए / आरओसी कंपनी एवं एलएलपी फाइलिंग' },
  { code: 'OTHER', slaDays: 15, en: 'Other Business & Regulatory Issue', hi: 'अन्य व्यापारिक एवं नियामक विषय' }
] as const;

const profileBody = z
  .object({
    nodeId: nodeIdField,
    enterpriseName: z.string().trim().min(2).max(200),
    enterpriseType: z.enum(ENTERPRISE_TYPES),
    sectorFormality: z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/).default('MSME_REGISTERED'),
    operatingContext: z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/).default('SHOP_MARKET'),
    udyamNumber: z.string().trim().max(30).optional(),
    gstin: z.string().trim().max(20).optional(),
    panTan: z.string().trim().max(20).optional(),
    cinLlpin: z.string().trim().max(30).optional(),
    tradeLicenseNo: z.string().trim().max(60).optional(),
    pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
    postOffice: z.string().trim().max(120).optional(),
    addressLine: z.string().trim().max(500).optional(),
    location: z.object({ lat: z.number().min(6).max(38), lng: z.number().min(68).max(98) }).strict().optional()
  })
  .strict();

const caseCreateBody = z
  .object({
    nodeId: nodeIdField,
    profileId: z.string().uuid().optional(),
    entityId: z.string().uuid().optional(),
    serviceId: z.string().uuid().optional(),
    anonymous: z.boolean().default(false),
    enterpriseName: z.string().trim().min(2).max(200),
    enterpriseType: z.enum(ENTERPRISE_TYPES),
    category: z.enum(BUSINESS_CATEGORIES),
    priority: z.enum(BUSINESS_PRIORITIES).default('NORMAL'),
    subject: z.string().trim().min(3).max(300),
    description: z.string().trim().min(5).max(5000),
    financialImpactInr: z.number().min(0).max(999_999_999_999).optional(),
    pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
    postOffice: z.string().trim().max(120).optional(),
    addressLine: z.string().trim().max(500).optional(),
    location: z.object({ lat: z.number().min(6).max(38), lng: z.number().min(68).max(98) }).strict().optional(),
    locale: z.enum(['hi', 'en']).default('hi'),
    businessProfile: businessProfileSchema,
    frictionReport: frictionReportSchema.optional()
  })
  .strict();

export function registerBusinessRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg } = deps;
  // A rate-limit bucket keyed on an unkeyed hash of the client IP, stored with a
  // window_start in the same schema as the records themselves, is a reversible
  // log of who was here and when: the whole IPv4 space hashes in minutes. The
  // keyed pseudonym in security/pseudonym.ts is what crypto.ts and
  // iam/rate-limit.ts already mandate for any low-entropy identifier.
  const ipKey = ipPseudonymKey(deps.ring);

  const cookieName = citizenCookieName(cfg.COOKIE_SECURE);
  const times = { idleMinutes: cfg.CITIZEN_SESSION_IDLE_MINUTES, absoluteHours: cfg.CITIZEN_SESSION_ABSOLUTE_HOURS };

  async function optionalCitizen(req: FastifyRequest): Promise<CitizenAuthContext | null> {
    const token = req.cookies[cookieName];
    if (!token) return null;
    try {
      return await loadCitizenSession(pools.citizen, token, times);
    } catch {
      return null;
    }
  }

  const csrfOk = (cit: CitizenAuthContext, h: unknown) => csrfValid(cit.token, typeof h === 'string' ? h : undefined);

  async function requireCitizen(req: FastifyRequest): Promise<CitizenAuthContext> {
    const ctx = await optionalCitizen(req);
    if (!ctx) throw new AppError('NP-CIT-0008', {});
    return ctx;
  }

  function areaOf(nodeId: string) {
    const n = policy.node(nodeId);
    return { id: n.id, nameEn: n.nameEn, nameHi: n.nameHi, level: n.level };
  }

  // ===== Public metadata & aggregate dashboard ==============================
  app.get('/api/v1/business/meta', { config: { access: { kind: 'public' } } }, async () => ({
    enterpriseTypes: ENTERPRISE_TYPES,
    categories: CATEGORY_META,
    statuses: BUSINESS_STATUSES,
    priorities: BUSINESS_PRIORITIES
  }));

  app.get(
    '/api/v1/business/dashboard/public',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const { rows } = await query<{
        total: string;
        resolved: string;
        closed: string;
        overdue: string;
        avg_days: string | null;
        impact_sum: string | null;
      }>(
        pools.business,
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE status = 'RESOLVED')::text AS resolved,
                COUNT(*) FILTER (WHERE status = 'CLOSED')::text AS closed,
                COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','REJECTED') AND sla_due_at < now())::text AS overdue,
                ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(resolved_at, closed_at) - created_at)) / 86400.0)
                      FILTER (WHERE COALESCE(resolved_at, closed_at) IS NOT NULL), 1)::text AS avg_days,
                COALESCE(SUM(financial_impact_inr), 0)::text AS impact_sum
           FROM business.cases
          WHERE node_id = ANY($1::text[])`,
        [subtree]
      );
      const cats = await query<{ category: string; count: string; resolved_count: string }>(
        pools.business,
        `SELECT category,
                COUNT(*)::text AS count,
                COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::text AS resolved_count
           FROM business.cases
          WHERE node_id = ANY($1::text[])
          GROUP BY category
          ORDER BY COUNT(*) DESC
          LIMIT 14`,
        [subtree]
      );
      const summary = rows[0]!;
      return {
        node: areaOf(req.query.nodeId),
        kpis: {
          totalCases: Number(summary.total),
          resolvedCases: Number(summary.resolved) + Number(summary.closed),
          overdueCases: Number(summary.overdue),
          avgResolutionDays: summary.avg_days ? Number(summary.avg_days) : null,
          financialImpactTotalInr: Number(summary.impact_sum ?? 0)
        },
        byCategory: cats.rows.map((r) => ({ category: r.category, total: Number(r.count), resolved: Number(r.resolved_count) }))
      };
    }
  );

  // ===== Business / MSME Profiles ===========================================
  app.get(
    '/api/v1/business/profiles',
    { config: { access: { kind: 'public' } } },
    async (req) => {
      const cit = await requireCitizen(req);
      const { rows } = await query<{
        id: string;
        node_id: string;
        enterprise_name: string;
        enterprise_type: string;
        sector_formality: string;
        operating_context: string;
        udyam_number: string | null;
        gstin: string | null;
        pan_tan: string | null;
        cin_llpin: string | null;
        trade_license_no: string | null;
        pin_code: string | null;
        post_office: string | null;
        address_line: string | null;
        created_at: string;
      }>(
        pools.business,
        `SELECT id, node_id, enterprise_name, enterprise_type, sector_formality, operating_context,
                udyam_number, gstin, pan_tan, cin_llpin, trade_license_no, pin_code, post_office, address_line, created_at
           FROM business.profiles
          WHERE citizen_id = $1
          ORDER BY updated_at DESC`,
        [cit.citizenId]
      );
      return {
        profiles: rows.map((r) => ({
          id: r.id,
          area: areaOf(r.node_id),
          enterpriseName: r.enterprise_name,
          enterpriseType: r.enterprise_type,
          sectorFormality: r.sector_formality,
          operatingContext: r.operating_context,
          udyamNumber: r.udyam_number,
          gstin: r.gstin,
          panTan: r.pan_tan,
          cinLlpin: r.cin_llpin,
          tradeLicenseNo: r.trade_license_no,
          pinCode: r.pin_code,
          postOffice: r.post_office,
          addressLine: r.address_line,
          createdAt: r.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/business/profiles',
    {
      config: { access: { kind: 'public' } },
      schema: { body: profileBody }
    },
    async (req, reply) => {
      const cit = await requireCitizen(req);
      if (!csrfOk(cit, req.headers['x-csrf-token'])) throw new AppError('NP-AUTH-0005', {});
      const b = req.body;
      policy.node(b.nodeId);
      const created = await withTx(pools.business, async (c) => {
        const r = await c.query<{ id: string }>(
          `INSERT INTO business.profiles
             (citizen_id, node_id, enterprise_name, enterprise_type, sector_formality, operating_context,
              udyam_number, gstin, pan_tan, cin_llpin, trade_license_no, pin_code, post_office, address_line, location_lat, location_lng)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           RETURNING id`,
          [
            cit.citizenId, b.nodeId, b.enterpriseName, b.enterpriseType, b.sectorFormality, b.operatingContext,
            b.udyamNumber ?? null, b.gstin ?? null, b.panTan ?? null, b.cinLlpin ?? null, b.tradeLicenseNo ?? null,
            b.pinCode ?? null, b.postOffice ?? null, b.addressLine ?? null, b.location?.lat ?? null, b.location?.lng ?? null
          ]
        );
        await writeAudit(c, 'business', {
          action: 'business.profile.created', actorId: cit.citizenId, featureCode: 'business.cases',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'business_profile', targetId: r.rows[0]!.id
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id: created };
    }
  );

  // ===== File & Track Business / MSME Case ==================================
  app.post(
    '/api/v1/business/cases',
    {
      config: { access: { kind: 'public' } },
      schema: { body: caseCreateBody }
    },
    async (req, reply) => {
      const b = req.body;
      policy.node(b.nodeId);
      const cit = await optionalCitizen(req);
      if (!b.anonymous) {
        if (!cit) throw new AppError('NP-CIT-0008', {});
        if (!csrfOk(cit, req.headers['x-csrf-token'])) throw new AppError('NP-AUTH-0005', {});
      } else {
        await verifyPow(deps, req.headers['x-pow']);
      }
      await moduleRateLimit(pools.business, 'business', ipBucket(ipKey, 'biz-file', req.ip), 25, 3600);

      const citizenId = b.anonymous ? null : cit!.citizenId;
      const receiptSecret = randomToken();
      const scrub = scrubPersonalData(b.description);

      const created = await withTx(pools.business, async (c) => {
        let slaDays = CATEGORY_SLA_DAYS[b.category];
        if (b.serviceId) {
          const s = await c.query<{ sla_days: number }>('SELECT sla_days FROM registry.services WHERE id = $1 AND active', [b.serviceId]);
          if (!s.rows[0]) throw new AppError('NP-INTAKE-0002', { reason: 'unknown service' });
          slaDays = s.rows[0].sla_days;
        }
        if (b.entityId) {
          const e = await c.query('SELECT 1 FROM org.entities WHERE id = $1 AND active', [b.entityId]);
          if (!e.rowCount) throw new AppError('NP-INTAKE-0002', { reason: 'unknown entity' });
        }
        const seq = await c.query<{ nextval: string }>('SELECT nextval($1)', ['business.case_seq']);
        const referenceCode = `BIZ-${b.nodeId}-${seq.rows[0]!.nextval.padStart(6, '0')}`;
        const r = await c.query<{ id: string }>(
          `INSERT INTO business.cases
             (reference_code, profile_id, citizen_id, node_id, entity_id, service_id,
              enterprise_name, enterprise_type, category, priority, subject, description, summary_scrubbed,
              financial_impact_inr, business_profile, friction_report, pin_code, post_office, address_line,
              location_lat, location_lng, locale, receipt_hash, sla_days, sla_due_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24, now() + make_interval(days => $24))
           RETURNING id`,
          [
            referenceCode, b.profileId ?? null, citizenId, b.nodeId, b.entityId ?? null, b.serviceId ?? null,
            b.enterpriseName, b.enterpriseType, b.category, b.priority, b.subject, b.description, scrub.scrubbed,
            b.financialImpactInr ?? null, JSON.stringify(b.businessProfile),
            b.frictionReport ? JSON.stringify(b.frictionReport) : null,
            b.pinCode ?? null, b.postOffice ?? null, b.addressLine ?? null,
            b.location?.lat ?? null, b.location?.lng ?? null, b.locale, sha256(receiptSecret), slaDays
          ]
        );
        const newId = r.rows[0]!.id;
        await c.query(
          `INSERT INTO business.case_events (case_id, from_status, to_status, note, actor_kind, actor_user_id)
           VALUES ($1, NULL, 'SUBMITTED', NULL, 'BUSINESS', $2)`,
          [newId, citizenId]
        );
        await writeAudit(c, 'business', {
          action: 'business.case.submitted', actorId: citizenId, featureCode: 'business.cases',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'business_case', targetId: newId,
          detail: { category: b.category, enterpriseType: b.enterpriseType, priority: b.priority, anonymous: b.anonymous }
        });
        return { id: newId, referenceCode };
      });

      void reply.status(201);
      return {
        id: created.id,
        referenceCode: created.referenceCode,
        receiptSecret,
        personalDataFound: scrub.found
      };
    }
  );

  interface CaseRow {
    id: string;
    reference_code: string;
    node_id: string;
    enterprise_name: string;
    enterprise_type: string;
    category: string;
    priority: string;
    subject: string;
    summary_scrubbed: string;
    status: string;
    sla_days: number;
    sla_due_at: string;
    pin_code: string | null;
    post_office: string | null;
    financial_impact_inr: string | null;
    inspection_date: string | null;
    clarification_prompt: string | null;
    clarification_reply: string | null;
    resolution_note: string | null;
    closure_confirmed: boolean | null;
    created_at: string;
    resolved_at: string | null;
    closed_at: string | null;
  }

  async function formatCasePublic(row: CaseRow) {
    const evs = await query<{ to_status: string; created_at: string; note: string | null; actor_kind: string }>(
      pools.business,
      'SELECT to_status, created_at, note, actor_kind FROM business.case_events WHERE case_id = $1 ORDER BY created_at ASC',
      [row.id]
    );
    return {
      id: row.id,
      referenceCode: row.reference_code,
      area: areaOf(row.node_id),
      enterpriseName: row.enterprise_name,
      enterpriseType: row.enterprise_type,
      category: row.category,
      priority: row.priority,
      subject: row.subject,
      summary: row.summary_scrubbed,
      status: row.status,
      slaDays: row.sla_days,
      slaDueAt: row.sla_due_at,
      pinCode: row.pin_code,
      postOffice: row.post_office,
      financialImpactInr: row.financial_impact_inr ? Number(row.financial_impact_inr) : null,
      inspectionDate: row.inspection_date,
      clarificationPrompt: row.clarification_prompt,
      clarificationReply: row.clarification_reply,
      resolutionNote: row.resolution_note,
      closureConfirmed: row.closure_confirmed,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
      closedAt: row.closed_at,
      timeline: evs.rows.map((e) => ({ status: e.to_status, at: e.created_at, note: e.note, actorKind: e.actor_kind }))
    };
  }

  /**
   * Tracking by reference code, with the receipt the filer was given.
   *
   * Reference codes come from one zero-padded sequence, so the code alone let
   * anyone walk the corpus and read every MSME's enterprise name, subject,
   * financial impact, inspection date and clarification exchange — a
   * competitor's complaint file, one HTTP request at a time.
   */
  app.get(
    '/api/v1/business/cases/lookup',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ referenceCode: refCodeField, secret: secretField }).strict() }
    },
    async (req) => {
      await moduleRateLimit(pools.business, 'business', ipBucket(ipKey, 'biz-lu', req.ip), 60, 600);
      const r = await query<CaseRow & { receipt_hash: Buffer | null }>(
        pools.business,
        `SELECT id, reference_code, node_id, enterprise_name, enterprise_type, category, priority, subject, summary_scrubbed,
                status, sla_days, sla_due_at, pin_code, post_office, financial_impact_inr, inspection_date,
                clarification_prompt, clarification_reply, resolution_note, closure_confirmed, created_at, resolved_at, closed_at, receipt_hash
           FROM business.cases WHERE reference_code = $1`,
        [req.query.referenceCode]
      );
      const row = r.rows[0];
      if (!row || !row.receipt_hash || !safeEqual(row.receipt_hash, sha256(req.query.secret))) {
        throw new AppError('NP-SEC-0002', {});
      }
      return formatCasePublic(row);
    }
  );

  app.post(
    '/api/v1/business/receipts/lookup',
    { config: { access: { kind: 'public' } }, schema: { body: z.object({ secret: secretField }).strict() } },
    async (req) => {
      await moduleRateLimit(pools.business, 'business', ipBucket(ipKey, 'biz-rec', req.ip), 30, 600);
      const r = await query<CaseRow>(
        pools.business,
        `SELECT id, reference_code, node_id, enterprise_name, enterprise_type, category, priority, subject, summary_scrubbed,
                status, sla_days, sla_due_at, pin_code, post_office, financial_impact_inr, inspection_date,
                clarification_prompt, clarification_reply, resolution_note, closure_confirmed, created_at, resolved_at, closed_at
           FROM business.cases WHERE receipt_hash = $1`,
        [sha256(req.body.secret)]
      );
      if (!r.rows[0]) throw new AppError('NP-BIZ-0001', {});
      return formatCasePublic(r.rows[0]);
    }
  );

  app.get('/api/v1/business/my-cases', { config: { access: { kind: 'public' } } }, async (req) => {
    const cit = await requireCitizen(req);
    const { rows } = await query<{
      id: string;
      reference_code: string;
      node_id: string;
      enterprise_name: string;
      enterprise_type: string;
      category: string;
      priority: string;
      subject: string;
      status: string;
      sla_due_at: string;
      created_at: string;
    }>(
      pools.business,
      `SELECT id, reference_code, node_id, enterprise_name, enterprise_type, category, priority, subject, status, sla_due_at, created_at
         FROM business.cases WHERE citizen_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [cit.citizenId]
    );
    return {
      cases: rows.map((r) => ({
        id: r.id,
        referenceCode: r.reference_code,
        area: areaOf(r.node_id),
        enterpriseName: r.enterprise_name,
        enterpriseType: r.enterprise_type,
        category: r.category,
        priority: r.priority,
        subject: r.subject,
        status: r.status,
        slaDueAt: r.sla_due_at,
        createdAt: r.created_at
      }))
    };
  });

  app.post(
    '/api/v1/business/cases/:id/clarification',
    {
      config: { access: { kind: 'public' } },
      schema: { params: uuidParam, body: z.object({ replyText: z.string().trim().min(3).max(2000), receiptSecret: secretField.optional() }).strict() }
    },
    async (req) => {
      const cit = await optionalCitizen(req);
      const r = await query<{ id: string; citizen_id: string | null; receipt_hash: Buffer | null; status: string; node_id: string }>(
        pools.business,
        'SELECT id, citizen_id, receipt_hash, status, node_id FROM business.cases WHERE id = $1',
        [req.params.id]
      );
      const row = r.rows[0];
      if (!row) throw new AppError('NP-BIZ-0001', {});
      const secretOk = Boolean(req.body.receiptSecret && row.receipt_hash && row.receipt_hash.equals(sha256(req.body.receiptSecret)));
      const ownerOk = Boolean(cit && row.citizen_id === cit.citizenId && csrfOk(cit, req.headers['x-csrf-token']));
      if (!secretOk && !ownerOk) throw new AppError('NP-BIZ-0004', {});
      if (row.status !== 'CLARIFICATION_REQUESTED') throw new AppError('NP-BIZ-0002', { status: row.status });

      await withTx(pools.business, async (c) => {
        await c.query(
          `UPDATE business.cases SET status = 'DEPARTMENT_ACTION', clarification_reply = $2, updated_at = now() WHERE id = $1`,
          [row.id, req.body.replyText]
        );
        await c.query(
          `INSERT INTO business.case_events (case_id, from_status, to_status, note, actor_kind, actor_user_id)
           VALUES ($1, 'CLARIFICATION_REQUESTED', 'DEPARTMENT_ACTION', $2, 'BUSINESS', $3)`,
          [row.id, req.body.replyText, cit?.citizenId ?? null]
        );
        await writeAudit(c, 'business', {
          action: 'business.case.clarification_replied', actorId: cit?.citizenId ?? null, featureCode: 'business.cases',
          scopePath: policy.pathOf(row.node_id).join('.'), targetType: 'business_case', targetId: row.id
        });
      });
      return { ok: true, status: 'DEPARTMENT_ACTION' };
    }
  );

  app.post(
    '/api/v1/business/cases/:id/confirm-closure',
    {
      config: { access: { kind: 'public' } },
      schema: { params: uuidParam, body: z.object({ confirmed: z.boolean(), note: z.string().trim().max(2000).optional(), receiptSecret: secretField.optional() }).strict() }
    },
    async (req) => {
      const cit = await optionalCitizen(req);
      const r = await query<{ id: string; citizen_id: string | null; receipt_hash: Buffer | null; status: string; node_id: string }>(
        pools.business,
        'SELECT id, citizen_id, receipt_hash, status, node_id FROM business.cases WHERE id = $1',
        [req.params.id]
      );
      const row = r.rows[0];
      if (!row) throw new AppError('NP-BIZ-0001', {});
      const secretOk = Boolean(req.body.receiptSecret && row.receipt_hash && row.receipt_hash.equals(sha256(req.body.receiptSecret)));
      const ownerOk = Boolean(cit && row.citizen_id === cit.citizenId && csrfOk(cit, req.headers['x-csrf-token']));
      if (!secretOk && !ownerOk) throw new AppError('NP-BIZ-0004', {});
      if (row.status !== 'RESOLVED') throw new AppError('NP-BIZ-0002', { status: row.status });

      const nextStatus = req.body.confirmed ? 'CLOSED' : 'DEPARTMENT_ACTION';
      await withTx(pools.business, async (c) => {
        await c.query(
          `UPDATE business.cases
              SET status = $2,
                  closure_confirmed = $3,
                  closed_at = CASE WHEN $3 THEN now() ELSE NULL END,
                  updated_at = now()
            WHERE id = $1`,
          [row.id, nextStatus, req.body.confirmed]
        );
        await c.query(
          `INSERT INTO business.case_events (case_id, from_status, to_status, note, actor_kind, actor_user_id)
           VALUES ($1, 'RESOLVED', $2, $3, 'BUSINESS', $4)`,
          [row.id, nextStatus, req.body.note ?? null, cit?.citizenId ?? null]
        );
        await writeAudit(c, 'business', {
          action: req.body.confirmed ? 'business.case.closed' : 'business.case.reopened',
          actorId: cit?.citizenId ?? null, featureCode: 'business.cases',
          scopePath: policy.pathOf(row.node_id).join('.'), targetType: 'business_case', targetId: row.id
        });
      });
      return { ok: true, status: nextStatus };
    }
  );

  // ===== Staff Console Business / MSME Dashboard & Triage ===================
  app.get(
    '/api/v1/business/console/dashboard',
    {
      config: { access: { kind: 'feature', feature: 'business.cases', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const { rows } = await query<{
        total: string; submitted: string; active: string; resolved: string; overdue: string; impact_inr: string | null;
      }>(
        pools.business,
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE status = 'SUBMITTED')::text AS submitted,
                COUNT(*) FILTER (WHERE status IN ('SCRUTINY','DEPARTMENT_ACTION','INSPECTION_SCHEDULED','CLARIFICATION_REQUESTED'))::text AS active,
                COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::text AS resolved,
                COUNT(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','REJECTED') AND sla_due_at < now())::text AS overdue,
                COALESCE(SUM(financial_impact_inr), 0)::text AS impact_inr
           FROM business.cases WHERE node_id = ANY($1::text[])`,
        [subtree]
      );
      const cats = await query<{ category: string; count: string; impact: string | null }>(
        pools.business,
        `SELECT category, COUNT(*)::text AS count, COALESCE(SUM(financial_impact_inr), 0)::text AS impact
           FROM business.cases WHERE node_id = ANY($1::text[]) GROUP BY category ORDER BY COUNT(*) DESC`,
        [subtree]
      );
      const s = rows[0]!;
      return {
        node: areaOf(req.query.nodeId),
        kpis: {
          total: Number(s.total),
          submitted: Number(s.submitted),
          active: Number(s.active),
          resolved: Number(s.resolved),
          overdue: Number(s.overdue),
          financialImpactTotalInr: Number(s.impact_inr ?? 0)
        },
        byCategory: cats.rows.map((r) => ({ category: r.category, count: Number(r.count), impactInr: Number(r.impact ?? 0) }))
      };
    }
  );

  app.get(
    '/api/v1/business/console/cases',
    {
      config: { access: { kind: 'feature', feature: 'business.cases', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z
          .object({
            nodeId: nodeIdField,
            status: z.enum(BUSINESS_STATUSES).optional(),
            category: z.enum(BUSINESS_CATEGORIES).optional()
          })
          .strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const params: unknown[] = [subtree];
      let where = 'WHERE node_id = ANY($1::text[])';
      if (req.query.status) {
        params.push(req.query.status);
        where += ` AND status = $${params.length}`;
      }
      if (req.query.category) {
        params.push(req.query.category);
        where += ` AND category = $${params.length}`;
      }
      const { rows } = await query<{
        id: string; reference_code: string; node_id: string; enterprise_name: string; enterprise_type: string;
        category: string; priority: string; subject: string; status: string; sla_due_at: string;
        financial_impact_inr: string | null; pin_code: string | null; created_at: string;
      }>(
        pools.business,
        `SELECT id, reference_code, node_id, enterprise_name, enterprise_type, category, priority, subject,
                status, sla_due_at, financial_impact_inr, pin_code, created_at
           FROM business.cases ${where}
          ORDER BY CASE priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END, created_at DESC
          LIMIT 200`,
        params
      );
      return {
        cases: rows.map((r) => ({
          id: r.id,
          referenceCode: r.reference_code,
          area: areaOf(r.node_id),
          enterpriseName: r.enterprise_name,
          enterpriseType: r.enterprise_type,
          category: r.category,
          priority: r.priority,
          subject: r.subject,
          status: r.status,
          slaDueAt: r.sla_due_at,
          financialImpactInr: r.financial_impact_inr ? Number(r.financial_impact_inr) : null,
          pinCode: r.pin_code,
          createdAt: r.created_at
        }))
      };
    }
  );

  app.patch(
    '/api/v1/business/console/cases/:id/transition',
    {
      config: {
        access: {
          kind: 'feature',
          feature: 'business.cases',
          action: 'update',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.business, 'SELECT node_id FROM business.cases WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-BIZ-0001', {});
            return r.rows[0].node_id;
          }
        }
      },
      schema: {
        params: uuidParam,
        body: z
          .object({
            toStatus: z.enum(BUSINESS_STATUSES),
            note: z.string().trim().max(2000).optional(),
            inspectionDate: z.string().datetime().optional(),
            clarificationPrompt: z.string().trim().max(2000).optional(),
            resolutionNote: z.string().trim().max(2000).optional()
          })
          .strict()
      }
    },
    async (req) => {
      const a = authOf(req);
      const b = req.body;
      const cur = await query<{ status: string; node_id: string }>(
        pools.business,
        'SELECT status, node_id FROM business.cases WHERE id = $1',
        [req.params.id]
      );
      const row = cur.rows[0];
      if (!row) throw new AppError('NP-BIZ-0001', {});
      const allowed = BUSINESS_TRANSITIONS[row.status] ?? [];
      if (!allowed.includes(b.toStatus)) throw new AppError('NP-BIZ-0002', { from: row.status, to: b.toStatus });

      await withTx(pools.business, async (c) => {
        await c.query(
          `UPDATE business.cases
              SET status = $2,
                  inspection_date = COALESCE($3::timestamptz, inspection_date),
                  clarification_prompt = COALESCE($4, clarification_prompt),
                  resolution_note = COALESCE($5, resolution_note),
                  resolved_at = CASE WHEN $2 = 'RESOLVED' THEN now() ELSE resolved_at END,
                  closed_at = CASE WHEN $2 = 'CLOSED' THEN now() ELSE closed_at END,
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, b.toStatus, b.inspectionDate ?? null, b.clarificationPrompt ?? null, b.resolutionNote ?? null]
        );
        await c.query(
          `INSERT INTO business.case_events (case_id, from_status, to_status, note, actor_kind, actor_user_id)
           VALUES ($1, $2, $3, $4, 'STAFF', $5)`,
          [req.params.id, row.status, b.toStatus, b.note ?? b.clarificationPrompt ?? b.resolutionNote ?? null, a.userId]
        );
        await writeAudit(c, 'business', {
          action: 'business.case.transitioned', actorId: a.userId, actorRoles: rolesOf(req),
          featureCode: 'business.cases', scopePath: policy.pathOf(row.node_id).join('.'),
          targetType: 'business_case', targetId: req.params.id,
          detail: { from: row.status, to: b.toStatus }
        });
      });
      return { ok: true, status: b.toStatus };
    }
  );
}
