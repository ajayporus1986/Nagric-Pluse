/**
 * Grievance intake module (Phase 2): citizens and businesses file a
 * grievance against a notified service (registry.services, for SLA
 * tracking) or a general org entity (org.entities), or a plain civic
 * complaint with just a subject. Built on the shared shapes forward-declared
 * in @np/shared (complainantSchema/businessProfileSchema/frictionReportSchema)
 * so later modules (ground audit, named explicitly in the governance
 * research) reuse the same complainant/friction-report block rather than
 * inventing their own.
 *
 *   POST /intake/grievances                       file a grievance (public; citizen session optional unless ANONYMOUS)
 *   GET  /intake/grievances/lookup?referenceCode=  status-only lookup by reference code (public, no PII)
 *   POST /receipts/lookup                          anonymous filer tracks by receipt secret (public; secret in the body, never the URL)
 *   GET  /citizen/grievances                       a signed-in citizen's own complaints
 *   GET  /citizen/grievances/:id                   one of them, with its status timeline and closure-confirmation state
 *   GET  /intake/grievances?nodeId=                staff list in a node's subtree (Lego-gated)
 *   GET  /intake/grievances/:id                    staff detail incl. complainant block and event history
 *   PATCH /intake/grievances/:id/status            staff status transition (Lego-gated, audited)
 *
 * Phase 5 (F01, F03): Idempotency-Key replay, the personal-data scrubber
 * (summary_scrubbed), the area rule (finest available area, or "not sure"),
 * a service may be offered at the filing node or any ancestor, and anonymous
 * filings get a one-time receipt secret and keep no IP address.
 *
 * Filing is checked against the Lego module/feature toggle directly via
 * PolicyService.featureAvailable('intake.grievances', nodeId), the same
 * mechanism citizen.identity uses: citizens hold no role in the Lego model,
 * so the generic staff decision pipeline does not apply to that one route.
 */
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { citizenCookieName, csrfValid, loadCitizenSession, type CitizenAuthContext } from '../citizen/sessions.js';
import { bucketKey, dbRateLimit } from './rate-limit.js';
import { complainantSchema } from '@np/shared';
import { citizenLookupKey, decryptField, encryptField, sha256 } from '../security/crypto.js';
import { scrubPersonalData } from './scrub.js';
import { takeDaily, verifyPow } from './limits.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const referenceCode = z.string().regex(/^NP-[A-Za-z0-9_]{1,64}-\d{6,}$/);

