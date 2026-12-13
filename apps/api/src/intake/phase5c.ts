/**
 * Intake, Phase 5 (continued):
 *
 *   POST /intake/grievances/:id/pause            F32 staff ask the citizen for documents; the deadline stops
 *   POST /intake/grievances/:id/resume           F32 staff resume (documents received another way)
 *   POST /citizen/grievances/:id/respond         F32 the citizen answers; the deadline restarts, extended by the pause
 *   POST /intake/grievances/:id/contact          F102 staff unseal the filer's mobile number, with a reason (logged, shown to the citizen)
 *   GET  /citizen/grievances/:id/access-log      F102 who looked at my complaint (role and time) and who unsealed my number
 *   GET  /citizen/grievances/:id/bridge-pack     F109 a ready-to-submit pack for an office not on the platform
 *   POST /citizen/grievances/:id/external-refs   F109 record where I submitted it and the reference I got
 *
 * The bridge never files into a government portal: the citizen submits; the
 * platform keeps the reference and reminds them.
 */
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import type { App, AppDeps } from '../http/app.js';
import { rolesOf } from '../http/app.js';
import { resolveActor } from '../http/actor.js';
import { mobileAad } from '../citizen/routes.js';
import { decryptField } from '../security/crypto.js';

const uuidParam = z.object({ id: z.string().uuid() }).strict();

