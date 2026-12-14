/**
 * Notification jobs (spec F09), run by the worker.
 *
 *   enqueueNotifications   turns new complaint events and appeal decisions into
 *                          outbox rows for the filing citizen (anonymous filers:
 *                          nothing). Idempotent: dedupe_key is the source event.
 *   dispatchNotifications  sends due rows: opt-outs suppressed, quiet hours
 *                          respected, one SMS per complaint per day unless the
 *                          citizen chose every update, older queued updates for
 *                          the same complaint superseded by the newest, template
 *                          by the citizen's language (Hindi, then English
 *                          fallback), retries with exponential backoff, then
 *                          FAILED for the operator console.
 */
import type pg from 'pg';
import { mobileAad } from '../citizen/routes.js';
import { decryptField, type KeyRing } from '../security/crypto.js';
import type { SmsSender } from './sms.js';

const STATUS_TEMPLATE: Record<string, string> = {
  NEW: 'GRIEVANCE_FILED', ACKNOWLEDGED: 'STATUS_ACKNOWLEDGED', IN_PROGRESS: 'STATUS_IN_PROGRESS', RESOLVED: 'STATUS_RESOLVED',
  REJECTED: 'STATUS_REJECTED', CLOSED: 'STATUS_CLOSED', MERGED: 'STATUS_MERGED'
};

export async function enqueueNotifications(pool: pg.Pool, lookbackHours = 48): Promise<number> {
  const ev = await pool.query(
    `INSERT INTO notify.outbox (recipient_id, grievance_id, template_code, vars, dedupe_key)
     SELECT g.citizen_id, g.id,
            CASE e.to_status ${Object.entries(STATUS_TEMPLATE).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ')} END,
            jsonb_build_object('ref', g.reference_code, 'date', to_char(cc.window_expires_at AT TIME ZONE 'Asia/Kolkata', 'DD-MM-YYYY')),
            'ev:' || e.id
       FROM intake.grievance_events e
       JOIN intake.grievances g ON g.id = e.grievance_id
       LEFT JOIN "case".closure_confirmations cc ON cc.grievance_id = g.id
      WHERE e.created_at > now() - make_interval(hours => $1)
        AND g.citizen_id IS NOT NULL
        AND e.to_status IN (${Object.keys(STATUS_TEMPLATE).map((k) => `'${k}'`).join(',')})
      ORDER BY e.created_at, e.id -- outbox ids follow event order, so "newer" means a later event
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [lookbackHours]
  );
  // Co-reporters (filers of merged duplicates, F08) get the main complaint's updates too.
  const co = await pool.query(
    `INSERT INTO notify.outbox (recipient_id, grievance_id, template_code, vars, dedupe_key)
     SELECT cr.citizen_id, g.id,
            CASE e.to_status ${Object.entries(STATUS_TEMPLATE).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ')} END,
            jsonb_build_object('ref', g.reference_code, 'date', to_char(cc.window_expires_at AT TIME ZONE 'Asia/Kolkata', 'DD-MM-YYYY')),
            'ev:' || e.id || ':' || cr.citizen_id
       FROM intake.grievance_events e
       JOIN intake.grievances g ON g.id = e.grievance_id
       JOIN intake.co_reporters cr ON cr.grievance_id = g.id AND cr.created_at <= e.created_at
       LEFT JOIN "case".closure_confirmations cc ON cc.grievance_id = g.id
      WHERE e.created_at > now() - make_interval(hours => $1)
        AND e.to_status IN (${Object.keys(STATUS_TEMPLATE).filter((k) => k !== 'NEW').map((k) => `'${k}'`).join(',')})
      ORDER BY e.created_at, e.id
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [lookbackHours]
  );
  // F32: the office asked for documents (the deadline is paused until the citizen replies).
  const dr = await pool.query(
    `INSERT INTO notify.outbox (recipient_id, grievance_id, template_code, vars, dedupe_key)
     SELECT g.citizen_id, g.id, 'DOCUMENTS_REQUESTED', jsonb_build_object('ref', g.reference_code), 'pause:' || p.id
       FROM intake.sla_pauses p JOIN intake.grievances g ON g.id = p.grievance_id
      WHERE p.paused_at > now() - make_interval(hours => $1) AND g.citizen_id IS NOT NULL
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [lookbackHours]
  );
  const ap = await pool.query(
    `INSERT INTO notify.outbox (recipient_id, grievance_id, template_code, vars, dedupe_key)
     SELECT a.citizen_id, g.id, 'APPEAL_DECIDED', jsonb_build_object('ref', g.reference_code), 'appeal:' || a.id
       FROM appeal.appeals a JOIN intake.grievances g ON g.id = a.grievance_id
      WHERE a.status = 'DECIDED' AND a.decided_at > now() - make_interval(hours => $1)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [lookbackHours]
  );
  return (ev.rowCount ?? 0) + (co.rowCount ?? 0) + (dr.rowCount ?? 0) + (ap.rowCount ?? 0);
}

export interface DispatchOptions {
  quietStartHour: number; // local (India) time, e.g. 21
  quietEndHour: number;   // e.g. 8
  maxAttempts: number;
  now?: Date;
}

/** India has one time zone and no daylight saving: UTC+05:30. */
const IST_OFFSET_MIN = 330;
function istHour(d: Date): number {
  return new Date(d.getTime() + IST_OFFSET_MIN * 60_000).getUTCHours();
}
/** The next moment the quiet period ends, in UTC. */
function quietEnds(d: Date, endHour: number): Date {
  const local = new Date(d.getTime() + IST_OFFSET_MIN * 60_000);
  const end = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), endHour, 0, 0));
  if (end.getTime() <= local.getTime()) end.setUTCDate(end.getUTCDate() + 1);
  return new Date(end.getTime() - IST_OFFSET_MIN * 60_000);
}
export function inQuietHours(d: Date, start: number, end: number): boolean {
  const h = istHour(d);
  return start > end ? h >= start || h < end : h >= start && h < end;
}