const grievanceCreateBody = z
  .object({
    nodeId: nodeIdField,
    serviceId: z.string().uuid().optional(),
    entityId: z.string().uuid().optional(),
    // Single-window routing (business-sector research §3.4): a grievance may
    // name more than one responsible department. entityId stays the primary
    // one for backward compatibility; these are the rest.
    additionalEntityIds: z.array(z.string().uuid()).max(5).optional(),
    // platform.classification_values(axis_code='grievanceSubtype').code;
    // validated below, same pattern as org.entities.kind. Defaults to the
    // ordinary service-delay fact pattern.
    subtype: z.string().trim().min(1).max(64).default('STANDARD'),
    subject: z.string().trim().min(3).max(300),
    description: z.string().trim().min(1).max(5000),
    locale: z.enum(['hi', 'en']).default('hi'),
    // The filer could not find their exact ward or village (spec F01 area rule): the office routes it.
    areaUnsure: z.boolean().default(false),
    // F08: neighbours may see the (scrubbed) title and add their voice. Off unless the filer turns it on.
    shareable: z.boolean().default(false),
    // F34: where the problem is (optional; the citizen app offers the phone's location). F96: locality within the area.
    location: z.object({ lat: z.number().min(6).max(38), lng: z.number().min(68).max(98) }).strict().optional(),
    localityId: z.string().uuid().optional(),
    pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
    postOffice: z.string().trim().max(120).optional(),
    addressLine: z.string().trim().max(500).optional(),
    complainant: complainantSchema
  })
  .strict();

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
const receiptBody = z.object({ secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

/** What a citizen or receipt-holder sees of a grievance: status and dates, never staff notes or other filers. */
interface PublicTimelineRow { to_status: string; created_at: string }

const STATUSES = ['NEW', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'REJECTED', 'CLOSED', 'MERGED'] as const;
const statusChangeBody = z.object({ toStatus: z.enum(STATUSES), note: z.string().trim().max(2000).optional() }).strict();

/** Allowed forward transitions; anything else throws NP-INTAKE-0003. */
const TRANSITIONS: Record<string, readonly string[]> = {
  NEW: ['ACKNOWLEDGED', 'REJECTED'],
  ACKNOWLEDGED: ['IN_PROGRESS', 'REJECTED'],
  IN_PROGRESS: ['RESOLVED', 'REJECTED'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  REJECTED: ['CLOSED'],
  CLOSED: [],
  // Reached only through POST /intake/grievances/:id/merge (F08); final.
  MERGED: []
};

export function registerIntakeRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg, ring } = deps;
  const volumeKey = citizenLookupKey(cfg.CITIZEN_LOOKUP_KEY, ring);
  const cookieName = citizenCookieName(cfg.COOKIE_SECURE);
  const times = { idleMinutes: cfg.CITIZEN_SESSION_IDLE_MINUTES, absoluteHours: cfg.CITIZEN_SESSION_ABSOLUTE_HOURS };

  /** Loads the citizen session if the cookie is present and valid; null otherwise (never throws). */
  async function optionalCitizen(req: FastifyRequest): Promise<CitizenAuthContext | null> {
    const token = req.cookies[cookieName];
    if (!token) return null;
    try {
      return await loadCitizenSession(pools.citizen, token, times);
    } catch {
      return null;
    }
  }

  function requireCsrfIfCitizen(req: FastifyRequest, citizen: CitizenAuthContext | null): void {
    if (!citizen) return; // no session cookie => no ambient authority to steal
    const header = req.headers['x-csrf-token'];
    if (!csrfValid(citizen.token, typeof header === 'string' ? header : undefined)) throw new AppError('NP-CSRF-0001', {});
  }

  async function assertFeatureOn(nodeId: string): Promise<void> {
    if (!policy.featureAvailable('intake.grievances', nodeId)) throw new AppError('NP-INTAKE-0004', { nodeId });
  }

  // ===== POST /intake/grievances (public) ===================================
  app.post(
    '/api/v1/intake/grievances',
    { config: { access: { kind: 'public' } }, schema: { body: grievanceCreateBody } },
    async (req, reply) => {
      const b = req.body;
      await assertFeatureOn(b.nodeId);
      const citizen = await optionalCitizen(req);
      requireCsrfIfCitizen(req, citizen);

      // An authenticated citizen may still choose to file anonymously; the record then carries no citizen_id.
      if (b.complainant.type !== 'ANONYMOUS' && !citizen) throw new AppError('NP-INTAKE-0005', {});
      const anonymous = b.complainant.type === 'ANONYMOUS';
      const citizenId = anonymous ? null : (citizen?.citizenId ?? null);

      if (b.localityId) {
        const loc = await query(pools.intake, 'SELECT 1 FROM registry.localities WHERE id = $1 AND node_id = $2 AND active', [b.localityId, b.nodeId]);
        if (!loc.rowCount) throw new AppError('NP-INTAKE-0016', {});
      }
      // Area rule: the finest area available, unless the filer says they are not sure.
      if (!b.areaUnsure && policy.hasActiveChildren(b.nodeId)) throw new AppError('NP-INTAKE-0006', { nodeId: b.nodeId });

      // Idempotency-Key: a retried request (lost response, double tap) returns the first result.
      const rawKey = req.headers['idempotency-key'];
      const idemKey = typeof rawKey === 'string' ? rawKey : undefined;
      if (idemKey !== undefined && !IDEMPOTENCY_KEY.test(idemKey)) throw new AppError('NP-INTAKE-0009', {});
      const keyHash = idemKey ? sha256(`${citizenId ?? 'anonymous'}|${idemKey}`) : null;
      const bodyHash = createHash('sha256').update(JSON.stringify(b)).digest();
      const keyAad = (h: Buffer) => `intake.idempotency:${h.toString('hex')}`;
      if (keyHash) {
        const prior = await query<{ body_hash: Buffer; response_enc: string | null }>(
          pools.intake, `SELECT body_hash, response_enc FROM intake.idempotency WHERE key_hash = $1 AND created_at > now() - interval '24 hours'`, [keyHash]
        );
        const p = prior.rows[0];
        if (p) {
          if (!p.body_hash.equals(bodyHash) || !p.response_enc) throw new AppError('NP-INTAKE-0007', {});
          void reply.status(201);
          return { ...(JSON.parse(decryptField(ring, p.response_enc, keyAad(keyHash))) as object), replayed: true };
        }
      }

      // F97: anonymous filing carries a small proof of work (a named citizen's own complaint never does).
      if (anonymous) await verifyPow(deps, req.headers['x-pow']);
      await dbRateLimit(pools.intake, bucketKey('intake-file-ip', req.ip), 20, 3600);
      // F97: sharing with neighbours is limited per person per day; over the limit the complaint is filed, just not shared.
      const shareWithheld = b.shareable && !(await takeDaily(pools.intake, volumeKey, citizenId ?? `ip:${req.ip}`, 'SHARE'));
      const shareable = b.shareable && !shareWithheld;
      const scrub = scrubPersonalData(b.description);
      const receiptSecret = anonymous ? randomBytes(32).toString('base64url') : null;

      const result = await withTx(pools.intake, async (c) => {
        if (keyHash) {
          // Claims the key; a concurrent request with the same key waits here, then finds it taken.
          await c.query(`DELETE FROM intake.idempotency WHERE created_at < now() - interval '24 hours'`);
          const claimed = await c.query('INSERT INTO intake.idempotency (key_hash, body_hash) VALUES ($1, $2) ON CONFLICT (key_hash) DO NOTHING', [keyHash, bodyHash]);
          if (!claimed.rowCount) throw new AppError('NP-INTAKE-0007', {});
        }
        let slaDays: number | null = null;
        if (b.serviceId) {
          const s = await c.query<{ node_id: string; sla_days: number }>('SELECT node_id, sla_days FROM registry.services WHERE id = $1 AND active', [b.serviceId]);
          if (!s.rows[0]) throw new AppError('NP-INTAKE-0002', { reason: 'unknown service', serviceId: b.serviceId });
          // A service notified at the district is offered in every tehsil, block and village below it.
          if (!policy.pathOf(b.nodeId).includes(s.rows[0].node_id)) throw new AppError('NP-INTAKE-0010', { serviceId: b.serviceId, nodeId: b.nodeId });
          slaDays = s.rows[0].sla_days;
        }
        if (b.entityId) {
          const e = await c.query('SELECT 1 FROM org.entities WHERE id = $1 AND active', [b.entityId]);
          if (!e.rowCount) throw new AppError('NP-INTAKE-0002', { reason: 'unknown entity', entityId: b.entityId });
        }

        const subtypeCheck = await c.query('SELECT 1 FROM platform.classification_values WHERE axis_code = $1 AND code = $2', ['grievanceSubtype', b.subtype]);
        if (!subtypeCheck.rowCount) throw new AppError('NP-INTAKE-0002', { reason: 'unknown subtype', subtype: b.subtype });

        // Single-window routing: primary entityId plus any additional named
        // departments, deduplicated, each checked to exist.
        const extraIds = [...new Set(b.additionalEntityIds ?? [])].filter((eid) => eid !== b.entityId);
        if (extraIds.length) {
          const found = await c.query('SELECT id FROM org.entities WHERE id = ANY($1::uuid[]) AND active', [extraIds]);
          if (found.rowCount !== extraIds.length) throw new AppError('NP-INTAKE-0002', { reason: 'unknown additional entity' });
        }

        const seq = await c.query<{ nextval: string }>('SELECT nextval($1)', ['intake.grievance_seq']);
        const refCode = `NP-${b.nodeId}-${seq.rows[0]!.nextval.padStart(6, '0')}`;

        const r = await c.query<{ id: string }>(
          `INSERT INTO intake.grievances
             (reference_code, node_id, service_id, entity_id, citizen_id, complainant_type, business_profile, friction_report,
              subject, description, locale, subtype, sla_days, sla_due_at, created_by_ip, receipt_hash, summary_scrubbed, area_unsure, shareable, location_lat, location_lng, locality_id, pin_code, post_office, address_line)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, CASE WHEN $13::int IS NULL THEN NULL ELSE now() + make_interval(days => $13) END, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
           RETURNING id`,
          [
            refCode, b.nodeId, b.serviceId ?? null, b.entityId ?? null, citizenId, b.complainant.type,
            b.complainant.businessProfile ? JSON.stringify(b.complainant.businessProfile) : null,
            b.complainant.frictionReport ? JSON.stringify(b.complainant.frictionReport) : null,
            b.subject, b.description, b.locale, b.subtype, slaDays,
            anonymous ? null : req.ip, // F03: no IP kept for an anonymous filing
            receiptSecret ? sha256(receiptSecret) : null, scrub.scrubbed, b.areaUnsure, shareable,
            b.location?.lat ?? null, b.location?.lng ?? null, b.localityId ?? null,
            b.pinCode ?? null, b.postOffice ?? null, b.addressLine ?? null
          ]
        );
        const newId = r.rows[0]!.id;
        await c.query(`INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note) VALUES ($1, NULL, 'NEW', NULL)`, [newId]);
        if (b.entityId) await c.query('INSERT INTO intake.grievance_departments (grievance_id, entity_id, is_primary) VALUES ($1,$2,true)', [newId, b.entityId]);
        for (const eid of extraIds) {
          await c.query('INSERT INTO intake.grievance_departments (grievance_id, entity_id, is_primary) VALUES ($1,$2,false)', [newId, eid]);
        }
        await writeAudit(c, 'intake', {
          action: 'intake.grievance.filed', actorId: citizenId, featureCode: 'intake.grievances', ip: anonymous ? null : req.ip,
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'grievance', targetId: newId,
          detail: {
            complainantType: b.complainant.type, hasService: Boolean(b.serviceId), hasEntity: Boolean(b.entityId),
            additionalDepartments: extraIds.length, subtype: b.subtype, friction: b.complainant.frictionReport?.occurred ?? false,
            areaUnsure: b.areaUnsure, scrubbed: scrub.found
          }
        });
        const response = {
          id: newId, referenceCode: refCode,
          // Shown once. Only its hash is stored, so it cannot be recovered later.
          ...(receiptSecret ? { receiptSecret } : {}),
          // Personal data found in the description (masked in the shared summary); the client warns the filer.
          personalDataFound: scrub.found,
          ...(shareWithheld ? { shareWithheld: true } : {})
        };
        if (keyHash) {
          await c.query('UPDATE intake.idempotency SET response_enc = $2 WHERE key_hash = $1', [keyHash, encryptField(ring, JSON.stringify(response), keyAad(keyHash))]);
        }
        return response;
      });
      void reply.status(201);
      return result;
    }
  );

  // ===== GET /intake/grievances/lookup (public, status only) ================
  app.get(
    '/api/v1/intake/grievances/lookup',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ referenceCode }).strict() } },
    async (req) => {
      await dbRateLimit(pools.intake, bucketKey('intake-lookup-ip', req.ip), 60, 3600);
      const r = await query<{ reference_code: string; status: string; subject: string; created_at: string; sla_due_at: string | null }>(
        pools.intake,
        'SELECT reference_code, status, subject, created_at, sla_due_at FROM intake.grievances WHERE reference_code = $1',
        [req.query.referenceCode]
      );
      if (!r.rows[0]) throw new AppError('NP-INTAKE-0001', {});
      const g = r.rows[0];
      return { referenceCode: g.reference_code, status: g.status, subject: scrubPersonalData(g.subject).scrubbed, createdAt: g.created_at, slaDueAt: g.sla_due_at };
    }
  );

  /** Files attached to a complaint that have passed checks (F07). Opened through POST /media/:id/link. */
  async function evidenceOf(grievanceId: string) {
    const m = await query<{ id: string; purpose: string; mime: string; size: number; ready_at: string; owner_kind: string; off_site: boolean | null; distance_m: number | null }>(
      pools.intake,
      `SELECT id, purpose, mime, size, ready_at, owner_kind, off_site, distance_m FROM media.objects WHERE grievance_id = $1 AND status = 'READY' ORDER BY ready_at`,
      [grievanceId]
    );
    return m.rows.map((x) => ({ id: x.id, purpose: x.purpose, mime: x.mime, size: x.size, addedAt: x.ready_at, byOffice: x.owner_kind === 'STAFF', offSite: x.off_site, distanceM: x.distance_m }));
  }

  /** Status timeline and closure-confirmation state shown to the filer (citizen or receipt holder). */
  async function publicView(grievanceId: string) {
    const g = await query<{
      id: string; reference_code: string; node_id: string; subject: string; status: string; complainant_type: string;
      created_at: string; sla_due_at: string | null; resolved_at: string | null; service_id: string | null; merged_ref: string | null; supports: number; shareable: boolean;
    }>(
      pools.intake,
      `SELECT g.id, g.reference_code, g.node_id, g.subject, g.status, g.complainant_type, g.created_at, g.sla_due_at, g.resolved_at, g.service_id, g.shareable,
              m.reference_code AS merged_ref,
              g.carried_supports + (SELECT count(*)::int FROM intake.supports s WHERE s.grievance_id = g.id) AS supports
         FROM intake.grievances g LEFT JOIN intake.grievances m ON m.id = g.merged_into WHERE g.id = $1`,
      [grievanceId]
    );
    const row = g.rows[0]!;
    const ev = await query<PublicTimelineRow>(pools.intake, 'SELECT to_status, created_at FROM intake.grievance_events WHERE grievance_id = $1 ORDER BY created_at', [grievanceId]);
    const cc = await query<{ window_expires_at: string; confirmed: boolean | null; auto_closed: boolean }>(
      pools.intake, 'SELECT window_expires_at, confirmed, auto_closed FROM "case".closure_confirmations WHERE grievance_id = $1', [grievanceId]
    );
    const node = policy.node(row.node_id);
    const c = cc.rows[0];
    const ev2 = await evidenceOf(grievanceId);
    const ap = await query<{ id: string; level: number; status: string; decision_due_at: string; created_at: string; post_vacant: boolean; decision: string | null; order_reference: string | null; ordered_on: string | null }>(
      pools.intake,
      `SELECT a.id, a.level, a.status, a.decision_due_at, a.created_at, a.post_vacant, o.decision, o.order_reference, o.ordered_on
         FROM appeal.appeals a LEFT JOIN appeal.orders o ON o.appeal_id = a.id WHERE a.grievance_id = $1 ORDER BY a.level`,
      [grievanceId]
    );
    const pz = await query<{ documents: string; paused_at: string }>(pools.intake, 'SELECT documents, paused_at FROM intake.sla_pauses WHERE grievance_id = $1 AND resumed_at IS NULL', [grievanceId]);
    return {
      paused: pz.rows[0] ? { documents: pz.rows[0].documents, since: pz.rows[0].paused_at } : null,
      id: row.id, referenceCode: row.reference_code, subject: row.subject, status: row.status, complainantType: row.complainant_type,
      area: { id: node.id, nameEn: node.nameEn, nameHi: node.nameHi },
      createdAt: row.created_at, slaDueAt: row.sla_due_at, resolvedAt: row.resolved_at, hasService: Boolean(row.service_id),
      timeline: ev.rows.map((e) => ({ status: e.to_status, at: e.created_at })),
      closure: c ? { windowExpiresAt: c.window_expires_at, confirmed: c.confirmed, autoClosed: c.auto_closed } : null,
      evidence: ev2,
      supports: row.supports, shareable: row.shareable, mergedInto: row.merged_ref,
      appeals: ap.rows.map((a) => ({
        id: a.id, level: a.level, status: a.status, decisionDueAt: a.decision_due_at, createdAt: a.created_at, postVacant: a.post_vacant,
        order: a.decision ? { decision: a.decision, orderReference: a.order_reference, orderedOn: a.ordered_on } : null
      }))
    };
  }

  // ===== POST /receipts/lookup (anonymous filer, public) ======================
  app.post(
    '/api/v1/receipts/lookup',
    { config: { access: { kind: 'public' } }, schema: { body: receiptBody } },
    async (req) => {
      await dbRateLimit(pools.intake, bucketKey('intake-receipt-ip', req.ip), 30, 3600);
      const r = await query<{ id: string }>(pools.intake, 'SELECT id FROM intake.grievances WHERE receipt_hash = $1', [sha256(req.body.secret)]);
      // Same answer whether the receipt is wrong or never existed.
      if (!r.rows[0]) throw new AppError('NP-INTAKE-0008', {});
      return publicView(r.rows[0].id);
    }
  );

  /** The signed-in citizen, or NP-CIT-0008. */
  async function requireCitizen(req: FastifyRequest): Promise<CitizenAuthContext> {
    const c = await optionalCitizen(req);
    if (!c) throw new AppError('NP-CIT-0008', {});
    return c;
  }

  // ===== GET /citizen/grievances (own list) ===================================
  app.get('/api/v1/citizen/grievances', { config: { access: { kind: 'public' } } }, async (req) => {
    const c = await requireCitizen(req);
    const { rows } = await query<{ id: string; reference_code: string; subject: string; status: string; created_at: string; sla_due_at: string | null; node_id: string; awaiting: boolean }>(
      pools.intake,
      `SELECT g.id, g.reference_code, g.subject, g.status, g.created_at, g.sla_due_at, g.node_id,
              (cc.grievance_id IS NOT NULL AND cc.confirmed IS NULL AND g.status = 'RESOLVED' AND cc.window_expires_at > now()) AS awaiting
         FROM intake.grievances g LEFT JOIN "case".closure_confirmations cc ON cc.grievance_id = g.id
        WHERE g.citizen_id = $1
           OR g.id IN (SELECT grievance_id FROM intake.co_reporters WHERE citizen_id = $1)
        ORDER BY g.created_at DESC LIMIT 200`,
      [c.citizenId]
    );
    return {
      grievances: rows.map((r) => {
        const n = policy.node(r.node_id);
        return {
          id: r.id, referenceCode: r.reference_code, subject: r.subject, status: r.status, createdAt: r.created_at, slaDueAt: r.sla_due_at,
          area: { id: n.id, nameEn: n.nameEn, nameHi: n.nameHi }, awaitingConfirmation: r.awaiting
        };
      })
    };
  });

  // ===== GET /citizen/grievances/:id (own detail) =============================
  app.get('/api/v1/citizen/grievances/:id', { config: { access: { kind: 'public' } }, schema: { params: uuidParam } }, async (req) => {
    const c = await requireCitizen(req);
    const own = await query(
      pools.intake,
      `SELECT 1 FROM intake.grievances WHERE id = $1 AND (citizen_id = $2 OR id IN (SELECT grievance_id FROM intake.co_reporters WHERE citizen_id = $2))`,
      [req.params.id, c.citizenId]
    );
    // Someone else's complaint looks exactly like a missing one.
    if (!own.rowCount) throw new AppError('NP-INTAKE-0001', {});
    return publicView(req.params.id);
  });

  // ===== GET /intake/grievances (staff list) =================================
  app.get(
    '/api/v1/intake/grievances',
    {
      config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: { querystring: z.object({ nodeId: nodeIdField, status: z.enum(STATUSES).optional(), subtype: z.string().max(64).optional() }).strict() }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const callerRoles = rolesOf(req);
      const status = req.query.status;
      const subtype = req.query.subtype;
      const { rows } = await query<{
        id: string; reference_code: string; node_id: string; subject: string; status: string; complainant_type: string; subtype: string;
        friction_report: { occurred?: boolean } | null; sla_due_at: string | null; created_at: string;
      }>(
        pools.intake,
        `SELECT g.id, g.reference_code, g.node_id, g.subject, g.status, g.complainant_type, g.subtype, g.friction_report, g.sla_due_at, g.created_at
           FROM intake.grievances g
          WHERE g.node_id = ANY($1::text[]) AND ($2::text IS NULL OR g.status = $2) AND ($3::text IS NULL OR g.subtype = $3)
            AND (
              NOT EXISTS (SELECT 1 FROM "case".sensitive_flags sf WHERE sf.grievance_id = g.id)
              OR EXISTS (
                SELECT 1 FROM "case".sensitive_flags sf
                 WHERE sf.grievance_id = g.id
                   AND (sf.routed_to_role = ANY($4::text[]) OR $4::text[] && ARRAY['DISTRICT_MAGISTRATE','DATA_PROTECTION_OFFICER','REALM_GOVERNOR']::text[])
              )
            )
           ORDER BY g.created_at DESC LIMIT 2000`,
        [subtree, status ?? null, subtype ?? null, callerRoles]
      );
      return {
        grievances: rows.map((r) => ({
          id: r.id, referenceCode: r.reference_code, nodeId: r.node_id, subject: r.subject, status: r.status, subtype: r.subtype,
          complainantType: r.complainant_type, hasFriction: Boolean(r.friction_report?.occurred), slaDueAt: r.sla_due_at, createdAt: r.created_at
        }))
      };
    }
  );

  /** Node of an existing grievance (404 NP-INTAKE-0001 if unknown). */
  async function grievanceNodeParam(req: FastifyRequest): Promise<string> {
    const { id } = req.params as { id: string };
    const r = await query<{ node_id: string }>(pools.intake, 'SELECT node_id FROM intake.grievances WHERE id = $1', [id]);
    if (!r.rows[0]) throw new AppError('NP-INTAKE-0001', { id });
    return r.rows[0].node_id;
  }

  // ===== GET /intake/grievances/:id (staff detail) ===========================
  app.get(
    '/api/v1/intake/grievances/:id',
    { config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'view', node: grievanceNodeParam } }, schema: { params: uuidParam } },
    async (req) => {
      const g = await query(
        pools.intake,
        `SELECT id, reference_code, node_id, service_id, entity_id, complainant_type, business_profile, friction_report,
                subject, description, summary_scrubbed, area_unsure, locale, status, subtype, sla_days, sla_due_at, created_at, updated_at, resolved_at,
                location_lat, location_lng, sla_paused_at,
                (SELECT name_en FROM registry.localities l WHERE l.id = locality_id) AS locality
           FROM intake.grievances WHERE id = $1`,
        [req.params.id]
      );
      if (!g.rows[0]) throw new AppError('NP-INTAKE-0001', { id: req.params.id });
      const sf = await query<{ routed_to_role: string }>(pools.intake, 'SELECT routed_to_role FROM "case".sensitive_flags WHERE grievance_id = $1', [req.params.id]);
      if (sf.rows[0]) {
        const myRoles = rolesOf(req);
        if (!myRoles.includes(sf.rows[0].routed_to_role) && !myRoles.some((r) => ['DISTRICT_MAGISTRATE', 'DATA_PROTECTION_OFFICER', 'REALM_GOVERNOR'].includes(r))) {
          throw new AppError('NP-POL-0001', { id: req.params.id });
        }
      }
      // F102: every look-up is logged and shown to the person who filed it.
      await query(pools.intake, `INSERT INTO intake.access_log (grievance_id, user_id, roles, kind) VALUES ($1, $2, $3, 'VIEWED')`, [req.params.id, authOf(req).userId, rolesOf(req)]);
      const pause = await query<{ documents: string; paused_at: string; citizen_response: string | null; resumed_at: string | null }>(
        pools.intake, 'SELECT documents, paused_at, citizen_response, resumed_at FROM intake.sla_pauses WHERE grievance_id = $1 ORDER BY paused_at', [req.params.id]
      );
      const row = g.rows[0] as Record<string, unknown>;
      const events = await query(
        pools.intake,
        'SELECT id, from_status, to_status, note, actor_user_id, created_at FROM intake.grievance_events WHERE grievance_id = $1 ORDER BY created_at',
        [req.params.id]
      );
      const departments = await query<{ entity_id: string; is_primary: boolean; name_en: string; name_hi: string }>(
        pools.intake,
        `SELECT d.entity_id, d.is_primary, e.name_en, e.name_hi
           FROM intake.grievance_departments d JOIN org.entities e ON e.id = d.entity_id
           WHERE d.grievance_id = $1 ORDER BY d.is_primary DESC, e.name_en`,
        [req.params.id]
      );
      return {
        id: row.id, referenceCode: row.reference_code, nodeId: row.node_id, serviceId: row.service_id, entityId: row.entity_id,
        complainantType: row.complainant_type, businessProfile: row.business_profile, frictionReport: row.friction_report,
        subject: row.subject, description: row.description, summaryScrubbed: row.summary_scrubbed, areaUnsure: row.area_unsure, locale: row.locale, status: row.status, subtype: row.subtype,
        slaDays: row.sla_days, slaDueAt: row.sla_due_at, createdAt: row.created_at, updatedAt: row.updated_at, resolvedAt: row.resolved_at,
        departments: departments.rows.map((d) => ({ entityId: d.entity_id, isPrimary: d.is_primary, nameEn: d.name_en, nameHi: d.name_hi })),
        evidence: await evidenceOf(req.params.id),
        location: row.location_lat !== null ? { lat: Number(row.location_lat), lng: Number(row.location_lng) } : null,
        locality: row.locality ?? null, slaPausedAt: row.sla_paused_at,
        pauses: pause.rows.map((x) => ({ documents: x.documents, pausedAt: x.paused_at, citizenResponse: x.citizen_response, resumedAt: x.resumed_at })),
        events: events.rows.map((e) => ({
          id: e.id, fromStatus: e.from_status, toStatus: e.to_status, note: e.note, actorUserId: e.actor_user_id, createdAt: e.created_at
        }))
      };
    }
  );

  // ===== PATCH /intake/grievances/:id/status (staff triage) ==================
  app.patch(
    '/api/v1/intake/grievances/:id/status',
    { config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'update', node: grievanceNodeParam } }, schema: { params: uuidParam, body: statusChangeBody } },
    async (req) => {
      const auth = authOf(req);
      const b = req.body;
      await withTx(pools.intake, async (c) => {
        const g = await c.query<{ status: string; node_id: string }>('SELECT status, node_id FROM intake.grievances WHERE id = $1 FOR UPDATE', [req.params.id]);
        if (!g.rows[0]) throw new AppError('NP-INTAKE-0001', { id: req.params.id });
      const sf = await query<{ routed_to_role: string }>(pools.intake, 'SELECT routed_to_role FROM "case".sensitive_flags WHERE grievance_id = $1', [req.params.id]);
      if (sf.rows[0]) {
        const myRoles = rolesOf(req);
        if (!myRoles.includes(sf.rows[0].routed_to_role) && !myRoles.some((r) => ['DISTRICT_MAGISTRATE', 'DATA_PROTECTION_OFFICER', 'REALM_GOVERNOR'].includes(r))) {
          throw new AppError('NP-POL-0001', { id: req.params.id });
        }
      }
        const from = g.rows[0].status;
        if (!TRANSITIONS[from]?.includes(b.toStatus)) throw new AppError('NP-INTAKE-0003', { from, to: b.toStatus });
        if (b.toStatus === 'RESOLVED') {
          // F34: services with a geofence need closure proof before "resolved".
          const need = await c.query<{ r: number | null; proofs: number }>(
            `SELECT s.geofence_radius_m AS r,
                    (SELECT count(*)::int FROM media.objects m WHERE m.grievance_id = g.id AND m.purpose = 'CLOSURE_PROOF' AND m.status = 'READY') AS proofs
               FROM intake.grievances g LEFT JOIN registry.services s ON s.id = g.service_id WHERE g.id = $1`,
            [req.params.id]
          );
          if (need.rows[0]?.r && !need.rows[0].proofs) throw new AppError('NP-INTAKE-0013', {});
        }
        if (['RESOLVED', 'REJECTED'].includes(b.toStatus)) {
          // A decision ends any document wait and extends sla_due_at by the paused duration.
          await c.query('UPDATE intake.sla_pauses SET resumed_at = now(), resumed_by = $2 WHERE grievance_id = $1 AND resumed_at IS NULL', [req.params.id, auth.userId]);
          await c.query(
            `UPDATE intake.grievances
                SET sla_due_at = CASE WHEN sla_paused_at IS NOT NULL AND sla_due_at IS NOT NULL THEN sla_due_at + (now() - sla_paused_at) ELSE sla_due_at END,
                    sla_paused_at = NULL
              WHERE id = $1`,
            [req.params.id]
          );
        }
        await c.query(
          `UPDATE intake.grievances
              SET status = $2, updated_at = now(),
                  resolved_at = CASE WHEN $2 = 'RESOLVED' THEN now() WHEN $2 = 'IN_PROGRESS' THEN NULL ELSE resolved_at END
            WHERE id = $1`,
          [req.params.id, b.toStatus]
        );
        await c.query('INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note, actor_user_id) VALUES ($1,$2,$3,$4,$5)', [
          req.params.id, from, b.toStatus, b.note ?? null, auth.userId
        ]);
        await writeAudit(c, 'intake', {
          action: 'intake.grievance.status_changed', actorId: auth.userId, actorRoles: rolesOf(req), featureCode: 'intake.grievances', ip: req.ip,
          scopePath: policy.pathOf(g.rows[0]!.node_id).join('.'), targetType: 'grievance', targetId: req.params.id,
          decision: req.decision?.decision ?? null, detail: { from, to: b.toStatus }
        });
      });
      return { ok: true };
    }
  );
}
