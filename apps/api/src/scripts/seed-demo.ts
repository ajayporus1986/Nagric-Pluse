/**
 * Demo identities and per-module demo-data coverage.
 *
 * Two jobs, both idempotent and both additive to seed-sample-all.ts:
 *
 *  1. `seedDemoCitizens` — a citizen row per fixed-OTP demo number
 *     (citizen/demo-otp.ts), each deliberately in a DIFFERENT state, so that
 *     signing in as each number lands a tester somewhere interesting instead of
 *     on five identical empty dashboards.
 *
 *  2. `seedDemoCoverage` — one coherent, traceable journey per module for the
 *     module tables that the existing seeders leave completely empty, chosen so
 *     a flow can be followed from entry to a terminal state rather than sitting
 *     as a single inert row.
 *
 * Both are called from seed-public.ts after seedSampleAll. Nothing here writes
 * into another module's schema beyond the inserts that module's own tables
 * require, and every row it creates is reachable through the module's routes.
 *
 * Deliberately NOT seeded, because these fill at runtime and an invented row
 * would be a lie about something having happened:
 *   - every `*.audit_outbox` (the relay drains these; this seeder does append
 *     real events for the state changes it makes, so the relay has work) and
 *     every `*.rate_limits` (fixed-window counters);
 *   - `citizen.sessions`, `citizen.otp_challenges`, `iam.sessions`,
 *     `iam.webauthn_challenges`, `iam.passkeys` — live credentials and
 *     challenges; a demo citizen signs in for real using its fixed OTP;
 *   - `intake.idempotency`, `intake.pow_used`, `intake.access_log`,
 *     `party.access_log`, `vault.access_log` — request-scoped bookkeeping;
 *   - `audit.ledger`, `audit.checkpoints`, `audit.signing_keys` — the Ed25519
 *     chain. These are produced by `audit-key.js generate|register` plus the
 *     relay/checkpoint worker jobs, both already part of
 *     scripts/local/start.sh; a hand-written checkpoint would not verify.
 *   - `platform.modules`/`permissions` and the `hub`/`mover` transfer tables —
 *     see the notes at their call sites below.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { DEMO_CITIZENS } from '../citizen/demo-otp.js';
import { encryptField, lookupHash, sha256 } from '../security/crypto.js';
import { envRingAndLookup } from './seed-sample-all.js';

/** Resolved ids the two seeders share. */
interface Ctx {
  db: pg.Client;
  node: (id: string, fallback?: string) => string;
  /** A staff user id by username, falling back to the first user that exists. */
  u: (name: string, alt?: string) => string;
}

/** Looks up the staff users the sample seeder created, with safe fallbacks. */
async function context(db: pg.Client, haveNodes: ReadonlySet<string>): Promise<Ctx> {
  const userRows = await db.query<{ id: string; username: string }>('SELECT id, username FROM iam.users');
  const users = new Map(userRows.rows.map((r) => [r.username, r.id]));
  const fallback = userRows.rows[0]?.id ?? '00000000-0000-4000-8000-000000000000';
  return {
    db,
    node: (id, f = 'D144') => (haveNodes.has(id) ? id : f),
    u: (name, alt) => users.get(name) ?? (alt ? users.get(alt) : undefined) ?? fallback
  };
}

// ===========================================================================
// 1. Demo citizens, one per fixed-OTP demo number, each in a different state
// ===========================================================================

/**
 * Creates the demo citizens and the records that put each one in its documented
 * state. Safe to re-run: every insert is guarded, and the rows are keyed by
 * stable reference codes so a second run adopts what the first one made.
 *
 * The NEW identity (+915550000001) is deliberately given NO citizen row — the
 * point of that number is to exercise first-time registration, which the verify
 * route performs itself. Once a tester has signed in with it once it stops being
 * "brand new" until the database is rebuilt; that is documented in
 * docs/operations.md rather than worked around here, because deleting a real
 * citizen row on every seed would also delete whatever the tester just filed.
 */
