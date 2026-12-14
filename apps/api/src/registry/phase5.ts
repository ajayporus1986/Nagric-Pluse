/**
 * Registry, Phase 5:
 *
 *   PUT   /registry/services/:id/template      F06 documents, fees, how to apply, with citation
 *   GET   /public/services/:id/guide           F06 "what do I need": template + time limit + who decides + appeals
 *   PATCH /registry/offices/:id/charter        F17/F109 timings, grievance officer post, official email, CPGRAMS org, state portal, RTI PIO post
 *   GET   /public/offices?nodeId=              offices with their participation level (F107)
 *   GET   /public/offices/:id/charter          F17 the citizen charter page (posts by title, never by name)
 *   POST  /registry/offices/:id/claim          F110 an officer of the office claims its inbox
 *   GET   /registry/office-claims?nodeId=      pending claims for verification
 *   POST  /registry/office-claims/:id/decide   a district officer verifies (office moves to L2) or rejects
 *   GET   /public/localities?nodeId=           F96 localities under a ward or village
 *
 * Levels L3/L4 (integration) and any move back down go through the quorum
 * change request OFFICE_PARTICIPATION_SET; a verified claim moves an office
 * from L0/L1 to L2 directly, because the spec's point is that a willing
 * office can start answering the same week.
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { scrubPersonalData } from '../intake/scrub.js';
import type { App, AppDeps } from '../http/app.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const docList = z.array(z.string().trim().min(1).max(300)).max(40);

export function registerRegistryPhase5Routes(app: App, deps: AppDeps): void {
  const { pools, policy } = deps;

  const nodeOf = (table: 'services' | 'offices') => async (req: FastifyRequest): Promise<string> => {
    const { id } = req.params as { id: string };
    const r = await query<{ node_id: string }>(pools.registry, `SELECT node_id FROM registry.${table} WHERE id = $1 AND active`, [id]);
    if (!r.rows[0]) throw new AppError(table === 'services' ? 'NP-REG-0003' : 'NP-REG-0001', { id });
    return r.rows[0].node_id;
  };

  // ===== F06 ==================================================================
  app.put(
    '/api/v1/registry/services/:id/template',
    {
      config: { access: { kind: 'feature', feature: 'registry.services', action: 'update', node: nodeOf('services') } },
      schema: {
        params: uuidParam,
        body: z.object({
          documentsEn: docList, documentsHi: docList,
          feeEn: z.string().trim().max(300).nullable(), feeHi: z.string().trim().max(300).nullable(),
          howToApplyEn: z.string().trim().max(2000).nullable(), howToApplyHi: z.string().trim().max(2000).nullable(),
          citation: z.string().trim().min(3).max(500)
        }).strict()
      }
    },
    async (req) => {
      const b = req.body;
      const auth = req.auth!;
      const node = await nodeOf('services')(req);
      await withTx(pools.registry, async (c) => {
        await c.query(
          `INSERT INTO registry.service_templates (service_id, documents_en, documents_hi, fee_en, fee_hi, how_to_apply_en, how_to_apply_hi, citation, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (service_id) DO UPDATE SET documents_en = $2, documents_hi = $3, fee_en = $4, fee_hi = $5, how_to_apply_en = $6, how_to_apply_hi = $7,
             citation = $8, updated_by = $9, updated_at = now()`,
          [req.params.id, JSON.stringify(b.documentsEn), JSON.stringify(b.documentsHi), b.feeEn, b.feeHi, b.howToApplyEn, b.howToApplyHi, b.citation, auth.userId]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.service.template_set', actorId: auth.userId, featureCode: 'registry.services', scopePath: policy.pathOf(node).join('.'),
          targetType: 'service', targetId: req.params.id, ip: req.ip, detail: { citation: b.citation, documents: b.documentsEn.length }
        });
      });
      return { ok: true };
    }
  );

  app.get('/api/v1/public/services/:id/guide', { config: { access: { kind: 'public' } }, schema: { params: uuidParam } }, async (req) => {
    const r = await query<{
      id: string; node_id: string; name_en: string; name_hi: string; department_en: string; department_hi: string; sla_days: number; source_act_en: string; source_act_hi: string;
      source_act_verified: boolean; is_demo: boolean;
      do_en: string | null; do_hi: string | null; fa_en: string | null; fa_hi: string | null; second_en: string | null; second_hi: string | null;
      documents_en: string[] | null; documents_hi: string[] | null; fee_en: string | null; fee_hi: string | null; how_en: string | null; how_hi: string | null; citation: string | null;
    }>(
      pools.intake,
      `SELECT s.id, s.node_id, s.name_en, s.name_hi, s.department_en, s.department_hi, s.sla_days, s.source_act_en, s.source_act_hi,
              s.source_act_verified, s.is_demo,
              d.title_en AS do_en, d.title_hi AS do_hi, f.title_en AS fa_en, f.title_hi AS fa_hi,
              s.second_appellate_authority_en AS second_en, s.second_appellate_authority_hi AS second_hi,
              t.documents_en, t.documents_hi, t.fee_en, t.fee_hi, t.how_to_apply_en AS how_en, t.how_to_apply_hi AS how_hi, t.citation
         FROM registry.services s
         LEFT JOIN registry.posts d ON d.id = s.designated_officer_post_id
         LEFT JOIN registry.posts f ON f.id = s.first_appeal_officer_post_id
         LEFT JOIN registry.service_templates t ON t.service_id = s.id
        WHERE s.id = $1 AND s.active`,
      [req.params.id]
    );
    const s = r.rows[0];
    if (!s) throw new AppError('NP-REG-0003', { id: req.params.id });
    const [rule, docs] = await Promise.all([
      query<{ first_appeal_window_days: number; first_appeal_decision_days: number; second_appeal_window_days: number; source_reference: string }>(
        pools.appeal, 'SELECT first_appeal_window_days, first_appeal_decision_days, second_appeal_window_days, source_reference FROM appeal.service_rules WHERE service_id = $1', [s.id]
      ),
      query(
        pools.registry,
        `SELECT id, doc_code AS "docCode", version_no AS "versionNo", title_en AS "titleEn", title_hi AS "titleHi",
                category, format, description_en AS "descriptionEn", external_url AS "externalUrl",
                file_id AS "fileId", sample_pii_scrubbed AS "samplePiiScrubbed", published_at AS "publishedAt"
           FROM registry.service_documents WHERE service_id = $1 AND status = 'PUBLISHED' ORDER BY category, version_no DESC`,
        [s.id]
      )
    ]);
    return {
      id: s.id, nameEn: s.name_en, nameHi: s.name_hi, departmentEn: s.department_en, departmentHi: s.department_hi,
      slaDays: s.sla_days, actEn: s.source_act_en, actHi: s.source_act_hi,
      // A citizen reading this guide must be able to tell a confirmed statutory
      // deadline from a seeded placeholder (see 0055_demo_provenance.sql).
      actVerified: s.source_act_verified, isDemo: s.is_demo,
      decidedBy: s.do_en ? { en: s.do_en, hi: s.do_hi } : null,
      firstAppealTo: s.fa_en ? { en: s.fa_en, hi: s.fa_hi } : null,
      secondAppealTo: s.second_en ? { en: s.second_en, hi: s.second_hi } : null,
      documents: docs.rows,
      template: s.citation
        ? { documentsEn: s.documents_en ?? [], documentsHi: s.documents_hi ?? [], feeEn: s.fee_en, feeHi: s.fee_hi, howToApplyEn: s.how_en, howToApplyHi: s.how_hi, citation: s.citation }
        : null,
      appeal: rule.rows[0]
        ? { firstWindowDays: rule.rows[0].first_appeal_window_days, firstDecisionDays: rule.rows[0].first_appeal_decision_days, secondWindowDays: rule.rows[0].second_appeal_window_days, sourceReference: rule.rows[0].source_reference }
        : null
    };
  });

  // ===== F06b Centralized Service Document Repository =======================
  app.get(
    '/api/v1/registry/services/:id/documents',
    { config: { access: { kind: 'feature', feature: 'registry.services', action: 'view', node: nodeOf('services') } }, schema: { params: uuidParam } },
    async (req) => {
      const r = await query(
        pools.registry,
        `SELECT id, doc_code AS "docCode", version_no AS "versionNo", title_en AS "titleEn", title_hi AS "titleHi",
                category, format, description_en AS "descriptionEn", description_hi AS "descriptionHi",
                external_url AS "externalUrl", file_id AS "fileId", sample_pii_scrubbed AS "samplePiiScrubbed",
                status, published_at AS "publishedAt", archived_at AS "archivedAt"
           FROM registry.service_documents WHERE service_id = $1 ORDER BY doc_code, version_no DESC`,
        [req.params.id]
      );
      return { documents: r.rows };
    }
  );

  app.post(
    '/api/v1/registry/services/:id/documents',
    {
      config: { access: { kind: 'feature', feature: 'registry.services', action: 'update', node: nodeOf('services') } },
      schema: {
        params: uuidParam,
        body: z.object({
          docCode: z.string().regex(/^[A-Z0-9_-]{3,60}$/),
          titleEn: z.string().trim().min(2).max(240),
          titleHi: z.string().trim().min(2).max(240),
          category: z.enum(['APPLICATION_FORM', 'CHECKLIST', 'WORKFLOW', 'ELIGIBILITY_CRITERIA', 'FEE_STRUCTURE', 'STATUTORY_ACT', 'SAMPLE_FORM', 'CIRCULAR', 'FAQ']),
          format: z.enum(['PDF', 'DOCX', 'XLSX', 'HTML', 'LINK']).default('PDF'),
          descriptionEn: z.string().trim().max(2000).optional(),
          descriptionHi: z.string().trim().max(2000).optional(),
          externalUrl: z.string().url().max(500).optional(),
          fileId: z.string().uuid().optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = req.auth!;
      const b = req.body;
      const node = await nodeOf('services')(req);
      // Automatically scrub any personal data in sample form descriptions before publishing
      const safeDescEn = b.descriptionEn ? scrubPersonalData(b.descriptionEn).scrubbed : null;
      const safeDescHi = b.descriptionHi ? scrubPersonalData(b.descriptionHi).scrubbed : null;

      const doc = await withTx(pools.registry, async (c) => {
        const ver = await c.query<{ next: number }>('SELECT COALESCE(MAX(version_no), 0) + 1 AS next FROM registry.service_documents WHERE service_id = $1 AND doc_code = $2', [req.params.id, b.docCode]);
        const nextVer = ver.rows[0]!.next;
        await c.query(`UPDATE registry.service_documents SET status = 'ARCHIVED', archived_at = now() WHERE service_id = $1 AND doc_code = $2 AND status = 'PUBLISHED'`, [req.params.id, b.docCode]);
        const ins = await c.query<{ id: string }>(
          `INSERT INTO registry.service_documents
             (service_id, node_id, version_no, doc_code, title_en, title_hi, category, format, description_en, description_hi, file_id, external_url, sample_pii_scrubbed, status, published_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,'PUBLISHED',$13) RETURNING id`,
          [req.params.id, node, nextVer, b.docCode, b.titleEn, b.titleHi, b.category, b.format, safeDescEn, safeDescHi, b.fileId ?? null, b.externalUrl ?? null, auth.userId]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.service_document.published', actorId: auth.userId, featureCode: 'registry.services', scopePath: policy.pathOf(node).join('.'),
          targetType: 'service_document', targetId: ins.rows[0]!.id, ip: req.ip, detail: { serviceId: req.params.id, docCode: b.docCode, versionNo: nextVer }
        });
        return { id: ins.rows[0]!.id, versionNo: nextVer };
      });
      void reply.status(201);
      return doc;
    }
  );

  // ===== F34 geofence radius, center & supervisor exceptions =================
  app.put(
    '/api/v1/registry/services/:id/geofence',
    {
      config: { access: { kind: 'feature', feature: 'registry.services', action: 'update', node: nodeOf('services') } },
      schema: {
        params: uuidParam,
        body: z.object({
          radiusM: z.number().int().min(10).max(50000).nullable(),
          enforce: z.boolean().optional(),
          centerLat: z.number().min(-90).max(90).nullable().optional(),
          centerLng: z.number().min(-180).max(180).nullable().optional(),
          allowException: z.boolean().optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = req.auth!;
      const b = req.body;
      const node = await nodeOf('services')(req);
      await withTx(pools.registry, async (c) => {
        await c.query(
          `UPDATE registry.services
              SET geofence_radius_m = $2,
                  geofence_enforce = COALESCE($3, geofence_enforce),
                  geofence_center_lat = COALESCE($4, geofence_center_lat),
                  geofence_center_lng = COALESCE($5, geofence_center_lng),
                  geofence_allow_exception = COALESCE($6, geofence_allow_exception),
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, b.radiusM, b.enforce ?? null, b.centerLat ?? null, b.centerLng ?? null, b.allowException ?? null]
        );
        await writeAudit(c, 'registry', {
          action: 'registry.service.geofence_set', actorId: auth.userId, featureCode: 'registry.services', scopePath: policy.pathOf(node).join('.'),
          targetType: 'service', targetId: req.params.id, ip: req.ip, detail: b
        });
      });
      return b;
    }
  );

  app.get(
    '/api/v1/registry/geofence-events',
    {
      config: { access: { kind: 'feature', feature: 'registry.services', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query(
        pools.registry,
        `SELECT id, grievance_id AS "grievanceId", service_id AS "serviceId", node_id AS "nodeId", officer_id AS "officerId",
                radius_m AS "radiusM", distance_m AS "distanceM", within_geofence AS "withinGeofence",
                exception_requested AS "exceptionRequested", exception_reason AS "exceptionReason",
                exception_status AS "exceptionStatus", decision_note AS "decisionNote", created_at AS "createdAt"
           FROM registry.closure_geofence_events WHERE node_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 100`,
        [subtree]
      );
      return { events: r.rows };
    }
  );

  app.post(
    '/api/v1/registry/geofence-events/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'registry.services', action: 'update', node: () => policy.rootId() } },
      schema: { params: uuidParam, body: z.object({ approve: z.boolean(), note: z.string().trim().min(3).max(500) }).strict() }
    },
    async (req) => {
      const auth = req.auth!;
      const b = req.body;
      await withTx(pools.registry, async (c) => {
        const up = await c.query<{ node_id: string }>(
          `UPDATE registry.closure_geofence_events SET exception_status = $2, approved_by = $3, approved_at = now(), decision_note = $4 WHERE id = $1 RETURNING node_id`,
          [req.params.id, b.approve ? 'APPROVED' : 'REJECTED', auth.userId, b.note]
        );
        if (!up.rows[0]) throw new AppError('NP-REG-0001', { id: req.params.id });
        await writeAudit(c, 'registry', {
          action: 'registry.geofence_exception.decided', actorId: auth.userId, featureCode: 'registry.services',
          scopePath: policy.pathOf(up.rows[0].node_id).join('.'), targetType: 'closure_geofence_event', targetId: req.params.id, ip: req.ip, detail: b
        });
      });
      return { ok: true, status: b.approve ? 'APPROVED' : 'REJECTED' };
    }
  );

  // ===== F17 / F109 office details ============================================
  app.patch(
    '/api/v1/registry/offices/:id/charter',
    {
      config: { access: { kind: 'feature', feature: 'registry.offices', action: 'update', node: nodeOf('offices') } },
      schema: {
        params: uuidParam,
        body: z.object({
          timingsEn: z.string().trim().max(300).nullable().optional(), timingsHi: z.string().trim().max(300).nullable().optional(),
          grievanceOfficerPostId: z.string().uuid().nullable().optional(), rtiPioPostId: z.string().uuid().nullable().optional(),
          officialEmail: z.string().email().max(200).nullable().optional(), cpgramsOrg: z.string().trim().max(200).nullable().optional(),
          statePortalUrl: z.string().url().startsWith('https://').max(500).nullable().optional()
        }).strict()
      }
    },
    async (req) => {
      const b = req.body;
      const auth = req.auth!;
      for (const postId of [b.grievanceOfficerPostId, b.rtiPioPostId]) {
        if (!postId) continue;
        const p = await query(pools.registry, 'SELECT 1 FROM registry.posts WHERE id = $1 AND office_id = $2 AND active', [postId, req.params.id]);
        if (!p.rowCount) throw new AppError('NP-VAL-0001', {}, { fields: [{ path: 'postId', message: 'post must belong to this office' }] });
      }
      const cols: [string, unknown][] = [
        ['timings_en', b.timingsEn], ['timings_hi', b.timingsHi], ['grievance_officer_post_id', b.grievanceOfficerPostId], ['rti_pio_post_id', b.rtiPioPostId],
        ['official_email', b.officialEmail], ['cpgrams_org', b.cpgramsOrg], ['state_portal_url', b.statePortalUrl]
      ];
      const set = cols.filter(([, v]) => v !== undefined);
      if (!set.length) return { ok: true };
      await withTx(pools.registry, async (c) => {
        const r = await c.query<{ node_id: string }>(
          `UPDATE registry.offices SET ${set.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 AND active RETURNING node_id`,
          [req.params.id, ...set.map(([, v]) => v)]
        );
        if (!r.rows[0]) throw new AppError('NP-REG-0001', { id: req.params.id });
        await writeAudit(c, 'registry', {
          action: 'registry.office.charter_updated', actorId: auth.userId, featureCode: 'registry.offices', scopePath: policy.pathOf(r.rows[0].node_id).join('.'),
          targetType: 'office', targetId: req.params.id, ip: req.ip, detail: { changed: set.map(([k]) => k) }
        });
      });
      return { ok: true };
    }
  );

  app.get(
    '/api/v1/public/offices',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const r = await query<{ id: string; node_id: string; name_en: string; name_hi: string; department_en: string; department_hi: string; participation_level: string }>(
        pools.intake,
        `SELECT id, node_id, name_en, name_hi, department_en, department_hi, participation_level FROM registry.offices
          WHERE active AND node_id = ANY($1::text[]) ORDER BY name_en LIMIT 500`,
        [policy.subtree(req.query.nodeId, 5000)]
      );
      return { offices: r.rows.map((o) => ({ id: o.id, nodeId: o.node_id, nameEn: o.name_en, nameHi: o.name_hi, departmentEn: o.department_en, departmentHi: o.department_hi, participationLevel: o.participation_level })) };
    }
  );

  app.get('/api/v1/public/offices/:id/charter', { config: { access: { kind: 'public' } }, schema: { params: uuidParam } }, async (req) => {
    const o = await query<{
      id: string; node_id: string; name_en: string; name_hi: string; department_en: string; department_hi: string; address_en: string | null; address_hi: string | null; phone: string | null;
      timings_en: string | null; timings_hi: string | null; participation_level: string; go_en: string | null; go_hi: string | null; official_email: string | null;
    }>(
      pools.intake,
      `SELECT o.id, o.node_id, o.name_en, o.name_hi, o.department_en, o.department_hi, o.address_en, o.address_hi, o.phone, o.timings_en, o.timings_hi,
              o.participation_level, o.official_email, g.title_en AS go_en, g.title_hi AS go_hi
         FROM registry.offices o LEFT JOIN registry.posts g ON g.id = o.grievance_officer_post_id WHERE o.id = $1 AND o.active`,
      [req.params.id]
    );
    const off = o.rows[0];
    if (!off) throw new AppError('NP-REG-0001', { id: req.params.id });
    const posts = await query<{ title_en: string; title_hi: string; filled: boolean }>(
      pools.intake,
      `SELECT p.title_en, p.title_hi, EXISTS (SELECT 1 FROM registry.post_holders h WHERE h.post_id = p.id AND h.assigned_from <= CURRENT_DATE AND (h.assigned_to IS NULL OR h.assigned_to >= CURRENT_DATE)) AS filled
         FROM registry.posts p WHERE p.office_id = $1 AND p.active ORDER BY p.title_en`,
      [off.id]
    );
    // Services this office's area is covered by: notified at its node or any ancestor, same department.
    const svc = await query<{ id: string; name_en: string; name_hi: string; sla_days: number; has_template: boolean }>(
      pools.intake,
      `SELECT s.id, s.name_en, s.name_hi, s.sla_days, EXISTS (SELECT 1 FROM registry.service_templates t WHERE t.service_id = s.id) AS has_template
         FROM registry.services s WHERE s.active AND s.node_id = ANY($1::text[]) AND lower(s.department_en) = lower($2) ORDER BY s.name_en`,
      [policy.pathOf(off.node_id), off.department_en]
    );
    const hist = await query<{ from_level: string; to_level: string; created_at: string; note: string | null }>(
      pools.intake, 'SELECT from_level, to_level, created_at, note FROM registry.participation_history WHERE office_id = $1 ORDER BY id', [off.id]
    );
    const n = policy.node(off.node_id);
    return {
      id: off.id, nameEn: off.name_en, nameHi: off.name_hi, departmentEn: off.department_en, departmentHi: off.department_hi,
      area: { id: n.id, nameEn: n.nameEn, nameHi: n.nameHi },
      addressEn: off.address_en, addressHi: off.address_hi, phone: off.phone, timingsEn: off.timings_en, timingsHi: off.timings_hi, officialEmail: off.official_email,
      grievanceOfficer: off.go_en ? { en: off.go_en, hi: off.go_hi } : null,
      participationLevel: off.participation_level,
      participationHistory: hist.rows.map((h) => ({ from: h.from_level, to: h.to_level, at: h.created_at, note: h.note })),
      posts: posts.rows.map((p) => ({ titleEn: p.title_en, titleHi: p.title_hi, filled: p.filled })),
      services: svc.rows.map((s) => ({ id: s.id, nameEn: s.name_en, nameHi: s.name_hi, slaDays: s.sla_days, hasGuide: s.has_template })),
      fileUrl: `/citizen/#file`, charterUrl: `/citizen/#office-${off.id}`
    };
  });

  // ===== F110 office claims ===================================================
  app.post(
    '/api/v1/registry/offices/:id/claim',
    {
      config: { access: { kind: 'feature', feature: 'registry.offices', action: 'view', node: nodeOf('offices') } },
      schema: { params: uuidParam, body: z.object({ evidence: z.enum(['OFFICIAL_EMAIL', 'OFFICE_ORDER']), evidenceRef: z.string().trim().min(3).max(300) }).strict() }
    },
    async (req, reply) => {
      const auth = req.auth!;
      // Only someone who holds a post in this office can claim it.
      const holds = await query(
        pools.registry,
        `SELECT 1 FROM registry.post_holders h JOIN registry.posts p ON p.id = h.post_id
          WHERE p.office_id = $1 AND h.user_id = $2 AND h.assigned_from <= CURRENT_DATE AND (h.assigned_to IS NULL OR h.assigned_to >= CURRENT_DATE)`,
        [req.params.id, auth.userId]
      );
      if (!holds.rowCount) throw new AppError('NP-POL-0001', { reason: 'claimant holds no post in this office' });
      const node = await nodeOf('offices')(req);
      const id = await withTx(pools.registry, async (c) => {
        const r = await c.query<{ id: string }>(
          `INSERT INTO registry.office_claims (office_id, claimed_by, evidence, evidence_ref) VALUES ($1,$2,$3,$4)
           ON CONFLICT DO NOTHING RETURNING id`,
          [req.params.id, auth.userId, req.body.evidence, req.body.evidenceRef]
        );
        if (!r.rows[0]) throw new AppError('NP-CR-0005', { reason: 'a claim is already pending' });
        await writeAudit(c, 'registry', { action: 'registry.office.claimed', actorId: auth.userId, featureCode: 'registry.offices', scopePath: policy.pathOf(node).join('.'), targetType: 'office', targetId: req.params.id, ip: req.ip, detail: { evidence: req.body.evidence } });
        return r.rows[0].id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.get(
    '/api/v1/registry/office-claims',
    {
      config: { access: { kind: 'feature', feature: 'registry.offices', action: 'update', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const r = await query<{ id: string; office_id: string; name_en: string; evidence: string; evidence_ref: string; status: string; created_at: string; claimant: string }>(
        pools.registry,
        `SELECT c.id, c.office_id, o.name_en, c.evidence, c.evidence_ref, c.status, c.created_at, u.display_name AS claimant
           FROM registry.office_claims c JOIN registry.offices o ON o.id = c.office_id JOIN iam.users u ON u.id = c.claimed_by
          WHERE o.node_id = ANY($1::text[]) ORDER BY (c.status = 'PENDING') DESC, c.created_at DESC LIMIT 200`,
        [policy.subtree(req.query.nodeId, 5000)]
      );
      return { claims: r.rows.map((x) => ({ id: x.id, officeId: x.office_id, officeName: x.name_en, evidence: x.evidence, evidenceRef: x.evidence_ref, status: x.status, createdAt: x.created_at, claimant: x.claimant })) };
    }
  );

  const claimNode = async (req: FastifyRequest): Promise<string> => {
    const r = await query<{ node_id: string }>(pools.registry, 'SELECT o.node_id FROM registry.office_claims c JOIN registry.offices o ON o.id = c.office_id WHERE c.id = $1', [(req.params as { id: string }).id]);
    if (!r.rows[0]) throw new AppError('NP-REG-0001', {});
    // Verification belongs to the district above the office, not the office itself.
    const path = policy.pathOf(r.rows[0].node_id);
    const district = path.find((id) => policy.node(id).level === 'DISTRICT');
    return district ?? r.rows[0].node_id;
  };
  app.post(
    '/api/v1/registry/office-claims/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'registry.offices', action: 'update', node: claimNode } },
      schema: { params: uuidParam, body: z.object({ verify: z.boolean(), note: z.string().trim().max(500).optional() }).strict() }
    },
    async (req) => {
      const auth = req.auth!;
      return withTx(pools.registry, async (c) => {
        const r = await c.query<{ office_id: string; claimed_by: string; status: string; level: string; node_id: string }>(
          `SELECT c.office_id, c.claimed_by, c.status, o.participation_level AS level, o.node_id FROM registry.office_claims c JOIN registry.offices o ON o.id = c.office_id WHERE c.id = $1 FOR UPDATE OF c`,
          [req.params.id]
        );
        const cl = r.rows[0]!;
        if (cl.status !== 'PENDING') throw new AppError('NP-CR-0005', { status: cl.status });
        if (cl.claimed_by === auth.userId) throw new AppError('NP-POL-0001', { reason: 'cannot verify your own claim' });
        await c.query('UPDATE registry.office_claims SET status = $2, decided_by = $3, decided_at = now(), note = $4 WHERE id = $1', [req.params.id, req.body.verify ? 'VERIFIED' : 'REJECTED', auth.userId, req.body.note ?? null]);
        let level = cl.level;
        if (req.body.verify && (cl.level === 'L0' || cl.level === 'L1')) {
          level = 'L2';
          await c.query("UPDATE registry.offices SET participation_level = 'L2', updated_at = now() WHERE id = $1", [cl.office_id]);
          await c.query("INSERT INTO registry.participation_history (office_id, from_level, to_level, note) VALUES ($1, $2, 'L2', 'office claimed its inbox; verified')", [cl.office_id, cl.level]);
        }
        await writeAudit(c, 'registry', {
          action: req.body.verify ? 'registry.office.claim_verified' : 'registry.office.claim_rejected', actorId: auth.userId, featureCode: 'registry.offices',
          scopePath: policy.pathOf(cl.node_id).join('.'), targetType: 'office', targetId: cl.office_id, ip: req.ip, detail: { level }
        });
        return { status: req.body.verify ? 'VERIFIED' : 'REJECTED', participationLevel: level };
      });
    }
  );

  // ===== F96 localities ========================================================
  app.get(
    '/api/v1/public/localities',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const r = await query<{ id: string; kind: string; name_en: string; name_hi: string }>(
        pools.intake, 'SELECT id, kind, name_en, name_hi FROM registry.localities WHERE node_id = $1 AND active ORDER BY name_en', [req.query.nodeId]
      );
      return { localities: r.rows.map((l) => ({ id: l.id, kind: l.kind, nameEn: l.name_en, nameHi: l.name_hi })) };
    }
  );
}
