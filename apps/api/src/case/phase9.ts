/**
 * Case engine Phase 9 extensions:
 *   - F57/F59/F60 Consented statutory external referrals (Lokayukta, Ombudsman, NHRC, SHRC, DLSA, CPGRAMS)
 *   - F131 External portal cross-links & match score
 *   - F130 Sensitive handling flags (POSH, MINOR, MEDICAL, WITNESS_SAFETY, DOMESTIC_VIOLENCE)
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { sha256 } from '../security/crypto.js';
import { getRole } from '@np/shared';

const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerPhase9CaseRoutes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  async function loadGrievance(id: string) {
    const r = await query<{ id: string; node_id: string; reference_code: string; subject: string; summary_scrubbed: string | null; status: string; complainant_type: string; citizen_id: string | null }>(
      pools.case,
      'SELECT id, node_id, reference_code, subject, summary_scrubbed, status, complainant_type, citizen_id FROM intake.grievances WHERE id = $1',
      [id]
    );
    if (!r.rows[0]) throw new AppError('NP-CASE-0001', { id });
    return r.rows[0];
  }

  // ===== F57/F59/F60 Consented statutory external referrals =================
  app.post(
    '/api/v1/case/grievances/:id/external-referrals',
    {
      config: { access: { kind: 'feature', feature: 'case.transfers', action: 'create', node: (req) => loadGrievance((req.params as { id: string }).id).then((g) => g.node_id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          targetBody: z.enum(['LOKAYUKTA', 'OMBUDSMAN', 'NHRC', 'SHRC', 'DLSA', 'CPGRAMS']),
          consentAt: z.string().datetime(),
          consentConfirmed: z.literal(true),
          receiptRef: z.string().trim().min(2).max(160).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const g = await loadGrievance(req.params.id);
      if (g.complainant_type === 'ANONYMOUS' || ['MERGED', 'TRANSFERRED'].includes(g.status)) {
        throw new AppError('NP-CASE-0008', { status: g.status, complainantType: g.complainant_type });
      }
      if (g.citizen_id) {
        const cRec = await query<{ granted: boolean }>(
          pools.consent,
          "SELECT granted FROM consent.records WHERE citizen_id = $1 AND purpose IN ('PARTY_CONTACT','EXTERNAL_REFERRAL') ORDER BY id DESC LIMIT 1",
          [g.citizen_id]
        );
        if (cRec.rows[0] && !cRec.rows[0].granted) throw new AppError('NP-POL-0001', { reason: 'consent_withdrawn' });
      }
      const cleanSubj = scrubPersonalData(g.subject).scrubbed;
      const packageHash = sha256(JSON.stringify({
        grievanceId: g.id, referenceCode: g.reference_code, subject: cleanSubj,
        summaryScrubbed: g.summary_scrubbed ?? '', targetBody: b.targetBody, consentAt: b.consentAt
      }));

      const id = await withTx(pools.case, async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO "case".external_referrals (grievance_id, target_body, consent_at, package_hash, receipt_ref, referred_by)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [g.id, b.targetBody, b.consentAt, packageHash, b.receiptRef ?? null, auth.userId]
        );
        await writeAudit(c, 'case', {
          action: 'case.external_referral', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.transfers',
          scopePath: policy.pathOf(g.node_id).join('.'), targetType: 'external_referral', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { grievanceId: g.id, targetBody: b.targetBody }
        });
        return ins.rows[0]!.id;
      });
      return reply.code(201).send({ id, packageHash: packageHash.toString('hex') });
    }
  );

  app.get(
    '/api/v1/case/grievances/:id/external-referrals',
    {
      config: { access: { kind: 'feature', feature: 'case.transfers', action: 'view', node: (req) => loadGrievance((req.params as { id: string }).id).then((g) => g.node_id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query<{
        id: string; target_body: string; consent_at: string; package_hash: Buffer; receipt_ref: string | null; created_at: string;
      }>(
        pools.case,
        'SELECT id, target_body, consent_at, package_hash, receipt_ref, created_at FROM "case".external_referrals WHERE grievance_id = $1 ORDER BY created_at DESC',
        [req.params.id]
      );
      return {
        referrals: r.rows.map((x) => ({
          id: x.id, targetBody: x.target_body, consentAt: x.consent_at,
          packageHash: x.package_hash.toString('hex'), receiptRef: x.receipt_ref, createdAt: x.created_at
        }))
      };
    }
  );

  // ===== F131 External portal cross-links ===================================
  app.post(
    '/api/v1/case/grievances/:id/external-links',
    {
      config: { access: { kind: 'feature', feature: 'case.transfers', action: 'create', node: (req) => loadGrievance((req.params as { id: string }).id).then((g) => g.node_id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          portal: z.string().trim().min(2).max(60),
          externalRef: z.string().trim().min(2).max(160),
          matchScore: z.number().min(0).max(1).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const g = await loadGrievance(req.params.id);
      const id = await withTx(pools.case, async (c) => {
        const up = await c.query<{ id: string }>(
          `INSERT INTO "case".external_links (grievance_id, portal, external_ref, match_score, confirmed_by)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (grievance_id, portal, external_ref) DO UPDATE SET match_score = COALESCE(EXCLUDED.match_score, "case".external_links.match_score), confirmed_by = EXCLUDED.confirmed_by
           RETURNING id`,
          [g.id, b.portal, b.externalRef, b.matchScore ?? null, auth.userId]
        );
        await writeAudit(c, 'case', {
          action: 'case.external_link', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.transfers',
          scopePath: policy.pathOf(g.node_id).join('.'), targetType: 'external_link', targetId: up.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { grievanceId: g.id, portal: b.portal, externalRef: b.externalRef }
        });
        return up.rows[0]!.id;
      });
      return reply.code(201).send({ id });
    }
  );

  app.get(
    '/api/v1/case/grievances/:id/external-links',
    {
      config: { access: { kind: 'feature', feature: 'case.transfers', action: 'view', node: (req) => loadGrievance((req.params as { id: string }).id).then((g) => g.node_id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query<{ id: string; portal: string; external_ref: string; match_score: string | null; created_at: string }>(
        pools.case,
        'SELECT id, portal, external_ref, match_score::text, created_at FROM "case".external_links WHERE grievance_id = $1 ORDER BY created_at DESC',
        [req.params.id]
      );
      return {
        links: r.rows.map((l) => ({
          id: l.id, portal: l.portal, externalRef: l.external_ref,
          matchScore: l.match_score === null ? null : Number(l.match_score), createdAt: l.created_at
        }))
      };
    }
  );

  // ===== F130 Sensitive handling flags ======================================
  app.post(
    '/api/v1/case/grievances/:id/sensitive-flags',
    {
      config: { access: { kind: 'feature', feature: 'case.assignments', action: 'update', node: (req) => loadGrievance((req.params as { id: string }).id).then((g) => g.node_id) } },
      schema: {
        params: uuidParam,
        body: z.object({
          kind: z.enum(['POSH', 'MINOR', 'MEDICAL', 'WITNESS_SAFETY', 'DOMESTIC_VIOLENCE']),
          routedToRole: z.string().trim().min(2).max(60),
          privacyLevel: z.enum(['RESTRICTED', 'SEALED']).default('RESTRICTED')
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      if (!getRole(b.routedToRole)) {
        const cr = await query(pools.platform, 'SELECT 1 FROM platform.custom_roles WHERE code = $1 AND active', [b.routedToRole]);
        if (!cr.rowCount) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'routedToRole', message: 'unknown role code' }] });
      }
      const g = await loadGrievance(req.params.id);
      await withTx(pools.case, async (c) => {
        await c.query(
          `INSERT INTO "case".sensitive_flags (grievance_id, kind, routed_to_role, privacy_level, flagged_by)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (grievance_id) DO UPDATE SET kind = $2, routed_to_role = $3, privacy_level = $4, flagged_by = $5`,
          [g.id, b.kind, b.routedToRole, b.privacyLevel, auth.userId]
        );
        await writeAudit(c, 'case', {
          action: 'case.sensitive_flag', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'case.assignments',
          scopePath: policy.pathOf(g.node_id).join('.'), targetType: 'grievance', targetId: g.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { kind: b.kind, privacyLevel: b.privacyLevel, routedToRole: b.routedToRole }
        });
      });
      return { grievanceId: g.id, kind: b.kind, privacyLevel: b.privacyLevel, routedToRole: b.routedToRole };
    }
  );

  app.get(
    '/api/v1/case/grievances/:id/sensitive-flags',
    {
      config: { access: { kind: 'feature', feature: 'case.assignments', action: 'view', node: (req) => loadGrievance((req.params as { id: string }).id).then((g) => g.node_id) } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const r = await query<{ grievance_id: string; kind: string; routed_to_role: string; privacy_level: string; created_at: string }>(
        pools.case,
        'SELECT grievance_id, kind, routed_to_role, privacy_level, created_at FROM "case".sensitive_flags WHERE grievance_id = $1',
        [req.params.id]
      );
      return {
        flag: r.rows[0]
          ? {
              grievanceId: r.rows[0].grievance_id, kind: r.rows[0].kind,
              routedToRole: r.rows[0].routed_to_role, privacyLevel: r.rows[0].privacy_level, createdAt: r.rows[0].created_at
            }
          : null
      };
    }
  );
}
