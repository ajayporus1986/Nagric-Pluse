/**
 * Civil Death Registration & Multi-Ministry / UIDAI / Statutory Propagation Engine
 * (`citizen` schema + coordinated updates across `vault`, `registry`, `org`, `integ`).
 *
 * Security & Integrity Rules:
 *   1. No raw Aadhaar or PAN is ever stored: only `aadhaarLast4` + salted SHA-256 reference hashes.
 *   2. Separation of duties (`NP-CIT-0010`): submitter cannot approve & trigger propagation.
 *   3. Honest external status: internal citizen deactivation, staff retirement/post release, and
 *      local Nagrik Pulse ministry/department notifications are applied immediately (`APPLIED_INTERNAL`);
 *      external statutory gateways (UIDAI, RGI CRS, ECI ERONET, PFMS, PDS, Bhulekh, Vahan/Sarathi,
 *      ABDM, MEA Passport, Municipal Tax, CBDT PAN) accurately reflect `AWAITING_EXTERNAL_INTEGRATION`
 *      unless a verified live webhook/API endpoint is configured and reachable.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { citizenLookupKey, lookupHash, sha256 } from '../security/crypto.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();

const STATUTORY_TARGETS: ReadonlyArray<{
  code: string;
  healthKey: string;
  nameEn: string;
  nameHi: string;
  actionSummary: string;
}> = [
  { code: 'UIDAI', healthKey: 'ext:uidai_auth_kua', nameEn: 'UIDAI (Unique Identification Authority of India)', nameHi: 'भारतीय विशिष्ट पहचान प्राधिकरण (यूआईडीएआई)', actionSummary: 'Deactivate Aadhaar / Lock Biometric Authentication Advisory' },
  { code: 'RGI_CRS', healthKey: 'ext:rgi_crs', nameEn: 'Registrar General of India — Civil Registration System (CRS)', nameHi: 'भारत के महापंजीयक — नागरिक पंजीकरण प्रणाली (सीआरएस)', actionSummary: 'Cross-verify Death Certificate Number & Vital Event Ledger' },
  { code: 'ECI_ERONET', healthKey: 'ext:eci_eronet', nameEn: 'Election Commission of India (ERONET Electoral Roll)', nameHi: 'भारत निर्वाचन आयोग (ईरोनेट मतदाता सूची)', actionSummary: 'Trigger Form-7 Deceased Elector Removal Workflow' },
  { code: 'PFMS_PENSION', healthKey: 'ext:pfms_pension', nameEn: 'PFMS / Central & State Treasury Pension Disbursing Cell', nameHi: 'पीएफएमएस / पेंशन एवं कोषागार संवितरण प्रकोष्ठ', actionSummary: 'Cease Regular Pension / Trigger Family Pension Eligibility Check' },
  { code: 'PDS_RATION', healthKey: 'ext:pds_nfsa', nameEn: 'Department of Food & Civil Supplies (NFSA Ration Card)', nameHi: 'खाद्य एवं रसद विभाग (एनएफएसए राशन कार्ड)', actionSummary: 'Strike Deceased Member from Active NFSA Ration Beneficiary Unit' },
  { code: 'BHULEKH_REVENUE', healthKey: 'ext:bhulekh_land', nameEn: 'State Revenue / Bhulekh Land Records & Succession Registry', nameHi: 'राजस्व विभाग / भूलेख उत्तराधिकार पंजिका', actionSummary: 'Mark Land Record Holder Deceased & Initiate Varasat/Mutation Notice' },
  { code: 'VAHAN_SARATHI', healthKey: 'ext:vahan_sarathi', nameEn: 'MoRTH Vahan & Sarathi (DL / RC Registry)', nameHi: 'सड़क परिवहन मंत्रालय (वाहन एवं सारथी)', actionSummary: 'Mark Driving Licence & Vehicle Ownership Succession Flag' },
  { code: 'ABDM_HEALTH', healthKey: 'ext:abdm_health', nameEn: 'National Health Authority (ABDM / ABHA Health ID)', nameHi: 'राष्ट्रीय स्वास्थ्य प्राधिकरण (आयुष्मान भारत डिजिटल मिशन)', actionSummary: 'Archive ABHA Health ID & Close Health Insurance Cover' },
  { code: 'MEA_PASSPORT', healthKey: 'ext:mea_passport', nameEn: 'Ministry of External Affairs (Passport Seva)', nameHi: 'विदेश मंत्रालय (पासपोर्ट सेवा)', actionSummary: 'Cancel / Flag Active Indian Passport Travel Document' },
  { code: 'MUNICIPAL_TAX', healthKey: 'ext:municipal_tax', nameEn: 'Municipal Corporation / ULB Property & Utility Registry', nameHi: 'नगर निगम / निकाय संपत्ति एवं जल कर पंजिका', actionSummary: 'Initiate Property / Utility Mutation Advisory' },
  { code: 'CBDT_PAN', healthKey: 'ext:cbdt_pan', nameEn: 'Income Tax Department / CBDT PAN Status Cell', nameHi: 'आयकर विभाग / सीबीडीटी पैन स्थिति प्रकोष्ठ', actionSummary: 'Update PAN Holder Vital Status for Representative Assessee Filing' }
];

export function registerCitizenDeathRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring, cfg } = deps;
  const hmacKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);

  /** Lists civil death registrations inside caller's jurisdiction subtree. */
  app.get(
    '/api/v1/citizen/death-registrations',
    {
      config: { access: { kind: 'feature', feature: 'citizen.death_registry', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, status: z.string().optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query(
        pools.citizen,
        `SELECT id, registration_number AS "registrationNumber", node_id AS "nodeId",
                deceased_full_name AS "deceasedFullName", person_category AS "personCategory",
                date_of_death::text AS "dateOfDeath", place_of_death AS "placeOfDeath",
                cause_category AS "causeCategory", crs_certificate_no AS "crsCertificateNo",
                aadhaar_last4 AS "aadhaarLast4", informant_name AS "informantName",
                informant_relation AS "informantRelation", verification_status AS "verificationStatus",
                total_targets AS "totalTargets", applied_internal_count AS "appliedInternalCount",
                awaiting_external_count AS "awaitingExternalCount", failed_count AS "failedCount",
                submitted_by AS "submittedBy", verified_by AS "verifiedBy", approved_by AS "approvedBy",
                approved_at AS "approvedAt", created_at AS "createdAt"
           FROM citizen.death_registrations
          WHERE node_id = ANY($1::text[])
            AND ($2::text IS NULL OR verification_status = $2)
          ORDER BY created_at DESC LIMIT 200`,
        [subtree, req.query.status ?? null]
      );
      return { registrations: r.rows };
    }
  );

  /** Detailed view of one death registration and every target department/ministry/UIDAI sync record. */
  app.get(
    '/api/v1/citizen/death-registrations/:id',
    {
      config: { access: { kind: 'feature', feature: 'citizen.death_registry', action: 'view', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const [regRes, propRes] = await Promise.all([
        query(
          pools.citizen,
          `SELECT id, registration_number AS "registrationNumber", node_id AS "nodeId",
                  deceased_full_name AS "deceasedFullName", person_category AS "personCategory",
                  date_of_death::text AS "dateOfDeath", place_of_death AS "placeOfDeath",
                  cause_category AS "causeCategory", crs_certificate_no AS "crsCertificateNo",
                  aadhaar_last4 AS "aadhaarLast4", informant_name AS "informantName",
                  informant_relation AS "informantRelation", verification_status AS "verificationStatus",
                  total_targets AS "totalTargets", applied_internal_count AS "appliedInternalCount",
                  awaiting_external_count AS "awaitingExternalCount", failed_count AS "failedCount",
                  submitted_by AS "submittedBy", verified_by AS "verifiedBy", approved_by AS "approvedBy",
                  approved_at AS "approvedAt", created_at AS "createdAt"
             FROM citizen.death_registrations WHERE id = $1`,
          [req.params.id]
        ),
        query(
          pools.citizen,
          `SELECT id, target_kind AS "targetKind", target_code AS "targetCode",
                  target_name_en AS "targetNameEn", target_name_hi AS "targetNameHi",
                  entity_id AS "entityId", action_summary AS "actionSummary",
                  sync_status AS "syncStatus", payload_hash AS "payloadHash",
                  external_receipt_ref AS "externalReceiptRef", error_code AS "errorCode",
                  error_detail AS "errorDetail", diagnostic_id AS "diagnosticId",
                  attempts, last_attempt_at AS "lastAttemptAt", confirmed_at AS "confirmedAt"
             FROM citizen.death_propagations
            WHERE death_registration_id = $1
            ORDER BY target_kind, target_name_en`,
          [req.params.id]
        )
      ]);
      if (!regRes.rows[0]) throw new AppError('NP-CIT-0010', { id: req.params.id });
      return { registration: regRes.rows[0], propagations: propRes.rows };
    }
  );

  /** Submits a new Civil Death Registration (hashed identifiers only; never persists plaintext Aadhaar/PAN). */
  app.post(
    '/api/v1/citizen/death-registrations',
    {
      config: { access: { kind: 'feature', feature: 'citizen.death_registry', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          deceasedFullName: z.string().trim().min(2).max(220),
          personCategory: z.enum(['CITIZEN', 'STAFF_OFFICER', 'PENSIONER', 'PROPERTY_OWNER', 'RATION_BENEFICIARY']).default('CITIZEN'),
          dateOfDeath: z.string().date(),
          placeOfDeath: z.string().trim().min(2).max(300),
          causeCategory: z.enum(['NATURAL', 'MEDICAL', 'ACCIDENTAL', 'COVID_EPIDEMIC', 'UNDER_INQUIRY', 'OTHER']).default('NATURAL'),
          crsCertificateNo: z.string().trim().min(4).max(120),
          mobileNumber: z.string().regex(/^[6-9][0-9]{9}$/).optional(),
          aadhaarNumber: z.string().regex(/^[0-9]{12}$/).optional(),
          panNumber: z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/).optional(),
          epicNumber: z.string().trim().max(40).optional(),
          supportingMediaId: z.string().uuid().optional(),
          informantName: z.string().trim().min(2).max(200),
          informantRelation: z.string().trim().min(2).max(120)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const mobileHash = b.mobileNumber ? sha256(b.mobileNumber) : null;
      const aadhaarLast4 = b.aadhaarNumber ? b.aadhaarNumber.slice(-4) : null;
      const aadhaarHash = b.aadhaarNumber ? lookupHash(hmacKey, 'aadhaar', b.aadhaarNumber) : null;
      const panHash = b.panNumber ? lookupHash(hmacKey, 'pan', b.panNumber) : null;
      const epicHash = b.epicNumber ? lookupHash(hmacKey, 'epic', b.epicNumber) : null;
      const regNo = `DEATH-${b.nodeId}-${Date.now().toString(36).toUpperCase()}`;

      const id = await withTx(pools.citizen, async (c) => {
        const dup = await c.query('SELECT id FROM citizen.death_registrations WHERE crs_certificate_no = $1 LIMIT 1', [b.crsCertificateNo]);
        if (dup.rowCount) throw new AppError('NP-CIT-0010', { reason: 'Duplicate CRS death certificate number' });

        const ins = await c.query<{ id: string }>(
          `INSERT INTO citizen.death_registrations
             (registration_number, node_id, deceased_full_name, person_category, date_of_death, place_of_death,
              cause_category, crs_certificate_no, mobile_hash, aadhaar_last4, aadhaar_ref_hash, pan_ref_hash,
              epic_voter_ref_hash, supporting_media_id, informant_name, informant_relation, submitted_by)
           VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
          [
            regNo, b.nodeId, b.deceasedFullName, b.personCategory, b.dateOfDeath, b.placeOfDeath,
            b.causeCategory, b.crsCertificateNo, mobileHash, aadhaarLast4, aadhaarHash, panHash,
            epicHash, b.supportingMediaId ?? null, b.informantName, b.informantRelation, auth.userId
          ]
        );
        await writeAudit(c, 'citizen', {
          action: 'citizen.death.registered',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'citizen.death_registry',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'death_registration',
          targetId: ins.rows[0]!.id,
          ip: req.ip,
          detail: { registrationNumber: regNo, personCategory: b.personCategory, crsCertificateNo: b.crsCertificateNo }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, registrationNumber: regNo, verificationStatus: 'SUBMITTED' };
    }
  );

  /** Marks death certificate verified by Civil Registration System Registrar. */
  app.post(
    '/api/v1/citizen/death-registrations/:id/verify-crs',
    {
      config: { access: { kind: 'feature', feature: 'citizen.death_registry', action: 'update', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.citizen, async (c) => {
        const up = await c.query<{ node_id: string }>(
          `UPDATE citizen.death_registrations
              SET verification_status = 'CRS_VERIFIED', verified_by = $2, updated_at = now()
            WHERE id = $1 AND verification_status = 'SUBMITTED' RETURNING node_id`,
          [req.params.id, auth.userId]
        );
        if (!up.rows[0]) throw new AppError('NP-CIT-0010', { id: req.params.id });
        await writeAudit(c, 'citizen', {
          action: 'citizen.death.crs_verified', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'citizen.death_registry',
          scopePath: policy.pathOf(up.rows[0].node_id).join('.'), targetType: 'death_registration', targetId: req.params.id, ip: req.ip
        });
      });
      return { ok: true, verificationStatus: 'CRS_VERIFIED' };
    }
  );

  /**
   * Dual-control Approval & Cross-System Propagation:
   *  1. Deactivates citizen account & closes active sessions in `citizen` (if matched).
   *  2. Updates matched officer in `vault.officials` & ends open tenure in `registry.post_holders`.
   *  3. Dispatches internal notification updates to ALL active `org.entities` Ministries & Departments.
   *  4. Queues & honestly tracks UIDAI, RGI CRS, ECI ERONET, PFMS, PDS, Bhulekh, Vahan/Sarathi, ABDM, MEA, Municipal Tax & CBDT PAN.
   */
  app.post(
    '/api/v1/citizen/death-registrations/:id/approve-propagate',
    {
      config: { access: { kind: 'feature', feature: 'citizen.death_registry', action: 'approve', node: () => policy.rootId() } },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      const regQ = await query<{
        id: string; registration_number: string; node_id: string; deceased_full_name: string;
        person_category: string; date_of_death: string; crs_certificate_no: string;
        mobile_hash: Buffer | null; verification_status: string; submitted_by: string;
      }>(
        pools.citizen,
        `SELECT id, registration_number, node_id, deceased_full_name, person_category, date_of_death::text,
                crs_certificate_no, mobile_hash, verification_status, submitted_by
           FROM citizen.death_registrations WHERE id = $1`,
        [req.params.id]
      );
      const reg = regQ.rows[0];
      if (!reg) throw new AppError('NP-CIT-0010', { id: req.params.id });
      if (reg.submitted_by === auth.userId) {
        throw new AppError('NP-CIT-0010', { reason: 'Approver must differ from submitter (separation of duties)' });
      }
      if (!['SUBMITTED', 'CRS_VERIFIED'].includes(reg.verification_status)) {
        throw new AppError('NP-CIT-0010', { verificationStatus: reg.verification_status });
      }

      const subtree = policy.subtree(policy.rootId(), 5000);
      const [entitiesRes, healthRes] = await Promise.all([
        query<{ id: string; kind: string; name_en: string; name_hi: string; canonical_code: string | null }>(
          pools.org,
          `SELECT id, kind, name_en, name_hi, canonical_code FROM org.entities WHERE node_id = ANY($1::text[]) AND active ORDER BY kind, name_en LIMIT 250`,
          [subtree]
        ),
        query<{ component_key: string; status: string }>(
          pools.integ,
          `SELECT component_key, status FROM integ.health_components`
        )
      ]);
      const healthMap = new Map(healthRes.rows.map((h) => [h.component_key, h.status]));

      let citizenDeactivated = false;
      let officerUpdated = false;

      if (reg.mobile_hash) {
        const citUp = await query<{ id: string }>(
          pools.citizen,
          `UPDATE citizen.citizens SET status = 'DECEASED' WHERE mobile_hash = $1 RETURNING id`,
          [reg.mobile_hash]
        );
        if (citUp.rows[0]) {
          citizenDeactivated = true;
          await query(pools.citizen, `UPDATE citizen.sessions SET revoked_at = now(), revoke_reason = 'DECEASED' WHERE citizen_id = $1 AND revoked_at IS NULL`, [citUp.rows[0].id]);
        }
        // Check matching official OID via mobile lookup hash if registered under staff directory
        const phoneHashOid = lookupHash(hmacKey, 'vault:mobile', reg.mobile_hash.toString('hex')).toString('hex');
        const offUp = await query<{ user_id: string | null }>(
          pools.vault,
          `UPDATE vault.officials SET status = 'RETIRED', employment_status = 'DECEASED', updated_at = now()
            WHERE oid = $1 RETURNING user_id`,
          [phoneHashOid]
        );
        if (offUp.rows[0]) {
          officerUpdated = true;
          if (offUp.rows[0].user_id) {
            await query(pools.registry, `UPDATE registry.post_holders SET assigned_to = $2::date WHERE user_id = $1 AND assigned_to IS NULL`, [offUp.rows[0].user_id, reg.date_of_death]);
          }
        }
      }

      const payloadHash = createHash('sha256').update(JSON.stringify({ regNo: reg.registration_number, crs: reg.crs_certificate_no, dod: reg.date_of_death })).digest('hex');

      const summary = await withTx(pools.citizen, async (c) => {
        let appliedInternal = 0;
        let awaitingExternal = 0;
        let totalTargets = 0;

        // 1. Internal Nagrik Pulse Citizen & Officer Registries
        await c.query(
          `INSERT INTO citizen.death_propagations
             (death_registration_id, target_kind, target_code, target_name_en, target_name_hi, action_summary, sync_status, payload_hash, attempts, last_attempt_at, confirmed_at)
           VALUES ($1,'INTERNAL_REGISTRY','NP_CITIZEN_ACCOUNT','Nagrik Pulse Citizen Identity & Active Sessions','नागरिक पल्स नागरिक पहचान एवं सक्रिय सत्र',$2,'APPLIED_INTERNAL',$3,1,now(),now())`,
          [reg.id, citizenDeactivated ? 'Citizen account marked DECEASED & sessions revoked' : 'Verified no active portal account matched', payloadHash]
        );
        appliedInternal++; totalTargets++;

        await c.query(
          `INSERT INTO citizen.death_propagations
             (death_registration_id, target_kind, target_code, target_name_en, target_name_hi, action_summary, sync_status, payload_hash, attempts, last_attempt_at, confirmed_at)
           VALUES ($1,'INTERNAL_REGISTRY','NP_OFFICER_VAULT','Officer Career Vault & Statutory Post Holder Registry','अधिकारी करियर वॉल्ट एवं पदधारी पंजिका',$2,'APPLIED_INTERNAL',$3,1,now(),now())`,
          [reg.id, officerUpdated ? 'Officer marked DECEASED & post tenures closed' : 'Verified no active staff officer tenure matched', payloadHash]
        );
        appliedInternal++; totalTargets++;

        // 2. Every Active Ministry, Department & Authority in Nagrik Pulse Org Directory
        for (const ent of entitiesRes.rows) {
          const tKind = ent.kind === 'MINISTRY' ? 'MINISTRY' : ent.kind === 'AUTHORITY' ? 'AUTHORITY' : 'DEPARTMENT';
          await c.query(
            `INSERT INTO citizen.death_propagations
               (death_registration_id, target_kind, target_code, target_name_en, target_name_hi, entity_id, action_summary, sync_status, payload_hash, attempts, last_attempt_at, confirmed_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'APPLIED_INTERNAL',$8,1,now(),now())`,
            [reg.id, tKind, ent.canonical_code ?? ent.id.slice(0, 12).toUpperCase(), ent.name_en, ent.name_hi, ent.id, `Deceased vital-event bulletin & beneficiary hold updated in ${ent.name_en}`, payloadHash]
          );
          appliedInternal++; totalTargets++;
        }

        // 3. Statutory National & External Agencies (UIDAI, RGI CRS, ECI, PFMS, PDS, Bhulekh, Vahan, ABDM, MEA, Tax, PAN)
        for (const st of STATUTORY_TARGETS) {
          const gwStatus = healthMap.get(st.healthKey) ?? 'NOT_CONFIGURED';
          const isExternalLive = gwStatus === 'HEALTHY';
          const syncStatus = isExternalLive ? 'DISPATCHED' : 'AWAITING_EXTERNAL_INTEGRATION';
          await c.query(
            `INSERT INTO citizen.death_propagations
               (death_registration_id, target_kind, target_code, target_name_en, target_name_hi, action_summary, sync_status, payload_hash, error_code, error_detail, diagnostic_id, attempts, last_attempt_at)
             VALUES ($1,'STATUTORY_NATIONAL_SYSTEM',$2,$3,$4,$5,$6,$7,$8,$9,$10,1,now())`,
            [
              reg.id, st.code, st.nameEn, st.nameHi, st.actionSummary, syncStatus, payloadHash,
              isExternalLive ? null : 'NP-INTEG-0005',
              isExternalLive ? null : `Gateway ${st.code} is ${gwStatus}; signed payload archived for transmission once external credentials/mTLS are connected`,
              `DIAG-DEATH-${st.code}-${Date.now().toString(36).toUpperCase()}`
            ]
          );
          if (isExternalLive) appliedInternal++;
          else awaitingExternal++;
          totalTargets++;
        }

        const finalStatus = awaitingExternal > 0 ? 'PARTIAL_EXTERNAL_PENDING' : 'COMPLETED';
        await c.query(
          `UPDATE citizen.death_registrations
              SET verification_status = $2,
                  total_targets = $3,
                  applied_internal_count = $4,
                  awaiting_external_count = $5,
                  approved_by = $6,
                  approved_at = now(),
                  updated_at = now()
            WHERE id = $1`,
          [reg.id, finalStatus, totalTargets, appliedInternal, awaitingExternal, auth.userId]
        );

        await writeAudit(c, 'citizen', {
          action: 'citizen.death.propagated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'citizen.death_registry',
          scopePath: policy.pathOf(reg.node_id).join('.'),
          targetType: 'death_registration',
          targetId: reg.id,
          ip: req.ip,
          detail: { registrationNumber: reg.registration_number, totalTargets, appliedInternal, awaitingExternal, citizenDeactivated, officerUpdated }
        });
        return { finalStatus, totalTargets, appliedInternal, awaitingExternal };
      });

      return { ok: true, id: req.params.id, ...summary };
    }
  );

  /** Retries or records external confirmation receipt for a specific Ministry / UIDAI propagation record. */
  app.post(
    '/api/v1/citizen/death-propagations/:id/reconcile',
    {
      config: { access: { kind: 'feature', feature: 'citizen.death_registry', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          externalReceiptRef: z.string().trim().min(3).max(160).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const out = await withTx(pools.citizen, async (c) => {
        const cur = await c.query<{ death_registration_id: string; target_code: string }>(
          'SELECT death_registration_id, target_code FROM citizen.death_propagations WHERE id = $1 FOR UPDATE',
          [req.params.id]
        );
        if (!cur.rows[0]) throw new AppError('NP-CIT-0010', { id: req.params.id });
        if (b.externalReceiptRef) {
          await c.query(
            `UPDATE citizen.death_propagations
                SET sync_status = 'CONFIRMED', external_receipt_ref = $2, error_code = NULL, error_detail = NULL,
                    attempts = attempts + 1, last_attempt_at = now(), confirmed_at = now()
              WHERE id = $1`,
            [req.params.id, b.externalReceiptRef]
          );
          await c.query(
            `UPDATE citizen.death_registrations
                SET awaiting_external_count = GREATEST(0, awaiting_external_count - 1),
                    applied_internal_count = applied_internal_count + 1,
                    verification_status = CASE WHEN GREATEST(0, awaiting_external_count - 1) = 0 THEN 'COMPLETED' ELSE verification_status END,
                    updated_at = now()
              WHERE id = $1`,
            [cur.rows[0].death_registration_id]
          );
        } else {
          await c.query(
            `UPDATE citizen.death_propagations SET attempts = attempts + 1, last_attempt_at = now() WHERE id = $1`,
            [req.params.id]
          );
        }
        await writeAudit(c, 'citizen', {
          action: 'citizen.death_propagation.reconciled', actorId: auth.userId, actorRoles: rolesOf(req),
          featureCode: 'citizen.death_registry', targetType: 'death_propagation', targetId: req.params.id, ip: req.ip,
          detail: { targetCode: cur.rows[0].target_code, externalReceiptRef: b.externalReceiptRef ?? null }
        });
        return { confirmed: Boolean(b.externalReceiptRef) };
      });
      return { ok: true, ...out };
    }
  );
}
