/**
 * Citizen Judiciary Dashboard, Court Directory, Lok Adalat & Legal Aid Desk
 * (`judiciary` schema).
 *
 * Covers the Supreme Court, High Courts, District & Sessions Courts, Consumer
 * Commissions, Family Courts, Commercial Courts, Gram Nyayalayas, Lok Adalats,
 * and NALSA/SLSA/DLSA Legal Aid (15100), plus Nagrik Pulse statutory appeals KPIs.
 *
 *   GET  /api/v1/judiciary/dashboard?nodeId=     courts directory, pendency/disposal stats, Lok Adalat & statutory appeals
 *   POST /api/v1/judiciary/requests              file Legal Aid / e-Courts / Certified Copy / Court Infra request
 *   GET  /api/v1/judiciary/requests/lookup       track request by referenceCode (`JUD-...`)
 *   GET  /api/v1/judiciary/console/requests      staff / DLSA desk queue
 *   PATCH /api/v1/judiciary/console/requests/:id/status  update DLSA / court admin request status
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
import { randomToken, safeEqual, sha256 } from '../security/crypto.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const refCodeField = z.string().regex(/^JUD-[A-Za-z0-9_]{1,64}-\d{6,}$/);
/** The 256-bit tracking receipt returned once when the request was filed. */
const secretField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const LEGAL_REQUEST_TYPES = [
  'FREE_LEGAL_AID_DLSA', 'LOK_ADALAT_REFERRAL', 'CERTIFIED_COPY_DELAY',
  'ECOURTS_FILING_HELP', 'COURT_INFRASTRUCTURE', 'VICTIM_COMPENSATION_BNS'
] as const;

export const LEGAL_REQUEST_STATUSES = [
  'SUBMITTED', 'DLSA_REVIEW', 'PANEL_LAWYER_ASSIGNED', 'SCHEDULED', 'RESOLVED', 'CLOSED'
] as const;

