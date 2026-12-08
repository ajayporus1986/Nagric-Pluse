/**
 * Public works, contractors, milestones, geo-inspections, DLP & dual-control
 * penalties/debarment (`works`, Phase 8, spec F61–F64 / F126).
 *
 *   GET  /api/v1/public/works?nodeId=
 *   GET  /api/v1/public/works/:id
 *   GET  /api/v1/public/contractors/:id
 *   POST /api/v1/works/contractors
 *   POST /api/v1/works/contracts
 *   POST /api/v1/works/contracts/:id/milestones
 *   POST /api/v1/works/contracts/:id/inspections
 *   POST /api/v1/works/contracts/:id/defect-links
 *   POST /api/v1/works/contracts/:id/penalties
 *   POST /api/v1/works/penalties/:id/approve
 *   POST /api/v1/works/contractors/:id/debar
 *   POST /api/v1/works/debarments/:id/approve
 *   POST /api/v1/works/contractors/:id/replies
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { recordScope } from '../http/scope.js';
import { citizenLookupKey, encryptField, lookupHash } from '../security/crypto.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

/**
 * Public-facing provenance fields for one contract row.
 *
 * The seeded and `sync-portals`-generated contracts are invented but were
 * stamped with real portal URLs (gem.gov.in, omms.nic.in, egramswaraj.gov.in)
 * and a fresh `last_synced_at`, which reads as "this came from the government's
 * own procurement portal moments ago". For a demo row that claim is false, so
 * the source link and sync time are withheld and the portal name is returned
 * prefixed, alongside an explicit `isDemo` flag and a bilingual label. Real
 * rows are returned exactly as before.
 */
function demoProvenance(w: { is_demo: boolean; source_portal: string | null; source_url: string | null; last_synced_at?: string | null }) {
  if (!w.is_demo) {
    return {
      isDemo: false,
      sourcePortal: w.source_portal,
      sourceUrl: w.source_url,
      ...(w.last_synced_at === undefined ? {} : { lastSyncedAt: w.last_synced_at }),
      demoLabelEn: null as string | null,
      demoLabelHi: null as string | null
    };
  }
  return {
    isDemo: true,
    sourcePortal: w.source_portal === null ? null : `DEMO:${w.source_portal}`,
    // Deliberately dropped: a demo row was never fetched from this portal.
    sourceUrl: null as string | null,
    ...(w.last_synced_at === undefined ? {} : { lastSyncedAt: null as string | null }),
    demoLabelEn: 'DEMO DATA — invented contract, not synced from any government portal',
    demoLabelHi: 'डेमो डेटा — कल्पित अनुबंध, किसी सरकारी पोर्टल से सिंक नहीं'
  };
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
}

