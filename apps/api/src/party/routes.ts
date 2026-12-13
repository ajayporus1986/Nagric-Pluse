/**
 * Party realm, assisted agents & Elected Representative Desk (`party`, Phase 7, spec F20 / F21).
 *
 *   GET  /api/v1/party/units?nodeId=
 *   GET  /api/v1/party/workers?nodeId=
 *   POST /api/v1/party/workers                  register cadre or NONE-affiliated assisted agent
 *   POST /api/v1/party/assignments              bind worker to election area or scope node
 *   DELETE /api/v1/party/assignments/:id        revoke assignment
 *   GET  /api/v1/party/area-view?nodeId=&areaId= watermarked non-PII area issues + access_log
 *   POST /api/v1/party/verifications            record field verification with explicit consent ref
 *   POST /api/v1/party/contact-requests         worker/rep requests opt-in citizen contact (no raw phone!)
 *   GET  /api/v1/citizen/contact-requests       citizen's pending/decided party contact requests
 *   POST /api/v1/citizen/contact-requests/:id/decide citizen approves/denies contact request
 *   GET  /api/v1/party/escalations?nodeId=      Rep Desk actions & escalated queue
 *   POST /api/v1/party/escalations              Elected Representative pushes case up a level with note
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { resolveActor } from '../http/actor.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { decryptField, encryptField, randomToken } from '../security/crypto.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();
const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const areaIdField = z.string().regex(/^[A-Za-z0-9_-]{2,64}$/);

export function registerPartyRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring } = deps;

  app.get(
    '/api/v1/party/designations',
    { config: { access: { kind: 'feature', feature: 'party.units', action: 'view', node: () => policy.rootId() } } },
    async () => {
      const r = await query(
        pools.party,
        'SELECT code, category, name_en AS "nameEn", name_hi AS "nameHi", active FROM party.designation_types ORDER BY category, name_en'
      );
      return { designations: r.rows };
    }
  );

  app.get(
    '/api/v1/party/units',
    {
      config: { access: { kind: 'feature', feature: 'party.units', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{ id: string; party_code: string; name_en: string; name_hi: string; node_id: string; status: string }>(
        pools.party,
        'SELECT id, party_code, name_en, name_hi, node_id, status FROM party.units WHERE node_id = ANY($1::text[]) ORDER BY party_code',
        [subtree]
      );
      return { units: r.rows.map((u) => ({ id: u.id, partyCode: u.party_code, nameEn: u.name_en, nameHi: u.name_hi, nodeId: u.node_id, status: u.status })) };
    }
  );

  app.get(
    '/api/v1/party/workers',
    {
      config: { access: { kind: 'feature', feature: 'party.units', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          category: z.enum(['CADRE', 'ASSISTED_AGENT', 'REPRESENTATIVE_DESK']).optional(),
          status: z.enum(['ACTIVE', 'EXPIRED', 'SUSPENDED', 'ARCHIVED']).optional(),
          designation: z.string().trim().max(120).optional(),
          q: z.string().trim().max(120).optional()
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; unit_id: string | null; user_id: string; display_name: string; full_name: string | null;
        phone_enc: Buffer | null; email_enc: Buffer | null; party_code: string | null; party_name: string | null;
        designation: string | null; position_category: string; selection_mode: string; appointing_authority: string | null;
        appointed_at: string | null; tenure_start: string | null; tenure_end: string | null; status: string;
        state_node_id: string | null; district_node_id: string | null; city_node_id: string | null; node_id: string | null;
        associated_office: string | null; additional_responsibilities: string[]; supporting_media_ids: string[];
        nomination_history: unknown[]; affiliation: string; agent_kind: string; training_status: string; active: boolean;
      }>(
        pools.party,
        // sort_name is selected explicitly: PostgreSQL requires every ORDER BY
        // expression to appear in the select list of a SELECT DISTINCT. It is a
        // function of two already-selected columns, so it adds no distinctness.
        `SELECT DISTINCT w.id, w.unit_id, w.user_id, u.display_name, w.full_name, w.phone_enc, w.email_enc,
                pu.party_code, pu.name_en AS party_name, w.designation, w.position_category, w.selection_mode,
                w.appointing_authority, w.appointed_at::text, w.tenure_start::text, w.tenure_end::text, w.status,
                w.state_node_id, w.district_node_id, w.city_node_id, w.node_id, w.associated_office,
                w.additional_responsibilities, w.supporting_media_ids, w.nomination_history,
                w.affiliation, w.agent_kind, w.training_status, w.active,
                COALESCE(w.full_name, u.display_name) AS sort_name
           FROM party.workers w
           JOIN iam.users u ON u.id = w.user_id
           LEFT JOIN party.assignments a ON a.worker_id = w.id AND a.revoked_at IS NULL
           LEFT JOIN party.units pu ON pu.id = w.unit_id
          WHERE (w.node_id = ANY($1::text[]) OR a.node_id = ANY($1::text[]) OR pu.node_id = ANY($1::text[]))
            AND ($2::text IS NULL OR w.position_category = $2)
            AND ($3::text IS NULL OR w.status = $3)
            AND ($4::text IS NULL OR w.designation ILIKE '%' || $4 || '%')
            AND ($5::text IS NULL OR COALESCE(w.full_name, u.display_name) ILIKE '%' || $5 || '%' OR COALESCE(pu.party_code,'') ILIKE '%' || $5 || '%')
          ORDER BY sort_name LIMIT 500`,
        [subtree, req.query.category ?? null, req.query.status ?? null, req.query.designation ?? null, req.query.q ?? null]
      );
      const today = new Date().toISOString().slice(0, 10);
      return {
        workers: r.rows.map((w) => {
          let phone: string | null = null;
          let email: string | null = null;
          if (w.phone_enc) {
            try { phone = decryptField(ring, w.phone_enc.toString('utf8'), `party.phone:${w.user_id}`); } catch { phone = null; }
          }
          if (w.email_enc) {
            try { email = decryptField(ring, w.email_enc.toString('utf8'), `party.email:${w.user_id}`); } catch { email = null; }
          }
          const isExpired = Boolean(w.tenure_end && w.tenure_end < today && w.status === 'ACTIVE');
          return {
            id: w.id, unitId: w.unit_id, userId: w.user_id, displayName: w.full_name ?? w.display_name,
            fullName: w.full_name ?? w.display_name, phone, email, partyCode: w.party_code, partyName: w.party_name,
            designation: w.designation, positionCategory: w.position_category, selectionMode: w.selection_mode,
            appointingAuthority: w.appointing_authority, appointedAt: w.appointed_at,
            tenureStart: w.tenure_start, tenureEnd: w.tenure_end, expired: isExpired,
            status: isExpired ? 'EXPIRED' : w.status,
            stateNodeId: w.state_node_id, districtNodeId: w.district_node_id, cityNodeId: w.city_node_id,
            nodeId: w.node_id, associatedOffice: w.associated_office,
            additionalResponsibilities: w.additional_responsibilities, supportingMediaIds: w.supporting_media_ids,
            nominationHistory: w.nomination_history, affiliation: w.affiliation,
            agentKind: w.agent_kind, trainingStatus: w.training_status, active: w.active
          };
        })
      };
    }
  );

  app.post(
    '/api/v1/party/workers',
    {
      config: { access: { kind: 'feature', feature: 'party.units', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          userId: z.string().uuid(),
          affiliation: z.enum(['PARTY', 'NONE']),
          unitId: z.string().uuid().optional(),
          agentKind: z.enum(['CADRE', 'CSC', 'ASHA', 'ANGANWADI', 'SHG', 'PANCHAYAT', 'NAGRIK_MITRA']).default('CADRE'),
          appointmentId: z.string().uuid().optional(),
          fullName: z.string().trim().min(2).max(180).optional(),
          phone: z.string().trim().min(7).max(20).optional(),
          email: z.string().email().optional(),
          designation: z.string().trim().max(160).optional(),
          positionCategory: z.enum(['CADRE', 'ASSISTED_AGENT', 'REPRESENTATIVE_DESK']).default('CADRE'),
          selectionMode: z.enum(['NOMINATED', 'ELECTED', 'APPOINTED']).default('NOMINATED'),
          appointingAuthority: z.string().trim().max(200).optional(),
          appointedAt: z.string().date().optional(),
          tenureStart: z.string().date().optional(),
          tenureEnd: z.string().date().optional(),
          stateNodeId: nodeIdField.optional(),
          districtNodeId: nodeIdField.optional(),
          cityNodeId: nodeIdField.optional(),
          associatedOffice: z.string().trim().max(200).optional(),
          additionalResponsibilities: z.array(z.string().trim().min(2).max(200)).max(15).default([]),
          supportingMediaIds: z.array(z.string().uuid()).max(10).default([])
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      if (b.affiliation === 'PARTY' && !b.unitId) throw new AppError('NP-PARTY-0002', { reason: 'party worker needs unitId' });
      const phoneEnc = b.phone ? Buffer.from(encryptField(ring, b.phone, `party.phone:${b.userId}`), 'utf8') : null;
      const emailEnc = b.email ? Buffer.from(encryptField(ring, b.email, `party.email:${b.userId}`), 'utf8') : null;
      const initHist = [{
        at: new Date().toISOString(), by: auth.userId, selectionMode: b.selectionMode,
        designation: b.designation ?? b.agentKind, authority: b.appointingAuthority ?? null,
        tenureStart: b.tenureStart ?? null, tenureEnd: b.tenureEnd ?? null
      }];
      const id = await withTx(pools.party, async (c) => {
        const up = await c.query<{ id: string }>(
          `INSERT INTO party.workers
             (unit_id, user_id, affiliation, agent_kind, appointment_id, verified_by,
              full_name, phone_enc, email_enc, designation, position_category, selection_mode,
              appointing_authority, appointed_at, tenure_start, tenure_end, status,
              state_node_id, district_node_id, city_node_id, node_id, associated_office,
              additional_responsibilities, supporting_media_ids, nomination_history)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::date,$15::date,$16::date,'ACTIVE',$17,$18,$19,$20,$21,$22,$23,$24::jsonb)
           ON CONFLICT (user_id) DO UPDATE SET
             unit_id = EXCLUDED.unit_id, affiliation = EXCLUDED.affiliation, agent_kind = EXCLUDED.agent_kind,
             full_name = COALESCE(EXCLUDED.full_name, party.workers.full_name),
             phone_enc = COALESCE(EXCLUDED.phone_enc, party.workers.phone_enc),
             email_enc = COALESCE(EXCLUDED.email_enc, party.workers.email_enc),
             designation = COALESCE(EXCLUDED.designation, party.workers.designation),
             position_category = EXCLUDED.position_category, selection_mode = EXCLUDED.selection_mode,
             appointing_authority = COALESCE(EXCLUDED.appointing_authority, party.workers.appointing_authority),
             appointed_at = COALESCE(EXCLUDED.appointed_at, party.workers.appointed_at),
             tenure_start = COALESCE(EXCLUDED.tenure_start, party.workers.tenure_start),
             tenure_end = COALESCE(EXCLUDED.tenure_end, party.workers.tenure_end),
             node_id = EXCLUDED.node_id, state_node_id = EXCLUDED.state_node_id,
             district_node_id = EXCLUDED.district_node_id, city_node_id = EXCLUDED.city_node_id,
             associated_office = COALESCE(EXCLUDED.associated_office, party.workers.associated_office),
             additional_responsibilities = EXCLUDED.additional_responsibilities,
             supporting_media_ids = EXCLUDED.supporting_media_ids,
             nomination_history = party.workers.nomination_history || EXCLUDED.nomination_history,
             status = 'ACTIVE', active = true, archived_at = NULL, updated_at = now()
           RETURNING id`,
          [
            b.affiliation === 'PARTY' ? b.unitId : null, b.userId, b.affiliation, b.agentKind, b.appointmentId ?? null, auth.userId,
            b.fullName ?? null, phoneEnc, emailEnc, b.designation ?? null, b.positionCategory, b.selectionMode,
            b.appointingAuthority ?? null, b.appointedAt ?? null, b.tenureStart ?? null, b.tenureEnd ?? null,
            b.stateNodeId ?? null, b.districtNodeId ?? null, b.cityNodeId ?? null, b.nodeId, b.associatedOffice ?? null,
            b.additionalResponsibilities, b.supportingMediaIds, JSON.stringify(initHist)
          ]
        );
        await writeAudit(c, 'party', {
          action: 'party.worker.registered', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.units',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'party_worker', targetId: up.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { affiliation: b.affiliation, agentKind: b.agentKind, positionCategory: b.positionCategory }
        });
        return up.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  /** Updates, deactivates, or archives a Party Cadre / Assisted Agent / Representative Desk record cleanly. */
  app.patch(
    '/api/v1/party/workers/:id',
    {
      config: { access: { kind: 'feature', feature: 'party.units', action: 'update', node: () => policy.rootId() } },
      schema: {
        params: uuidParam,
        body: z.object({
          designation: z.string().trim().max(160).optional(),
          status: z.enum(['ACTIVE', 'EXPIRED', 'SUSPENDED', 'ARCHIVED']).optional(),
          tenureEnd: z.string().date().optional(),
          trainingStatus: z.enum(['PENDING', 'CERTIFIED', 'REVOKED']).optional(),
          additionalResponsibilities: z.array(z.string().trim().min(2).max(200)).max(15).optional(),
          note: z.string().trim().max(500).optional()
        }).strict()
      }
    },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.party, async (c) => {
        const up = await c.query<{ node_id: string | null }>(
          `UPDATE party.workers
              SET designation = COALESCE($2, designation),
                  status = COALESCE($3, status),
                  tenure_end = COALESCE($4::date, tenure_end),
                  training_status = COALESCE($5, training_status),
                  additional_responsibilities = COALESCE($6, additional_responsibilities),
                  active = CASE WHEN $3 IN ('SUSPENDED','ARCHIVED') THEN false WHEN $3 = 'ACTIVE' THEN true ELSE active END,
                  archived_at = CASE WHEN $3 = 'ARCHIVED' THEN now() WHEN $3 = 'ACTIVE' THEN NULL ELSE archived_at END,
                  updated_at = now()
            WHERE id = $1 RETURNING node_id`,
          [req.params.id, b.designation ?? null, b.status ?? null, b.tenureEnd ?? null, b.trainingStatus ?? null, b.additionalResponsibilities ?? null]
        );
        if (!up.rows[0]) throw new AppError('NP-PARTY-0001', { id: req.params.id });
        await writeAudit(c, 'party', {
          action: 'party.worker.updated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.units',
          scopePath: policy.pathOf(up.rows[0].node_id ?? policy.rootId()).join('.'), targetType: 'party_worker',
          targetId: req.params.id, ip: req.ip, detail: b
        });
      });
      return { ok: true, id: req.params.id };
    }
  );

  app.post(
    '/api/v1/party/assignments',
    {
      config: { access: { kind: 'feature', feature: 'party.units', action: 'update', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          workerId: z.string().uuid(),
          areaKind: z.enum(['NODE', 'ELECTION_AREA']),
          areaId: areaIdField,
          nodeId: nodeIdField
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      policy.node(b.nodeId);
      const id = await withTx(pools.party, async (c) => {
        const w = await c.query('SELECT 1 FROM party.workers WHERE id = $1 AND active', [b.workerId]);
        if (!w.rowCount) throw new AppError('NP-PARTY-0001', { workerId: b.workerId });
        if (b.areaKind === 'ELECTION_AREA') {
          const a = await c.query('SELECT 1 FROM geo.election_areas WHERE id = $1 AND active', [b.areaId]);
          if (!a.rowCount) throw new AppError('NP-GEO-0001', { areaId: b.areaId });
        }
        const ins = await c.query<{ id: string }>(
          'INSERT INTO party.assignments (worker_id, area_kind, area_id, node_id) VALUES ($1,$2,$3,$4) RETURNING id',
          [b.workerId, b.areaKind, b.areaId, b.nodeId]
        );
        await writeAudit(c, 'party', {
          action: 'party.assignment.created', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.units',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'party_assignment', targetId: ins.rows[0]!.id,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { areaKind: b.areaKind, areaId: b.areaId }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.delete(
    '/api/v1/party/assignments/:id',
    {
      config: {
        access: {
          kind: 'feature', feature: 'party.units', action: 'update',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.party, 'SELECT node_id FROM party.assignments WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-PARTY-0001', { id: (req.params as { id: string }).id });
            return r.rows[0].node_id;
          }
        }
      },
      schema: { params: uuidParam }
    },
    async (req) => {
      const auth = authOf(req);
      await withTx(pools.party, async (c) => {
        const r = await c.query<{ node_id: string }>(
          'UPDATE party.assignments SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING node_id',
          [req.params.id]
        );
        if (!r.rows[0]) throw new AppError('NP-PARTY-0001', { id: req.params.id });
        await writeAudit(c, 'party', {
          action: 'party.assignment.revoked', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.units',
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'party_assignment', targetId: req.params.id,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
      });
      return { ok: true };
    }
  );

  // Watermarked equal-tooling non-PII area view (F20/F21).
  app.get(
    '/api/v1/party/area-view',
    {
      config: { access: { kind: 'feature', feature: 'party.area_view', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, areaId: areaIdField.optional() }).strict() }
    },
    async (req) => {
      const auth = authOf(req);
      await moduleRateLimit(pools.party, 'party', `party-view:${auth.userId}`, 120, 60);
      let targetNodes = policy.subtree(req.query.nodeId, 5000);
      if (req.query.areaId) {
        const mapped = await query<{ node_id: string }>(pools.party, 'SELECT node_id FROM geo.area_nodes WHERE area_id = $1', [req.query.areaId]);
        if (!mapped.rowCount) throw new AppError('NP-GEO-0001', { areaId: req.query.areaId });
        const allowedSet = new Set(targetNodes);
        targetNodes = mapped.rows.map((m) => m.node_id).filter((n) => allowedSet.has(n));
        if (targetNodes.length === 0) throw new AppError('NP-POL-0001', { areaId: req.query.areaId });
      }
      // Strict parity: never return citizen_id, phone, sensitive_flags cases, or un-scrubbed subject/description.
      const rows = await query<{
        id: string; reference_code: string; node_id: string; entity_id: string | null; subject: string;
        summary_scrubbed: string | null; status: string; escalation_level: number; sla_due_at: string | null; created_at: string; locality_id: string | null;
      }>(
        pools.party,
        `SELECT g.id, g.reference_code, g.node_id, g.entity_id, g.subject, g.summary_scrubbed, g.status, g.escalation_level, g.sla_due_at, g.created_at, g.locality_id
           FROM intake.grievances g
          WHERE g.node_id = ANY($1::text[]) AND g.status <> 'MERGED'
            AND NOT EXISTS (SELECT 1 FROM "case".sensitive_flags sf WHERE sf.grievance_id = g.id)
          ORDER BY g.created_at DESC LIMIT 200`,
        [targetNodes]
      );

      const unitRes = await query<{ party_code: string }>(
        pools.party,
        `SELECT coalesce(u.party_code, w.agent_kind) AS party_code
           FROM party.workers w LEFT JOIN party.units u ON u.id = w.unit_id WHERE w.user_id = $1`,
        [auth.userId]
      );
      const partyCode = unitRes.rows[0]?.party_code ?? rolesOf(req)[0] ?? 'REP';
      await query(
        pools.party,
        'INSERT INTO party.access_log (user_id, party_code, view_name, filters, rows_returned) VALUES ($1,$2,$3,$4,$5)',
        [auth.userId, partyCode, 'area-view', JSON.stringify({ nodeId: req.query.nodeId, areaId: req.query.areaId ?? null }), rows.rows.length]
      );

      return {
        watermark: { viewerId: auth.userId, issuedAt: new Date().toISOString() },
        issues: rows.rows.map((x) => ({
          id: x.id, referenceCode: x.reference_code, nodeId: x.node_id, entityId: x.entity_id,
          subject: scrubPersonalData(x.subject).scrubbed, summary: x.summary_scrubbed ?? scrubPersonalData(x.subject).scrubbed,
          status: x.status, escalationLevel: x.escalation_level, slaDueAt: x.sla_due_at,
          createdAt: x.created_at, localityId: x.locality_id
        }))
      };
    }
  );

  app.post(
    '/api/v1/party/verifications',
    {
      config: { access: { kind: 'feature', feature: 'party.area_view', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          grievanceId: z.string().uuid(),
          consentRef: z.string().trim().min(2).max(120),
          outcome: z.enum(['CONFIRMED_GENUINE', 'NEEDS_INFO', 'UNREACHABLE']),
          note: z.string().trim().max(1000).optional()
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const wRes = await query<{ id: string }>(pools.party, 'SELECT id FROM party.workers WHERE user_id = $1 AND active', [auth.userId]);
      if (!wRes.rows[0]) throw new AppError('NP-PARTY-0001', { userId: auth.userId });
      const id = await withTx(pools.party, async (c) => {
        const g = await c.query<{ node_id: string }>('SELECT node_id FROM intake.grievances WHERE id = $1', [b.grievanceId]);
        if (!g.rows[0]) throw new AppError('NP-INTAKE-0001', { id: b.grievanceId });
        if (!policy.subtree(b.nodeId, 5000).includes(g.rows[0].node_id)) throw new AppError('NP-POL-0001', { grievanceId: b.grievanceId });
        const scrubbed = b.note ? scrubPersonalData(b.note).scrubbed : null;
        const ins = await c.query<{ id: string }>(
          'INSERT INTO party.verifications (grievance_id, worker_id, consent_ref, outcome, note_scrubbed) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [b.grievanceId, wRes.rows[0]!.id, b.consentRef, b.outcome, scrubbed]
        );
        await writeAudit(c, 'party', {
          action: 'party.verification.recorded', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.area_view',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'grievance', targetId: b.grievanceId,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { outcome: b.outcome }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  app.post(
    '/api/v1/party/contact-requests',
    {
      config: { access: { kind: 'feature', feature: 'party.area_view', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          grievanceId: z.string().uuid(),
          purpose: z.string().trim().min(5).max(500)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const g = await query<{ citizen_id: string | null; node_id: string }>(pools.party, 'SELECT citizen_id, node_id FROM intake.grievances WHERE id = $1', [b.grievanceId]);
      if (!g.rows[0]) throw new AppError('NP-INTAKE-0001', { id: b.grievanceId });
      if (!policy.subtree(b.nodeId, 5000).includes(g.rows[0].node_id)) throw new AppError('NP-POL-0001', { grievanceId: b.grievanceId });
      if (!g.rows[0].citizen_id) throw new AppError('NP-PARTY-0002', { reason: 'anonymous grievance cannot receive party contact requests' });

      const cRec = await query<{ granted: boolean }>(
        pools.party,
        "SELECT granted FROM consent.records WHERE citizen_id = $1 AND purpose = 'PARTY_CONTACT' ORDER BY id DESC LIMIT 1",
        [g.rows[0].citizen_id]
      );
      if (cRec.rows[0] && !cRec.rows[0].granted) throw new AppError('NP-PARTY-0002', {});

      const id = await withTx(pools.party, async (c) => {
        const dup = await c.query('SELECT 1 FROM party.contact_requests WHERE grievance_id = $1 AND requester_id = $2', [b.grievanceId, auth.userId]);
        if (dup.rowCount) throw new AppError('NP-PARTY-0003', {});
        const ins = await c.query<{ id: string }>(
          'INSERT INTO party.contact_requests (grievance_id, requester_id, node_id, purpose) VALUES ($1,$2,$3,$4) RETURNING id',
          [b.grievanceId, auth.userId, g.rows[0]!.node_id, b.purpose]
        );
        await writeAudit(c, 'party', {
          action: 'party.contact.requested', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.area_view',
          scopePath: policy.pathOf(g.rows[0]!.node_id).join('.'), targetType: 'grievance', targetId: b.grievanceId,
          decision: req.decision?.decision ?? null, ip: req.ip
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id, status: 'PENDING' };
    }
  );

  app.get('/api/v1/citizen/contact-requests', { config: { access: { kind: 'public' } } }, async (req) => {
    const actor = await resolveActor(req, deps);
    if (actor.kind !== 'CITIZEN') throw new AppError('NP-CIT-0008', {});
    const r = await query<{
      id: string; grievance_id: string; reference_code: string; subject: string; purpose: string;
      citizen_decision: string; channel_session: string | null; created_at: string;
    }>(
      pools.party,
      `SELECT cr.id, cr.grievance_id, g.reference_code, g.subject, cr.purpose, cr.citizen_decision, cr.channel_session, cr.created_at
         FROM party.contact_requests cr
         JOIN intake.grievances g ON g.id = cr.grievance_id
        WHERE g.citizen_id = $1 ORDER BY cr.created_at DESC LIMIT 100`,
      [actor.citizen.citizenId]
    );
    return {
      requests: r.rows.map((x) => ({
        id: x.id, grievanceId: x.grievance_id, referenceCode: x.reference_code, subject: x.subject,
        purpose: x.purpose, decision: x.citizen_decision, channelSession: x.channel_session, createdAt: x.created_at
      }))
    };
  });

  app.post(
    '/api/v1/citizen/contact-requests/:id/decide',
    {
      config: { access: { kind: 'public' } },
      schema: { params: uuidParam, body: z.object({ decision: z.enum(['GRANTED', 'DENIED']) }).strict() }
    },
    async (req) => {
      const actor = await resolveActor(req, deps);
      if (actor.kind !== 'CITIZEN') throw new AppError('NP-CIT-0008', {});
      return withTx(pools.party, async (c) => {
        const r = await c.query<{ id: string; grievance_id: string; node_id: string; citizen_id: string | null; citizen_decision: string }>(
          `SELECT cr.id, cr.grievance_id, cr.node_id, g.citizen_id, cr.citizen_decision
             FROM party.contact_requests cr JOIN intake.grievances g ON g.id = cr.grievance_id
            WHERE cr.id = $1 FOR UPDATE`,
          [req.params.id]
        );
        if (!r.rows[0] || r.rows[0].citizen_id !== actor.citizen.citizenId) throw new AppError('NP-PARTY-0001', { id: req.params.id });
        if (r.rows[0].citizen_decision !== 'PENDING') throw new AppError('NP-PARTY-0003', { decision: r.rows[0].citizen_decision });
        const channelSession = req.body.decision === 'GRANTED' ? `ch_${randomToken().slice(0, 24)}` : null;
        await c.query(
          'UPDATE party.contact_requests SET citizen_decision = $2, channel_session = $3, decided_at = now() WHERE id = $1',
          [r.rows[0].id, req.body.decision, channelSession]
        );
        await writeAudit(c, 'party', {
          action: 'party.contact.decided', actorId: actor.citizen.citizenId,
          scopePath: policy.pathOf(r.rows[0].node_id).join('.'), targetType: 'contact_request', targetId: r.rows[0].id,
          ip: req.ip, detail: { decision: req.body.decision }
        });
        return { ok: true, decision: req.body.decision, channelSession };
      });
    }
  );

  // Elected Representative Desk: list/create constituency escalations (F21).
  app.get(
    '/api/v1/party/escalations',
    {
      config: { access: { kind: 'feature', feature: 'party.escalations', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        id: string; grievance_id: string; reference_code: string; subject: string; area_id: string;
        action_kind: string; note: string; created_at: string;
      }>(
        pools.party,
        `SELECT ra.id, ra.grievance_id, g.reference_code, g.subject, ra.area_id, ra.action_kind, ra.note, ra.created_at
           FROM party.rep_actions ra JOIN intake.grievances g ON g.id = ra.grievance_id
          WHERE g.node_id = ANY($1::text[]) ORDER BY ra.created_at DESC LIMIT 200`,
        [subtree]
      );
      return {
        escalations: r.rows.map((x) => ({
          id: x.id, grievanceId: x.grievance_id, referenceCode: x.reference_code, subject: scrubPersonalData(x.subject).scrubbed,
          areaId: x.area_id, actionKind: x.action_kind, note: x.note, createdAt: x.created_at
        }))
      };
    }
  );

  app.post(
    '/api/v1/party/escalations',
    {
      config: { access: { kind: 'feature', feature: 'party.escalations', action: 'create', node: (req) => (req.body as { nodeId: string }).nodeId } },
      schema: {
        body: z.object({
          nodeId: nodeIdField,
          areaId: areaIdField,
          grievanceId: z.string().uuid(),
          actionKind: z.enum(['ESCALATE', 'ENDORSE', 'FOLLOW_UP']).default('ESCALATE'),
          note: z.string().trim().min(5).max(1000)
        }).strict()
      }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const b = req.body;
      const id = await withTx(pools.party, async (c) => {
        const g = await c.query<{ id: string; node_id: string; status: string; escalation_level: number }>(
          'SELECT id, node_id, status, escalation_level FROM intake.grievances WHERE id = $1 FOR UPDATE',
          [b.grievanceId]
        );
        if (!g.rows[0]) throw new AppError('NP-INTAKE-0001', { id: b.grievanceId });
        if (!policy.subtree(b.nodeId, 5000).includes(g.rows[0].node_id)) throw new AppError('NP-POL-0001', { grievanceId: b.grievanceId });
        if (['CLOSED', 'REJECTED', 'MERGED', 'TRANSFERRED'].includes(g.rows[0].status)) throw new AppError('NP-CASE-0008', { status: g.rows[0].status });
        const area = await c.query(
          'SELECT 1 FROM geo.election_areas a JOIN geo.area_nodes an ON an.area_id = a.id WHERE a.id = $1 AND a.active AND an.node_id = ANY($2::text[]) LIMIT 1',
          [b.areaId, policy.pathOf(g.rows[0].node_id)]
        );
        if (!area.rowCount) throw new AppError('NP-GEO-0001', { areaId: b.areaId });
        const ins = await c.query<{ id: string }>(
          'INSERT INTO party.rep_actions (grievance_id, area_id, actor_id, action_kind, note) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [b.grievanceId, b.areaId, auth.userId, b.actionKind, b.note]
        );
        if (b.actionKind === 'ESCALATE') {
          await c.query('UPDATE intake.grievances SET escalation_level = least(escalation_level + 1, 3), updated_at = now() WHERE id = $1', [b.grievanceId]);
        }
        await c.query(
          `INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, actor_user_id, note) VALUES ($1,$2,$2,$3,$4)`,
          [b.grievanceId, g.rows[0].status, auth.userId, `Rep Desk (${b.areaId}, ${b.actionKind}): ${b.note}`]
        );
        await writeAudit(c, 'party', {
          action: 'party.rep.escalated', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.escalations',
          scopePath: policy.pathOf(g.rows[0].node_id).join('.'), targetType: 'grievance', targetId: b.grievanceId,
          decision: req.decision?.decision ?? null, ip: req.ip, detail: { areaId: b.areaId, actionKind: b.actionKind }
        });
        return ins.rows[0]!.id;
      });
      void reply.status(201);
      return { id };
    }
  );

  /** Authorized audited CSV export of party cadre, assisted agent & representative desk records (phones excluded by default). */
  app.get(
    '/api/v1/party/workers/export',
    {
      config: { access: { kind: 'feature', feature: 'party.units', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async (req, reply) => {
      const auth = authOf(req);
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const r = await query<{
        full_name: string | null; display_name: string; position_category: string; designation: string | null;
        party_code: string | null; selection_mode: string; status: string; tenure_start: string | null;
        tenure_end: string | null; node_id: string | null; associated_office: string | null;
      }>(
        pools.party,
        // sort_name is selected explicitly: see the note on the workers query above.
        `SELECT DISTINCT w.full_name, u.display_name, w.position_category, w.designation, pu.party_code,
                w.selection_mode, w.status, w.tenure_start::text, w.tenure_end::text, w.node_id, w.associated_office,
                COALESCE(w.full_name, u.display_name) AS sort_name
           FROM party.workers w
           JOIN iam.users u ON u.id = w.user_id
           LEFT JOIN party.units pu ON pu.id = w.unit_id
          WHERE w.node_id = ANY($1::text[]) OR pu.node_id = ANY($1::text[])
          ORDER BY sort_name`,
        [subtree]
      );
      await withTx(pools.party, (c) =>
        writeAudit(c, 'party', {
          action: 'party.workers.exported', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'party.units',
          scopePath: policy.pathOf(req.query.nodeId).join('.'), ip: req.ip, detail: { count: r.rows.length }
        })
      );
      const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`;
      const csv = [
        'name,category,designation,party_code,selection_mode,status,tenure_start,tenure_end,node_id,associated_office',
        ...r.rows.map((x) => [x.full_name ?? x.display_name, x.position_category, x.designation, x.party_code, x.selection_mode, x.status, x.tenure_start, x.tenure_end, x.node_id, x.associated_office].map(esc).join(','))
      ].join('\n');
      void reply.header('content-type', 'text/csv; charset=utf-8');
      void reply.header('content-disposition', `attachment; filename="party-cadre-${req.query.nodeId}.csv"`);
      return csv;
    }
  );

  /** Lists party access audit log and field verifications inside scope. */
  app.get(
    '/api/v1/party/audit-views',
    {
      config: { access: { kind: 'feature', feature: 'party.units', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField }).strict() }
    },
    async () => {
      const [logs, verifs] = await Promise.all([
        query(pools.party, `SELECT id, user_id AS "userId", party_code AS "partyCode", view_name AS "viewName", rows_returned AS "rowsReturned", created_at AS "createdAt" FROM party.access_log ORDER BY created_at DESC LIMIT 50`),
        query(pools.party, `SELECT id, grievance_id AS "grievanceId", worker_id AS "workerId", outcome, note_scrubbed AS "note", created_at AS "createdAt" FROM party.verifications ORDER BY created_at DESC LIMIT 50`)
      ]);
      return { accessLogs: logs.rows, verifications: verifs.rows };
    }
  );
}