export function registerJudiciaryRoutes(app: App, deps: AppDeps): void {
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

  function areaOf(nodeId: string) {
    const n = policy.node(nodeId);
    return { id: n.id, nameEn: n.nameEn, nameHi: n.nameHi, level: n.level };
  }

  app.get(
    '/api/v1/judiciary/dashboard',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const ids = [...new Set([...policy.pathOf(req.query.nodeId), ...policy.subtree(req.query.nodeId, 1000)])];
      const courtsRes = await query<{
        id: string; node_id: string; court_tier: string; code: string; name_en: string; name_hi: string;
        complex_address: string | null; helpline: string | null; ecourts_url: string | null;
        pending_civil: number; pending_criminal: number; disposed_last_12m: number;
        oldest_pending_years: number; next_lok_adalat: string | null; is_demo: boolean;
      }>(
        pools.judiciary,
        `SELECT id, node_id, court_tier, code, name_en, name_hi, complex_address, helpline, ecourts_url,
                pending_civil, pending_criminal, disposed_last_12m, oldest_pending_years, next_lok_adalat::text, is_demo
           FROM judiciary.courts
          WHERE active AND node_id = ANY($1::text[])
          ORDER BY CASE court_tier
            WHEN 'SUPREME_COURT' THEN 0 WHEN 'HIGH_COURT' THEN 1 WHEN 'DISTRICT_SESSIONS' THEN 2
            WHEN 'LOK_ADALAT' THEN 3 WHEN 'LEGAL_SERVICES_AUTHORITY' THEN 4 ELSE 5 END, name_en
          LIMIT 250`,
        [ids]
      );
      const statutoryAppealsRes = await query<{ total: string; decided: string; pending: string }>(
        pools.judiciary,
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE status = 'DECIDED')::text AS decided,
                COUNT(*) FILTER (WHERE status <> 'DECIDED')::text AS pending
           FROM appeal.appeals WHERE routed_node_id = ANY($1::text[])`,
        [ids]
      );
      const reqsRes = await query<{ total: string; resolved: string }>(
        pools.judiciary,
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE status IN ('RESOLVED','CLOSED','SCHEDULED'))::text AS resolved
           FROM judiciary.legal_requests WHERE node_id = ANY($1::text[])`,
        [ids]
      );

      // Pendency and disposal figures on a demo row are invented, and this is a
      // CITIZEN-facing dashboard: summing them into a clearance rate would present
      // fiction as an official court statistic. They are therefore counted into a
      // separate, explicitly-labelled `demoKpis` block, and the headline `kpis`
      // are computed from verified rows only. In a pure demo pod the headline
      // numbers are zero and `demoKpis` carries the testable figures, so every
      // flow stays exercisable without anything being passed off as real.
      let sumCivil = 0;
      let sumCriminal = 0;
      let sumDisposed = 0;
      let demoCivil = 0;
      let demoCriminal = 0;
      let demoDisposed = 0;
      let demoCourts = 0;
      for (const c of courtsRes.rows) {
        if (c.is_demo) {
          demoCourts += 1;
          demoCivil += c.pending_civil;
          demoCriminal += c.pending_criminal;
          demoDisposed += c.disposed_last_12m;
          continue;
        }
        sumCivil += c.pending_civil;
        sumCriminal += c.pending_criminal;
        sumDisposed += c.disposed_last_12m;
      }
      const clearance = (civil: number, criminal: number, disposed: number) =>
        civil + criminal > 0 ? Math.round((disposed * 100) / (civil + criminal + disposed)) : 0;
      const sa = statutoryAppealsRes.rows[0]!;
      const lr = reqsRes.rows[0]!;
      return {
        node: areaOf(req.query.nodeId),
        provenance: {
          demoCourts,
          demoRowsExcludedFromKpis: demoCourts > 0,
          noteEn: 'Court pendency figures are shown only for courts whose statistics are verified. Courts marked isDemo carry invented demonstration figures, counted separately under demoKpis and never in the headline figures.',
          noteHi: 'न्यायालय लंबित आँकड़े केवल सत्यापित आँकड़ों वाले न्यायालयों के लिए दिखाए जाते हैं। isDemo चिह्नित न्यायालयों में कल्पित प्रदर्शन आँकड़े हैं, जो demoKpis में अलग गिने जाते हैं और मुख्य आँकड़ों में कभी नहीं।'
        },
        demoKpis: {
          courtsCount: demoCourts,
          pendingCivil: demoCivil,
          pendingCriminal: demoCriminal,
          disposedLast12m: demoDisposed,
          clearanceRatePct: clearance(demoCivil, demoCriminal, demoDisposed)
        },
        kpis: {
          courtsCount: courtsRes.rows.length - demoCourts,
          pendingCivil: sumCivil,
          pendingCriminal: sumCriminal,
          disposedLast12m: sumDisposed,
          clearanceRatePct: clearance(sumCivil, sumCriminal, sumDisposed),
          statutoryAppealsTotal: Number(sa.total),
          statutoryAppealsDecided: Number(sa.decided),
          statutoryAppealsPending: Number(sa.pending),
          legalAidRequestsTotal: Number(lr.total),
          legalAidResolved: Number(lr.resolved)
        },
        courts: courtsRes.rows.map((c) => ({
          id: c.id,
          area: areaOf(c.node_id),
          courtTier: c.court_tier,
          code: c.code,
          nameEn: c.name_en,
          nameHi: c.name_hi,
          complexAddress: c.complex_address,
          helpline: c.helpline,
          ecourtsUrl: c.ecourts_url,
          pendingCivil: c.pending_civil,
          pendingCriminal: c.pending_criminal,
          disposedLast12m: c.disposed_last_12m,
          oldestPendingYears: c.oldest_pending_years,
          nextLokAdalat: c.next_lok_adalat,
          // Unmistakable per-row provenance: the court may be real, these numbers are not.
          isDemo: c.is_demo,
          statsLabelEn: c.is_demo ? 'DEMO DATA — invented figures, not an official court statistic' : null,
          statsLabelHi: c.is_demo ? 'डेमो डेटा — कल्पित आँकड़े, आधिकारिक न्यायालय आँकड़ा नहीं' : null
        }))
      };
    }
  );

  app.post(
    '/api/v1/judiciary/requests',
    {
      config: { access: { kind: 'public' } },
      schema: {
        body: z
          .object({
            nodeId: nodeIdField,
            courtId: z.string().uuid().optional(),
            requestType: z.enum(LEGAL_REQUEST_TYPES),
            caseCnrNumber: z.string().trim().max(32).optional(),
            subject: z.string().trim().min(3).max(300),
            description: z.string().trim().min(5).max(4000),
            pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
            addressLine: z.string().trim().max(500).optional(),
            locale: z.enum(['hi', 'en']).default('hi')
          })
          .strict()
      }
    },
    async (req, reply) => {
      const b = req.body;
      policy.node(b.nodeId);
      const cit = await optionalCitizen(req);
      if (cit && !csrfValid(cit.token, typeof req.headers['x-csrf-token'] === 'string' ? req.headers['x-csrf-token'] : undefined)) throw new AppError('NP-CSRF-0001', {});
      await moduleRateLimit(pools.judiciary, 'judiciary', ipBucket(ipKey, 'jud-req', req.ip), 20, 3600);

      const receiptSecret = randomToken();
      const created = await withTx(pools.judiciary, async (c) => {
        if (b.courtId) {
          const found = await c.query('SELECT 1 FROM judiciary.courts WHERE id = $1 AND active', [b.courtId]);
          if (!found.rowCount) throw new AppError('NP-JUD-0001', {});
        }
        const seq = await c.query<{ nextval: string }>('SELECT nextval($1)', ['judiciary.request_seq']);
        const referenceCode = `JUD-${b.nodeId}-${seq.rows[0]!.nextval.padStart(6, '0')}`;
        const r = await c.query<{ id: string }>(
          `INSERT INTO judiciary.legal_requests
             (reference_code, node_id, court_id, citizen_id, request_type, case_cnr_number, subject, description, pin_code, address_line, receipt_hash, locale)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [
            referenceCode, b.nodeId, b.courtId ?? null, cit?.citizenId ?? null,
            b.requestType, b.caseCnrNumber ?? null, b.subject, b.description,
            b.pinCode ?? null, b.addressLine ?? null, sha256(receiptSecret), b.locale
          ]
        );
        await writeAudit(c, 'judiciary', {
          action: 'judiciary.legal_request.created', actorId: cit?.citizenId ?? null, featureCode: 'judiciary.portal',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'judiciary_legal_request', targetId: r.rows[0]!.id,
          detail: { requestType: b.requestType }
        });
        return { id: r.rows[0]!.id, referenceCode };
      });
      void reply.status(201);
      return { id: created.id, referenceCode: created.referenceCode, receiptSecret };
    }
  );

  /**
   * Tracking by reference code, with the receipt the applicant was given.
   *
   * This was the worst of the three enumerable lookups: no rate limit at all,
   * one zero-padded sequence for the reference code, and a `case_cnr_number` in
   * the answer — the national court identifier, which resolves to a named case
   * with named parties on eCourts. Walking the sequence linked people to their
   * legal-aid applications and their court matters.
   */
  app.get(
    '/api/v1/judiciary/requests/lookup',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ referenceCode: refCodeField, secret: secretField }).strict() }
    },
    async (req) => {
      await moduleRateLimit(pools.judiciary, 'judiciary', ipBucket(ipKey, 'jud-lu', req.ip), 60, 600);
      const r = await query<{
        id: string; reference_code: string; node_id: string; request_type: string;
        case_cnr_number: string | null; subject: string; status: string; note: string | null; created_at: string;
        receipt_hash: Buffer | null;
      }>(
        pools.judiciary,
        `SELECT id, reference_code, node_id, request_type, case_cnr_number, subject, status, note, created_at, receipt_hash
           FROM judiciary.legal_requests WHERE reference_code = $1`,
        [req.query.referenceCode]
      );
      const row = r.rows[0];
      if (!row || !row.receipt_hash || !safeEqual(row.receipt_hash, sha256(req.query.secret))) {
        throw new AppError('NP-SEC-0002', {});
      }
      return {
        id: row.id,
        referenceCode: row.reference_code,
        area: areaOf(row.node_id),
        requestType: row.request_type,
        caseCnrNumber: row.case_cnr_number,
        subject: row.subject,
        status: row.status,
        note: row.note,
        createdAt: row.created_at
      };
    }
  );

  app.get(
    '/api/v1/judiciary/console/requests',
    {
      config: { access: { kind: 'feature', feature: 'judiciary.portal', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const { rows } = await query<{
        id: string; reference_code: string; node_id: string; request_type: string;
        case_cnr_number: string | null; subject: string; description: string; status: string; note: string | null; created_at: string;
      }>(
        pools.judiciary,
        `SELECT id, reference_code, node_id, request_type, case_cnr_number, subject, description, status, note, created_at
           FROM judiciary.legal_requests WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        requests: rows.map((r) => ({
          id: r.id, referenceCode: r.reference_code, area: areaOf(r.node_id), requestType: r.request_type,
          caseCnrNumber: r.case_cnr_number, subject: r.subject, description: r.description, status: r.status, note: r.note, createdAt: r.created_at
        }))
      };
    }
  );

  app.patch(
    '/api/v1/judiciary/console/requests/:id/status',
    {
      config: {
        access: {
          kind: 'feature',
          feature: 'judiciary.portal',
          action: 'update',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.judiciary, 'SELECT node_id FROM judiciary.legal_requests WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-JUD-0001', {});
            return r.rows[0].node_id;
          }
        }
      },
      schema: {
        params: uuidParam,
        body: z.object({ toStatus: z.enum(LEGAL_REQUEST_STATUSES), note: z.string().trim().max(2000).optional() }).strict()
      }
    },
    async (req) => {
      const a = authOf(req);
      const cur = await query<{ status: string; node_id: string }>(pools.judiciary, 'SELECT status, node_id FROM judiciary.legal_requests WHERE id = $1', [req.params.id]);
      const row = cur.rows[0];
      if (!row) throw new AppError('NP-JUD-0001', {});
      await withTx(pools.judiciary, async (c) => {
        await c.query(
          'UPDATE judiciary.legal_requests SET status = $2, note = COALESCE($3, note), updated_at = now() WHERE id = $1',
          [req.params.id, req.body.toStatus, req.body.note ?? null]
        );
        await writeAudit(c, 'judiciary', {
          action: 'judiciary.legal_request.updated', actorId: a.userId, actorRoles: rolesOf(req),
          featureCode: 'judiciary.portal', scopePath: policy.pathOf(row.node_id).join('.'),
          targetType: 'judiciary_legal_request', targetId: req.params.id,
          detail: { from: row.status, to: req.body.toStatus }
        });
      });
      return { ok: true, status: req.body.toStatus };
    }
  );
}