type Due = {
  id: string; recipient_id: string; grievance_id: string | null; template_code: string; vars: Record<string, string>; priority: string; attempts: number;
  mobile_number_enc: string; preferred_locale: 'hi' | 'en'; citizen_status: string; sms_enabled: boolean | null; every_update: boolean | null;
};

/**
 * Sends the due SMS messages.
 *
 * This used to hold `BEGIN` ... `COMMIT` open across up to 200 awaited
 * `sms.sendTemplate` calls. Two consequences, both bad for the citizen: a
 * failure on message 180 rolled back `status = 'SENT'` for the 179 already
 * delivered, so a retry sent all of them again; and the row locks were held for
 * the whole gateway round-trip, blocking every other replica.
 *
 * `deliverOutboundMovements` in worker/jobs.ts already has the right shape, so
 * this follows it: claim the batch and release the locks in one short
 * transaction, then do the outbound work and record each outcome on its own.
 * A message whose own status update fails is simply re-claimed later, which is
 * the direction an SMS pipeline should fail in.
 */
export async function dispatchNotifications(pool: pg.Pool, ring: KeyRing, sms: SmsSender, opts: DispatchOptions): Promise<{ sent: number; suppressed: number; deferred: number; failed: number }> {
  const now = opts.now ?? new Date();
  const out = { sent: 0, suppressed: 0, deferred: 0, failed: 0 };

  // ---- Claim: one short transaction, locks released before any HTTP ----------
  const client = await pool.connect();
  let rows: Due[];
  try {
    await client.query('BEGIN');
    const claimed = await client.query<Due>(
      `SELECT o.id, o.recipient_id, o.grievance_id, o.template_code, o.vars, o.priority, o.attempts,
              c.mobile_number_enc, c.preferred_locale, c.status AS citizen_status, p.sms_enabled, p.every_update
         FROM notify.outbox o
         JOIN citizen.citizens c ON c.id = o.recipient_id
         LEFT JOIN notify.preferences p ON p.citizen_id = o.recipient_id
        WHERE o.status = 'QUEUED' AND o.not_before <= $1
        ORDER BY o.id
        LIMIT 200
        FOR UPDATE OF o SKIP LOCKED`,
      [now]
    );
    rows = claimed.rows;
    if (rows.length > 0) {
      // Push the claimed rows out of the due window so a concurrent replica, or
      // this job's next tick, does not pick up a message we are about to send.
      // A row we then fail to resolve simply becomes due again.
      await client.query(
        `UPDATE notify.outbox SET not_before = now() + interval '5 minutes' WHERE id = ANY($1::bigint[]) AND status = 'QUEUED'`,
        [rows.map((r) => r.id)]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }

  // ---- Send: no transaction spans a gateway call ----------------------------
  try {
    const set = (id: string, status: string, reason: string | null, extra = '') =>
      pool.query(`UPDATE notify.outbox SET status = $2, reason = $3 ${extra} WHERE id = $1`, extra.includes('$4') ? [id, status, reason, now] : [id, status, reason]);
    const defer = (id: string, until: Date) => pool.query('UPDATE notify.outbox SET not_before = $2 WHERE id = $1', [id, until]);

    for (const m of rows) {
      if (m.citizen_status !== 'ACTIVE') { await set(m.id, 'SUPPRESSED', 'citizen account not active'); out.suppressed++; continue; }
      if (m.sms_enabled === false) { await set(m.id, 'SUPPRESSED', 'citizen turned SMS off'); out.suppressed++; continue; }
      if (m.priority !== 'EMERGENCY' && m.grievance_id) {
        // A newer update for the same complaint & recipient makes this one stale: send only the latest state.
        const newer = await pool.query(
          "SELECT 1 FROM notify.outbox WHERE grievance_id = $1 AND recipient_id = $2 AND status = 'QUEUED' AND id > $3 LIMIT 1",
          [m.grievance_id, m.recipient_id, m.id]
        );
        if (newer.rowCount) { await set(m.id, 'SUPPRESSED', 'superseded by a newer update'); out.suppressed++; continue; }
      }
      if (m.priority !== 'EMERGENCY' && inQuietHours(now, opts.quietStartHour, opts.quietEndHour)) {
        await defer(m.id, quietEnds(now, opts.quietEndHour)); out.deferred++; continue;
      }
      if (m.priority !== 'EMERGENCY' && !m.every_update && m.grievance_id) {
        const last = await pool.query<{ sent_at: Date }>(
          "SELECT max(sent_at) AS sent_at FROM notify.outbox WHERE grievance_id = $1 AND recipient_id = $2 AND status = 'SENT'", [m.grievance_id, m.recipient_id]
        );
        const at = last.rows[0]?.sent_at;
        if (at && now.getTime() - new Date(at).getTime() < 24 * 3600_000) {
          await defer(m.id, new Date(new Date(at).getTime() + 24 * 3600_000)); out.deferred++; continue;
        }
      }
      const tpl = await pool.query<{ body: string; dlt_template_id: string | null; locale: string }>(
        `SELECT body, dlt_template_id, locale FROM notify.templates WHERE code = $1 AND channel = 'SMS' AND approved
          ORDER BY CASE locale WHEN $2 THEN 0 WHEN 'hi' THEN 1 ELSE 2 END LIMIT 1`,
        [m.template_code, m.preferred_locale]
      );
      if (!tpl.rows[0]) { await set(m.id, 'FAILED', 'NP-NOTIFY-0002 no approved template'); out.failed++; continue; }
      // Only the two known placeholders are ever substituted.
      const text = tpl.rows[0].body.replace(/\{(ref|date)\}/g, (_, k: string) => String(m.vars[k] ?? ''));
      try {
        const mobile = decryptField(ring, m.mobile_number_enc, mobileAad(m.recipient_id));
        await sms.sendTemplate(mobile, text, m.template_code, tpl.rows[0].dlt_template_id);
        await set(m.id, 'SENT', null, ', sent_at = $4, attempts = attempts + 1');
        await pool.query("INSERT INTO notify.deliveries (outbox_id, channel, result) VALUES ($1, 'SMS', 'SENT')", [m.id]);
        out.sent++;
      } catch (e) {
        const attempts = m.attempts + 1;
        await pool.query("INSERT INTO notify.deliveries (outbox_id, channel, result, detail) VALUES ($1, 'SMS', 'ERROR', $2)", [m.id, String((e as Error).message).slice(0, 200)]);
        if (attempts >= opts.maxAttempts) {
          await set(m.id, 'FAILED', 'gateway failed after retries', ', attempts = attempts + 1'); out.failed++;
        } else {
          await pool.query('UPDATE notify.outbox SET attempts = $2, not_before = $3 WHERE id = $1', [m.id, attempts, new Date(now.getTime() + 2 ** attempts * 60_000)]);
          out.deferred++;
        }
      }
    }
  } catch (e) {
    // Anything still claimed is released so it becomes due again rather than
    // waiting out the five-minute window.
    await pool
      .query(`UPDATE notify.outbox SET not_before = now() WHERE id = ANY($1::bigint[]) AND status = 'QUEUED'`, [rows.map((r) => r.id)])
      .catch(() => undefined);
    throw e;
  }
  return out;
}