export async function seedDemoCitizens(db: pg.Client, haveNodes: ReadonlySet<string>): Promise<void> {
  const { ring, hmacKey } = envRingAndLookup();
  const ctx = await context(db, haveNodes);
  const officerId = ctx.u('demo_officer', 'governor1');
  const dmId = ctx.u('demo_dm', 'governor1');
  const dpoId = ctx.u('demo_dpo', 'operator1');
  const dadriSub = ctx.node('SUB_DADRI', ctx.node('T_DADRI'));

  const svcRows = await db.query<{ id: string; code: string }>('SELECT id, code FROM registry.services');
  const svc = new Map(svcRows.rows.map((r) => [r.code, r.id]));
  const entRows = await db.query<{ id: string; canonical_code: string }>(
    'SELECT id, canonical_code FROM org.entities WHERE canonical_code IS NOT NULL'
  );
  const ent = new Map(entRows.rows.map((r) => [r.canonical_code, r.id]));
  const svcWater = svc.get('water_supply_repair') ?? null;
  const svcCert = svc.get('income_caste_domicile') ?? null;
  const svcRoad = svc.get('road_pothole_repair') ?? null;
  const entWater = ent.get('D144_WATER') ?? null;
  const entRev = ent.get('D144_COLLECTORATE') ?? null;
  const entPwd = ent.get('D144_PWD') ?? null;

  /** Creates (or finds) the citizen row for one demo number. */
  const ensureCitizen = async (mobile: string, name: string, locale: 'hi' | 'en', nodeId: string): Promise<string> => {
    const mHash = lookupHash(hmacKey, 'mobile', mobile);
    const existing = await db.query<{ id: string }>('SELECT id FROM citizen.citizens WHERE mobile_hash = $1', [mHash]);
    if (existing.rows[0]) return existing.rows[0].id;
    const id = randomUUID();
    await db.query(
      `INSERT INTO citizen.citizens (id, mobile_hash, mobile_number_enc, display_name, preferred_locale, status, registered_node_id, last_login_at)
       VALUES ($1,$2,$3,$4,$5,'ACTIVE',$6, now() - interval '2 days')`,
      [id, mHash, encryptField(ring, mobile, `citizen.citizens.mobile_number:${id}`), name, locale, nodeId]
    );
    return id;
  };

  /**
   * Creates (or finds) a grievance by reference code, in a given status. Pass
   * `citizenId: null` with `receipt` for an anonymous filing: intake.grievances
   * enforces that an anonymous grievance has no citizen and no stored IP, and
   * that only an anonymous one may carry a receipt hash.
   */
  const ensureGrievance = async (g: {
    ref: string; nodeId: string; svcId: string | null; entId: string | null; citizenId: string | null;
    status: string; subject: string; desc: string; escalation?: number; overdue?: boolean; receipt?: string;
  }): Promise<string> => {
    const found = await db.query<{ id: string }>('SELECT id FROM intake.grievances WHERE reference_code = $1', [g.ref]);
    if (found.rows[0]) return found.rows[0].id;
    const id = randomUUID();
    const dueExpr = g.overdue ? "now() - interval '4 days'" : "now() + interval '5 days'";
    await db.query(
      `INSERT INTO intake.grievances
         (id, reference_code, node_id, service_id, entity_id, citizen_id, complainant_type, subject, description,
          locale, subtype, sla_days, sla_due_at, summary_scrubbed, escalation_level, shareable,
          pin_code, post_office, address_line, location_lat, location_lng, status, resolved_at, receipt_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$12,$7,$8,'en','STANDARD',7,${dueExpr},$8,$9,true,
               '201306','Surajpur SO','Demo address line, Sector 20', 28.5355, 77.3910, $10, $11, $13)`,
      [
        id, g.ref, g.nodeId, g.svcId, g.entId, g.citizenId, g.subject, g.desc, g.escalation ?? 0, g.status,
        g.status === 'RESOLVED' || g.status === 'CLOSED' ? new Date(Date.now() - 2 * 86_400_000) : null,
        g.citizenId === null ? 'ANONYMOUS' : 'CITIZEN',
        g.receipt ? sha256(g.receipt) : null
      ]
    );
    await db.query(
      `INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note) VALUES ($1, NULL, 'NEW', 'Demo grievance registered')`,
      [id]
    );
    if (g.status !== 'NEW') {
      await db.query(
        `INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note, actor_user_id) VALUES ($1, 'NEW', $2, $3, $4)`,
        [id, g.status, `Demo workflow advanced to ${g.status}`, officerId]
      );
    }
    if (g.entId) {
      await db.query(
        'INSERT INTO intake.grievance_departments (grievance_id, entity_id, is_primary) VALUES ($1,$2,true) ON CONFLICT DO NOTHING',
        [id, g.entId]
      );
    }
    return id;
  };

  /**
   * Writes the responder task state machine for one grievance: the state row
   * plus the ordered action timeline that got it there. These are exactly the
   * `case.task_states` / `case.task_actions` tables that no flow had ever
   * written to, so the responder inbox had nothing to show.
   */
  const ensureTaskTrail = async (
    grievanceId: string,
    nodeId: string,
    finalState: string,
    steps: { kind: string; from: string | null; to: string; comment: string }[]
  ): Promise<void> => {
    const have = await db.query('SELECT 1 FROM "case".task_states WHERE grievance_id = $1', [grievanceId]);
    if (have.rowCount) return;
    await db.query(
      `INSERT INTO "case".task_states (grievance_id, node_id, workflow_state, current_owner_id, latest_response_summary, last_action_at)
       VALUES ($1,$2,$3,$4,$5, now() - interval '1 day')`,
      [grievanceId, nodeId, finalState, officerId, steps[steps.length - 1]?.comment ?? null]
    );
    let offset = steps.length;
    for (const s of steps) {
      await db.query(
        `INSERT INTO "case".task_actions (grievance_id, node_id, action_kind, from_state, to_state, actor_user_id, actor_name, actor_role, comment, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() - make_interval(days => $10))`,
        [grievanceId, nodeId, s.kind, s.from, s.to, officerId, 'Demo Officer (Jal Nigam)', 'OFFICER', s.comment, offset]
      );
      offset -= 1;
    }
  };

  const spec = (state: string) => DEMO_CITIZENS.find((d) => d.state === state)!;

  // --- +915550000002 — two grievances in flight -----------------------------
  {
    const d = spec('OPEN_GRIEVANCES');
    const cid = await ensureCitizen(d.mobile, d.displayName, d.locale, dadriSub);
    await ensureGrievance({
      ref: 'NP-DEMO-0002-01', nodeId: dadriSub, svcId: svcWater, entId: entWater, citizenId: cid,
      status: 'NEW', subject: 'Demo: no piped water for three mornings in a row',
      desc: 'Demo grievance just filed and not yet picked up by any officer, so it sits at the top of the intake queue.'
    });
    const inProgress = await ensureGrievance({
      ref: 'NP-DEMO-0002-02', nodeId: dadriSub, svcId: svcCert, entId: entRev, citizenId: cid,
      status: 'IN_PROGRESS', subject: 'Demo: income certificate pending past its service timeline',
      desc: 'Demo grievance accepted, acknowledged and being worked on, with one information request on the record.',
      escalation: 1, overdue: true
    });
    await db.query(
      `INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [inProgress, dadriSub, officerId, dmId]
    );
    await ensureTaskTrail(inProgress, dadriSub, 'IN_PROGRESS', [
      { kind: 'ASSIGN', from: null, to: 'ASSIGNED', comment: 'Assigned to the Tehsil revenue desk.' },
      { kind: 'ACCEPT', from: 'ASSIGNED', to: 'ACCEPTED', comment: 'Accepted by the designated officer.' },
      { kind: 'ACKNOWLEDGE', from: 'ACCEPTED', to: 'ACKNOWLEDGED', comment: 'Acknowledged to the citizen.' },
      { kind: 'START_PROCESSING', from: 'ACKNOWLEDGED', to: 'IN_PROGRESS', comment: 'Lekhpal verification started.' }
    ]);
    await db.query(
      `INSERT INTO notify.preferences (citizen_id, sms_enabled, every_update)
       SELECT $1, true, true WHERE NOT EXISTS (SELECT 1 FROM notify.preferences WHERE citizen_id = $1)`,
      [cid]
    );
  }

  // --- +915550000003 — carried through to a confirmed closure ---------------
  {
    const d = spec('CLOSED_CONFIRMED');
    const cid = await ensureCitizen(d.mobile, d.displayName, d.locale, 'D144');
    const closed = await ensureGrievance({
      ref: 'NP-DEMO-0003-01', nodeId: 'D144', svcId: svcWater, entId: entWater, citizenId: cid,
      status: 'CLOSED', subject: 'Demo: leaking main valve replaced and confirmed by the complainant',
      desc: 'Demo grievance taken all the way to a terminal state: resolved by the officer, then confirmed closed by the citizen inside the confirmation window.'
    });
    await db.query(
      `INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by) VALUES ($1,'D144',$2,$3) ON CONFLICT DO NOTHING`,
      [closed, officerId, dmId]
    );
    await db.query(
      `INSERT INTO "case".closure_confirmations (grievance_id, window_expires_at, confirmed, confirmed_at, auto_closed)
       SELECT $1, now() - interval '1 day', true, now() - interval '2 days', false
       WHERE NOT EXISTS (SELECT 1 FROM "case".closure_confirmations WHERE grievance_id = $1)`,
      [closed]
    );
    await ensureTaskTrail(closed, 'D144', 'CLOSED', [
      { kind: 'ASSIGN', from: null, to: 'ASSIGNED', comment: 'Assigned to the Jal Nigam consumer desk.' },
      { kind: 'ACCEPT', from: 'ASSIGNED', to: 'ACCEPTED', comment: 'Accepted by the junior engineer.' },
      { kind: 'START_PROCESSING', from: 'ACCEPTED', to: 'IN_PROGRESS', comment: 'Valve chamber excavated.' },
      { kind: 'SUBMIT_RESPONSE', from: 'IN_PROGRESS', to: 'RESPONSE_SUBMITTED', comment: 'Sluice valve replaced; pressure restored to 0.9 bar.' },
      { kind: 'RESOLVE', from: 'RESPONSE_SUBMITTED', to: 'REVIEWED', comment: 'Resolution reviewed by the office head.' },
      { kind: 'CLOSE', from: 'REVIEWED', to: 'CLOSED', comment: 'Citizen confirmed the fix; file closed.' }
    ]);

    // Disputed after resolution, then resolved again. The confirmation window is
    // reopened — confirmed back to NULL with a fresh expiry while the citizen's
    // dispute_note stays on the record — which is the state a second RESOLVE
    // produces. Worth having as a record because it is a state the workflow could
    // not previously reach: a RESOLVE after a dispute left the window closed.
    const disputed = await ensureGrievance({
      ref: 'NP-DEMO-0003-02', nodeId: 'D144', svcId: svcRoad, entId: entPwd, citizenId: cid,
      status: 'RESOLVED', subject: 'Demo: pothole repair disputed by the complainant, then re-resolved',
      desc: 'Demo grievance resolved once, disputed by the citizen as incomplete, then resolved again — so the closure-confirmation window is open for a second time.'
    });
    await db.query(
      `INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by) VALUES ($1,'D144',$2,$3) ON CONFLICT DO NOTHING`,
      [disputed, officerId, dmId]
    );
    await db.query(
      `INSERT INTO "case".closure_confirmations (grievance_id, window_expires_at, confirmed, confirmed_at, dispute_note, auto_closed)
       SELECT $1, now() + interval '6 days', NULL, NULL,
              'Demo dispute: only half the carriageway was patched and the drain cover is still missing.', false
       WHERE NOT EXISTS (SELECT 1 FROM "case".closure_confirmations WHERE grievance_id = $1)`,
      [disputed]
    );
    await db.query(
      `INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note, actor_user_id)
       SELECT $1, 'RESOLVED', 'IN_PROGRESS', 'Demo: citizen disputed the resolution, so the case was reopened.', NULL
       WHERE NOT EXISTS (SELECT 1 FROM intake.grievance_events WHERE grievance_id = $1 AND to_status = 'IN_PROGRESS')`,
      [disputed]
    );
    await ensureTaskTrail(disputed, 'D144', 'RESPONSE_SUBMITTED', [
      { kind: 'ASSIGN', from: null, to: 'ASSIGNED', comment: 'Assigned to the PWD section officer.' },
      { kind: 'START_PROCESSING', from: 'ASSIGNED', to: 'IN_PROGRESS', comment: 'Patching gang scheduled.' },
      { kind: 'RESOLVE', from: 'IN_PROGRESS', to: 'RESPONSE_SUBMITTED', comment: 'First resolution: pothole patched.' },
      { kind: 'START_PROCESSING', from: 'RESPONSE_SUBMITTED', to: 'IN_PROGRESS', comment: 'Reopened after the citizen disputed the resolution.' },
      { kind: 'RESOLVE', from: 'IN_PROGRESS', to: 'RESPONSE_SUBMITTED', comment: 'Second resolution: remaining half patched and the drain cover replaced.' }
    ]);
  }

  // --- +915550000004 — rejected, appealed, listed for hearing ---------------
  {
    const d = spec('APPEAL_IN_PROGRESS');
    const cid = await ensureCitizen(d.mobile, d.displayName, d.locale, dadriSub);
    const rejected = await ensureGrievance({
      ref: 'NP-DEMO-0004-01', nodeId: dadriSub, svcId: svcCert, entId: entRev, citizenId: cid,
      status: 'REJECTED', subject: 'Demo: domicile certificate rejected without a speaking order',
      desc: 'Demo grievance rejected at first instance, which is what makes the first-level statutory appeal available.',
      escalation: 1, overdue: true
    });
    if (svcCert) {
      const existing = await db.query<{ id: string }>('SELECT id FROM appeal.appeals WHERE grievance_id = $1 AND level = 1', [rejected]);
      const appealId = existing.rows[0]?.id ?? (
        await db.query<{ id: string }>(
          `INSERT INTO appeal.appeals (grievance_id, level, citizen_id, service_id, grounds, status, routed_node_id, routed_user_id, decision_due_at)
           VALUES ($1, 1, $2, $3, 'Demo appeal: the service timeline passed and the rejection carried no speaking order, so a first appeal is maintainable.', 'HEARING', $4, $5, now() + interval '9 days')
           RETURNING id`,
          [rejected, cid, svcCert, dadriSub, dmId]
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO appeal.hearings (appeal_id, scheduled_at, mode, place_or_note, created_by)
         SELECT $1, now() + interval '3 days', 'IN_PERSON', 'Demo hearing: SDM court room 2, Dadri', $2
         WHERE NOT EXISTS (SELECT 1 FROM appeal.hearings WHERE appeal_id = $1)`,
        [appealId, dmId]
      );
      // The appeal rules the hearing is listed under, versioned — appeal.rules_history
      // had no rows, so the "which rule applied when" question was unanswerable.
      await db.query(
        `INSERT INTO appeal.rules_history (service_id, rule, loaded_by)
         SELECT $1, $2::jsonb, $3
         WHERE NOT EXISTS (SELECT 1 FROM appeal.rules_history WHERE service_id = $1)`,
        [svcCert, JSON.stringify({ demo: true, firstAppealWindowDays: 30, firstAppealDecisionDays: 30, secondAppealWindowDays: 60, sourceReference: 'DEMO DATA — statutory source not verified' }), dmId]
      );
    }
  }

  // --- +915550000005 — every consent withdrawn ------------------------------
  {
    const d = spec('CONSENT_WITHDRAWN');
    const cid = await ensureCitizen(d.mobile, d.displayName, d.locale, 'D144');
    for (const purpose of ['GOVT_FOLLOWUP', 'PARTY_CONTACT', 'PUBLISHER_POLLS']) {
      // consent.records keeps a history rather than one row per purpose, so there
      // is no unique key for ON CONFLICT to catch: guard on NOT EXISTS instead, or
      // every re-run appends another withdrawal for the same purpose.
      await db.query(
        `INSERT INTO consent.records (citizen_id, purpose, granted, notice_version)
         SELECT $1, $2, false, 1 WHERE NOT EXISTS (SELECT 1 FROM consent.records WHERE citizen_id = $1 AND purpose = $2)`,
        [cid, purpose]
      );
      // A row that already said "granted" is flipped, so re-running the seeder
      // converges on the documented state instead of leaving it half-withdrawn.
      await db.query('UPDATE consent.records SET granted = false WHERE citizen_id = $1 AND purpose = $2', [cid, purpose]);
    }
    await db.query(
      `INSERT INTO consent.dsr_requests (citizen_id, kind, detail, status, due_at)
       SELECT $1, 'ERASURE', 'Demo: erasure request filed after withdrawing every consent purpose.', 'OPEN', now() + interval '21 days'
       WHERE NOT EXISTS (SELECT 1 FROM consent.dsr_requests WHERE citizen_id = $1 AND kind = 'ERASURE')`,
      [cid]
    );
    await db.query(
      `INSERT INTO notify.preferences (citizen_id, sms_enabled, every_update)
       SELECT $1, false, false WHERE NOT EXISTS (SELECT 1 FROM notify.preferences WHERE citizen_id = $1)`,
      [cid]
    );
    await db.query(
      `INSERT INTO poll.optins (person_ref, publisher_class, opted_in) VALUES ($1, 'GOVT', false), ($1, 'PARTY', false)
       ON CONFLICT (person_ref, publisher_class) DO UPDATE SET opted_in = false`,
      [`demo:${cid}`]
    );
  }

  // --- an anonymous grievance sitting at RESOLVED ---------------------------
  // The worker promises never to auto-close an anonymous grievance (there is no
  // one to ask for confirmation), so this row is the record that demonstrates it:
  // it is RESOLVED with its confirmation window already past, and the closure
  // sweep must still leave it alone rather than closing it after seven days.
  // Looked up by receipt, never by citizen, because there is no citizen.
  {
    const anon = await ensureGrievance({
      ref: 'NP-DEMO-ANON-01', nodeId: 'D144', svcId: svcRoad, entId: entPwd, citizenId: null,
      status: 'RESOLVED', subject: 'Demo: anonymous report of an uncovered storm drain, resolved',
      desc: 'Demo anonymous grievance resolved by the department. It must never be auto-closed: an anonymous filer cannot be asked to confirm, so only an explicit staff closure may end it.',
      receipt: 'NP_Demo_Anon_Resolved_Receipt_2026_00000001'
    });
    await db.query(
      `INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by) VALUES ($1,'D144',$2,$3) ON CONFLICT DO NOTHING`,
      [anon, officerId, dmId]
    );
    await db.query(
      `INSERT INTO "case".closure_confirmations (grievance_id, window_expires_at, confirmed, auto_closed)
       SELECT $1, now() - interval '3 days', NULL, false
       WHERE NOT EXISTS (SELECT 1 FROM "case".closure_confirmations WHERE grievance_id = $1)`,
      [anon]
    );
    await ensureTaskTrail(anon, 'D144', 'RESPONSE_SUBMITTED', [
      { kind: 'ASSIGN', from: null, to: 'ASSIGNED', comment: 'Assigned to the PWD drainage section.' },
      { kind: 'START_PROCESSING', from: 'ASSIGNED', to: 'IN_PROGRESS', comment: 'Site inspected from the reported location.' },
      { kind: 'RESOLVE', from: 'IN_PROGRESS', to: 'RESPONSE_SUBMITTED', comment: 'Drain cover cast and fitted; photographs attached to the file.' }
    ]);
  }

  // One notification journey end to end: queued → sent, with its delivery
  // attempt recorded. notify.outbox/deliveries were both empty, so the
  // dispatcher had nothing to show and no delivery could be traced.
  const notifyTarget = await db.query<{ id: string }>(
    'SELECT citizen_id AS id FROM notify.preferences WHERE every_update ORDER BY citizen_id LIMIT 1'
  );
  if (notifyTarget.rows[0]) {
    const gr = await db.query<{ id: string }>('SELECT id FROM intake.grievances WHERE reference_code = $1', ['NP-DEMO-0002-02']);
    const sent = await db.query<{ id: string }>(
      `INSERT INTO notify.outbox (recipient_id, grievance_id, template_code, vars, status, sent_at, dedupe_key)
       SELECT $1, $2, (SELECT code FROM notify.templates ORDER BY code LIMIT 1), '{"demo":"true"}'::jsonb, 'SENT', now() - interval '1 day', 'demo-outbox-sent-1'
       WHERE NOT EXISTS (SELECT 1 FROM notify.outbox WHERE dedupe_key = 'demo-outbox-sent-1')
       RETURNING id`,
      [notifyTarget.rows[0].id, gr.rows[0]?.id ?? null]
    );
    if (sent.rows[0]) {
      await db.query(
        `INSERT INTO notify.deliveries (outbox_id, channel, result, detail) VALUES ($1, 'SMS', 'SENT', 'Demo delivery accepted by the console stub sender')`,
        [sent.rows[0].id]
      );
    }
    await db.query(
      `INSERT INTO notify.outbox (recipient_id, template_code, vars, status, dedupe_key)
       SELECT $1, (SELECT code FROM notify.templates ORDER BY code LIMIT 1), '{"demo":"true"}'::jsonb, 'QUEUED', 'demo-outbox-queued-1'
       WHERE NOT EXISTS (SELECT 1 FROM notify.outbox WHERE dedupe_key = 'demo-outbox-queued-1')`,
      [notifyTarget.rows[0].id]
    );
    await db.query(
      `INSERT INTO notify.rules (node_id, event_type, channel, template_code, target_role, created_by)
       SELECT 'D144', 'grievance.status_changed', 'SMS', (SELECT code FROM notify.templates ORDER BY code LIMIT 1), 'OFFICER', $1
       WHERE NOT EXISTS (SELECT 1 FROM notify.rules WHERE node_id = 'D144' AND event_type = 'grievance.status_changed')`,
      [dpoId]
    );
  }

  console.log(`seed-demo: ${DEMO_CITIZENS.length - 1} demo citizens seeded with distinct states (the NEW identity registers on first sign-in)`);
}

