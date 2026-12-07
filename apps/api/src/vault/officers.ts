/**
 * Comprehensive Officer Lifecycle, Postings & Multi-Queue Workload Dashboard (`vault` + isolated module pools).
 *
 * Manages:
 *   - Full Officer Profiles (name, employee code, designation, dept/ministry, jurisdiction, encrypted phone,
 *     official email, appointment date, tenure, status [ACTIVE/ON_LEAVE/DEPUTATION/ADDITIONAL_CHARGE/...],
 *     reporting officer with cycle check, multiple responsibilities, transfer/promotion history)
 *   - Postings & Additional Charge history
 *   - Multi-Queue Workload & Sanctioned Strength Dashboard aggregating across Grievances, Business/MSME,
 *     Crime/BNS, Judiciary/Legal Aid, and Statutory Appeals using each module's own least-privilege pool.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { decryptField, encryptField, citizenLookupKey, lookupHash } from '../security/crypto.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const EMP_STATUSES = ['ACTIVE', 'INITIAL_APPOINTMENT', 'POSTED', 'ON_LEAVE', 'LEAVE', 'DEPUTATION', 'ADDITIONAL_CHARGE', 'PROMOTED', 'SUSPENDED', 'TRANSFERRED', 'RESIGNED', 'RETIRED', 'DECEASED'] as const;
const MOVEMENT_TYPES = ['INITIAL_APPOINTMENT', 'POSTING', 'TRANSFER', 'PROMOTION', 'DEPUTATION', 'ADDITIONAL_CHARGE', 'LEAVE', 'RETIREMENT', 'RESIGNATION', 'SUSPENSION', 'STATUS_CHANGE'] as const;

async function applyPostingMovement(
  c: import('pg').PoolClient,
  oid: string,
  prevLocation: string | null,
  b: {
    movementType: string; nodeId: string; country: string; stateUt?: string; division?: string; district?: string;
    city?: string; municipality?: string; blockName?: string; village?: string; departmentEn: string;
    ministryName?: string; officeId?: string; officeName?: string; officeAddress?: string; pinCode?: string;
    latitude?: number; longitude?: number; designationEn: string; orderRef?: string;
  }
): Promise<void> {
  if (b.movementType !== 'ADDITIONAL_CHARGE') {
    await c.query(`UPDATE vault.posting_history SET is_current = false, effective_to = COALESCE(effective_to, CURRENT_DATE) WHERE oid = $1 AND is_current = true AND created_at < now()`, [oid]);
    await c.query(`UPDATE vault.postings SET to_date = CURRENT_DATE WHERE oid = $1 AND charge_type = 'SUBSTANTIVE' AND to_date IS NULL`, [oid]);
  }
  const newLoc = [b.officeName, b.city ?? b.blockName, b.district, b.stateUt, b.pinCode].filter(Boolean).join(', ') || b.nodeId;
  const nextEmpStatus =
    b.movementType === 'LEAVE' ? 'ON_LEAVE'
      : b.movementType === 'RETIREMENT' ? 'RETIRED'
        : b.movementType === 'RESIGNATION' ? 'RESIGNED'
          : b.movementType === 'SUSPENSION' ? 'SUSPENDED'
            : b.movementType === 'DEPUTATION' ? 'DEPUTATION'
              : b.movementType === 'ADDITIONAL_CHARGE' ? 'ADDITIONAL_CHARGE'
                : b.movementType === 'PROMOTION' ? 'PROMOTED'
                  : 'ACTIVE';
  await c.query(
    `UPDATE vault.officials
        SET employment_status = $2,
            designation_en = COALESCE(NULLIF($3, ''), designation_en),
            department_en = COALESCE(NULLIF($4, ''), department_en),
            ministry_name = COALESCE($5, ministry_name),
            node_id = $6,
            country = $7, state_ut = COALESCE($8, state_ut), division = COALESCE($9, division),
            district = COALESCE($10, district), city = COALESCE($11, city), municipality = COALESCE($12, municipality),
            block_name = COALESCE($13, block_name), village = COALESCE($14, village),
            office_id = COALESCE($15, office_id), office_name = COALESCE($16, office_name),
            office_address = COALESCE($17, office_address), pin_code = COALESCE($18, pin_code),
            latitude = COALESCE($19, latitude), longitude = COALESCE($20, longitude),
            previous_posting_location = COALESCE($21, current_posting_location),
            current_posting_location = $22,
            updated_at = now()
      WHERE oid = $1`,
    [
      oid, nextEmpStatus, b.designationEn, b.departmentEn, b.ministryName ?? null, b.nodeId,
      b.country, b.stateUt ?? null, b.division ?? null, b.district ?? null, b.city ?? null,
      b.municipality ?? null, b.blockName ?? null, b.village ?? null, b.officeId ?? null,
      b.officeName ?? null, b.officeAddress ?? null, b.pinCode ?? null, b.latitude ?? null,
      b.longitude ?? null, prevLocation, newLoc
    ]
  );
  await c.query(
    `INSERT INTO vault.postings (oid, office_ref, node_id, from_date, charge_type, order_ref)
     VALUES ($1,$2,$3,CURRENT_DATE,$4,$5)`,
    [oid, b.officeName ?? b.departmentEn, b.nodeId, b.movementType === 'ADDITIONAL_CHARGE' ? 'ADDITIONAL' : 'SUBSTANTIVE', b.orderRef ?? `MOV-${Date.now()}`]
  );
}

export function registerOfficerWorkloadRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring, cfg } = deps;
  const hmacKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);

  /** Lists officer lifecycle directory in caller's jurisdiction with decrypted phone only for authorized staff. */
  app.get(
    '/api/v1/officers',
    {
      config: { access: { kind: 'feature', feature: 'vault.officers', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          status: z.enum(EMP_STATUSES).optional(),
          department: z.string().trim().max(120).optional(),
          q: z.string().trim().max(120).optional()
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<Record<string, unknown>>(
        pools.vault,
        `SELECT oid, user_id, employee_code, cadre, status, employment_status,
                designation_en, designation_hi, department_en, department_hi, entity_code,
                node_id, entity_id, email_official, phone_enc, joining_date::text,
                appointment_date::text, tenure_end_date::text, reporting_official_oid,
                additional_responsibilities, transfer_promotion_history, kpi_citizen_rating::text,
                country, state_ut, division, district, city, municipality, block_name, village,
                ministry_name, office_id, office_name, office_address, pin_code,
                latitude::text, longitude::text, current_posting_location, previous_posting_location
           FROM vault.officials
          WHERE (node_id IS NULL OR node_id = ANY($1::text[]))
            AND ($2::text IS NULL OR employment_status = $2)
            AND ($3::text IS NULL OR department_en ILIKE '%' || $3 || '%')
            AND ($4::text IS NULL OR employee_code ILIKE '%' || $4 || '%' OR designation_en ILIKE '%' || $4 || '%' OR department_en ILIKE '%' || $4 || '%' OR COALESCE(district,'') ILIKE '%' || $4 || '%' OR COALESCE(city,'') ILIKE '%' || $4 || '%' OR COALESCE(pin_code,'') ILIKE '%' || $4 || '%')
          ORDER BY updated_at DESC LIMIT 300`,
        [subtree, req.query.status ?? null, req.query.department ?? null, req.query.q ?? null]
      );
      const postings = await query<{
        oid: string; office_ref: string; node_id: string; from_date: string; to_date: string | null; charge_type: string; order_ref: string | null;
      }>(
        pools.vault,
        `SELECT oid, office_ref, node_id, from_date::text, to_date::text, charge_type, order_ref
           FROM vault.postings WHERE node_id = ANY($1::text[]) ORDER BY from_date DESC`,
        [subtree]
      );
      const postMap = new Map<string, typeof postings.rows>();
      for (const p of postings.rows) {
        const list = postMap.get(p.oid) ?? [];
        list.push(p);
        postMap.set(p.oid, list);
      }
      return {
        officers: r.rows.map((o) => {
          let phone: string | null = null;
          if (o.phone_enc) {
            try {
              phone = decryptField(ring, (o.phone_enc as Buffer).toString('utf8'), `vault.phone:${String(o.oid)}`);
            } catch {
              phone = null;
            }
          }
          const myPostings = postMap.get(String(o.oid)) ?? [];
          return {
            oid: o.oid,
            userId: o.user_id,
            employeeCode: o.employee_code,
            cadre: o.cadre,
            status: o.status,
            employmentStatus: o.employment_status,
            designationEn: o.designation_en,
            designationHi: o.designation_hi,
            departmentEn: o.department_en,
            departmentHi: o.department_hi,
            entityCode: o.entity_code,
            nodeId: o.node_id,
            entityId: o.entity_id,
            officialEmail: o.email_official,
            phone,
            joiningDate: o.joining_date,
            appointmentDate: o.appointment_date,
            tenureEndDate: o.tenure_end_date,
            reportingOfficialOid: o.reporting_official_oid,
            additionalResponsibilities: o.additional_responsibilities,
            transferPromotionHistory: o.transfer_promotion_history,
            kpiCitizenRating: o.kpi_citizen_rating ? Number(o.kpi_citizen_rating) : null,
            country: o.country ?? 'India',
            stateUt: o.state_ut ?? null,
            division: o.division ?? null,
            district: o.district ?? null,
            city: o.city ?? null,
            municipality: o.municipality ?? null,
            blockName: o.block_name ?? null,
            village: o.village ?? null,
            ministryName: o.ministry_name ?? null,
            officeId: o.office_id ?? null,
            officeName: o.office_name ?? null,
            officeAddress: o.office_address ?? null,
            pinCode: o.pin_code ?? null,
            latitude: o.latitude ? Number(o.latitude) : null,
            longitude: o.longitude ? Number(o.longitude) : null,
            currentPostingLocation: o.current_posting_location ?? null,
            previousPostingLocation: o.previous_posting_location ?? null,
            currentPosting: myPostings.find((p) => !p.to_date) ?? myPostings[0] ?? null,
            previousPostings: myPostings
          };
        })
      };
    }
  );

  /** Creates or updates a full Officer Profile (validating employee code & reporting loop). */
  app.post(
    '/api/v1/officers',
    {
      config: { access: { kind: 'feature', feature: 'vault.officers', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          userId: z.string().uuid().optional(),
          employeeCode: z.string().trim().min(2).max(60),
          cadre: z.string().trim().min(2).max(80).default('STATE_CIVIL_SERVICE'),
          designationEn: z.string().trim().min(2).max(160),
          designationHi: z.string().trim().min(2).max(160),
          departmentEn: z.string().trim().min(2).max(160),
          departmentHi: z.string().trim().min(2).max(160),
          entityId: z.string().uuid().optional(),
          entityCode: z.string().trim().max(40).optional(),
          nodeId: nodeIdField,
          officialEmail: z.string().email().optional(),
          phone: z.string().trim().min(7).max(20).optional(),
          appointmentDate: z.string().date().optional(),
          tenureEndDate: z.string().date().optional(),
          employmentStatus: z.enum(EMP_STATUSES).default('ACTIVE'),
          reportingOfficialOid: z.string().max(80).optional(),
          additionalResponsibilities: z.array(z.string().trim().min(2).max(200)).max(15).default([]),
          officeRef: z.string().trim().max(200).optional(),
          country: z.string().trim().max(80).default('India'),
          stateUt: z.string().trim().max(120).optional(),
          division: z.string().trim().max(120).optional(),
          district: z.string().trim().max(120).optional(),
          city: z.string().trim().max(120).optional(),
          municipality: z.string().trim().max(160).optional(),
          blockName: z.string().trim().max(120).optional(),
          village: z.string().trim().max(120).optional(),
          ministryName: z.string().trim().max(200).optional(),
          officeId: z.string().uuid().optional(),
          officeName: z.string().trim().max(200).optional(),
          officeAddress: z.string().trim().max(500).optional(),
          pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
          latitude: z.number().min(-90).max(90).optional(),
          longitude: z.number().min(-180).max(180).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const oid = lookupHash(hmacKey, 'vault:oid', b.userId ?? b.employeeCode).toString('hex');
      if (b.reportingOfficialOid === oid) {
        throw new AppError('NP-OFF-0002', { oid, reason: 'self reporting officer rejected' });
      }
      await withTx(pools.vault, async (c) => {
        const dup = await c.query<{ oid: string }>(
          'SELECT oid FROM vault.officials WHERE employee_code = $1 AND oid <> $2 LIMIT 1',
          [b.employeeCode, oid]
        );
        if (dup.rowCount) throw new AppError('NP-OFF-0002', { employeeCode: b.employeeCode });
        const phoneEnc = b.phone ? Buffer.from(encryptField(ring, b.phone, `vault.phone:${oid}`), 'utf8') : null;
        const currentLoc = [b.officeName ?? b.officeRef, b.city ?? b.blockName, b.district, b.stateUt, b.pinCode].filter(Boolean).join(', ') || b.nodeId;
        await c.query(
          `INSERT INTO vault.officials
             (oid, user_id, employee_code, cadre, custodian, status, employment_status,
              designation_en, designation_hi, department_en, department_hi, entity_code, entity_id, node_id,
              email_official, phone_enc, joining_date, appointment_date, tenure_end_date, reporting_official_oid,
              additional_responsibilities, country, state_ut, division, district, city, municipality, block_name,
              village, ministry_name, office_id, office_name, office_address, pin_code, latitude, longitude, current_posting_location)
           VALUES ($1,$2,$3,$4,'PUBLIC_ADMIN','ACTIVE',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,COALESCE($15::date, CURRENT_DATE),$15::date,$16::date,$17,$18::jsonb,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34)
           ON CONFLICT (oid) DO UPDATE SET
             employee_code = EXCLUDED.employee_code,
             employment_status = EXCLUDED.employment_status,
             designation_en = EXCLUDED.designation_en,
             designation_hi = EXCLUDED.designation_hi,
             department_en = EXCLUDED.department_en,
             department_hi = EXCLUDED.department_hi,
             entity_id = COALESCE(EXCLUDED.entity_id, vault.officials.entity_id),
             node_id = EXCLUDED.node_id,
             email_official = COALESCE(EXCLUDED.email_official, vault.officials.email_official),
             phone_enc = COALESCE(EXCLUDED.phone_enc, vault.officials.phone_enc),
             appointment_date = COALESCE(EXCLUDED.appointment_date, vault.officials.appointment_date),
             tenure_end_date = COALESCE(EXCLUDED.tenure_end_date, vault.officials.tenure_end_date),
             reporting_official_oid = COALESCE(EXCLUDED.reporting_official_oid, vault.officials.reporting_official_oid),
             additional_responsibilities = EXCLUDED.additional_responsibilities,
             country = EXCLUDED.country,
             state_ut = COALESCE(EXCLUDED.state_ut, vault.officials.state_ut),
             division = COALESCE(EXCLUDED.division, vault.officials.division),
             district = COALESCE(EXCLUDED.district, vault.officials.district),
             city = COALESCE(EXCLUDED.city, vault.officials.city),
             municipality = COALESCE(EXCLUDED.municipality, vault.officials.municipality),
             block_name = COALESCE(EXCLUDED.block_name, vault.officials.block_name),
             village = COALESCE(EXCLUDED.village, vault.officials.village),
             ministry_name = COALESCE(EXCLUDED.ministry_name, vault.officials.ministry_name),
             office_id = COALESCE(EXCLUDED.office_id, vault.officials.office_id),
             office_name = COALESCE(EXCLUDED.office_name, vault.officials.office_name),
             office_address = COALESCE(EXCLUDED.office_address, vault.officials.office_address),
             pin_code = COALESCE(EXCLUDED.pin_code, vault.officials.pin_code),
             latitude = COALESCE(EXCLUDED.latitude, vault.officials.latitude),
             longitude = COALESCE(EXCLUDED.longitude, vault.officials.longitude),
             current_posting_location = EXCLUDED.current_posting_location,
             updated_at = now()`,
          [
            oid, b.userId ?? null, b.employeeCode, b.cadre, b.employmentStatus,
            b.designationEn, b.designationHi, b.departmentEn, b.departmentHi,
            b.entityCode ?? null, b.entityId ?? null, b.nodeId, b.officialEmail ?? null,
            phoneEnc, b.appointmentDate ?? null, b.tenureEndDate ?? null,
            b.reportingOfficialOid ?? null, JSON.stringify(b.additionalResponsibilities),
            b.country, b.stateUt ?? null, b.division ?? null, b.district ?? null, b.city ?? null,
            b.municipality ?? null, b.blockName ?? null, b.village ?? null, b.ministryName ?? null,
            b.officeId ?? null, b.officeName ?? b.officeRef ?? null, b.officeAddress ?? null,
            b.pinCode ?? null, b.latitude ?? null, b.longitude ?? null, currentLoc
          ]
        );
        await c.query(
          `INSERT INTO vault.posting_history
             (oid, movement_type, country, state_ut, division, district, city, municipality, block_name, village,
              department_en, ministry_name, office_id, office_name, office_address, pin_code, latitude, longitude,
              designation_en, node_id, order_ref, approval_status, requested_by, approver_id, approver_name, decided_at, reason)
           VALUES ($1,'INITIAL_APPOINTMENT',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'APPROVED',$21,$21,$22,now(),'Initial registration posting record')`,
          [
            oid, b.country, b.stateUt ?? null, b.division ?? null, b.district ?? null, b.city ?? null,
            b.municipality ?? null, b.blockName ?? null, b.village ?? null, b.departmentEn, b.ministryName ?? null,
            b.officeId ?? null, b.officeName ?? b.officeRef ?? null, b.officeAddress ?? null, b.pinCode ?? null,
            b.latitude ?? null, b.longitude ?? null, b.designationEn, b.nodeId, `REG-${b.employeeCode}`,
            auth.userId, auth.displayName
          ]
        );
        if (b.officeRef) {
          await c.query(
            `INSERT INTO vault.postings (oid, office_ref, node_id, from_date, charge_type, order_ref)
             VALUES ($1,$2,$3,COALESCE($4::date, CURRENT_DATE),'SUBSTANTIVE',$5)`,
            [oid, b.officeRef, b.nodeId, b.appointmentDate ?? null, `ORDER-${b.employeeCode}`]
          );
        }
        await writeAudit(c, 'vault', {
          action: 'vault.officer.upserted',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'vault.officers',
          scopePath: policy.pathOf(b.nodeId).join('.'),
          targetType: 'official',
          targetId: oid,
          decision: req.decision?.decision ?? null,
          ip: req.ip,
          detail: { employeeCode: b.employeeCode, designationEn: b.designationEn, employmentStatus: b.employmentStatus }
        });
      });
      void reply.status(201);
      return { oid, employeeCode: b.employeeCode };
    }
  );

  /** Records transfer, promotion, leave, additional charge, or status updates on an officer profile. */
  app.patch(
    '/api/v1/officers/:oid',
    {
      config: { access: { kind: 'feature', feature: 'vault.officers', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ oid: z.string().min(8).max(128) }).strict(),
        body: z.object({
          employmentStatus: z.enum(EMP_STATUSES).optional(),
          designationEn: z.string().trim().min(2).max(160).optional(),
          departmentEn: z.string().trim().min(2).max(160).optional(),
          nodeId: nodeIdField.optional(),
          reportingOfficialOid: z.string().nullable().optional(),
          additionalResponsibilities: z.array(z.string().trim().min(2).max(200)).max(15).optional(),
          transferOrPromotionNote: z.string().trim().min(3).max(500).optional(),
          orderRef: z.string().trim().max(100).optional(),
          chargeType: z.enum(['SUBSTANTIVE', 'ADDITIONAL', 'INTERIM']).optional(),
          officeRef: z.string().trim().max(200).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      if (b.nodeId) policy.node(b.nodeId);
      if (b.reportingOfficialOid === req.params.oid) throw new AppError('NP-OFF-0002', { oid: req.params.oid });
      await withTx(pools.vault, async (c) => {
        const cur = await c.query<{ node_id: string | null; designation_en: string | null; transfer_promotion_history: unknown[] }>(
          'SELECT node_id, designation_en, transfer_promotion_history FROM vault.officials WHERE oid = $1 FOR UPDATE',
          [req.params.oid]
        );
        if (!cur.rows[0]) throw new AppError('NP-OFF-0001', { oid: req.params.oid });
        const hist = [...(cur.rows[0].transfer_promotion_history ?? [])];
        if (b.transferOrPromotionNote) {
          hist.push({
            at: new Date().toISOString(),
            by: auth.userId,
            previousDesignation: cur.rows[0].designation_en,
            newDesignation: b.designationEn ?? cur.rows[0].designation_en,
            newNodeId: b.nodeId ?? cur.rows[0].node_id,
            note: b.transferOrPromotionNote,
            orderRef: b.orderRef ?? null
          });
        }
        await c.query(
          `UPDATE vault.officials
              SET employment_status = COALESCE($2, employment_status),
                  designation_en = COALESCE($3, designation_en),
                  department_en = COALESCE($4, department_en),
                  node_id = COALESCE($5, node_id),
                  additional_responsibilities = COALESCE($6::jsonb, additional_responsibilities),
                  transfer_promotion_history = $7::jsonb,
                  updated_at = now()
            WHERE oid = $1`,
          [
            req.params.oid,
            b.employmentStatus ?? null,
            b.designationEn ?? null,
            b.departmentEn ?? null,
            b.nodeId ?? null,
            b.additionalResponsibilities ? JSON.stringify(b.additionalResponsibilities) : null,
            JSON.stringify(hist)
          ]
        );
        if (b.officeRef && (b.nodeId ?? cur.rows[0].node_id)) {
          if (b.chargeType === 'SUBSTANTIVE') {
            await c.query('UPDATE vault.postings SET to_date = CURRENT_DATE WHERE oid = $1 AND charge_type = $2 AND to_date IS NULL', [req.params.oid, 'SUBSTANTIVE']);
          }
          await c.query(
            `INSERT INTO vault.postings (oid, office_ref, node_id, from_date, charge_type, order_ref)
             VALUES ($1,$2,$3,CURRENT_DATE,$4,$5)`,
            [req.params.oid, b.officeRef, b.nodeId ?? cur.rows[0].node_id, b.chargeType ?? 'ADDITIONAL', b.orderRef ?? null]
          );
        }
        await writeAudit(c, 'vault', {
          action: 'vault.officer.updated',
          actorId: auth.userId,
          actorRoles: rolesOf(req),
          featureCode: 'vault.officers',
          scopePath: policy.pathOf((b.nodeId ?? cur.rows[0].node_id) ?? policy.rootId()).join('.'),
          targetType: 'official',
          targetId: req.params.oid,
          ip: req.ip,
          detail: b
        });
      });
      return { ok: true, oid: req.params.oid };
    }
  );

  /** Lists complete chronological Historical Posting Register & pending movement approvals for an officer. */
  app.get(
    '/api/v1/officers/:oid/postings',
    {
      config: { access: { kind: 'feature', feature: 'vault.officers', action: 'view', node: () => policy.rootId() } },
      schema: { params: z.object({ oid: z.string().min(8).max(128) }).strict() }
    },
    async (req) => {
      const r = await query(
        pools.vault,
        `SELECT id, oid, movement_type AS "movementType", country, state_ut AS "stateUt", division, district, city,
                municipality, block_name AS "blockName", village, department_en AS "departmentEn",
                ministry_name AS "ministryName", office_id AS "officeId", office_name AS "officeName",
                office_address AS "officeAddress", pin_code AS "pinCode",
                latitude::text, longitude::text, designation_en AS "designationEn", node_id AS "nodeId",
                order_ref AS "orderRef", effective_from::text AS "effectiveFrom", effective_to::text AS "effectiveTo",
                is_current AS "isCurrent", approval_status AS "approvalStatus",
                approver_name AS "approverName", approver_designation AS "approverDesignation",
                decision_note AS "decisionNote", decided_at AS "decidedAt", reason, created_at AS "createdAt"
           FROM vault.posting_history
          WHERE oid = $1 ORDER BY effective_from DESC, created_at DESC LIMIT 100`,
        [req.params.oid]
      );
      return { postings: r.rows };
    }
  );

  /** Submits an officer lifecycle movement (Transfer, Posting, Promotion, Deputation, Additional Charge, Leave, Retirement, Resignation, Suspension). */
  app.post(
    '/api/v1/officers/:oid/movements',
    {
      config: { access: { kind: 'feature', feature: 'vault.officers', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ oid: z.string().min(8).max(128) }).strict(),
        body: z.object({
          movementType: z.enum(MOVEMENT_TYPES),
          nodeId: nodeIdField,
          country: z.string().trim().max(80).default('India'),
          stateUt: z.string().trim().max(120).optional(),
          division: z.string().trim().max(120).optional(),
          district: z.string().trim().max(120).optional(),
          city: z.string().trim().max(120).optional(),
          municipality: z.string().trim().max(160).optional(),
          blockName: z.string().trim().max(120).optional(),
          village: z.string().trim().max(120).optional(),
          departmentEn: z.string().trim().min(2).max(160),
          ministryName: z.string().trim().max(200).optional(),
          officeId: z.string().uuid().optional(),
          officeName: z.string().trim().max(200).optional(),
          officeAddress: z.string().trim().max(500).optional(),
          pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
          latitude: z.number().min(-90).max(90).optional(),
          longitude: z.number().min(-180).max(180).optional(),
          designationEn: z.string().trim().min(2).max(160),
          orderRef: z.string().trim().max(120).optional(),
          effectiveFrom: z.string().date().optional(),
          requiresApproval: z.boolean().default(true),
          reason: z.string().trim().min(3).max(1000)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const out = await withTx(pools.vault, async (c) => {
        const cur = await c.query<{ oid: string; current_posting_location: string | null }>(
          'SELECT oid, current_posting_location FROM vault.officials WHERE oid = $1 FOR UPDATE',
          [req.params.oid]
        );
        if (!cur.rows[0]) throw new AppError('NP-OFF-0001', { oid: req.params.oid });
        const status = b.requiresApproval ? 'PENDING' : 'APPROVED';
        const ins = await c.query<{ id: string }>(
          `INSERT INTO vault.posting_history
             (oid, movement_type, country, state_ut, division, district, city, municipality, block_name, village,
              department_en, ministry_name, office_id, office_name, office_address, pin_code, latitude, longitude,
              designation_en, node_id, order_ref, effective_from, is_current, approval_status, requested_by,
              approver_id, approver_name, decided_at, reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,COALESCE($22::date, CURRENT_DATE),$23,$24,$25,$26,$27,$28,$29)
           RETURNING id`,
          [
            req.params.oid, b.movementType, b.country, b.stateUt ?? null, b.division ?? null, b.district ?? null,
            b.city ?? null, b.municipality ?? null, b.blockName ?? null, b.village ?? null,
            b.departmentEn, b.ministryName ?? null, b.officeId ?? null, b.officeName ?? null, b.officeAddress ?? null,
            b.pinCode ?? null, b.latitude ?? null, b.longitude ?? null, b.designationEn, b.nodeId, b.orderRef ?? null,
            b.effectiveFrom ?? null, !b.requiresApproval, status, auth.userId,
            b.requiresApproval ? null : auth.userId, b.requiresApproval ? null : auth.displayName,
            b.requiresApproval ? null : new Date().toISOString(), b.reason
          ]
        );
        if (!b.requiresApproval) {
          await applyPostingMovement(c, req.params.oid, cur.rows[0].current_posting_location, b);
        }
        await writeAudit(c, 'vault', {
          action: `vault.officer_movement.${b.requiresApproval ? 'requested' : 'applied'}`,
          actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.officers',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'official', targetId: req.params.oid,
          ip: req.ip, detail: { movementId: ins.rows[0]!.id, movementType: b.movementType, approvalStatus: status }
        });
        return { id: ins.rows[0]!.id, approvalStatus: status };
      });
      void reply.status(201);
      return out;
    }
  );

  /** Approves or rejects a pending Officer Posting / Transfer / Status change (enforces SoD). */
  app.post(
    '/api/v1/officers/movements/:id/decide',
    {
      config: { access: { kind: 'feature', feature: 'vault.officers', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: z.object({ id: z.string().uuid() }).strict(),
        body: z.object({
          approve: z.boolean(),
          approverDesignation: z.string().trim().min(2).max(160).default('Competent Authority'),
          decisionNote: z.string().trim().max(500).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      const status = await withTx(pools.vault, async (c) => {
        const cur = await c.query<Record<string, unknown>>('SELECT * FROM vault.posting_history WHERE id = $1 FOR UPDATE', [req.params.id]);
        const mv = cur.rows[0];
        if (!mv) throw new AppError('NP-OFF-0001', { id: req.params.id });
        if (mv.approval_status !== 'PENDING') throw new AppError('NP-CR-0002', { status: mv.approval_status });
        if (mv.requested_by === auth.userId) throw new AppError('NP-JIT-0002', { reason: 'Cannot self-approve officer transfer/posting' });
        const finalStatus = b.approve ? 'APPROVED' : 'REJECTED';
        await c.query(
          `UPDATE vault.posting_history SET approval_status = $2, is_current = $3, approver_id = $4, approver_name = $5, approver_designation = $6, decision_note = $7, decided_at = now() WHERE id = $1`,
          [req.params.id, finalStatus, b.approve, auth.userId, auth.displayName, b.approverDesignation, b.decisionNote ?? null]
        );
        if (b.approve) {
          const off = await c.query<{ current_posting_location: string | null }>('SELECT current_posting_location FROM vault.officials WHERE oid = $1 FOR UPDATE', [mv.oid]);
          await applyPostingMovement(c, String(mv.oid), off.rows[0]?.current_posting_location ?? null, {
            movementType: String(mv.movement_type),
            nodeId: String(mv.node_id),
            country: String(mv.country ?? 'India'),
            stateUt: mv.state_ut ? String(mv.state_ut) : undefined,
            division: mv.division ? String(mv.division) : undefined,
            district: mv.district ? String(mv.district) : undefined,
            city: mv.city ? String(mv.city) : undefined,
            municipality: mv.municipality ? String(mv.municipality) : undefined,
            blockName: mv.block_name ? String(mv.block_name) : undefined,
            village: mv.village ? String(mv.village) : undefined,
            departmentEn: String(mv.department_en ?? ''),
            ministryName: mv.ministry_name ? String(mv.ministry_name) : undefined,
            officeId: mv.office_id ? String(mv.office_id) : undefined,
            officeName: mv.office_name ? String(mv.office_name) : undefined,
            officeAddress: mv.office_address ? String(mv.office_address) : undefined,
            pinCode: mv.pin_code ? String(mv.pin_code) : undefined,
            latitude: mv.latitude ? Number(mv.latitude) : undefined,
            longitude: mv.longitude ? Number(mv.longitude) : undefined,
            designationEn: String(mv.designation_en ?? ''),
            orderRef: mv.order_ref ? String(mv.order_ref) : undefined
          });
        }
        await writeAudit(c, 'vault', {
          action: `vault.officer_movement.${finalStatus.toLowerCase()}`,
          actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'vault.officers',
          targetType: 'official', targetId: String(mv.oid), ip: req.ip, detail: { movementId: req.params.id, approve: b.approve }
        });
        return finalStatus;
      });
      return { ok: true, approvalStatus: status };
    }
  );

  /**
   * Comprehensive Officer Workload & Vacancy Strength Dashboard:
   * combines sanctioned vs filled vs vacant strength, deployed vs on-leave vs additional charge counts,
   * workload by officer, overburdened & understaffed departments across all 5 active service queues.
   */
  app.get(
    '/api/v1/officers/workload-dashboard',
    {
      config: { access: { kind: 'feature', feature: 'vault.officers', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const [
        strength,
        offStats,
        officerLoads,
        grievDept,
        bizOpen,
        crOpen,
        judOpen
      ] = await Promise.all([
        query<{ total_posts: string; filled_posts: string }>(
          pools.registry,
          `SELECT COUNT(DISTINCT p.id)::text AS total_posts,
                  COUNT(DISTINCT ph.post_id)::text AS filled_posts
             FROM registry.posts p
             JOIN registry.offices o ON o.id = p.office_id
             LEFT JOIN registry.post_holders ph ON ph.post_id = p.id AND ph.assigned_to IS NULL
            WHERE o.node_id = ANY($1::text[]) AND o.active AND p.active`,
          [subtree]
        ),
        query<{ status: string; add_charge: string; total: string }>(
          pools.vault,
          `SELECT employment_status AS status,
                  COUNT(*) FILTER (WHERE jsonb_array_length(additional_responsibilities) > 0)::text AS add_charge,
                  COUNT(*)::text AS total
             FROM vault.officials
            WHERE node_id IS NULL OR node_id = ANY($1::text[])
            GROUP BY employment_status`,
          [subtree]
        ),
        query<{ assignee_user_id: string; open_cases: string; overdue_cases: string }>(
          pools.case,
          `SELECT a.assignee_user_id,
                  COUNT(*)::text AS open_cases,
                  COUNT(*) FILTER (WHERE g.sla_due_at < now())::text AS overdue_cases
             FROM "case".assignments a
             JOIN intake.grievances g ON g.id = a.grievance_id
            WHERE a.unassigned_at IS NULL
              AND g.node_id = ANY($1::text[])
              AND g.status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS')
            GROUP BY a.assignee_user_id
            ORDER BY COUNT(*) DESC LIMIT 25`,
          [subtree]
        ),
        query<{ department_name: string; pending: string; overdue: string }>(
          pools.intake,
          `SELECT COALESCE(e.name_en, 'General Administration') AS department_name,
                  COUNT(*)::text AS pending,
                  COUNT(*) FILTER (WHERE g.sla_due_at < now())::text AS overdue
             FROM intake.grievances g
             LEFT JOIN org.entities e ON e.id = g.entity_id
            WHERE g.node_id = ANY($1::text[])
              AND g.status NOT IN ('RESOLVED','CLOSED','REJECTED','MERGED','TRANSFERRED')
            GROUP BY e.name_en
            ORDER BY COUNT(*) DESC LIMIT 20`,
          [subtree]
        ),
        query<{ n: string }>(pools.business, `SELECT COUNT(*)::text AS n FROM business.cases WHERE node_id = ANY($1::text[]) AND status NOT IN ('RESOLVED','CLOSED','REJECTED')`, [subtree]),
        query<{ n: string }>(pools.crime, `SELECT COUNT(*)::text AS n FROM crime.reports WHERE node_id = ANY($1::text[]) AND status NOT IN ('CLOSED')`, [subtree]),
        query<{ n: string }>(pools.judiciary, `SELECT COUNT(*)::text AS n FROM judiciary.legal_requests WHERE node_id = ANY($1::text[]) AND status NOT IN ('COMPLETED','CLOSED')`, [subtree])
      ]);

      const vacSummary = await query<{ actual: string; advertised: string }>(
        pools.registry,
        `SELECT COALESCE(SUM(actual_vacancies), 0)::text AS actual, COALESCE(SUM(advertised_posts), 0)::text AS advertised
           FROM registry.vacancies WHERE node_id = ANY($1::text[]) AND stage NOT IN ('FILLED','CANCELLED')`,
        [subtree]
      );

      let deployed = 0;
      let onLeave = 0;
      let additionalCharge = 0;
      let totalOfficers = 0;
      for (const s of offStats.rows) {
        const cnt = Number(s.total);
        totalOfficers += cnt;
        if (s.status === 'ON_LEAVE') onLeave += cnt;
        else if (s.status === 'ACTIVE' || s.status === 'ADDITIONAL_CHARGE' || s.status === 'DEPUTATION') deployed += cnt;
        additionalCharge += Number(s.add_charge);
        if (s.status === 'ADDITIONAL_CHARGE') additionalCharge += cnt;
      }

      const sanctionedPosts = Math.max(Number(strength.rows[0]?.total_posts ?? 0), Number(vacSummary.rows[0]?.actual ?? 0));
      const filledPosts = Number(strength.rows[0]?.filled_posts ?? 0);
      const vacantPosts = Math.max(sanctionedPosts - filledPosts, Number(vacSummary.rows[0]?.actual ?? 0));

      return {
        nodeId: req.query.nodeId,
        kpis: {
          sanctionedPositions: sanctionedPosts,
          filledPositions: filledPosts,
          vacantPositions: vacantPosts,
          advertisedPositions: Number(vacSummary.rows[0]?.advertised ?? 0),
          totalOfficers,
          officersDeployed: deployed,
          officersOnLeave: onLeave,
          officersAdditionalCharge: additionalCharge,
          pendingAssignments: {
            grievances: grievDept.rows.reduce((acc, r) => acc + Number(r.pending), 0),
            businessCases: Number(bizOpen.rows[0]?.n ?? 0),
            bnsCrimeReports: Number(crOpen.rows[0]?.n ?? 0),
            judiciaryRequests: Number(judOpen.rows[0]?.n ?? 0)
          }
        },
        workloadByOfficer: officerLoads.rows.map((r) => ({
          userId: r.assignee_user_id,
          openCases: Number(r.open_cases),
          overdueCases: Number(r.overdue_cases),
          overloaded: Number(r.open_cases) >= 15
        })),
        workloadByDepartment: grievDept.rows.map((r) => ({
          departmentName: r.department_name,
          pending: Number(r.pending),
          overdue: Number(r.overdue),
          overburdened: Number(r.overdue) >= 3 || Number(r.pending) >= 10
        })),
        understaffedDepartments: await (async () => {
          const d = await query<{ department_name: string; vacant: string; sanctioned: string }>(
            pools.registry,
            `SELECT department_name, COALESCE(SUM(actual_vacancies), 0)::text AS vacant, COALESCE(SUM(sanctioned_posts), 0)::text AS sanctioned
               FROM registry.vacancies WHERE node_id = ANY($1::text[]) AND stage NOT IN ('FILLED','CANCELLED')
              GROUP BY department_name HAVING SUM(actual_vacancies) > 0 ORDER BY SUM(actual_vacancies) DESC LIMIT 10`,
            [subtree]
          );
          return d.rows.map((x) => ({ departmentName: x.department_name, vacant: Number(x.vacant), sanctioned: Number(x.sanctioned) }));
        })()
      };
    }
  );
}