export function registerIntakePhase5cRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, ring } = deps;

  const nodeOfGrievance = async (req: { params: unknown }): Promise<string> => {
    const r = await query<{ node_id: string }>(pools.intake, 'SELECT node_id FROM intake.grievances WHERE id = $1', [(req.params as { id: string }).id]);
    if (!r.rows[0]) throw new AppError('NP-INTAKE-0001', {});
    return r.rows[0].node_id;
  };
  async function ownGrievance(req: Parameters<typeof resolveActor>[0], id: string) {
    const a = await resolveActor(req, deps);
    if (a.kind !== 'CITIZEN') throw new AppError('NP-CIT-0008', {});
    const r = await query<{ id: string; citizen_id: string; status: string; reference_code: string; node_id: string; service_id: string | null; subject: string; description: string; created_at: string; sla_due_at: string | null }>(
      pools.intake,
      'SELECT id, citizen_id, status, reference_code, node_id, service_id, subject, description, created_at, sla_due_at FROM intake.grievances WHERE id = $1 AND citizen_id = $2',
      [id, a.citizen.citizenId]
    );
    if (!r.rows[0]) throw new AppError('NP-INTAKE-0001', {});
    return r.rows[0];
  }

  // ===== F32 ===================================================================
  app.post(
    '/api/v1/intake/grievances/:id/pause',
    {
      config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'update', node: nodeOfGrievance } },
      schema: { params: uuidParam, body: z.object({ documents: z.string().trim().min(5).max(1000) }).strict() }
    },
    async (req) => {
      const auth = req.auth!;
      await withTx(pools.intake, async (c) => {
        const g = await c.query<{ status: string; node_id: string; sla_paused_at: string | null; citizen_id: string | null }>(
          'SELECT status, node_id, sla_paused_at, citizen_id FROM intake.grievances WHERE id = $1 FOR UPDATE', [req.params.id]
        );
        const row = g.rows[0]!;
        // Only a complaint someone can answer (a signed-in filer), and only while it is being worked on.
        if (row.sla_paused_at || !row.citizen_id || !['ACKNOWLEDGED', 'IN_PROGRESS'].includes(row.status)) throw new AppError('NP-INTAKE-0014', { status: row.status });
        await c.query('INSERT INTO intake.sla_pauses (grievance_id, documents, paused_by) VALUES ($1,$2,$3)', [req.params.id, req.body.documents, auth.userId]);
        await c.query('UPDATE intake.grievances SET sla_paused_at = now(), updated_at = now() WHERE id = $1', [req.params.id]);
        await writeAudit(c, 'intake', { action: 'intake.sla.paused', actorId: auth.userId, actorRoles: rolesOf(req), decision: req.decision?.decision ?? null, featureCode: 'intake.grievances', scopePath: policy.pathOf(row.node_id).join('.'), targetType: 'grievance', targetId: req.params.id, ip: req.ip });
      });
      return { ok: true };
    }
  );

  /** Ends the open pause and moves the due date forward by exactly the paused time. */
  async function resume(c: import('pg').PoolClient, grievanceId: string, by: { staff?: string; response?: string }): Promise<void> {
    // Lock grievance first (same lock order as PATCH /status) to prevent cross-table deadlocks.
    await c.query('SELECT 1 FROM intake.grievances WHERE id = $1 FOR UPDATE', [grievanceId]);
    const p = await c.query<{ id: string }>('SELECT id FROM intake.sla_pauses WHERE grievance_id = $1 AND resumed_at IS NULL FOR UPDATE', [grievanceId]);
    if (!p.rows[0]) throw new AppError('NP-INTAKE-0014', {});
    await c.query('UPDATE intake.sla_pauses SET resumed_at = now(), resumed_by = $2, citizen_response = $3 WHERE id = $1', [p.rows[0].id, by.staff ?? null, by.response ?? null]);
    await c.query(
      `UPDATE intake.grievances SET sla_due_at = CASE WHEN sla_due_at IS NULL THEN NULL ELSE sla_due_at + (now() - sla_paused_at) END,
              sla_paused_at = NULL, updated_at = now() WHERE id = $1`,
      [grievanceId]
    );
  }

  app.post(
    '/api/v1/intake/grievances/:id/resume',
    { config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'update', node: nodeOfGrievance } }, schema: { params: uuidParam } },
    async (req) => {
      const auth = req.auth!;
      const node = await nodeOfGrievance(req);
      await withTx(pools.intake, async (c) => {
        await resume(c, req.params.id, { staff: auth.userId });
        await writeAudit(c, 'intake', { action: 'intake.sla.resumed', actorId: auth.userId, actorRoles: rolesOf(req), decision: req.decision?.decision ?? null, featureCode: 'intake.grievances', scopePath: policy.pathOf(node).join('.'), targetType: 'grievance', targetId: req.params.id, ip: req.ip });
      });
      return { ok: true };
    }
  );

  app.post(
    '/api/v1/citizen/grievances/:id/respond',
    { config: { access: { kind: 'public' } }, schema: { params: uuidParam, body: z.object({ response: z.string().trim().min(2).max(4000) }).strict() } },
    async (req) => {
      const g = await ownGrievance(req, req.params.id);
      await withTx(pools.intake, async (c) => {
        await resume(c, g.id, { response: req.body.response });
        await writeAudit(c, 'intake', { action: 'intake.sla.citizen_responded', actorId: g.citizen_id, scopePath: policy.pathOf(g.node_id).join('.'), targetType: 'grievance', targetId: g.id, ip: req.ip });
      });
      return { ok: true };
    }
  );

  // ===== F102 ==================================================================
  app.post(
    '/api/v1/intake/grievances/:id/contact',
    {
      config: { access: { kind: 'feature', feature: 'intake.grievances', action: 'update', node: nodeOfGrievance } },
      schema: { params: uuidParam, body: z.object({ reason: z.string().trim().min(10).max(500) }).strict() }
    },
    async (req) => {
      const auth = req.auth!;
      const mobile = await withTx(pools.intake, async (t) => {
        const g = await t.query<{ citizen_id: string | null; node_id: string }>('SELECT citizen_id, node_id FROM intake.grievances WHERE id = $1 FOR UPDATE', [req.params.id]);
        const row = g.rows[0]!;
        if (!row.citizen_id) throw new AppError('NP-INTAKE-0001', { reason: 'no filer identity' });
        const consent = await t.query<{ granted: boolean }>(`SELECT granted FROM consent.records WHERE citizen_id = $1 AND purpose = 'GOVT_FOLLOWUP' ORDER BY id DESC LIMIT 1`, [row.citizen_id]);
        if (consent.rows[0]?.granted === false) throw new AppError('NP-INTAKE-0015', {});
        const c = await t.query<{ mobile_number_enc: string; status: string }>('SELECT mobile_number_enc, status FROM citizen.citizens WHERE id = $1', [row.citizen_id]);
        if (c.rows[0]?.status !== 'ACTIVE') throw new AppError('NP-INTAKE-0015', { reason: 'account not active' });
        const dec = decryptField(ring, c.rows[0].mobile_number_enc, mobileAad(row.citizen_id));
        const roles = rolesOf(req);
        await t.query(`INSERT INTO intake.access_log (grievance_id, user_id, roles, kind, reason) VALUES ($1,$2,$3,'CONTACT_UNSEALED',$4)`, [req.params.id, auth.userId, roles, req.body.reason]);
        await writeAudit(t, 'intake', {
          action: 'intake.contact.unsealed', actorId: auth.userId, actorRoles: roles, decision: req.decision?.decision ?? null,
          featureCode: 'intake.grievances', scopePath: policy.pathOf(row.node_id).join('.'),
          targetType: 'grievance', targetId: req.params.id, ip: req.ip, detail: { reason: req.body.reason }
        });
        return dec;
      });
      return { mobile };
    }
  );

  app.get('/api/v1/citizen/grievances/:id/access-log', { config: { access: { kind: 'public' } }, schema: { params: uuidParam } }, async (req) => {
    const g = await ownGrievance(req, req.params.id);
    const r = await query<{ roles: string[]; kind: string; reason: string | null; created_at: string }>(
      pools.intake, 'SELECT roles, kind, reason, created_at FROM intake.access_log WHERE grievance_id = $1 ORDER BY id DESC LIMIT 500', [g.id]
    );
    // Roles and times, not names: the citizen sees how far their complaint travelled and who unsealed their number, and why.
    return { entries: r.rows.map((x) => ({ roles: x.roles, kind: x.kind, reason: x.reason, at: x.created_at })) };
  });

  // ===== F109 ==================================================================
  app.get('/api/v1/citizen/grievances/:id/bridge-pack', { config: { access: { kind: 'public' } }, schema: { params: uuidParam } }, async (req) => {
    const g = await ownGrievance(req, req.params.id);
    const svc = g.service_id
      ? (await query<{ name_en: string; name_hi: string; department_en: string; sla_days: number; source_act_en: string; source_act_verified: boolean }>(
          pools.intake,
          'SELECT name_en, name_hi, department_en, sla_days, source_act_en, source_act_verified FROM registry.services WHERE id = $1',
          [g.service_id]
        )).rows[0]
      : undefined;
    // The responsible office: nearest office in the complaint's area or above it, of the service's department.
    const path = policy.pathOf(g.node_id);
    const offices = await query<{ id: string; node_id: string; name_en: string; name_hi: string; address_en: string | null; address_hi: string | null; participation_level: string; cpgrams_org: string | null; state_portal_url: string | null; pio_en: string | null }>(
      pools.intake,
      `SELECT o.id, o.node_id, o.name_en, o.name_hi, o.address_en, o.address_hi, o.participation_level, o.cpgrams_org, o.state_portal_url, p.title_en AS pio_en
         FROM registry.offices o LEFT JOIN registry.posts p ON p.id = o.rti_pio_post_id
        WHERE o.active AND o.node_id = ANY($1::text[]) AND ($2::text IS NULL OR lower(o.department_en) = lower($2))`,
      [path, svc?.department_en ?? null]
    );
    const office = offices.rows.sort((a, b) => path.indexOf(b.node_id) - path.indexOf(a.node_id))[0] ?? null;
    const onPlatform = office ? ['L2', 'L3', 'L4'].includes(office.participation_level) : false;
    const area = policy.node(g.node_id);
    // This letter is addressed to CPGRAMS/an RTI PIO in the citizen's own name, so it
    // must never assert a legal deadline the platform cannot stand behind. Until
    // 0055_demo_provenance.sql, registry.services.source_act_en carried a column
    // DEFAULT naming a UP state Act that 59 seeded services inherited silently —
    // central services such as PAN and GST among them — and this letter cited it as
    // the statute fixing the deadline. The statutory sentence is now emitted ONLY
    // when a human has confirmed the Act for this service at this node
    // (source_act_verified). Otherwise the letter still asks for action and a reply,
    // and says plainly that the service's own timeline should be confirmed.
    const actVerified = svc?.source_act_verified === true;
    const text = [
      `Subject: ${g.subject}`,
      `Reference (Nagrik Pulse): ${g.reference_code}, filed ${new Date(g.created_at).toISOString().slice(0, 10)}`,
      `Area: ${area.nameEn}`,
      svc
        ? actVerified
          ? `Service: ${svc.name_en} (notified; time limit ${svc.sla_days} days under ${svc.source_act_en})`
          : `Service: ${svc.name_en}`
        : null,
      '',
      g.description,
      '',
      svc && actVerified
        ? `The statutory time limit for this service is ${svc.sla_days} days. I request disposal within it.`
        : svc
          ? 'I request action on this complaint and a written reply stating the timeline notified for this service.'
          : 'I request action on this complaint and a written reply.'
    ].filter((x) => x !== null).join('\n');
    const destinations = [
      { channel: 'CPGRAMS', url: 'https://pgportal.gov.in', organisation: office?.cpgrams_org ?? null },
      ...(office?.state_portal_url ? [{ channel: 'STATE_PORTAL', url: office.state_portal_url, organisation: null }] : []),
      ...(office?.address_en ? [{ channel: 'POST', address: office.address_en, organisation: office.name_en }] : []),
      ...(office?.pio_en ? [{ channel: 'RTI', organisation: office.name_en, addressedTo: `Public Information Officer (${office.pio_en})` }] : [])
    ];
    const refs = await query<{ channel: string; reference: string; submitted_on: string; remind_after: string | null }>(
      pools.intake, `SELECT channel, reference, to_char(submitted_on, 'YYYY-MM-DD') AS submitted_on, to_char(remind_after, 'YYYY-MM-DD') AS remind_after FROM intake.external_refs WHERE grievance_id = $1 ORDER BY created_at`, [g.id]
    );
    return {
      onPlatform, office: office ? { id: office.id, nameEn: office.name_en, nameHi: office.name_hi, participationLevel: office.participation_level } : null,
      text, destinations,
      references: refs.rows.map((r) => ({ channel: r.channel, reference: r.reference, submittedOn: r.submitted_on, remindAfter: r.remind_after })),
      note: 'You submit this yourself. Nagrik Pulse never files on your behalf; add the reference you receive so we can remind you to follow up.'
    };
  });

  app.post(
    '/api/v1/citizen/grievances/:id/external-refs',
    {
      config: { access: { kind: 'public' } },
      schema: {
        params: uuidParam,
        body: z.object({ channel: z.enum(['CPGRAMS', 'STATE_PORTAL', 'RTI', 'POST', 'OTHER']), reference: z.string().trim().min(1).max(200), submittedOn: z.string().date() }).strict()
      }
    },
    async (req, reply) => {
      const g = await ownGrievance(req, req.params.id);
      // RTI must be answered within 30 days (RTI Act s.7); the other channels get the same follow-up reminder.
      const days = 30;
      await withTx(pools.intake, async (c) => {
        await c.query(
          `INSERT INTO intake.external_refs (grievance_id, channel, reference, submitted_on, remind_after) VALUES ($1,$2,$3,$4, $4::date + $5::int) ON CONFLICT DO NOTHING`,
          [g.id, req.body.channel, req.body.reference, req.body.submittedOn, days]
        );
        await writeAudit(c, 'intake', { action: 'intake.external_ref.added', actorId: g.citizen_id, targetType: 'grievance', targetId: g.id, ip: req.ip, detail: { channel: req.body.channel } });
      });
      void reply.status(201);
      return { ok: true };
    }
  );
}