// ===========================================================================
// 2. Per-module demo coverage: one traceable journey per empty module table
// ===========================================================================

/**
 * Fills the module tables that `seed-public` + `seed-sample-all` leave entirely
 * empty, with records that sit at successive stages of that module's lifecycle
 * rather than one inert row each — so dynamic testing can watch a flow move and
 * end, and so every console queue, filter and dashboard has something to show.
 *
 * Idempotent throughout: every statement is either guarded by NOT EXISTS or an
 * ON CONFLICT clause keyed on a stable demo identifier.
 */
export async function seedDemoCoverage(db: pg.Client, haveNodes: ReadonlySet<string>): Promise<void> {
  const ctx = await context(db, haveNodes);
  const { u } = ctx;
  const gov1 = u('governor1');
  const gov2 = u('governor2', 'governor1');
  const op1 = u('operator1', 'governor1');
  const officerId = u('demo_officer', 'governor1');
  const dmId = u('demo_dm', 'governor1');
  const dpoId = u('demo_dpo', 'operator1');
  const integrityId = u('demo_integrity', 'governor2');
  const dadriSub = ctx.node('SUB_DADRI', ctx.node('T_DADRI'));
  const filled = new Set<string>();
  /** Runs `fn` only when `table` is still empty, and records what was filled. */
  const ifEmpty = async (table: string, fn: () => Promise<void>): Promise<void> => {
    const q = table.includes('.') ? `"${table.split('.')[0]}".${table.split('.')[1]}` : table;
    const { rows } = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${q}`);
    if (rows[0]!.n !== '0') return;
    await fn();
    filled.add(table);
  };

  // --- platform: the quorum governance flow, start to finish ----------------
  // This is the platform's central control mechanism and it had zero records,
  // so no approval queue, decision history or applied-setting trail existed.
  // Four change requests cover the whole lifecycle: one still awaiting a second
  // approval, one approved and applied, one rejected, one left to expire.
  const crIds = new Map<string, string>();
  await ifEmpty('platform.change_requests', async () => {
    const crs: [string, string, string, string, Record<string, unknown>, number][] = [
      ['PENDING', 'MODULE_SETTING', 'demo:module:forum', 'Demo: awaiting a second governor approval, so it shows in the pending queue.', { moduleId: 'forum', state: 'ENABLED' }, 2],
      ['APPLIED', 'FEATURE_SETTING', 'demo:feature:citizen.identity', 'Demo: approved by quorum and applied, so its effect is visible in feature settings.', { featureCode: 'citizen.identity', state: 'ENABLED' }, 2],
      ['REJECTED', 'VOLUME_LIMIT_SET', 'demo:limit:ANON_POW', 'Demo: rejected on review, so the rejection path has a record to show.', { code: 'ANON_POW', value: 4 }, 2],
      ['EXPIRED', 'QUORUM_CONFIG', 'demo:quorum:D144', 'Demo: left undecided until it expired, which is the third terminal outcome.', { nodeId: 'D144', required: 2 }, 2]
    ];
    for (const [status, kind, targetKey, reason, payload, needed] of crs) {
      const expires = status === 'EXPIRED' ? "now() - interval '2 days'" : "now() + interval '5 days'";
      const proposed = status === 'EXPIRED' ? "now() - interval '9 days'" : "now() - interval '1 day'";
      const decided = status === 'PENDING' || status === 'EXPIRED' ? 'NULL' : "now() - interval '12 hours'";
      const r = await db.query<{ id: string }>(
        `INSERT INTO platform.change_requests (node_id, kind, payload, reason, status, required_approvals, proposed_by, proposed_at, expires_at, decided_at, target_key)
         VALUES ('D144', $1, $2::jsonb, $3, $4, $5, $6, ${proposed}, ${expires}, ${decided}, $7) RETURNING id`,
        [kind, JSON.stringify(payload), reason, status, needed, gov1, targetKey]
      );
      crIds.set(status, r.rows[0]!.id);
    }
    // The approval ledger behind those decisions: one request one-short of
    // quorum, one carried, one voted down by an independent governor.
    await db.query(
      `INSERT INTO platform.approvals (change_request_id, approver_id, verdict, comment) VALUES
         ($1, $4, 'APPROVE', 'Demo: first approval recorded; still one short of quorum.'),
         ($2, $4, 'APPROVE', 'Demo: proposer-independent approval.'),
         ($2, $5, 'APPROVE', 'Demo: quorum met, change applied.'),
         ($3, $5, 'REJECT', 'Demo: rejected — the proposed limit would have weakened anonymous-filing protection.')
       ON CONFLICT DO NOTHING`,
      [crIds.get('PENDING'), crIds.get('APPLIED'), crIds.get('REJECTED'), gov2, u('governor3', 'operator1')]
    );
  });

  // The settings those change requests produced. Every seeded row is state
  // 'ENABLED': an explicit enable is inert where the default is already on,
  // whereas seeding a DISABLED row would silently switch a module off for a
  // tester and look like a bug.
  const appliedCr = crIds.get('APPLIED') ?? (await db.query<{ id: string }>(
    `SELECT id FROM platform.change_requests WHERE status = 'APPLIED' ORDER BY proposed_at LIMIT 1`
  )).rows[0]?.id;
  const haveModules = (await db.query<{ n: string }>('SELECT count(*)::text AS n FROM platform.modules')).rows[0]!.n !== '0';
  if (appliedCr && haveModules) {
    await ifEmpty('platform.module_settings', async () => {
      await db.query(
        `INSERT INTO platform.module_settings (node_id, module_id, state, change_request_id, updated_by)
         SELECT 'D144', id, 'ENABLED', $1, $2 FROM platform.modules WHERE id IN ('forum','works','judiciary')
         ON CONFLICT DO NOTHING`,
        [appliedCr, gov1]
      );
    });
    await ifEmpty('platform.lego_blocks', async () => {
      await db.query(
        `INSERT INTO platform.lego_blocks (module_id, category, description_en, description_hi, deployment_status)
         SELECT id, 'CORE', 'Demo block catalogue entry for ' || id, 'डेमो ब्लॉक सूची प्रविष्टि: ' || id, 'ACTIVE'
           FROM platform.modules ON CONFLICT DO NOTHING`
      );
    });
    // A kill switch taken all the way to CLEARED. A still-active one would
    // disable a module under the tester's feet, so only the finished journey
    // is seeded; activating one live is a one-click console action.
    await ifEmpty('platform.kill_switches', async () => {
      await db.query(
        `INSERT INTO platform.kill_switches (module_id, node_id, reason, activated_by, activated_at, expires_at, cleared_at, cleared_by)
         SELECT 'forum', 'D144', 'Demo: forum paused during a moderation incident, then cleared once the backlog was handled.', $1,
                now() - interval '3 days', now() - interval '3 days' + interval '6 hours', now() - interval '3 days' + interval '4 hours', $2
          WHERE EXISTS (SELECT 1 FROM platform.modules WHERE id = 'forum')`,
        [op1, gov1]
      );
    });
  }
  if (appliedCr) {
    await ifEmpty('platform.feature_settings', async () => {
      await db.query(
        `INSERT INTO platform.feature_settings (node_id, feature_code, state, change_request_id, updated_by)
         VALUES ('D144', 'citizen.identity', 'ENABLED', $1, $2), ($3, 'intake.grievances', 'ENABLED', $1, $2)
         ON CONFLICT DO NOTHING`,
        [appliedCr, gov1, dadriSub]
      );
    });
    await ifEmpty('platform.realm_settings', async () => {
      await db.query(
        `INSERT INTO platform.realm_settings (node_id, realm, state, change_request_id)
         VALUES ('D144', 'GOVERNMENT', 'ENABLED', $1), ('D144', 'OBSERVER', 'ENABLED', $1) ON CONFLICT DO NOTHING`,
        [appliedCr]
      );
    });
    await ifEmpty('platform.custom_roles', async () => {
      await db.query(
        `INSERT INTO platform.custom_roles (code, realm, name_en, name_hi, levels, sensitive, change_request_id)
         VALUES ('DEMO_WARD_LIAISON', 'GOVERNMENT', 'Demo Ward Liaison', 'डेमो वार्ड संपर्क अधिकारी', ARRAY['WARD','DISTRICT'], false, $1)
         ON CONFLICT DO NOTHING`,
        [appliedCr]
      );
    });
    // A per-node permission override, which is what platform.permissions holds.
    // It is deliberately granted to DEMO_WARD_LIAISON, the custom role seeded just
    // above: nobody is assigned to it, so the override cannot widen or narrow any
    // real user's access, while still giving the permissions table and the
    // PERMISSION change-request kind a record that can be traced end to end.
    await ifEmpty('platform.permissions', async () => {
      await db.query(
        `INSERT INTO platform.permissions (node_id, feature_code, role, actions, change_request_id)
         VALUES ('D144', 'intake.grievances', 'DEMO_WARD_LIAISON', ARRAY['view'], $1)
         ON CONFLICT DO NOTHING`,
        [appliedCr]
      );
    });
    await ifEmpty('platform.node_classifications', async () => {
      await db.query(
        `INSERT INTO platform.node_classifications (node_id, axis_code, value_code, change_request_id, created_by)
         SELECT 'D144', axis_code, code, $1, $2 FROM platform.classification_values ORDER BY axis_code, code LIMIT 3
         ON CONFLICT DO NOTHING`,
        [appliedCr, gov1]
      );
    });
  }
  await ifEmpty('platform.config_changes', async () => {
    // Version 1, then version 2, then an explicit rollback of version 2 —
    // the full config-history journey the rollback view needs.
    const v1 = await db.query<{ id: string }>(
      `INSERT INTO platform.config_changes (node_id, config_scope, config_key, previous_value, new_value, version, reason, author_id, approver_id)
       VALUES ('D144', 'DEPARTMENT', 'demo.sla_reminder_hours', 'null'::jsonb, '24'::jsonb, 1, 'Demo: first value set.', $1, $2) RETURNING id`,
      [op1, gov1]
    );
    const v2 = await db.query<{ id: string }>(
      `INSERT INTO platform.config_changes (node_id, config_scope, config_key, previous_value, new_value, version, reason, author_id, approver_id)
       VALUES ('D144', 'DEPARTMENT', 'demo.sla_reminder_hours', '24'::jsonb, '12'::jsonb, 2, 'Demo: tightened after a review.', $1, $2) RETURNING id`,
      [op1, gov1]
    );
    await db.query(
      `INSERT INTO platform.config_changes (node_id, config_scope, config_key, previous_value, new_value, version, rollback_of, reason, author_id, approver_id)
       VALUES ('D144', 'DEPARTMENT', 'demo.sla_reminder_hours', '12'::jsonb, '24'::jsonb, 3, $1, 'Demo: rolled back — 12h produced reminder fatigue.', $2, $3)`,
      [v2.rows[0]!.id, op1, gov1]
    );
    void v1;
  });
  await ifEmpty('platform.constituencies', async () => {
    await db.query(
      `INSERT INTO platform.constituencies (id, kind, state_node_id, name_en, name_hi, reserved_for, source) VALUES
         ('PC_DEMO_GBN', 'PARLIAMENTARY', 'UP', 'Demo Parliamentary Constituency (Gautam Buddha Nagar)', 'डेमो संसदीय क्षेत्र (गौतम बुद्ध नगर)', 'GENERAL', 'DEMO_SEED'),
         ('AC_DEMO_DADRI', 'ASSEMBLY', 'UP', 'Demo Assembly Constituency (Dadri)', 'डेमो विधानसभा क्षेत्र (दादरी)', 'GENERAL', 'DEMO_SEED')
       ON CONFLICT DO NOTHING`
    );
    await db.query(
      `INSERT INTO platform.constituency_areas (constituency_id, node_id, coverage) VALUES
         ('PC_DEMO_GBN', 'D144', 'FULL'), ('AC_DEMO_DADRI', $1, 'PART') ON CONFLICT DO NOTHING`,
      [dadriSub]
    );
  });
  await ifEmpty('platform.hierarchy_history', async () => {
    await db.query(
      `INSERT INTO platform.hierarchy_history (entity_kind, entity_id, node_id, action, previous_data, new_data, reason, actor_id) VALUES
         ('OFFICE', 'demo-office-1', 'D144', 'CREATED', NULL, '{"demo":true,"participationLevel":"L2"}'::jsonb, 'Demo: office first registered.', $1),
         ('OFFICE', 'demo-office-1', 'D144', 'UPDATED', '{"participationLevel":"L2"}'::jsonb, '{"participationLevel":"L4"}'::jsonb, 'Demo: office upgraded to full participation.', $1),
         ('OFFICE', 'demo-office-1', 'D144', 'ARCHIVED', '{"active":true}'::jsonb, '{"active":false}'::jsonb, 'Demo: office merged into the collectorate cell.', $1)`,
      [gov1]
    );
  });
  await ifEmpty('platform.workflow_instances', async () => {
    const def = await db.query<{ id: string; code: string; version: number }>(
      'SELECT id, code, version FROM platform.workflow_definitions ORDER BY created_at LIMIT 1'
    );
    const d = def.rows[0];
    if (!d) return;
    await db.query(
      `INSERT INTO platform.workflow_instances (definition_id, definition_code, definition_version, node_id, subject_type, subject_id, current_state, status, due_at, history, started_by) VALUES
         ($1,$2,$3,'D144','GRIEVANCE','NP-DEMO-0002-02','OFFICER_REVIEW','RUNNING', now() + interval '2 days', '[{"state":"START","at":"demo"},{"state":"OFFICER_REVIEW","at":"demo"}]'::jsonb, $4),
         ($1,$2,$3,'D144','GRIEVANCE','NP-DEMO-0003-01','END','COMPLETED', now() - interval '1 day', '[{"state":"START","at":"demo"},{"state":"OFFICER_REVIEW","at":"demo"},{"state":"END","at":"demo"}]'::jsonb, $4),
         ($1,$2,$3,'D144','GRIEVANCE','NP-DEMO-0004-01','OFFICER_REVIEW','ESCALATED', now() - interval '2 days', '[{"state":"START","at":"demo"},{"state":"OFFICER_REVIEW","at":"demo"}]'::jsonb, $4)`,
      [d.id, d.code, d.version, dmId]
    );
  });
  await ifEmpty('platform.form_submissions', async () => {
    const f = await db.query<{ id: string; code: string; version: number; fields: unknown }>(
      'SELECT id, code, version, fields_json AS fields FROM platform.form_definitions ORDER BY created_at LIMIT 1'
    );
    const d = f.rows[0];
    if (!d) return;
    await db.query(
      `INSERT INTO platform.form_submissions (form_id, form_code, form_version, node_id, fields_snapshot, values_json, submitted_by)
       VALUES ($1,$2,$3,'D144',$4::jsonb,'{"demo":true,"note":"Demo submission captured against the published form version."}'::jsonb,$5)`,
      [d.id, d.code, d.version, JSON.stringify(d.fields), officerId]
    );
  });
  await ifEmpty('platform.mdm_merge_log', async () => {
    const recs = await db.query<{ id: string }>('SELECT id FROM platform.mdm_records ORDER BY created_at LIMIT 2');
    if (recs.rows.length < 2) return;
    await db.query(
      `INSERT INTO platform.mdm_merge_log (source_id, target_id, reason, merged_by)
       VALUES ($1, $2, 'Demo: duplicate master record folded into the canonical one.', $3)`,
      [recs.rows[1]!.id, recs.rows[0]!.id, gov1]
    );
  });
  await ifEmpty('platform.lgd_sync_runs', async () => {
    await db.query(
      `INSERT INTO platform.lgd_sync_runs (initiated_by, source_mode, status, total_checked, mapped_count, unmapped_count, conflict_count, summary, started_at, finished_at) VALUES
         ($1, 'LOCAL_SEED', 'COMPLETED', 120, 118, 1, 1, '{"demo":true}'::jsonb, now() - interval '2 days', now() - interval '2 days' + interval '3 minutes'),
         ($1, 'EXTERNAL_API', 'AWAITING_EXTERNAL_INTEGRATION', 0, 0, 0, 0, '{"demo":true,"note":"No LGD API credential is configured on a demo pod."}'::jsonb, now() - interval '1 day', NULL)`,
      [op1]
    );
  });
  await ifEmpty('platform.lgd_mapping_issues', async () => {
    await db.query(
      `INSERT INTO platform.lgd_mapping_issues (node_id, unit_level, unit_name_en, current_lgd_code, candidate_lgd_code, issue_kind, resolution_status, resolution_note, resolved_by, resolved_at) VALUES
         ($1, 'SUBDISTRICT', 'Demo Tehsil awaiting an LGD code', NULL, '009999', 'UNMAPPED', 'OPEN', NULL, NULL, NULL),
         ('D144', 'DISTRICT', 'Demo stale district name variant', '144', '144', 'STALE_NAME', 'RESOLVED', 'Demo: name variant reconciled with the LGD directory.', $2, now() - interval '1 day')`,
      [dadriSub, op1]
    );
  });

  // --- case: escalation routing + the portal link an officer confirmed ------
  await ifEmpty('case.escalation_ladder', async () => {
    await db.query(
      `INSERT INTO "case".escalation_ladder (node_id, level, role, source_rule, set_by) VALUES
         ('D144', 1, 'OFFICER', 'DEMO_SEED: level 1 sits with the handling officer.', $1),
         ('D144', 2, 'OFFICE_HEAD', 'DEMO_SEED: level 2 escalates to the office head.', $1),
         ('D144', 3, 'DEPARTMENT_HEAD', 'DEMO_SEED: level 3 escalates to the department head.', $1),
         ('D144', 4, 'DISTRICT_MAGISTRATE', 'DEMO_SEED: level 4 is the district magistrate.', $1)
       ON CONFLICT DO NOTHING`,
      [gov1]
    );
  });
  await ifEmpty('case.portfolio_ladders', async () => {
    await db.query(
      `INSERT INTO "case".portfolio_ladders (node_id, governance_tier, portfolio_code, level, escalation_role, department_name, sla_threshold_hours, source_rule, set_by) VALUES
         ('D144', 'DISTRICT', 'WATER', 1, 'OFFICER', 'Jal Nigam & Water Supply', 48, 'DEMO_SEED', $1),
         ('D144', 'DISTRICT', 'WATER', 2, 'DEPARTMENT_HEAD', 'Jal Nigam & Water Supply', 96, 'DEMO_SEED', $1),
         ('D144', 'DISTRICT', 'ROADS', 1, 'OFFICER', 'Public Works', 72, 'DEMO_SEED', $1),
         ('D144', 'DISTRICT', 'ROADS', 2, 'DISTRICT_MAGISTRATE', 'Public Works', 168, 'DEMO_SEED', $1)`,
      [gov1]
    );
  });
  await ifEmpty('case.external_links', async () => {
    const gr = await db.query<{ id: string }>(`SELECT id FROM intake.grievances WHERE reference_code = 'NP-DEMO-0002-02'`);
    if (!gr.rows[0]) return;
    await db.query(
      `INSERT INTO "case".external_links (grievance_id, portal, external_ref, match_score, confirmed_by) VALUES
         ($1, 'CPGRAMS', 'DEMO/E/2026/0000001', 0.94, $2),
         ($1, 'CPGRAMS', 'DEMO/E/2026/0000002', 0.41, NULL)`,
      [gr.rows[0].id, dmId]
    );
  });

  // --- media: the upload lifecycle, minus the states that need real bytes ---
  // PENDING → UPLOADED → INFECTED and PENDING → REJECTED are seeded with their
  // scan records. READY is deliberately NOT seeded: a READY object promises
  // decryptable bytes under MEDIA_DIR, and inventing one would make every
  // download of it fail. Reaching READY is a real upload, which the demo
  // citizens can now perform because they can sign in.
  await ifEmpty('media.objects', async () => {
    const gr = await db.query<{ id: string }>(`SELECT id FROM intake.grievances WHERE reference_code = 'NP-DEMO-0002-01'`);
    const rows: [string, string, string, string, number][] = [
      ['PENDING', 'EVIDENCE', 'image/jpeg', 'Demo: upload slot reserved, bytes not yet received.', 240_000],
      ['UPLOADED', 'EVIDENCE', 'image/jpeg', 'Demo: bytes received and awaiting the virus scan verdict.', 310_000],
      ['INFECTED', 'EVIDENCE', 'application/pdf', 'Demo: the scanner found a signature match, so the file was discarded.', 95_000],
      ['REJECTED', 'CLOSURE_PROOF', 'image/png', 'Demo: rejected for an unreadable meter dial.', 120_000]
    ];
    for (const [status, purpose, mime, note, size] of rows) {
      const id = randomUUID();
      // The branching is done here rather than with SQL CASE expressions: a
      // parameter used both as `declared_size` and inside `CASE … THEN NULL`
      // leaves Postgres unable to deduce one type for it.
      const pending = status === 'PENDING';
      await db.query(
        `INSERT INTO media.objects (id, owner_kind, owner_id, purpose, mime, declared_size, size, status, reject_reason, metadata_stripped, grievance_id, linked_at, node_id, uploaded_at)
         VALUES ($1, 'STAFF', $2, $3, $4, $5, $6, $7, $8, true, $9, $10, 'D144', $10)`,
        [
          id, officerId, purpose, mime, size, pending ? null : size, status,
          status === 'REJECTED' || status === 'INFECTED' ? note : null,
          pending ? null : (gr.rows[0]?.id ?? null),
          pending ? null : new Date(Date.now() - 86_400_000)
        ]
      );
      if (status !== 'PENDING') {
        await db.query(
          `INSERT INTO media.scans (object_id, scanner, result, signature)
           VALUES ($1, 'none', $2, CASE WHEN $2 = 'INFECTED' THEN 'Demo-Test-Signature' ELSE NULL END)`,
          [id, status === 'INFECTED' ? 'INFECTED' : 'CLEAN']
        );
      }
    }
  });

  // --- integ: one connector run that worked, one that failed ----------------
  await ifEmpty('integ.connector_settings', async () => {
    await db.query(
      `INSERT INTO integ.connector_settings (connector, enabled, interval_minutes, base_url, source_kind, auth_method, classification)
       VALUES ('demo_open_data', true, 1440, 'https://data.gov.in', 'REST_API', 'NONE', 'PUBLIC'),
              ('demo_awaiting_credential', false, 1440, NULL, 'REST_API', 'API_KEY', 'INTERNAL')
       ON CONFLICT DO NOTHING`
    );
  });
  await ifEmpty('integ.runs', async () => {
    const ok = await db.query<{ id: string }>(
      `INSERT INTO integ.runs (connector, trigger, started_at, finished_at, status, fetched, inserted, changed, cursor_after)
       VALUES ('demo_open_data', 'SCHEDULE', now() - interval '1 day', now() - interval '1 day' + interval '9 seconds', 'OK', 24, 20, 4, 'demo-cursor-2')
       RETURNING id`
    );
    await db.query(
      `INSERT INTO integ.runs (connector, trigger, started_at, finished_at, status, fetched, inserted, changed, error_code, error_detail)
       VALUES ('demo_awaiting_credential', 'MANUAL', now() - interval '6 hours', now() - interval '6 hours' + interval '2 seconds', 'FAILED', 0, 0, 0, 'NP-INTEG-0005', 'Demo: no API credential is configured for this connector on a demo pod.')`
    );
    await db.query(
      `INSERT INTO integ.cursors (connector, cursor) VALUES ('demo_open_data', 'demo-cursor-2') ON CONFLICT (connector) DO UPDATE SET cursor = 'demo-cursor-2'`
    );
    await db.query(
      `INSERT INTO integ.raw_records (connector, external_id, content_hash, payload) VALUES
         ('demo_open_data', 'DEMO-REC-1', $1, '{"demo":true,"title":"Demo open-data record one"}'::jsonb),
         ('demo_open_data', 'DEMO-REC-2', $2, '{"demo":true,"title":"Demo open-data record two"}'::jsonb)
       ON CONFLICT DO NOTHING`,
      [sha256('demo-rec-1'), sha256('demo-rec-2')]
    );
    await db.query(
      `INSERT INTO integ.dead_letters (connector, external_id, error_code, detail)
       VALUES ('demo_open_data', 'DEMO-REC-BAD', 'NP-VAL-0001', 'Demo: record quarantined — mandatory node identifier missing.')`
    );
    await db.query(
      `INSERT INTO integ.pipeline_lineage (connector, node_id, run_id, source_system, source_record_ref, target_module, target_table, target_record_id, classification, quarantine_status, checksum) VALUES
         ('demo_open_data', 'D144', $1, 'data.gov.in (demo)', 'DEMO-REC-1', 'registry', 'registry.services', 'demo-service-1', 'PUBLIC', 'CLEAN', $2),
         ('demo_open_data', 'D144', $1, 'data.gov.in (demo)', 'DEMO-REC-BAD', 'registry', 'registry.services', NULL, 'PUBLIC', 'QUARANTINED', $3)`,
      [ok.rows[0]!.id, sha256('lineage-1').toString('hex'), sha256('lineage-bad').toString('hex')]
    );
  });
  await ifEmpty('integ.health_probes', async () => {
    await db.query(
      `INSERT INTO integ.health_probes (component_key, checked_by, probe_kind, status, latency_ms, error_code, error_detail, diagnostic_id, evidence)
       SELECT component_key, $1, 'CONFIG_AUDIT',
              CASE WHEN component_key LIKE 'ext:%' THEN 'AWAITING_EXTERNAL_INTEGRATION' ELSE 'OK' END,
              CASE WHEN component_key LIKE 'ext:%' THEN NULL ELSE 7 END,
              CASE WHEN component_key LIKE 'ext:%' THEN 'NP-INTEG-0005' ELSE NULL END,
              CASE WHEN component_key LIKE 'ext:%' THEN 'Demo: no credential or endpoint is configured for this external system on a demo pod.' ELSE NULL END,
              'demo-probe-' || component_key, '{"demo":true}'::jsonb
         FROM integ.health_components`,
      [op1]
    );
  });
  await ifEmpty('integ.health_incidents', async () => {
    await db.query(
      `INSERT INTO integ.health_incidents (component_key, severity, status, assigned_owner, assigned_team, title, diagnostic_id, error_code, resolution_note, opened_at, resolved_at, opened_by, resolved_by) VALUES
         ('ext:uidai_auth_kua', 'HIGH', 'OPEN', 'Demo Integration Owner', 'Platform Integrations', 'Demo: UIDAI KUA credential has never been configured', 'demo-inc-1', 'NP-INTEG-0005', NULL, now() - interval '2 days', NULL, $1, NULL),
         ('datasource:lgd', 'MEDIUM', 'RESOLVED', 'Demo Integration Owner', 'Platform Integrations', 'Demo: LGD mirror was stale by two days', 'demo-inc-2', 'NP-INTEG-0005', 'Demo: local seed mirror refreshed and the sync run completed.', now() - interval '4 days', now() - interval '3 days', $1, $1)`,
      [op1]
    );
  });
  await ifEmpty('integ.inbound_webhooks', async () => {
    await db.query(
      `INSERT INTO integ.inbound_webhooks (system_code, external_id, payload_hash, payload, verified) VALUES
         ('DEMO_PORTAL', 'DEMO-HOOK-1', $1, '{"demo":true,"event":"status.updated"}'::jsonb, true),
         ('DEMO_PORTAL', 'DEMO-HOOK-2', $2, '{"demo":true,"event":"status.updated"}'::jsonb, false)
       ON CONFLICT DO NOTHING`,
      [sha256('hook-1'), sha256('hook-2')]
    );
  });
  await ifEmpty('integ.qa_test_runs', async () => {
    await db.query(
      `INSERT INTO integ.qa_test_runs (gate_code, taxonomy_domain, test_case_id, title, target_module, pod_level, status, expected_result, actual_result, diagnostic_id, executed_by)
       SELECT gate_code, 'DEMO', 'DEMO-' || gate_code || '-001', 'Demo gate check for ' || gate_code, 'platform', 'DISTRICT',
              CASE WHEN gate_code IN ('G1','G2','G3','G4','G5','G6','G7') THEN 'PASSED' WHEN gate_code = 'G8' THEN 'FAILED' ELSE 'AWAITING_EXTERNAL_INTEGRATION' END,
              'Demo expected result', 'Demo actual result', 'demo-qa-' || gate_code, $1
         FROM integ.qa_release_gates`,
      [op1]
    );
  });

  // --- party: a worker verified and assigned, who then field-verified a case -
  await ifEmpty('party.workers', async () => {
    const unit = await db.query<{ id: string }>('SELECT id FROM party.units ORDER BY created_at LIMIT 1');
    // party.workers CHECK requires a unit whenever affiliation is 'PARTY'.
    const unitId = unit.rows[0]?.id ?? null;
    const w = await db.query<{ id: string }>(
      `INSERT INTO party.workers (unit_id, user_id, affiliation, agent_kind, training_status, verified_by, full_name, designation, position_category, selection_mode, appointing_authority, appointed_at, tenure_start, status, district_node_id, node_id, associated_office)
       VALUES ($1, $2, $5, 'CADRE', 'CERTIFIED', $3, 'Demo Party Worker', 'Ward Coordinator', 'CADRE', 'NOMINATED', 'Demo District Unit President', CURRENT_DATE - 200, CURRENT_DATE - 200, 'ACTIVE', 'D144', $4, 'Demo Ward Office 12')
       RETURNING id`,
      [unitId, u('demo_partyworker', 'operator1'), gov1, dadriSub, unitId ? 'PARTY' : 'NONE']
    );
    const wid = w.rows[0]!.id;
    await db.query(
      `INSERT INTO party.assignments (worker_id, area_kind, area_id, node_id, valid_from) VALUES ($1, 'NODE', 'D144', 'D144', now() - interval '150 days')`,
      [wid]
    );
    // One expired assignment, so the "currently assigned vs historically assigned" filter has both sides.
    await db.query(
      `INSERT INTO party.assignments (worker_id, area_kind, area_id, node_id, valid_from, valid_to) VALUES ($1, 'ELECTION_AREA', 'AC_DEMO_DADRI', 'D144', now() - interval '300 days', now() - interval '160 days')`,
      [wid]
    );
  });
  // Its own guard, not nested inside the party.workers one: the field verification
  // depends on a demo grievance, so if the worker already exists but the grievance
  // was recreated the verification must still be able to land.
  await ifEmpty('party.verifications', async () => {
    const worker = await db.query<{ id: string }>('SELECT id FROM party.workers ORDER BY created_at LIMIT 1');
    const gr = await db.query<{ id: string }>(`SELECT id FROM intake.grievances WHERE reference_code = 'NP-DEMO-0003-01'`);
    if (!worker.rows[0] || !gr.rows[0]) return;
    await db.query(
      `INSERT INTO party.verifications (grievance_id, worker_id, consent_ref, outcome, note_scrubbed) VALUES
         ($1, $2, 'demo-consent-ref-1', 'CONFIRMED_GENUINE', 'Demo: visited the site and confirmed the valve replacement held.'),
         ($1, $2, 'demo-consent-ref-2', 'NEEDS_INFO', 'Demo: follow-up visit needed; the complainant was unavailable.')`,
      [gr.rows[0].id, worker.rows[0].id]
    );
  });

  // --- iam: attributes, a break-glass grant run to its end, a delegation ----
  await ifEmpty('iam.user_attributes', async () => {
    await db.query(
      `INSERT INTO iam.user_attributes (user_id, department_codes, max_classification, designation, employee_code, jurisdiction_scope, posting_office_name, attribute_source, updated_by)
       SELECT id, ARRAY['DEMO_DEPT'], 'RESTRICTED', 'Demo Designation', 'DEMO-' || left(id::text, 8), 'OWN_NODE', 'Demo Collectorate Cell', 'ADMIN_CONSOLE', $1
         FROM iam.users ON CONFLICT DO NOTHING`,
      [gov1]
    );
  });
  await ifEmpty('iam.jit_requests', async () => {
    // iam.jit_requests has CHECK (approver_id IS NULL OR approver_id <>
    // requester_id). op1 and gov1 are both looked up with safe fallbacks
    // (u(name, alt)) for pods bootstrapped without a dedicated 'operator1'
    // demo user (op1 then falls back to governor1's own id, same as gov1),
    // so only seed the approved/reviewed rows — which carry a real
    // approver — when the requester and approver genuinely differ. The
    // pending row has no approver yet and is unaffected.
    await db.query(
      `INSERT INTO iam.jit_requests (requester_id, requested_role, node_id, duration_minutes, reason, justification, is_break_glass, status, approver_id, approver_name, approver_designation, approved_at, activated_at, expires_at, revoked_at, post_review_required, post_reviewed_by, post_review_note, post_reviewed_at) VALUES
         ($1, 'CAG_AUDITOR', 'D144', 60, 'Demo: pending request', 'Demo: a just-in-time request still awaiting an independent approver.', false, 'PENDING', NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, NULL, NULL, NULL)`,
      [op1]
    );
    if (op1 !== gov1) {
      await db.query(
        `INSERT INTO iam.jit_requests (requester_id, requested_role, node_id, duration_minutes, reason, justification, is_break_glass, status, approver_id, approver_name, approver_designation, approved_at, activated_at, expires_at, revoked_at, post_review_required, post_reviewed_by, post_review_note, post_reviewed_at) VALUES
           ($1, 'CAG_AUDITOR', 'D144', 120, 'Demo: approved and active', 'Demo: approved by an independent governor and currently active.', false, 'ACTIVE', $2, 'Governor Two', 'Realm Governor', now() - interval '1 hour', now() - interval '1 hour', now() + interval '1 hour', NULL, true, NULL, NULL, NULL),
           ($1, 'CAG_AUDITOR', 'D144', 60, 'Demo: break-glass, reviewed', 'Demo: break-glass access used, revoked early and reviewed afterwards — the full lifecycle.', true, 'REVIEWED', $2, 'Governor Two', 'Realm Governor', now() - interval '3 days', now() - interval '3 days', now() - interval '3 days' + interval '1 hour', now() - interval '3 days' + interval '20 minutes', true, $3, 'Demo: post-use review found the access proportionate and correctly scoped.', now() - interval '2 days')`,
        [op1, gov1, gov2]
      );
    }
  });
  await ifEmpty('iam.profile_change_requests', async () => {
    await db.query(
      `INSERT INTO iam.profile_change_requests (target_user_id, node_id, previous_snapshot, proposed_attributes, justification, status, requested_by, approver_id, approver_designation, decision_note, decided_at, applied_at) VALUES
         ($1, 'D144', '{"designation":"Demo Designation"}'::jsonb, '{"designation":"Demo Senior Designation"}'::jsonb, 'Demo: promotion recorded, awaiting approval.', 'PENDING_APPROVAL', $2, NULL, NULL, NULL, NULL, NULL),
         ($3, 'D144', '{"designation":"Demo Designation"}'::jsonb, '{"designation":"Demo Transferred Designation"}'::jsonb, 'Demo: transfer approved and applied.', 'APPLIED', $2, $4, 'Realm Governor', 'Demo: verified against the transfer order.', now() - interval '2 days', now() - interval '2 days')`,
      [officerId, gov1, dmId, gov2]
    );
  });
  await ifEmpty('iam.delegations', async () => {
    // A delegation must be between two different people (iam.delegations CHECK
    // from_user <> to_user). On a pod where the optional demo_* staff accounts
    // were never created, several of the role aliases above collapse onto the
    // same fallback user, so pick a genuinely distinct second account instead.
    const two = await db.query<{ id: string }>('SELECT id FROM iam.users WHERE id <> $1 ORDER BY created_at LIMIT 1', [dmId]);
    const delegate = officerId !== dmId ? officerId : two.rows[0]?.id;
    if (!delegate) return;
    await db.query(
      `INSERT INTO iam.delegations (from_user, to_user, role, node_id, starts_at, ends_at, reason, scope_modules, read_only, approval_scope) VALUES
         ($1, $2, 'DISTRICT_MAGISTRATE', 'D144', now() - interval '1 day', now() + interval '6 days', 'Demo: charge held during leave.', ARRAY['case','intake'], false, 'OPERATIONAL')`,
      [dmId, delegate]
    );
    await db.query(
      `INSERT INTO iam.delegations (from_user, to_user, role, node_id, starts_at, ends_at, reason, revoked_at, revoked_by, read_only) VALUES
         ($1, $2, 'DISTRICT_MAGISTRATE', 'D144', now() - interval '30 days', now() - interval '20 days', 'Demo: earlier delegation, revoked early on return.', now() - interval '25 days', $1, true)`,
      [dmId, delegate]
    );
  });

  // --- gov: council charter, attendance, actions, a corrected vote, appeal ---
  const council = (await db.query<{ id: string }>('SELECT id FROM gov.councils ORDER BY created_at LIMIT 1')).rows[0]?.id ?? null;
  const decision = (await db.query<{ id: string }>('SELECT id FROM gov.decisions ORDER BY created_at LIMIT 1')).rows[0]?.id ?? null;
  const meeting = (await db.query<{ id: string }>('SELECT id FROM gov.meetings ORDER BY created_at LIMIT 1')).rows[0]?.id ?? null;
  const members = (await db.query<{ id: string }>('SELECT id FROM gov.members ORDER BY created_at')).rows.map((r) => r.id);
  await ifEmpty('gov.charters', async () => {
    await db.query(
      `INSERT INTO gov.charters (kind, version, text_en, text_hi, adopted_decision_id, effective_from) VALUES
         ('COUNCIL', 1, 'Demo council charter version 1: composition, quorum and conflict-declaration duties.', 'डेमो परिषद चार्टर संस्करण 1: संरचना, कोरम एवं हितों के टकराव की घोषणा।', NULL, now() - interval '200 days'),
         ('COUNCIL', 2, 'Demo council charter version 2: adds a recusal rule for contractor-linked members.', 'डेमो परिषद चार्टर संस्करण 2: ठेकेदार-संबद्ध सदस्यों के लिए विरक्ति नियम जोड़ा गया।', $1, now() - interval '30 days'),
         ('DATA_TRUST', 1, 'Demo data-trust charter: what aggregate data may leave the pod and under whose authority.', 'डेमो डेटा ट्रस्ट चार्टर: कौन-सा समुच्चय डेटा पॉड से बाहर जा सकता है और किसके प्राधिकार से।', NULL, now() - interval '150 days')
       ON CONFLICT DO NOTHING`,
      [decision]
    );
  });
  if (members.length > 0) {
    await ifEmpty('gov.conflicts', async () => {
      await db.query(
        `INSERT INTO gov.conflicts (member_id, kind, description) VALUES
           ($1, 'CONTRACTOR', 'Demo: member''s relative holds a civil works registration in this district.'),
           ($1, 'POLITICAL', 'Demo: member held office in a ward body covered by this council.')`,
        [members[0]]
      );
    });
    if (meeting) {
      await ifEmpty('gov.meeting_attendance', async () => {
        const statuses = ['PRESENT', 'VIRTUAL', 'ABSENT', 'SUBSTITUTE'];
        for (let i = 0; i < members.length; i++) {
          const st = statuses[i % statuses.length]!;
          await db.query(
            `INSERT INTO gov.meeting_attendance (meeting_id, member_id, status, substitute_name, substitute_authority, confirmed_by)
             VALUES ($1, $2, $3, CASE WHEN $3 = 'SUBSTITUTE' THEN 'Demo Substitute Member' ELSE NULL END,
                     CASE WHEN $3 = 'SUBSTITUTE' THEN 'Demo nomination letter #4' ELSE NULL END, $4)
             ON CONFLICT DO NOTHING`,
            [meeting, members[i], st, gov1]
          );
        }
      });
    }
    if (decision) {
      await ifEmpty('gov.vote_corrections', async () => {
        await db.query(
          `INSERT INTO gov.vote_corrections (decision_id, member_id, previous_vote, new_vote, reason, approved_by)
           VALUES ($1, $2, 'APPROVE', 'ABSTAIN', 'Demo: member recused after declaring a contractor conflict; vote corrected on the record.', $3)`,
          [decision, members[0], gov1]
        );
      });
    }
  }
  if (decision) {
    await ifEmpty('gov.decision_actions', async () => {
      await db.query(
        `INSERT INTO gov.decision_actions (decision_id, title, assigned_officer_user_id, assigned_officer_name, deadline_at, progress_pct, status, closure_note) VALUES
           ($1, 'Demo: publish the ward drainage inspection photographs', $2, 'Demo Officer', CURRENT_DATE + 14, 0, 'OPEN', NULL),
           ($1, 'Demo: desilt the three culverts named in the resolution', $2, 'Demo Officer', CURRENT_DATE + 7, 55, 'IN_PROGRESS', NULL),
           ($1, 'Demo: restore the two non-functional high-mast lights', $2, 'Demo Officer', CURRENT_DATE - 3, 100, 'COMPLETED', 'Demo: both lights restored and verified on site.'),
           ($1, 'Demo: widen the school approach road', $2, 'Demo Officer', CURRENT_DATE - 10, 20, 'OVERDUE', NULL)`,
        [decision, officerId]
      );
    });
  }
  if (council) {
    await ifEmpty('gov.appeals', async () => {
      const subject = (await db.query<{ id: string }>('SELECT id FROM gov.decisions ORDER BY created_at LIMIT 1')).rows[0]?.id;
      if (!subject) return;
      await db.query(
        `INSERT INTO gov.appeals (council_id, subject_kind, subject_id, appellant_kind, bench, decision, reasons, decided_at) VALUES
           ($1, 'DECISION', $2, 'CITIZEN', '[{"demo":true,"seat":"Chair"}]'::jsonb, 'PENDING', NULL, NULL),
           ($1, 'DECISION', $2, 'OFFICER', '[{"demo":true,"seat":"Chair"},{"demo":true,"seat":"Member"}]'::jsonb, 'UPHELD', 'Demo: original decision upheld; the process record was complete.', now() - interval '5 days')`,
        [council, subject]
      );
    });
  }
  await ifEmpty('gov.registry_versions', async () => {
    const item = (await db.query<{ id: string }>('SELECT id FROM gov.registry_items ORDER BY created_at LIMIT 1')).rows[0]?.id;
    if (!item) return;
    await db.query(
      `INSERT INTO gov.registry_versions (item_id, version_no, change_summary, content, created_by) VALUES
         ($1, 1, 'Demo: first published version of this register entry.', '{"demo":true,"version":1}'::jsonb, $2),
         ($1, 2, 'Demo: corrected the holder designation after a transfer.', '{"demo":true,"version":2}'::jsonb, $2)
       ON CONFLICT DO NOTHING`,
      [item, gov1]
    );
  });

  // --- registry: recruitment transitions, participation upgrade, geofence ---
  await ifEmpty('registry.vacancy_transitions', async () => {
    const vac = (await db.query<{ id: string; stage: string }>('SELECT id, stage FROM registry.vacancies ORDER BY created_at LIMIT 1')).rows[0];
    if (!vac) return;
    const chain: [string, string, string][] = [
      ['ANNOUNCED', 'APPLICATION', 'Demo: applications opened after the advertisement was published.'],
      ['APPLICATION', 'SCREENING', 'Demo: application window closed; screening started.'],
      ['SCREENING', 'EXAMINATION', 'Demo: written examination notified.']
    ];
    for (const [from, to, reason] of chain) {
      await db.query(
        `INSERT INTO registry.vacancy_transitions (vacancy_id, from_stage, to_stage, transition_kind, actor_user_id, officer_name, designation, reason)
         VALUES ($1, $2, $3, 'ADVANCE', $4, 'Demo Recruitment Officer', 'Deputy Secretary (Recruitment)', $5)`,
        [vac.id, from, to, gov1, reason]
      );
    }
  });
  await ifEmpty('registry.participation_history', async () => {
    const office = (await db.query<{ id: string }>('SELECT id FROM registry.offices ORDER BY created_at LIMIT 1')).rows[0]?.id;
    if (!office) return;
    await db.query(
      `INSERT INTO registry.participation_history (office_id, from_level, to_level, note) VALUES
         ($1, 'L1', 'L2', 'Demo: office began acknowledging grievances.'),
         ($1, 'L2', 'L4', 'Demo: office moved to full on-platform handling.')`,
      [office]
    );
  });
  await ifEmpty('registry.closure_geofence_events', async () => {
    const gr = await db.query<{ id: string; service_id: string | null }>(
      `SELECT id, service_id FROM intake.grievances WHERE reference_code = 'NP-DEMO-0003-01'`
    );
    if (!gr.rows[0]) return;
    await db.query(
      `INSERT INTO registry.closure_geofence_events (grievance_id, service_id, node_id, officer_id, target_lat, target_lng, officer_lat, officer_lng, radius_m, distance_m, within_geofence, exception_requested, exception_status)
       VALUES ($1, $2, 'D144', $3, 28.5355, 77.3910, 28.5356, 77.3911, 250, 14, true, false, 'NONE')`,
      [gr.rows[0].id, gr.rows[0].service_id, officerId]
    );
    await db.query(
      `INSERT INTO registry.closure_geofence_events (grievance_id, service_id, node_id, officer_id, target_lat, target_lng, officer_lat, officer_lng, radius_m, distance_m, within_geofence, exception_requested, exception_reason, exception_status, approved_by, approved_at, decision_note)
       VALUES ($1, $2, 'D144', $3, 28.5355, 77.3910, 28.6100, 77.4500, 250, 9100, false, true, 'Demo: closed from the division office because the site was flooded.', 'APPROVED', $4, now() - interval '1 day', 'Demo: exception allowed; photographic evidence was attached.')`,
      [gr.rows[0].id, gr.rows[0].service_id, officerId, dmId]
    );
  });
  await ifEmpty('registry.service_documents', async () => {
    const s = (await db.query<{ id: string; node_id: string }>('SELECT id, node_id FROM registry.services ORDER BY created_at LIMIT 1')).rows[0];
    if (!s) return;
    const v1 = await db.query<{ id: string }>(
      `INSERT INTO registry.service_documents (service_id, node_id, version_no, doc_code, title_en, title_hi, category, format, description_en, external_url, status, published_by, published_at, archived_at)
       VALUES ($1, $2, 1, 'DEMO_CHECKLIST', 'Demo document checklist (superseded)', 'डेमो दस्तावेज़ सूची (अधिक्रमित)', 'CHECKLIST', 'LINK', 'Demo: first published checklist, later superseded.', 'https://data.gov.in', 'ARCHIVED', $3, now() - interval '120 days', now() - interval '30 days')
       RETURNING id`,
      [s.id, s.node_id, gov1]
    );
    await db.query(
      `INSERT INTO registry.service_documents (service_id, node_id, version_no, doc_code, title_en, title_hi, category, format, description_en, external_url, status, supersedes_id, published_by, published_at)
       VALUES ($1, $2, 2, 'DEMO_CHECKLIST', 'Demo document checklist (current)', 'डेमो दस्तावेज़ सूची (वर्तमान)', 'CHECKLIST', 'LINK', 'Demo: current checklist, superseding version 1.', 'https://data.gov.in', 'PUBLISHED', $3, $4, now() - interval '30 days')`,
      [s.id, s.node_id, v1.rows[0]!.id, gov1]
    );
    await db.query(
      `INSERT INTO registry.service_documents (service_id, node_id, version_no, doc_code, title_en, title_hi, category, format, description_en, status, published_by)
       VALUES ($1, $2, 1, 'DEMO_FEES', 'Demo fee structure (draft)', 'डेमो शुल्क संरचना (प्रारूप)', 'FEE_STRUCTURE', 'HTML', 'Demo: drafted, not yet published to citizens.', 'DRAFT', $3)`,
      [s.id, s.node_id, gov1]
    );
  });

  // --- vault: an officer's posting history and a sealed, receipted package ---
  const official = (await db.query<{ oid: string }>('SELECT oid FROM vault.officials ORDER BY created_at LIMIT 1')).rows[0]?.oid ?? null;
  if (official) {
    await ifEmpty('vault.posting_history', async () => {
      await db.query(
        `INSERT INTO vault.posting_history (oid, movement_type, state_ut, district, office_name, pin_code, designation_en, node_id, order_ref, effective_from, effective_to, is_current, approval_status, requested_by, approver_id, approver_name, decided_at, reason) VALUES
           ($1, 'INITIAL_APPOINTMENT', 'Uttar Pradesh', 'Gautam Buddha Nagar', 'Demo Tehsil Office, Dadri', '203207', 'Demo Naib Tehsildar', 'D144', 'DEMO/APPT/2019/01', CURRENT_DATE - 2000, CURRENT_DATE - 900, false, 'APPROVED', $2, $3, 'Governor One', now() - interval '900 days', 'Demo: first appointment.'),
           ($1, 'TRANSFER', 'Uttar Pradesh', 'Gautam Buddha Nagar', 'Demo Collectorate Cell, Surajpur', '201306', 'Demo Tehsildar', 'D144', 'DEMO/TRF/2024/14', CURRENT_DATE - 900, NULL, true, 'APPROVED', $2, $3, 'Governor One', now() - interval '900 days', 'Demo: routine transfer on promotion.'),
           ($1, 'PROMOTION', 'Uttar Pradesh', 'Gautam Buddha Nagar', 'Demo Collectorate Cell, Surajpur', '201306', 'Demo Deputy Collector', 'D144', 'DEMO/PROM/2026/03', CURRENT_DATE + 15, NULL, false, 'PENDING', $2, NULL, NULL, NULL, 'Demo: promotion proposed, awaiting approval.')`,
        [official, gov1, gov2]
      );
    });
    await ifEmpty('vault.packages', async () => {
      const p = await db.query<{ id: string }>(
        `INSERT INTO vault.packages (oid, from_vault, to_vault, merkle_root, signature, key_id, state)
         VALUES ($1, 'UP-144', 'STATE-UP', $2, $3, 'demo-key-1', 'RECEIPTED') RETURNING id`,
        [official, sha256('demo-vault-root'), sha256('demo-vault-signature')]
      );
      await db.query(
        `INSERT INTO vault.receipts (package_id, verified, signer_id) VALUES ($1, true, 'STATE-UP') ON CONFLICT DO NOTHING`,
        [p.rows[0]!.id]
      );
      await db.query(
        `INSERT INTO vault.packages (oid, from_vault, to_vault, merkle_root, signature, key_id, state)
         VALUES ($1, 'UP-144', 'IN-NAT', $2, $3, 'demo-key-1', 'SEALED')`,
        [official, sha256('demo-vault-root-2'), sha256('demo-vault-signature-2')]
      );
    });
  }

  // --- ai: gateway invocations, a voice draft, a change plan under review ----
  await ifEmpty('ai.invocations', async () => {
    await db.query(
      `INSERT INTO ai.invocations (feature, node_id, provider_code, actor_kind, actor_id, input_chars, output_chars, scrubbed, latency_ms, outcome, created_at)
       SELECT feature, 'D144', COALESCE(provider_code, 'local_rules'), 'STAFF', $1, 420, 180, ARRAY['MOBILE','AADHAAR'], 140,
              CASE WHEN row_number() OVER (ORDER BY feature) = 1 THEN 'FALLBACK' WHEN row_number() OVER (ORDER BY feature) = 2 THEN 'TIMEOUT' ELSE 'OK' END,
              now() - interval '1 day'
         FROM ai.bindings WHERE node_id = 'D144' OR node_id = 'IN'`,
      [officerId]
    );
  });
  await ifEmpty('ai.voice_sessions', async () => {
    await db.query(
      `INSERT INTO ai.voice_sessions (node_id, locale, workflow, captured, turns, provider_used, ready_to_submit) VALUES
         ('D144', 'hi', 'GRIEVANCE', '{"demo":true,"subject":"पेयजल आपूर्ति","area":"वार्ड 4"}'::jsonb, '[{"role":"system","text":"डेमो"},{"role":"citizen","text":"डेमो विवरण"}]'::jsonb, 'local_rules', true),
         ('D144', 'en', 'AUTO', '{"demo":true}'::jsonb, '[{"role":"system","text":"demo"}]'::jsonb, NULL, false)`
    );
  });
  await ifEmpty('ai.bindings_history', async () => {
    await db.query(
      `INSERT INTO ai.bindings_history (node_id, feature, provider_code, fallback_code, max_output_tokens, at)
       SELECT node_id, feature, provider_code, fallback_code, max_output_tokens, now() - interval '10 days' FROM ai.bindings`
    );
  });
  await ifEmpty('ai.change_plans', async () => {
    const dfd = (await db.query<{ id: string }>('SELECT id FROM ai.data_flow_diagrams ORDER BY updated_at LIMIT 1')).rows[0]?.id ?? null;
    await db.query(
      `INSERT INTO ai.change_plans (title, requirement_text, dfd_id, impacted_modules, impacted_pods, risk_level, status, tech_reviewer_id, business_approver, security_approver, created_by) VALUES
         ('Demo: add a ward-level water pressure dashboard', 'Demo requirement captured for analysis; not an approved change.', $1, ARRAY['works','intake'], ARRAY['UP-144'], 'LOW', 'ANALYZED', NULL, NULL, NULL, $2),
         ('Demo: extend the appeal window configuration', 'Demo requirement that has passed technical and business review.', $1, ARRAY['appeal'], ARRAY['UP-144'], 'MEDIUM', 'SECURITY_APPROVED', $2, $3, $4, $2)`,
      [dfd, op1, gov1, gov2]
    );
  });
  await ifEmpty('ai.architecture_snapshots', async () => {
    await db.query(
      `INSERT INTO ai.architecture_snapshots (scanned_by, modules_count, routes_count, tables_count, pods_count, topology_json, drift_findings)
       SELECT $1,
              (SELECT count(*) FROM platform.modules),
              0,
              (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog','information_schema','public')),
              (SELECT count(*) FROM platform.pod_roots),
              '{"demo":true,"note":"Seeded snapshot; a live scan replaces it via POST /api/v1/ai/architecture/scan."}'::jsonb,
              '[]'::jsonb`,
      [op1]
    );
  });

  // --- forum, mcc, integrity, consent, accountability, pub, works, intake ---
  await ifEmpty('forum.hearing_slots', async () => {
    const h = (await db.query<{ id: string }>('SELECT id FROM forum.hearings ORDER BY created_at LIMIT 1')).rows[0]?.id;
    if (!h) return;
    const gr = await db.query<{ id: string }>(`SELECT id FROM intake.grievances WHERE reference_code = 'NP-DEMO-0002-02'`);
    await db.query(
      `INSERT INTO forum.hearing_slots (hearing_id, citizen_ref, grievance_id, slot_no, outcome) VALUES
         ($1, 'demo:slot-1', $2, 1, 'Demo: heard; the revenue desk was directed to decide within seven days.'),
         ($1, 'demo:slot-2', NULL, 2, NULL)
       ON CONFLICT DO NOTHING`,
      [h, gr.rows[0]?.id ?? null]
    );
  });
  await ifEmpty('forum.need_supports', async () => {
    const needs = (await db.query<{ id: string }>('SELECT id FROM forum.needs ORDER BY created_at LIMIT 2')).rows;
    for (const n of needs) {
      for (let i = 0; i < 3; i++) {
        await db.query(
          `INSERT INTO forum.need_supports (need_id, person_ref, resident_verified) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [n.id, `demo:supporter-${n.id.slice(0, 8)}-${i}`, i === 0]
        );
      }
    }
  });
  const bundle = (await db.query<{ id: string }>('SELECT id FROM mcc.bundles ORDER BY created_at LIMIT 1')).rows[0]?.id ?? null;
  if (bundle) {
    await ifEmpty('mcc.enforcement_events', async () => {
      await db.query(
        `INSERT INTO mcc.enforcement_events (bundle_id, feature_code, actor_role, node_id, decision, order_ref) VALUES
           ($1, 'party.outreach', 'PARTY_WORKER', 'D144', 'BLOCK', 'DEMO/MCC/2026/01'),
           ($1, 'poll.publish', 'PARTY_UNIT_ADMIN', 'D144', 'LIMIT', 'DEMO/MCC/2026/02'),
           ($1, 'intake.grievances', 'OFFICER', 'D144', 'ALLOW_AUDITED', 'DEMO/MCC/2026/03')`,
        [bundle]
      );
    });
    await ifEmpty('mcc.held_items', async () => {
      await db.query(
        `INSERT INTO mcc.held_items (bundle_id, feature_code, node_id, payload_ref, payload, scheduled_for, state, released_at) VALUES
           ($1, 'poll.publish', 'D144', 'demo:held-1', '{"demo":true}'::jsonb, now() + interval '2 days', 'HELD', NULL),
           ($1, 'poll.publish', 'D144', 'demo:held-2', '{"demo":true}'::jsonb, now() - interval '2 days', 'RELEASED', now() - interval '2 days'),
           ($1, 'party.outreach', 'D144', 'demo:held-3', '{"demo":true}'::jsonb, NULL, 'CANCELLED', NULL)`,
        [bundle]
      );
    });
  }
  await ifEmpty('integrity.sanctions', async () => {
    await db.query(
      `INSERT INTO integrity.sanctions (person_ref, level, starts_at, ends_at, issued_by) VALUES
         ('demo:person-1', 'WARNING', now() - interval '10 days', now() + interval '20 days', $1),
         ('demo:person-2', 'COOLDOWN', now() - interval '2 days', now() + interval '5 days', $1),
         ('demo:person-3', 'SUSPEND_POSTING', now() - interval '40 days', now() - interval '10 days', $1)`,
      [integrityId]
    );
  });
  await ifEmpty('integrity.adverse_watch', async () => {
    const office = (await db.query<{ id: string }>('SELECT id FROM registry.offices ORDER BY created_at LIMIT 1')).rows[0]?.id;
    if (!office) return;
    await db.query(
      `INSERT INTO integrity.adverse_watch (person_ref, office_id, window_end) VALUES ('demo:person-1', $1, now() + interval '60 days') ON CONFLICT DO NOTHING`,
      [office]
    );
  });
  await ifEmpty('consent.disposal_approvals', async () => {
    // consent.disposal_approvals has CHECK (approver_id <> requested_by).
    // dpoId is u('demo_dpo', 'operator1') with a further fallback to the
    // first iam.users row when neither username exists (e.g. a pod
    // bootstrapped without a dedicated DPO/operator demo user), which can
    // land on the same id as gov1. Only seed this pair when requester and
    // approver genuinely differ.
    if (dpoId === gov1) return;
    const items = (await db.query<{ id: string }>('SELECT id FROM consent.retention_items ORDER BY id LIMIT 2')).rows;
    if (items.length === 0) return;
    await db.query(
      `INSERT INTO consent.disposal_approvals (retention_item_id, requested_by, approver_id, decision, reason)
       VALUES ($1, $2, $3, 'APPROVED', 'Demo: retention period elapsed with no legal hold, so disposal was approved.')`,
      [items[0]!.id, dpoId, gov1]
    );
    if (items[1]) {
      await db.query(
        `INSERT INTO consent.disposal_approvals (retention_item_id, requested_by, approver_id, decision, reason)
         VALUES ($1, $2, $3, 'REJECTED', 'Demo: disposal refused — an appellate file still references this record.')`,
        [items[1].id, dpoId, gov1]
      );
    }
  });
  await ifEmpty('accountability.monthly_pushes', async () => {
    await db.query(
      `INSERT INTO accountability.monthly_pushes (node_id, period, payload) VALUES
         ('D144', date_trunc('month', CURRENT_DATE - interval '2 months')::date, '{"demo":true,"note":"Seeded monthly leadership push."}'::jsonb),
         ('D144', date_trunc('month', CURRENT_DATE - interval '1 month')::date, '{"demo":true,"note":"Seeded monthly leadership push."}'::jsonb)
       ON CONFLICT DO NOTHING`
    );
  });
  await ifEmpty('pub.dossiers', async () => {
    await db.query(
      `INSERT INTO pub.dossiers (node_id, purpose, merkle_root, signature, requested_by) VALUES
         ('D144', 'Demo: quarterly transparency dossier for the district', $1, NULL, $2),
         ('D144', 'Demo: signed dossier handed to the oversight council', $3, $4, $2)`,
      [sha256('demo-dossier-1'), gov1, sha256('demo-dossier-2'), sha256('demo-dossier-sig')]
    );
  });
  await ifEmpty('works.identity_flags', async () => {
    const ctrs = (await db.query<{ id: string }>('SELECT id FROM works.contractors ORDER BY created_at LIMIT 3')).rows;
    if (ctrs.length < 2) return;
    await db.query(
      `INSERT INTO works.identity_flags (contractor_id, matched_contractor_id, reason, reviewed_by, outcome)
       VALUES ($1, $2, 'Demo: near-identical legal names and a shared registration prefix.', NULL, 'PENDING')`,
      [ctrs[0]!.id, ctrs[1]!.id]
    );
    if (ctrs[2]) {
      await db.query(
        `INSERT INTO works.identity_flags (contractor_id, matched_contractor_id, reason, reviewed_by, outcome)
         VALUES ($1, $2, 'Demo: flagged on address similarity, then cleared on review.', $3, 'DISMISSED')`,
        [ctrs[1]!.id, ctrs[2].id, gov1]
      );
    }
  });
  // A merged duplicate leaves its filer as a co-reporter on the surviving case.
  // Deliberately between two SAMPLE citizens, not the demo identities: a
  // co-reported grievance shows up in GET /citizen/grievances, so hanging one off
  // a demo identity would quietly change the state that identity is documented to
  // land in.
  await ifEmpty('intake.co_reporters', async () => {
    const primary = await db.query<{ id: string }>(`SELECT id FROM intake.grievances WHERE reference_code = 'NP-D144-900001'`);
    const dup = await db.query<{ id: string; citizen_id: string | null }>(
      `SELECT id, citizen_id FROM intake.grievances WHERE reference_code = 'NP-D144-900008'`
    );
    if (!primary.rows[0] || !dup.rows[0]?.citizen_id) return;
    await db.query(
      `INSERT INTO intake.co_reporters (grievance_id, citizen_id, from_grievance) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [primary.rows[0].id, dup.rows[0].citizen_id, dup.rows[0].id]
    );
  });
  await ifEmpty('intake.volume_counters', async () => {
    await db.query(
      `INSERT INTO intake.volume_counters (bucket, day, hits) VALUES ($1, CURRENT_DATE - 1, 4), ($1, CURRENT_DATE, 2), ($2, CURRENT_DATE, 1)
       ON CONFLICT DO NOTHING`,
      [sha256('demo-volume-bucket-anon'), sha256('demo-volume-bucket-citizen')]
    );
  });

  // --- citizen: a civil death registration propagated to its targets --------
  await ifEmpty('citizen.death_registrations', async () => {
    // citizen.death_registrations CHECK requires approved_by <> submitted_by, and on a
    // pod without the optional demo_* staff accounts several role aliases collapse onto
    // the same fallback user — so resolve a genuinely different approver.
    const other = await db.query<{ id: string }>('SELECT id FROM iam.users WHERE id <> $1 ORDER BY created_at LIMIT 1', [officerId]);
    const approver = gov1 !== officerId ? gov1 : other.rows[0]?.id;
    if (!approver) return;
    const r = await db.query<{ id: string }>(
      `INSERT INTO citizen.death_registrations
         (registration_number, node_id, deceased_full_name, person_category, date_of_death, place_of_death, cause_category,
          crs_certificate_no, informant_name, informant_relation, verification_status, total_targets,
          applied_internal_count, awaiting_external_count, submitted_by, verified_by, approved_by, approved_at)
       VALUES ('DEMO/DR/2026/0001', 'D144', 'Demo Deceased Person', 'CITIZEN', CURRENT_DATE - 40, 'Demo CHC, Dadri', 'NATURAL',
               'DEMO-CRS-0000001', 'Demo Informant', 'SON', 'APPROVED', 3, 1, 2, $1, $2, $3, now() - interval '20 days')
       RETURNING id`,
      [officerId, dmId, approver]
    );
    const id = r.rows[0]!.id;
    // One target applied inside the pod, two honestly recorded as awaiting an
    // external integration this project holds no credential for.
    await db.query(
      `INSERT INTO citizen.death_propagations (death_registration_id, target_kind, target_code, target_name_en, target_name_hi, action_summary, sync_status, payload_hash, external_receipt_ref, confirmed_at, attempts, last_attempt_at) VALUES
         ($1, 'INTERNAL_REGISTRY', 'NP_CITIZEN', 'Nagrik Pulse citizen record', 'नागरिक पल्स नागरिक अभिलेख', 'Demo: citizen account marked deceased and sessions revoked.', 'CONFIRMED', $2, 'DEMO-RECEIPT-1', now() - interval '20 days', 1, now() - interval '20 days'),
         ($1, 'STATUTORY_NATIONAL_SYSTEM', 'ECI_ERONET', 'Election Commission electoral roll', 'निर्वाचन आयोग निर्वाचक नामावली', 'Demo: Form 7 deletion request prepared for the ERO.', 'AWAITING_EXTERNAL_INTEGRATION', $3, NULL, NULL, 0, NULL),
         ($1, 'STATUTORY_NATIONAL_SYSTEM', 'UIDAI', 'Aadhaar lifecycle update', 'आधार जीवनचक्र अद्यतन', 'Demo: no UIDAI AUA/KUA credential exists on this pod, so nothing was sent.', 'AWAITING_EXTERNAL_INTEGRATION', $4, NULL, NULL, 0, NULL)`,
      [id, sha256('demo-prop-1').toString('hex'), sha256('demo-prop-2').toString('hex'), sha256('demo-prop-3').toString('hex')]
    );
  });

  // --- hub: the pod registry rows only ---------------------------------------
  // hub.transferred_cases and the whole mover.* set are deliberately left alone:
  // a parallel branch is repairing an insert that silently discards transfers, and
  // seeding a transfer by hand would mask that fix and claim a delivery that never
  // happened. The sync policy and collection rows below are configuration, not
  // claimed deliveries, so they are safe to seed now.
  await ifEmpty('hub.pod_sync_policies', async () => {
    await db.query(
      `INSERT INTO hub.pod_sync_policies (pod_id, sync_mode, interval_minutes, updated_by)
       SELECT pod_id, 'SCHEDULED', 15, $1 FROM hub.pod_roster ON CONFLICT DO NOTHING`,
      [op1]
    );
  });
  await ifEmpty('hub.pod_collections', async () => {
    await db.query(
      `INSERT INTO hub.pod_collections (collector_pod_id, collector_node_id, governance_level, collected_by, pods_polled, summary, collected_at) VALUES
         ('STATE-UP', 'UP', 'STATE', $1, 4, '{"demo":true,"note":"Seeded roll-up collection."}'::jsonb, now() - interval '1 day'),
         ('IN-NAT', 'IN', 'NATIONAL', $1, 13, '{"demo":true,"note":"Seeded roll-up collection."}'::jsonb, now() - interval '2 hours')`,
      [op1]
    );
  });

  // Audit events for what this seeder just did, written to each module's own
  // outbox exactly as a route would, so the relay worker has real work and the
  // ledger stops being empty after the first worker tick.
  for (const [schema, action] of [
    ['citizen', 'citizen.demo.seeded'],
    ['platform', 'platform.demo.seeded'],
    ['registry', 'registry.demo.seeded'],
    ['works', 'works.demo.seeded'],
    ['judiciary', 'judiciary.demo.seeded']
  ] as const) {
    await db.query(
      `INSERT INTO ${schema}.audit_outbox (action, actor_id, scope_path, target_type, detail)
       SELECT $1, $2, 'IN.UP.D144', 'demo_dataset', $3::jsonb
       WHERE NOT EXISTS (SELECT 1 FROM ${schema}.audit_outbox WHERE action = $1)`,
      [action, op1, JSON.stringify({ demo: true, note: 'Demo dataset seeded by apps/api/src/scripts/seed-demo.ts' })]
    );
  }

  console.log(`seed-demo: module coverage filled for ${filled.size} previously-empty tables${filled.size ? `: ${[...filled].sort().join(', ')}` : ''}`);
}