export function registerWorksRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring, cfg } = deps;

  /**
   * The area a contractor belongs to, for `config.access.node`. Sanctions are
   * authorised against the CONTRACTOR's area, never the caller's own — a
   * debarment proposed or approved from outside that area is exactly the
   * cross-scope write this guard exists to refuse.
   */
  async function nodeOfContractor(contractorId: string): Promise<string | null> {
    const r = await query<{ primary_node_id: string | null }>(
      pools.works, 'SELECT primary_node_id FROM works.contractors WHERE id = $1', [contractorId]
    );
    return r.rows[0]?.primary_node_id ?? null;
  }
  /** The contractor area behind a proposed debarment. */
  async function nodeOfDebarment(debarmentId: string): Promise<string | null> {
    const r = await query<{ contractor_id: string }>(
      pools.works, 'SELECT contractor_id FROM works.debarments WHERE id = $1', [debarmentId]
    );
    const cid = r.rows[0]?.contractor_id;
    return cid ? nodeOfContractor(cid) : null;
  }
  const contractorParamScope = recordScope(policy, (req) => nodeOfContractor((req.params as { id: string }).id));
  const hmacKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);

  async function contractNode(contractId: string): Promise<string> {
    const r = await query<{ node_id: string }>(pools.works, 'SELECT node_id FROM works.contracts WHERE id = $1', [contractId]);
    if (!r.rows[0]) throw new AppError('NP-WORKS-0001', { id: contractId });
    return r.rows[0].node_id;
  }

  async function penaltyNode(penaltyId: string): Promise<string> {
    const r = await query<{ node_id: string }>(
      pools.works, 'SELECT c.node_id FROM works.penalties p JOIN works.contracts c ON c.id = p.contract_id WHERE p.id = $1', [penaltyId]
    );
    if (!r.rows[0]) throw new AppError('NP-WORKS-0001', { penaltyId });
    return r.rows[0].node_id;
  }

  app.get(
    '/api/v1/public/works',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; contract_number: string; title_en: string; title_hi: string; node_id: string;
        contractor_id: string; contractor_name: string; contractor_status: string; contractor_grade: string;
        value_inr: string; awarded_on: string; completed_on: string | null; dlp_months: number;
        fund_source: string | null; fund_ref: string | null; source_portal: string | null;
        source_url: string | null; last_synced_at: string | null; site_lat: string | null; site_lng: string | null; status: string; is_demo: boolean;
      }>(
        pools.works,
        `SELECT w.id, w.contract_number, w.title_en, w.title_hi, w.node_id, w.contractor_id,
                c.legal_name AS contractor_name, c.status AS contractor_status, c.grade AS contractor_grade,
                w.value_inr::text, w.awarded_on::text, w.completed_on::text, w.dlp_months, w.fund_source, w.fund_ref,
                w.source_portal, w.source_url, w.last_synced_at, w.site_lat::text, w.site_lng::text, w.status, w.is_demo
           FROM works.contracts w JOIN works.contractors c ON c.id = w.contractor_id
          WHERE w.node_id = ANY($1::text[]) ORDER BY w.created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        provenance: {
          demoWorks: r.rows.filter((w) => w.is_demo).length,
          noteEn: 'A work marked isDemo is demonstration data. It was not synced from any government portal, so its source link and sync time are withheld rather than implying a real procurement record.',
          noteHi: 'isDemo चिह्नित कार्य प्रदर्शन (डेमो) डेटा है। यह किसी सरकारी पोर्टल से सिंक नहीं हुआ, इसलिए इसका स्रोत लिंक और सिंक समय नहीं दिखाया जाता।'
        },
        works: r.rows.map((w) => ({
          id: w.id, contractNumber: w.contract_number, titleEn: w.title_en, titleHi: w.title_hi, nodeId: w.node_id,
          contractorId: w.contractor_id, contractorName: w.contractor_name, contractorStatus: w.contractor_status, contractorGrade: w.contractor_grade,
          valueInr: Number(w.value_inr), awardedOn: w.awarded_on, completedOn: w.completed_on,
          dlpMonths: w.dlp_months, fundSource: w.fund_source, fundRef: w.fund_ref,
          ...demoProvenance(w),
          siteLat: w.site_lat === null ? null : Number(w.site_lat), siteLng: w.site_lng === null ? null : Number(w.site_lng), status: w.status
        }))
      };
    }
  );

  app.get(
    '/api/v1/public/works/:id',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const wRes = await query<{
        id: string; contract_number: string; title_en: string; title_hi: string; node_id: string;
        contractor_id: string; contractor_name: string; value_inr: string; awarded_on: string; completed_on: string | null;
        dlp_months: number; fund_source: string | null; fund_ref: string | null; source_portal: string | null;
        source_url: string | null; site_lat: string | null; site_lng: string | null; status: string;
        is_demo: boolean; last_synced_at: string | null;
      }>(
        pools.works,
        `SELECT w.id, w.contract_number, w.title_en, w.title_hi, w.node_id, w.contractor_id,
                c.legal_name AS contractor_name, w.value_inr::text, w.awarded_on::text, w.completed_on::text,
                w.dlp_months, w.fund_source, w.fund_ref, w.source_portal, w.source_url, w.site_lat::text, w.site_lng::text, w.status,
                w.is_demo, w.last_synced_at
           FROM works.contracts w JOIN works.contractors c ON c.id = w.contractor_id WHERE w.id = $1`,
        [req.params.id]
      );
      if (!wRes.rows[0]) throw new AppError('NP-WORKS-0001', { id: req.params.id });
      const [milestones, inspections, defects] = await Promise.all([
        query<{ id: string; name: string; due_on: string; claimed_pct: number; paid_amount: string }>(
          pools.works, 'SELECT id, name, due_on::text, claimed_pct, paid_amount::text FROM works.milestones WHERE contract_id = $1 ORDER BY due_on', [req.params.id]
        ),
        query<{ id: string; inspected_at: string; distance_m: number | null; progress_pct: number; grade: string; notes: string }>(
          pools.works, 'SELECT id, inspected_at, distance_m, progress_pct, grade, notes FROM works.inspections WHERE contract_id = $1 ORDER BY inspected_at DESC LIMIT 50', [req.params.id]
        ),
        query<{ grievance_id: string; within_dlp: boolean }>(
          pools.works, 'SELECT grievance_id, within_dlp FROM works.defect_links WHERE contract_id = $1', [req.params.id]
        )
      ]);
      const w = wRes.rows[0];
      return {
        work: {
          id: w.id, contractNumber: w.contract_number, titleEn: w.title_en, titleHi: w.title_hi, nodeId: w.node_id,
          contractorId: w.contractor_id, contractorName: w.contractor_name, valueInr: Number(w.value_inr),
          awardedOn: w.awarded_on, completedOn: w.completed_on, dlpMonths: w.dlp_months,
          fundSource: w.fund_source, fundRef: w.fund_ref,
          ...demoProvenance(w),
          siteLat: w.site_lat === null ? null : Number(w.site_lat), siteLng: w.site_lng === null ? null : Number(w.site_lng), status: w.status
        },
        milestones: milestones.rows.map((m) => ({ id: m.id, name: m.name, dueOn: m.due_on, claimedPct: m.claimed_pct, paidAmount: Number(m.paid_amount) })),
        inspections: inspections.rows.map((i) => ({ id: i.id, inspectedAt: i.inspected_at, distanceM: i.distance_m, progressPct: i.progress_pct, grade: i.grade, notes: i.notes })),
        defects: defects.rows.map((d) => ({ grievanceId: d.grievance_id, withinDlp: d.within_dlp }))
      };
    }
  );

  app.get(
    '/api/v1/public/contractors',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; legal_name: string; grade: string; status: string; registration_no: string | null;
        cin_gst_masked: string | null; years_active: number | null; contracts_n: string; total_val: string;
        penalties_inr: string; active_debar_n: string; is_demo: boolean;
      }>(
        pools.works,
        `SELECT c.id, c.legal_name, c.grade, c.status, c.registration_no, c.cin_gst_masked, c.years_active, c.is_demo,
                COUNT(DISTINCT w.id)::text AS contracts_n,
                COALESCE(SUM(DISTINCT w.value_inr), 0)::text AS total_val,
                COALESCE((SELECT SUM(p.amount_inr) FROM works.penalties p JOIN works.contracts wc ON wc.id = p.contract_id WHERE wc.contractor_id = c.id AND p.status = 'APPROVED'), 0)::text AS penalties_inr,
                (SELECT COUNT(*) FROM works.debarments d WHERE d.contractor_id = c.id AND d.status = 'ACTIVE')::text AS active_debar_n
           FROM works.contractors c
           LEFT JOIN works.contracts w ON w.contractor_id = c.id
          WHERE w.node_id = ANY($1::text[]) OR c.primary_node_id = ANY($1::text[])
          GROUP BY c.id
          ORDER BY COUNT(DISTINCT w.id) DESC, c.legal_name ASC
          LIMIT 200`,
        [subtree]
      );
      return {
        contractors: r.rows.map((c) => ({
          id: c.id, legalName: c.legal_name, grade: c.grade, status: c.status,
          registrationNo: c.registration_no, cinGstMasked: c.cin_gst_masked, yearsActive: c.years_active ?? 5,
          contractsCount: Number(c.contracts_n), totalValueInr: Number(c.total_val),
          approvedPenaltiesInr: Number(c.penalties_inr), activeDebarments: Number(c.active_debar_n),
          isDemo: c.is_demo,
          demoLabelEn: c.is_demo ? 'DEMO DATA — invented contractor, not a real registered firm' : null,
          demoLabelHi: c.is_demo ? 'डेमो डेटा — कल्पित ठेकेदार, वास्तविक पंजीकृत फर्म नहीं' : null
        }))
      };
    }
  );

  app.get(
    '/api/v1/public/contractors/:id',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam } },
    async (req) => {
      const c = await query<{
        id: string; legal_name: string; grade: string; status: string;
        registration_no: string | null; cin_gst_masked: string | null; years_active: number | null;
      }>(
        pools.works,
        'SELECT id, legal_name, grade, status, registration_no, cin_gst_masked, years_active FROM works.contractors WHERE id = $1',
        [req.params.id]
      );
      if (!c.rows[0]) throw new AppError('NP-WORKS-0001', { contractorId: req.params.id });
      const [contracts, penalties, debarments, replies] = await Promise.all([
        query<{
          id: string; contract_number: string; title_en: string; title_hi: string; node_id: string;
          value_inr: string; awarded_on: string; dlp_months: number; source_portal: string | null; status: string;
        }>(
          pools.works,
          `SELECT id, contract_number, title_en, title_hi, node_id, value_inr::text, awarded_on::text, dlp_months, source_portal, status
             FROM works.contracts WHERE contractor_id = $1 ORDER BY awarded_on DESC LIMIT 100`,
          [req.params.id]
        ),
        query<{ id: string; contract_id: string; clause_ref: string; amount_inr: string; order_ref: string | null; status: string; created_at: string }>(
          pools.works,
          `SELECT p.id, p.contract_id, p.clause_ref, p.amount_inr::text, p.order_ref, p.status, p.created_at
             FROM works.penalties p JOIN works.contracts wc ON wc.id = p.contract_id WHERE wc.contractor_id = $1 ORDER BY p.created_at DESC`,
          [req.params.id]
        ),
        query<{ id: string; order_ref: string; effective_from: string; effective_to: string; status: string }>(
          pools.works,
          'SELECT id, order_ref, effective_from::text, effective_to::text, status FROM works.debarments WHERE contractor_id = $1 ORDER BY effective_from DESC',
          [req.params.id]
        ),
        query<{ id: string; subject_kind: string; subject_id: string; body: string; created_at: string }>(
          pools.works, 'SELECT id, subject_kind, subject_id, body, created_at FROM works.contractor_replies WHERE contractor_id = $1 ORDER BY created_at DESC LIMIT 50', [req.params.id]
        )
      ]);
      const ctr = c.rows[0];
      return {
        contractor: {
          id: ctr.id, legalName: ctr.legal_name, grade: ctr.grade, status: ctr.status,
          registrationNo: ctr.registration_no, cinGstMasked: ctr.cin_gst_masked, yearsActive: ctr.years_active ?? 5
        },
        contracts: contracts.rows.map((w) => ({
          id: w.id, contractNumber: w.contract_number, titleEn: w.title_en, titleHi: w.title_hi, nodeId: w.node_id,
          valueInr: Number(w.value_inr), awardedOn: w.awarded_on, dlpMonths: w.dlp_months, sourcePortal: w.source_portal, status: w.status
        })),
        penalties: penalties.rows.map((p) => ({
          id: p.id, contractId: p.contract_id, clauseRef: p.clause_ref, amountInr: Number(p.amount_inr),
          orderRef: p.order_ref, status: p.status, createdAt: p.created_at
        })),
        debarments: debarments.rows.map((d) => ({
          id: d.id, orderRef: d.order_ref, effectiveFrom: d.effective_from, effectiveTo: d.effective_to, status: d.status
        })),
        replies: replies.rows.map((r) => ({ id: r.id, subjectKind: r.subject_kind, subjectId: r.subject_id, body: r.body, createdAt: r.created_at }))
      };
    }
  );

  app.post(
    '/api/v1/works/contractors',
    {
      config: { access: { kind: 'feature', feature: 'works.contracts', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          legalName: z.string().trim().min(2).max(300),
          pan: z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/).optional(),
          gstin: z.string().regex(/^[0-9]{2}[A-Z0-9]{13}$/).optional(),
          phone: z.string().regex(/^\d{10}$/).optional(),
          grade: z.string().trim().max(40).default('CLASS_A')
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const panHash = b.pan ? lookupHash(hmacKey, 'works:pan', b.pan) : null;
      const gstHash = b.gstin ? lookupHash(hmacKey, 'works:gstin', b.gstin) : null;
      const phoneHash = b.phone ? lookupHash(hmacKey, 'works:phone', b.phone) : null;
      const id = await withTx(pools.works, async (c) => {
        const ins = await c.query<{ id: string }>(
          // `nodeId` was validated and authorised against, and used for the
          // audit scope path, but never stored: every contractor registered
          // through this route had primary_node_id NULL. That silently dropped
          // them from the area-filtered listings further up this file (which
          // select on `c.primary_node_id = ANY(...)`), and it left the sanction
          // routes with no area of their own to authorise against.
          `INSERT INTO works.contractors (legal_name, pan_hash, pan_enc, gstin_hash, gstin_enc, phone_hash, grade, primary_node_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [
            b.legalName, panHash, b.pan ? encryptField(ring, b.pan, `works.pan:${b.legalName}`) : null,
            gstHash, b.gstin ? encryptField(ring, b.gstin, `works.gstin:${b.legalName}`) : null,
            phoneHash, b.grade, b.nodeId, auth.userId
          ]
        );
        const cid = ins.rows[0]!.id;
        if (phoneHash) {
          const dupPhone = await c.query<{ id: string }>('SELECT id FROM works.contractors WHERE phone_hash = $1 AND id <> $2 LIMIT 1', [phoneHash, cid]);
          if (dupPhone.rows[0]) {
            await c.query(
              'INSERT INTO works.identity_flags (contractor_id, matched_contractor_id, reason) VALUES ($1,$2,$3)',
              [cid, dupPhone.rows[0].id, 'shared_phone_hash']
            );
          }
        }
        await writeAudit(c, 'works', {
          action: 'works.contractor.registered', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.contracts',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'contractor', targetId: cid,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { grade: b.grade }
        });
        return cid;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/works/contracts',
    {
      config: { access: { kind: 'feature', feature: 'works.contracts', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          contractNumber: z.string().trim().min(3).max(120),
          titleEn: z.string().trim().min(3).max(300),
          titleHi: z.string().trim().min(3).max(300),
          entityId: z.string().uuid().optional(),
          contractorId: z.string().uuid(),
          valueInr: z.number().min(0),
          awardedOn: z.string().date(),
          completedOn: z.string().date().optional(),
          dlpMonths: z.number().int().min(0).max(120).default(12),
          fundSource: z.string().trim().max(120).optional(),
          fundRef: z.string().trim().max(120).optional(),
          siteLat: z.number().min(-90).max(90).optional(),
          siteLng: z.number().min(-180).max(180).optional(),
          sourceRef: z.string().trim().min(2).max(300)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.works, async (c) => {
        const ctr = await c.query<{ status: string }>('SELECT status FROM works.contractors WHERE id = $1 FOR UPDATE', [b.contractorId]);
        if (!ctr.rows[0]) throw new AppError('NP-WORKS-0001', { contractorId: b.contractorId });
        if (ctr.rows[0].status === 'DEBARRED' || ctr.rows[0].status === 'SUSPENDED') throw new AppError('NP-WORKS-0002', { contractorId: b.contractorId });

        const ins = await c.query<{ id: string }>(
          `INSERT INTO works.contracts
             (contract_number, title_en, title_hi, entity_id, node_id, contractor_id, value_inr, awarded_on, completed_on, dlp_months, fund_source, fund_ref, site_lat, site_lng, source_ref)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [
            b.contractNumber, b.titleEn, b.titleHi, b.entityId ?? null, b.nodeId, b.contractorId, b.valueInr,
            b.awardedOn, b.completedOn ?? null, b.dlpMonths, b.fundSource ?? null, b.fundRef ?? null,
            b.siteLat ?? null, b.siteLng ?? null, b.sourceRef
          ]
        );
        await writeAudit(c, 'works', {
          action: 'works.work_published', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.contracts',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'work_contract', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { contractNumber: b.contractNumber, fundSource: b.fundSource ?? null }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/works/contracts/:id/milestones',
    {
      config: { access: { kind: 'feature', feature: 'works.contracts', action: 'update', node: (req) => contractNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({ name: z.string().min(2).max(200), dueOn: z.string().date(), claimedPct: z.number().int().min(0).max(100), paidAmount: z.number().min(0), sourceRef: z.string().min(2).max(200) }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.works, async (c) => {
        const nodeId = await contractNode(req.params.id);
        const r = await c.query<{ id: string }>(
          'INSERT INTO works.milestones (contract_id, name, due_on, claimed_pct, paid_amount, source_ref) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [req.params.id, b.name, b.dueOn, b.claimedPct, b.paidAmount, b.sourceRef]
        );
        await writeAudit(c, 'works', {
          action: 'works.milestone.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.contracts',
          scopePath: policy.pathOf(nodeId).join('.'), targetType: 'work_milestone', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/works/contracts/:id/inspections',
    {
      config: { access: { kind: 'feature', feature: 'works.inspections', action: 'create', node: (req) => contractNode((req.params as { id: string }).id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          lat: z.number().min(-90).max(90).optional(),
          lng: z.number().min(-180).max(180).optional(),
          progressPct: z.number().int().min(0).max(100),
          grade: z.enum(['SATISFACTORY', 'MINOR_DEFECT', 'SUBSTANDARD', 'STOP_WORK']),
          notes: z.string().trim().min(3).max(2000)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.works, async (c) => {
        const w = await c.query<{ node_id: string; site_lat: string | null; site_lng: string | null }>(
          'SELECT node_id, site_lat::text, site_lng::text FROM works.contracts WHERE id = $1',
          [req.params.id]
        );
        if (!w.rows[0]) throw new AppError('NP-WORKS-0001', { id: req.params.id });
        const distanceM =
          b.lat !== undefined && b.lng !== undefined && w.rows[0].site_lat !== null && w.rows[0].site_lng !== null
            ? haversineMeters(b.lat, b.lng, Number(w.rows[0].site_lat), Number(w.rows[0].site_lng))
            : null;
        const ins = await c.query<{ id: string }>(
          `INSERT INTO works.inspections (contract_id, inspector_id, lat, lng, distance_m, progress_pct, grade, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [req.params.id, auth.userId, b.lat ?? null, b.lng ?? null, distanceM, b.progressPct, b.grade, b.notes]
        );
        await writeAudit(c, 'works', {
          action: 'works.inspection.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.inspections',
          scopePath: policy.pathOf(w.rows[0].node_id).join('.'), targetType: 'work_inspection', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { grade: b.grade, distanceM }
        });
        return { id: ins.rows[0]!.id, distanceM };
      });
      void reply.status(201);
      return out;
    }
  );

  app.post(
    '/api/v1/works/contracts/:id/defect-links',
    {
      config: { access: { kind: 'feature', feature: 'works.contracts', action: 'update', node: (req) => contractNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ grievanceId: z.string().uuid() }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const out = await withTx(pools.works, async (c) => {
        const w = await c.query<{ node_id: string; completed_on: string | null; dlp_months: number }>('SELECT node_id, completed_on::text, dlp_months FROM works.contracts WHERE id = $1', [req.params.id]);
        if (!w.rows[0]) throw new AppError('NP-WORKS-0001', { id: req.params.id });
        const g = await c.query<{ created_at: string }>('SELECT created_at FROM intake.grievances WHERE id = $1', [req.body.grievanceId]);
        if (!g.rows[0]) throw new AppError('NP-INTAKE-0001', { id: req.body.grievanceId });
        let withinDlp = false;
        if (w.rows[0].completed_on) {
          const comp = new Date(w.rows[0].completed_on);
          const dlpEnd = new Date(comp);
          dlpEnd.setUTCMonth(dlpEnd.getUTCMonth() + w.rows[0].dlp_months);
          const gMs = new Date(g.rows[0].created_at).getTime();
          withinDlp = gMs >= comp.getTime() && gMs <= dlpEnd.getTime();
        }
        await c.query(
          `INSERT INTO works.defect_links (contract_id, grievance_id, linked_by, within_dlp) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [req.params.id, req.body.grievanceId, auth.userId, withinDlp]
        );
        await writeAudit(c, 'works', {
          action: 'works.defect_linked', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.contracts',
          scopePath: policy.pathOf(w.rows[0].node_id).join('.'), targetType: 'work_contract', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { grievanceId: req.body.grievanceId, withinDlp }
        });
        return { withinDlp };
      });
      void reply.status(201);
      return out;
    }
  );

  app.post(
    '/api/v1/works/contracts/:id/penalties',
    {
      config: { access: { kind: 'feature', feature: 'works.sanctions', action: 'create', node: (req) => contractNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ clauseRef: z.string().min(2).max(120), amountInr: z.number().min(0), orderRef: z.string().max(120).optional() }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const id = await withTx(pools.works, async (c) => {
        const nodeId = await contractNode(req.params.id);
        const r = await c.query<{ id: string }>(
          'INSERT INTO works.penalties (contract_id, clause_ref, amount_inr, proposed_by, order_ref) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [req.params.id, req.body.clauseRef, req.body.amountInr, auth.userId, req.body.orderRef ?? null]
        );
        await writeAudit(c, 'works', {
          action: 'works.penalty.proposed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.sanctions',
          scopePath: policy.pathOf(nodeId).join('.'), targetType: 'work_penalty', targetId: r.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { amountInr: req.body.amountInr }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'PROPOSED' };
    }
  );

  app.post(
    '/api/v1/works/penalties/:id/approve',
    {
      config: { access: { kind: 'feature', feature: 'works.sanctions', action: 'approve', node: (req) => penaltyNode((req.params as { id: string }).id) } },
      schema: { params: uuidParam, body: z.object({ orderRef: z.string().min(2).max(120) }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.works, async (c) => {
        const p = await c.query<{ proposed_by: string; status: string; node_id: string }>(
          'SELECT p.proposed_by, p.status, c.node_id FROM works.penalties p JOIN works.contracts c ON c.id = p.contract_id WHERE p.id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!p.rows[0]) throw new AppError('NP-WORKS-0001', { penaltyId: req.params.id });
        if (p.rows[0].status !== 'PROPOSED' || p.rows[0].proposed_by === auth.userId) throw new AppError('NP-WORKS-0003', {});
        await c.query("UPDATE works.penalties SET status = 'APPROVED', approved_by = $2, order_ref = $3 WHERE id = $1", [req.params.id, auth.userId, req.body.orderRef]);
        await writeAudit(c, 'works', {
          action: 'works.penalty.approved', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.sanctions',
          scopePath: policy.pathOf(p.rows[0].node_id).join('.'), targetType: 'work_penalty', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { orderRef: req.body.orderRef }
        });
        return { ok: true, status: 'APPROVED' };
      });
    }
  );

  app.post(
    '/api/v1/works/contractors/:id/debar',
    {
      config: { access: { kind: 'feature', feature: 'works.sanctions', action: 'create', node: contractorParamScope } },
      schema: { params: uuidParam, body: z.object({ orderRef: z.string().min(2).max(120), effectiveTo: z.string().date() }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const id = await withTx(pools.works, async (c) => {
        const ctr = await c.query('SELECT 1 FROM works.contractors WHERE id = $1', [req.params.id]);
        if (!ctr.rowCount) throw new AppError('NP-WORKS-0001', { contractorId: req.params.id });
        const r = await c.query<{ id: string }>(
          'INSERT INTO works.debarments (contractor_id, order_ref, effective_to, proposed_by) VALUES ($1,$2,$3,$4) RETURNING id',
          [req.params.id, req.body.orderRef, req.body.effectiveTo, auth.userId]
        );
        await writeAudit(c, 'works', {
          action: 'works.debarment.proposed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.sanctions',
          targetType: 'contractor', targetId: req.params.id, decision: req.decision?.decision ?? null, ip: req.ip, detail: { orderRef: req.body.orderRef }
        });
        return r.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'PROPOSED' };
    }
  );

  app.post(
    '/api/v1/works/debarments/:id/approve',
    {
      config: { access: { kind: 'feature', feature: 'works.sanctions', action: 'approve', node: recordScope(policy, (req) => nodeOfDebarment((req.params as { id: string }).id)) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      return withTx(pools.works, async (c) => {
        const d = await c.query<{ contractor_id: string; proposed_by: string; status: string }>(
          'SELECT contractor_id, proposed_by, status FROM works.debarments WHERE id = $1 FOR UPDATE', [req.params.id]
        );
        if (!d.rows[0]) throw new AppError('NP-WORKS-0001', { debarmentId: req.params.id });
        if (d.rows[0].status !== 'PROPOSED' || d.rows[0].proposed_by === auth.userId) throw new AppError('NP-WORKS-0003', {});
        await c.query("UPDATE works.debarments SET status = 'ACTIVE', approved_by = $2 WHERE id = $1", [req.params.id, auth.userId]);
        await c.query("UPDATE works.contractors SET status = 'DEBARRED' WHERE id = $1", [d.rows[0].contractor_id]);
        await writeAudit(c, 'works', {
          action: 'works.contractor.debarred', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.sanctions',
          targetType: 'contractor', targetId: d.rows[0].contractor_id, decision: req.decision?.decision ?? null, ip: req.ip
        });
        return { ok: true, status: 'ACTIVE' };
      });
    }
  );

  app.post(
    '/api/v1/works/contractors/:id/replies',
    {
      config: { access: { kind: 'feature', feature: 'works.contracts', action: 'update', node: contractorParamScope } },
      schema: { params: uuidParam, body: z.object({ subjectKind: z.string().min(2).max(60), subjectId: z.string().uuid(), body: z.string().min(3).max(4000) }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const r = await query<{ id: string }>(
        pools.works,
        'INSERT INTO works.contractor_replies (contractor_id, subject_kind, subject_id, body, posted_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [req.params.id, req.body.subjectKind, req.body.subjectId, req.body.body, auth.userId]
      );
      void reply.status(201);
      return { id: r.rows[0]!.id };
    }
  );

  app.post(
    '/api/v1/works/sync-portals',
    {
      config: { access: { kind: 'feature', feature: 'works.contracts', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          portals: z.array(z.enum(['EGRAMSWARAJ', 'PMGSY_OMMAS', 'GEM_CPP', 'STATE_PWD'])).min(1).default(['EGRAMSWARAJ', 'GEM_CPP', 'STATE_PWD'])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const n = policy.node(b.nodeId);
      const portalCatalog: Record<string, { url: string; contractor: string; reg: string; contractNumPrefix: string; titleEn: string; titleHi: string; fund: string; value: number }> = {
        EGRAMSWARAJ: {
          url: 'https://egramswaraj.gov.in',
          contractor: `Panchayat Nirman Sahakari Samiti (${n.nameEn})`,
          reg: 'REG-EGS-UP-2026-412',
          contractNumPrefix: 'EGS',
          titleEn: `e-GramSwaraj GP CC Drain & Panchayat Bhawan Solar Roof (${n.nameEn})`,
          titleHi: `ई-ग्रामस्वराज ग्राम पंचायत सीसी नाली एवं सोलर छत कार्य (${n.nameHi})`,
          fund: '15th Finance Commission & e-GramSwaraj',
          value: 1450000
        },
        PMGSY_OMMAS: {
          url: 'https://omms.nic.in',
          contractor: 'Ganga Yamuna InfraBuild Pvt Ltd',
          reg: 'PMGSY-CLASSA-UP-882',
          contractNumPrefix: 'PMGSY',
          titleEn: `PMGSY All-Weather BT Village Link Road Strengthening (${n.nameEn})`,
          titleHi: `पीएमजीएसवाई ग्रामीण संपर्क मार्ग सुदृढ़ीकरण (${n.nameHi})`,
          fund: 'PMGSY Phase-III MoRD',
          value: 6850000
        },
        GEM_CPP: {
          url: 'https://gem.gov.in',
          contractor: 'Apex Civic Telemetry & Pump Equipments LLP',
          reg: 'GEM-SELLER-09AACFA7812',
          contractNumPrefix: 'GEM',
          titleEn: `GeM Smart SCADA Pump Telemetry & Streetlight Control Panel (${n.nameEn})`,
          titleHi: `जेम (GeM) स्मार्ट जल पंप व स्ट्रीटलाइट पैनल (${n.nameHi})`,
          fund: 'AMRUT 2.0 / GeM Rate Contract',
          value: 2980000
        },
        STATE_PWD: {
          url: 'https://etender.up.nic.in',
          contractor: 'Yamuna Urban Roads & Drainage LLP',
          reg: 'PWD-UP-B-2024-910',
          contractNumPrefix: 'PWD',
          titleEn: `State PWD Culvert Safety Barrier & Junction Thermoplastic (${n.nameEn})`,
          titleHi: `लोक निर्माण विभाग पुलिया सुरक्षा एवं सड़क चिन्हांकन (${n.nameHi})`,
          fund: 'State Road Safety Fund',
          value: 4120000
        }
      };

      const res = await withTx(pools.works, async (c) => {
        let upserted = 0;
        const syncedContracts: string[] = [];
        for (const portal of b.portals) {
          const item = portalCatalog[portal]!;
          const existingCtr = await c.query<{ id: string }>('SELECT id FROM works.contractors WHERE legal_name = $1 LIMIT 1', [item.contractor]);
          // `portalCatalog` above is a hardcoded fiction, not a live portal fetch: no
          // connector runs, no HTTP call is made and the contractor names, registration
          // numbers and values are invented. Everything it writes is therefore stamped
          // is_demo = true so the public read paths withhold the portal URL and sync
          // time instead of implying these records came from gem.gov.in and friends.
          const ctrId = existingCtr.rows[0]?.id ?? (
            await c.query<{ id: string }>(
              `INSERT INTO works.contractors (legal_name, grade, registration_no, primary_node_id, years_active, created_by, is_demo)
               VALUES ($1, 'CLASS_A', $2, $3, 7, $4, true) RETURNING id`,
              [item.contractor, item.reg, b.nodeId, auth.userId]
            )
          ).rows[0]!.id;
          const cNum = `${item.contractNumPrefix}-${b.nodeId}-2026`;
          await c.query(
            `INSERT INTO works.contracts
               (contract_number, title_en, title_hi, node_id, contractor_id, value_inr, awarded_on, dlp_months, fund_source, source_portal, source_url, last_synced_at, site_lat, site_lng, source_ref, status, is_demo)
             VALUES ($1,$2,$3,$4,$5,$6,CURRENT_DATE - 30,24,$7,$8,$9,now(),28.5355,77.3910,$1,'IN_PROGRESS',true)
             ON CONFLICT (contract_number) DO UPDATE SET last_synced_at = now(), source_portal = $8, source_url = $9, is_demo = true`,
            [cNum, item.titleEn, item.titleHi, b.nodeId, ctrId, item.value, item.fund, portal, item.url]
          );
          upserted++;
          syncedContracts.push(cNum);
        }
        const run = await c.query<{ id: string }>(
          `INSERT INTO works.portal_sync_runs (portal_code, node_id, records_upserted, status, source_url, synced_by)
           VALUES ($1,$2,$3,'COMPLETED',$4,$5) RETURNING id`,
          [b.portals.join(','), b.nodeId, upserted, 'https://data.gov.in', auth.userId]
        );
        await writeAudit(c, 'works', {
          action: 'works.portals.synced', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'works.contracts',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'portal_sync', targetId: run.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { portals: b.portals, upserted }
        });
        return { syncRunId: run.rows[0]!.id, recordsUpserted: upserted, syncedContracts };
      });
      void reply.status(201);
      return res;
    }
  );
}
