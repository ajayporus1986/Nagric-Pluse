/**
 * Background jobs. Each job is safe to run on several worker replicas at once:
 * it takes a transaction-scoped advisory lock and simply skips the tick if
 * another replica holds it.
 *
 *   relayAudit                  outbox rows â†’ audit.ledger (in order), then deletes them
 *   signCheckpoint               Ed25519-signs the latest ledger hash periodically
 *   expireRecords                expires stale change requests and kill switches
 *   cleanupIam                   deletes long-expired sessions and old rate-limit windows
 *   cleanupCitizen                same, for citizen sessions, rate limits and spent OTP challenges
 *   escalateOverdueCases         case engine: bumps escalation_level on open grievances past their SLA
 *   sweepClosureConfirmations    case engine: opens the citizen confirmation window on RESOLVED grievances, auto-closes lapsed ones
 *   rollupProcessMetrics         accountability: materializes daily office/department process KPIs from intake + case
 *   rollupPersonMetrics          accountability: materializes the evidence-gated officer-level rolling-window snapshot
 *   fireSlaAlerts                accountability: immediate alert off each new "case".sla_escalations row (additional to the monthly push)
 *   pushMonthlyRollup            accountability: materializes + logs the monthly district rollup
 *   rollupAggregates             agg: computes k=20 suppressed, Laplace-noised, Merkle-signed 15m aggregates
 *   deliverOutboundMovements     mover: dispatches signed/encrypted outbound M2–M10 envelopes & dead-letters failures
 *   sweepBridgeUnanswered        bridge: marks statutory-due official references OVERDUE on the public ledger
 *   checkCaseloadAlerts          case: records daily overload alerts when an officer exceeds active threshold
 *   sweepOverduePromises         forum: marks unresolved public promises past due_on as OVERDUE
 *   sweepExpiredDebarments       works: expires lapsed contractor debarments and restores eligible contractors
 *   sweepExpiredPolls            poll: closes OPEN polls once closes_at has passed
 *   sweepExpiredCrises           crisis: ends ACTIVE crisis activations whose active_until has passed
 *   cleanupModuleRateLimits      deletes stale >1d rate-limit windows across Phase 1–10 module schemas
 *
 * Workflow end states (docs/workflow-state-machines.md):
 *   sweepStaleConnectorRuns         integ: RUNNING runs that never reported back -> FAILED
 *   sweepStaleMediaUploads          media: PENDING objects past their upload deadline -> REJECTED
 *   sweepCaseTransfers              case: INITIATED transfers -> COMPLETED / FAILED from the envelope's state
 *   sweepUndeliverableNotifications notify: QUEUED rows that can never be dispatched -> FAILED
 */
import type { KeyObject } from 'node:crypto';
import type pg from 'pg';
import type { Logger } from 'pino';
import { signCheckpoint } from '../audit/checkpoint.js';
import { runAggregationWindow } from '../agg/routes.js';
import { decryptEnvelopePayload } from '../mover/envelope.js';
import type { KeyRing } from '../security/crypto.js';
import { MAX_ESCALATION_LEVEL } from '../case/workflow.js';

/** Advisory lock keys (arbitrary constants, one per job). */
const LOCK = {
  relay: 7_310_001, checkpoint: 7_310_002, expire: 7_310_003, cleanup: 7_310_004, cleanupCitizen: 7_310_005,
  caseEscalate: 7_310_006, caseClosure: 7_310_007,
  accRollupProcess: 7_310_008, accRollupPerson: 7_310_009, accAlerts: 7_310_010, accPush: 7_310_011,
  aggRollup: 7_310_012, moverDeliver: 7_310_013, bridgeSweep: 7_310_014, caseloadAlerts: 7_310_015,
  forumQuestions: 7_310_016, govExpire: 7_310_017, forumPromises: 7_310_018, worksExpire: 7_310_019,
  pollClose: 7_310_020, crisisExpire: 7_310_021, jitExpire: 7_310_022, retentionSweep: 7_310_023,
  integRunSweep: 7_310_024, mediaUploadSweep: 7_310_025, caseTransferSweep: 7_310_026, notifyStuckSweep: 7_310_027
};

/** Runs `fn` in a short READ COMMITTED transaction on `pool` without advisory locking. */
async function inTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Runs `fn` in a READ COMMITTED transaction if the advisory lock is free; returns undefined if skipped. */
async function exclusive<T>(pool: pg.Pool, lockKey: number, fn: (c: pg.PoolClient) => Promise<T>): Promise<T | undefined> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const got = await c.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS ok', [lockKey]);
    if (!got.rows[0]?.ok) {
      await c.query('ROLLBACK');
      return undefined;
    }
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Outbox tables relayed into the ledger; `source` is recorded on each ledger row. */
const OUTBOXES = [
  { source: 'platform', table: 'platform.audit_outbox' },
  { source: 'iam', table: 'iam.audit_outbox' },
  { source: 'registry', table: 'registry.audit_outbox' },
  { source: 'citizen', table: 'citizen.audit_outbox' },
  { source: 'org', table: 'org.audit_outbox' },
  { source: 'intake', table: 'intake.audit_outbox' },
  { source: 'case', table: '"case".audit_outbox' },
  { source: 'accountability', table: 'accountability.audit_outbox' },
  { source: 'media', table: 'media.audit_outbox' },
  { source: 'notify', table: 'notify.audit_outbox' },
  { source: 'consent', table: 'consent.audit_outbox' },
  { source: 'appeal', table: 'appeal.audit_outbox' },
  { source: 'ai', table: 'ai.audit_outbox' },
  { source: 'integ', table: 'integ.audit_outbox' },
  { source: 'agg', table: 'agg.audit_outbox' },
  { source: 'mover', table: 'mover.audit_outbox' },
  { source: 'hub', table: 'hub.audit_outbox' },
  { source: 'bridge', table: 'bridge.audit_outbox' },
  { source: 'geo', table: 'geo.audit_outbox' },
  { source: 'party', table: 'party.audit_outbox' },
  { source: 'mcc', table: 'mcc.audit_outbox' },
  { source: 'gov', table: 'gov.audit_outbox' },
  { source: 'forum', table: 'forum.audit_outbox' },
  { source: 'learn', table: 'learn.audit_outbox' },
  { source: 'works', table: 'works.audit_outbox' },
  { source: 'audit_ground', table: 'audit_ground.audit_outbox' },
  { source: 'integrity', table: 'integrity.audit_outbox' },
  { source: 'emergency', table: 'emergency.audit_outbox' },
  { source: 'dropbox', table: 'dropbox.audit_outbox' },
  { source: 'files', table: 'files.audit_outbox' },
  { source: 'vault', table: 'vault.audit_outbox' },
  { source: 'poll', table: 'poll.audit_outbox' },
  { source: 'pub', table: 'pub.audit_outbox' },
  { source: 'channel', table: 'channel.audit_outbox' },
  { source: 'intel', table: 'intel.audit_outbox' },
  { source: 'crisis', table: 'crisis.audit_outbox' },
  { source: 'business', table: 'business.audit_outbox' },
  { source: 'crime', table: 'crime.audit_outbox' },
  { source: 'judiciary', table: 'judiciary.audit_outbox' }
] as const;

/**
 * Moves up to `batch` rows per outbox into the ledger. Delete and insert happen
 * in one transaction, so a crash cannot lose or duplicate events (event_id is
 * also UNIQUE in the ledger as a second guard). Returns rows relayed.
 */
export async function relayAudit(relayPool: pg.Pool, batch = 500): Promise<number> {
  const n = await exclusive(relayPool, LOCK.relay, async (c) => {
    let total = 0;
    for (const o of OUTBOXES) {
      // Table names come from the constant list above, never from input.
      const r = await c.query(
        `WITH moved AS (
           DELETE FROM ${o.table} WHERE id IN (SELECT id FROM ${o.table} ORDER BY id LIMIT $1) RETURNING *
         )
         INSERT INTO audit.ledger (event_id, source, occurred_at, actor_id, actor_roles, action, feature_code, scope_path, target_type, target_id, decision, ip, detail)
         SELECT event_id, $2, occurred_at, actor_id, actor_roles, action, feature_code, scope_path, target_type, target_id, decision, ip, detail
           FROM moved ORDER BY id`,
        [batch, o.source]
      );
      total += r.rowCount ?? 0;
    }
    return total;
  });
  return n ?? 0;
}

/** Signing key loaded by the worker. */
export interface SigningKey {
  keyId: string;
  privateKey: KeyObject;
}

/**
 * Signs a checkpoint when at least `minRows` new entries exist or `maxAgeMs`
 * passed since the last one (and there is anything new). Returns the signed
 * sequence number, or null if nothing was signed.
 */
export async function signCheckpointIfDue(relayPool: pg.Pool, key: SigningKey, minRows: number, maxAgeMs: number, log: Logger): Promise<string | null> {
  const r = await exclusive(relayPool, LOCK.checkpoint, async (c) => {
    const k = await c.query('SELECT 1 FROM audit.signing_keys WHERE key_id = $1 AND retired_at IS NULL', [key.keyId]);
    if (!k.rowCount) {
      log.error({ errCode: 'NP-WORK-0003', keyId: key.keyId }, 'signing key is not registered or is retired; run audit-key register');
      return null;
    }
    const last = await c.query<{ seq: string; hash: Buffer }>('SELECT seq::text, hash FROM audit.ledger ORDER BY seq DESC LIMIT 1');
    const head = last.rows[0];
    if (!head) return null;
    const cp = await c.query<{ up_to_seq: string; signed_at: Date }>('SELECT up_to_seq::text, signed_at FROM audit.checkpoints ORDER BY up_to_seq DESC LIMIT 1');
    const prev = cp.rows[0];
    const newRows = BigInt(head.seq) - BigInt(prev?.up_to_seq ?? '0');
    if (newRows <= 0n) return null;
    const age = prev ? Date.now() - prev.signed_at.getTime() : Infinity;
    if (newRows < BigInt(minRows) && age < maxAgeMs) return null;
    const signature = signCheckpoint(key.privateKey, head.seq, head.hash);
    await c.query('INSERT INTO audit.checkpoints (up_to_seq, ledger_hash, key_id, signature) VALUES ($1, $2, $3, $4)', [head.seq, head.hash, key.keyId, signature]);
    return head.seq;
  });
  return r ?? null;
}

/** Expires overdue change requests and kill switches, auditing each. Returns counts. */
export async function expireRecords(platformPool: pg.Pool): Promise<{ changeRequests: number; killSwitches: number }> {
  const r = await exclusive(platformPool, LOCK.expire, async (c) => {
    const crs = await c.query<{ id: string; node_id: string }>(
      `UPDATE platform.change_requests SET status = 'EXPIRED', decided_at = now() WHERE status = 'PENDING' AND expires_at <= now() RETURNING id, node_id`
    );
    for (const cr of crs.rows) {
      await c.query(`INSERT INTO platform.audit_outbox (action, target_type, target_id, detail) VALUES ('platform.change_request.expired', 'change_request', $1, $2)`, [
        cr.id, { nodeId: cr.node_id }
      ]);
    }
    // Expired kill switches are already ignored by the resolver; marking them cleared keeps the record tidy
    // and fires the policy NOTIFY so replicas drop them from memory.
    const ks = await c.query<{ id: string; module_id: string }>(
      `UPDATE platform.kill_switches SET cleared_at = expires_at WHERE cleared_at IS NULL AND expires_at <= now() RETURNING id, module_id`
    );
    for (const k of ks.rows) {
      await c.query(`INSERT INTO platform.audit_outbox (action, target_type, target_id, detail) VALUES ('platform.kill_switch.expired', 'module', $1, $2)`, [
        k.module_id, { killSwitchId: k.id }
      ]);
    }
    return { changeRequests: crs.rowCount ?? 0, killSwitches: ks.rowCount ?? 0 };
  });
  return r ?? { changeRequests: 0, killSwitches: 0 };
}

/** Deletes sessions expired for over 30 days and rate-limit windows older than a day. */
export async function cleanupIam(iamPool: pg.Pool): Promise<{ sessions: number; rateLimits: number }> {
  const r = await exclusive(iamPool, LOCK.cleanup, async (c) => {
    const s = await c.query(`DELETE FROM iam.sessions WHERE absolute_expires_at < now() - interval '30 days'`);
    const rl = await c.query(`DELETE FROM iam.rate_limits WHERE window_start < now() - interval '1 day'`);
    // F113: interim appointments end on their date.
    await c.query(`UPDATE iam.role_assignments SET revoked_at = expires_at WHERE revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now()`);
    await c.query(`DELETE FROM iam.webauthn_challenges WHERE expires_at < now()`);
    return { sessions: s.rowCount ?? 0, rateLimits: rl.rowCount ?? 0 };
  });
  return r ?? { sessions: 0, rateLimits: 0 };
}

/** Deletes expired citizen sessions, old rate-limit windows, and OTP challenges that can no longer be used. */
export async function cleanupCitizen(citizenPool: pg.Pool): Promise<{ sessions: number; rateLimits: number; otpChallenges: number }> {
  const r = await exclusive(citizenPool, LOCK.cleanupCitizen, async (c) => {
    const s = await c.query(`DELETE FROM citizen.sessions WHERE absolute_expires_at < now() - interval '30 days'`);
    const rl = await c.query(`DELETE FROM citizen.rate_limits WHERE window_start < now() - interval '1 day'`);
    // A challenge is useless once consumed or well past its expiry; keep a short tail for abuse investigation.
    const otp = await c.query(`DELETE FROM citizen.otp_challenges WHERE consumed_at IS NOT NULL OR expires_at < now() - interval '1 day'`);
    return { sessions: s.rowCount ?? 0, rateLimits: rl.rowCount ?? 0, otpChallenges: otp.rowCount ?? 0 };
  });
  return r ?? { sessions: 0, rateLimits: 0, otpChallenges: 0 };
}

/**
 * Case engine: bumps escalation_level on grievances still open (NEW,
 * ACKNOWLEDGED or IN_PROGRESS) past their sla_due_at, **once per SLA breach
 * step** rather than once per tick, up to MAX_ESCALATION_LEVEL, recording the
 * step in "case".sla_escalations.
 *
 * The pacing comes from `"case".sla_escalations`: a grievance escalated within
 * the last `stepHours` is skipped. Without that the row matched
 * `sla_due_at < now()` again on the very next tick, so at the default
 * five-minute sweep a case one second past its deadline walked from 0 to the
 * ceiling in about a quarter of an hour -- the header of this function always
 * claimed one escalation per breach step, and the code did one per tick.
 *
 * `sla_due_at` is deliberately left where it is. It is the statutory deadline:
 * accountability's breach counters compare `resolved_at` against it, and
 * appeal.service_rules starts the citizen's first-appeal window at it. Pushing
 * it forward to pace escalation would quietly erase the breach and postpone
 * the citizen's right to appeal. Only an approved extension moves it, and
 * those are capped (MAX_SLA_EXTENSIONS).
 *
 * The unique constraint added in migration 0050 makes the step idempotent even
 * if two replicas somehow run it at once, and it means an officer's manual
 * ESCALATE and this sweep cannot both claim the same rung.
 *
 * At the ceiling the case stops escalating but keeps its level, so it stays at
 * the top of the responder inbox and of /case/escalations/mine (the ladder
 * clamps a level above its top rung to that rung); a human takes it from there.
 */
export async function escalateOverdueCases(casePool: pg.Pool, maxLevel = MAX_ESCALATION_LEVEL, stepHours = 48): Promise<number> {
  const n = await exclusive(casePool, LOCK.caseEscalate, async (c) => {
    const due = await c.query<{ id: string; escalation_level: number }>(
      `SELECT g.id, g.escalation_level FROM intake.grievances g
         WHERE g.status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS')
           AND g.sla_due_at IS NOT NULL AND g.sla_due_at < now() AND g.sla_paused_at IS NULL
           AND g.escalation_level < $1
           AND NOT EXISTS (
             SELECT 1 FROM "case".sla_escalations se
              WHERE se.grievance_id = g.id AND se.escalated_at > now() - make_interval(hours => $2::int)
           )
         ORDER BY g.sla_due_at LIMIT 500
         FOR UPDATE OF g`,
      [maxLevel, stepHours]
    );
    let escalated = 0;
    for (const row of due.rows) {
      const toLevel = row.escalation_level + 1;
      const step = await c.query(
        `INSERT INTO "case".sla_escalations (grievance_id, from_level, to_level) VALUES ($1,$2,$3)
         ON CONFLICT (grievance_id, to_level) DO NOTHING`,
        [row.id, row.escalation_level, toLevel]
      );
      // Already recorded by another replica or by an officer's manual ESCALATE.
      if (!step.rowCount) continue;
      await c.query('UPDATE intake.grievances SET escalation_level = $2, updated_at = now() WHERE id = $1', [row.id, toLevel]);
      escalated++;
    }
    return escalated;
  });
  return n ?? 0;
}

/**
 * Case engine: (1) opens a closure-confirmation window on every RESOLVED
 * grievance filed by an identified citizen, and (2) auto-closes any window
 * that lapsed with no citizen response -- exactly the RESOLVED -> CLOSED
 * transition a citizen's own confirmation would have made, just
 * system-initiated (actor_user_id NULL, same convention as intake's initial
 * 'filed' event). An anonymous/business grievance with no citizen_id never
 * gets a window and simply stays RESOLVED until staff close it manually --
 * there is no one to ask.
 *
 * A grievance can cycle through RESOLVED more than once (a dispute reopens
 * it to IN_PROGRESS, and it can be resolved again), so this is an upsert:
 * a still-open window (confirmed IS NULL) is left alone, but a RESOLVED
 * grievance whose previous window already concluded (confirmed IS NOT
 * NULL, from an earlier cycle) gets a fresh window for the new cycle.
 */
export async function sweepClosureConfirmations(casePool: pg.Pool, windowDays: number): Promise<{ opened: number; autoClosed: number }> {
  const r = await exclusive(casePool, LOCK.caseClosure, async (c) => {
    const opened = await c.query(
      `INSERT INTO "case".closure_confirmations (grievance_id, window_expires_at)
         SELECT g.id, now() + make_interval(days => $1) FROM intake.grievances g
         WHERE g.status = 'RESOLVED' AND g.citizen_id IS NOT NULL
       ON CONFLICT (grievance_id) DO UPDATE SET
         window_expires_at = excluded.window_expires_at, confirmed = NULL, confirmed_at = NULL, dispute_note = NULL, auto_closed = false
       WHERE "case".closure_confirmations.confirmed IS NOT NULL`,
      [windowDays]
    );
    // `g.citizen_id IS NOT NULL` is not redundant with the insert above: a
    // window could have been opened for an anonymous filing by an earlier
    // build of POST /case/tasks/:id/action, which did so unconditionally. This
    // keeps the promise in the header -- an anonymous grievance is never
    // auto-closed, because there was never anyone to ask.
    const due = await c.query<{ grievance_id: string }>(
      `SELECT cc.grievance_id FROM "case".closure_confirmations cc
         JOIN intake.grievances g ON g.id = cc.grievance_id
         WHERE cc.confirmed IS NULL AND cc.window_expires_at < now()
           AND g.status = 'RESOLVED' AND g.citizen_id IS NOT NULL
         FOR UPDATE OF g, cc`
    );
    let autoClosed = 0;
    for (const row of due.rows) {
      const u = await c.query(`UPDATE intake.grievances SET status = 'CLOSED', updated_at = now() WHERE id = $1 AND status = 'RESOLVED'`, [row.grievance_id]);
      if (!u.rowCount) continue;
      await c.query(`INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note) VALUES ($1,'RESOLVED','CLOSED',$2)`, [
        row.grievance_id, 'Auto-closed: no citizen response within the confirmation window'
      ]);
      await c.query(`UPDATE "case".closure_confirmations SET confirmed = true, confirmed_at = now(), auto_closed = true WHERE grievance_id = $1 AND confirmed IS NULL`, [row.grievance_id]);
      // The responder inbox reads task_states, so it has to follow the
      // grievance into its terminal state rather than sit on REVIEWED.
      await c.query(`UPDATE "case".task_states SET workflow_state = 'CLOSED', last_action_at = now() WHERE grievance_id = $1 AND workflow_state <> 'CLOSED'`, [row.grievance_id]);
      autoClosed++;
    }
    return { opened: opened.rowCount ?? 0, autoClosed };
  });
  return r ?? { opened: 0, autoClosed: 0 };
}

/**
 * Accountability: materializes accountability.process_metrics_daily for the
 * trailing `windowDays` (default enough to catch late-arriving updates near
 * midnight; idempotent upsert, safe to run hourly) from intake + case data.
 * Process-level metrics only -- always computed, never gated (see migration
 * header). Returns rows upserted.
 */
export async function rollupProcessMetrics(accPool: pg.Pool, windowDays = 3): Promise<number> {
  const n = await exclusive(accPool, LOCK.accRollupProcess, async (c) => {
    const r = await c.query(
      `WITH filed AS (
         SELECT node_id, entity_id, created_at::date AS d, count(*) AS filed_count
           FROM intake.grievances WHERE created_at::date >= CURRENT_DATE - $1::int
           GROUP BY node_id, entity_id, created_at::date
       ), resolved AS (
         SELECT node_id, entity_id, resolved_at::date AS d,
           count(*) FILTER (WHERE status IN ('RESOLVED','CLOSED')) AS resolved_count,
           count(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at <= sla_due_at) AS sla_met_count,
           count(*) FILTER (WHERE sla_due_at IS NOT NULL AND resolved_at > sla_due_at) AS sla_breached_count,
           avg(EXTRACT(EPOCH FROM resolved_at - created_at)) / 3600.0 AS avg_resolution_hours
           FROM intake.grievances WHERE resolved_at IS NOT NULL AND resolved_at::date >= CURRENT_DATE - $1::int
           GROUP BY node_id, entity_id, resolved_at::date
       ), closed AS (
         -- intake.grievances has no closed_at column; updated_at at the time
         -- status became CLOSED is the available proxy for "closed that day".
         SELECT node_id, entity_id, updated_at::date AS d, count(*) AS closed_count
           FROM intake.grievances WHERE status = 'CLOSED' AND updated_at::date >= CURRENT_DATE - $1::int
           GROUP BY node_id, entity_id, updated_at::date
       ), reopened AS (
         SELECT g.node_id, g.entity_id, e.created_at::date AS d, count(*) AS reopened_count
           FROM intake.grievance_events e JOIN intake.grievances g ON g.id = e.grievance_id
           WHERE e.from_status = 'RESOLVED' AND e.to_status = 'IN_PROGRESS' AND e.created_at::date >= CURRENT_DATE - $1::int
           GROUP BY g.node_id, g.entity_id, e.created_at::date
       ), escalated AS (
         SELECT g.node_id, g.entity_id, se.escalated_at::date AS d, count(*) AS escalated_count
           FROM "case".sla_escalations se JOIN intake.grievances g ON g.id = se.grievance_id
           WHERE se.escalated_at::date >= CURRENT_DATE - $1::int
           GROUP BY g.node_id, g.entity_id, se.escalated_at::date
       ), confirmed AS (
         SELECT g.node_id, g.entity_id, cc.confirmed_at::date AS d, count(*) AS citizen_confirmed_count
           FROM "case".closure_confirmations cc JOIN intake.grievances g ON g.id = cc.grievance_id
           WHERE cc.confirmed = true AND cc.auto_closed = false AND cc.confirmed_at::date >= CURRENT_DATE - $1::int
           GROUP BY g.node_id, g.entity_id, cc.confirmed_at::date
       ), firstack AS (
         SELECT g.node_id, g.entity_id, e.created_at::date AS d,
           avg(EXTRACT(EPOCH FROM e.created_at - g.created_at)) / 3600.0 AS avg_first_ack_hours
           FROM intake.grievance_events e JOIN intake.grievances g ON g.id = e.grievance_id
           WHERE e.to_status = 'ACKNOWLEDGED' AND e.created_at::date >= CURRENT_DATE - $1::int
           GROUP BY g.node_id, g.entity_id, e.created_at::date
       ), combined AS (
         SELECT node_id, entity_id, d FROM filed UNION SELECT node_id, entity_id, d FROM resolved
         UNION SELECT node_id, entity_id, d FROM closed UNION SELECT node_id, entity_id, d FROM reopened
         UNION SELECT node_id, entity_id, d FROM escalated UNION SELECT node_id, entity_id, d FROM confirmed
         UNION SELECT node_id, entity_id, d FROM firstack
       )
       INSERT INTO accountability.process_metrics_daily
         (node_id, entity_id, metric_date, filed_count, resolved_count, closed_count, reopened_count, escalated_count,
          sla_met_count, sla_breached_count, avg_time_to_resolution_hours, avg_time_to_first_ack_hours, citizen_confirmed_count, computed_at)
       SELECT c.node_id, c.entity_id, c.d,
         coalesce(f.filed_count,0), coalesce(r.resolved_count,0), coalesce(cl.closed_count,0), coalesce(ro.reopened_count,0), coalesce(es.escalated_count,0),
         coalesce(r.sla_met_count,0), coalesce(r.sla_breached_count,0), r.avg_resolution_hours, fa.avg_first_ack_hours, coalesce(co.citizen_confirmed_count,0), now()
       FROM combined c
       LEFT JOIN filed f ON f.node_id = c.node_id AND f.entity_id IS NOT DISTINCT FROM c.entity_id AND f.d = c.d
       LEFT JOIN resolved r ON r.node_id = c.node_id AND r.entity_id IS NOT DISTINCT FROM c.entity_id AND r.d = c.d
       LEFT JOIN closed cl ON cl.node_id = c.node_id AND cl.entity_id IS NOT DISTINCT FROM c.entity_id AND cl.d = c.d
       LEFT JOIN reopened ro ON ro.node_id = c.node_id AND ro.entity_id IS NOT DISTINCT FROM c.entity_id AND ro.d = c.d
       LEFT JOIN escalated es ON es.node_id = c.node_id AND es.entity_id IS NOT DISTINCT FROM c.entity_id AND es.d = c.d
       LEFT JOIN confirmed co ON co.node_id = c.node_id AND co.entity_id IS NOT DISTINCT FROM c.entity_id AND co.d = c.d
       LEFT JOIN firstack fa ON fa.node_id = c.node_id AND fa.entity_id IS NOT DISTINCT FROM c.entity_id AND fa.d = c.d
       ON CONFLICT (node_id, metric_date, (COALESCE(entity_id, '00000000-0000-0000-0000-000000000000'::uuid)))
       DO UPDATE SET
         filed_count = EXCLUDED.filed_count, resolved_count = EXCLUDED.resolved_count, closed_count = EXCLUDED.closed_count,
         reopened_count = EXCLUDED.reopened_count, escalated_count = EXCLUDED.escalated_count,
         sla_met_count = EXCLUDED.sla_met_count, sla_breached_count = EXCLUDED.sla_breached_count,
         avg_time_to_resolution_hours = EXCLUDED.avg_time_to_resolution_hours, avg_time_to_first_ack_hours = EXCLUDED.avg_time_to_first_ack_hours,
         citizen_confirmed_count = EXCLUDED.citizen_confirmed_count, computed_at = now()`,
      [windowDays]
    );
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}


/**
 * Accountability: materializes the evidence-gated officer-level snapshot
 * (accountability.person_metrics) over a trailing `windowDays` window. One
 * row per officer who has at least one case assignment in the window;
 * `evidence_met` is the proxy gate documented in the migration header
 * (volume + distinct-citizen diversity -- NOT the full Blueprint Â§9.6
 * integrity/corroboration gate, which this codebase has not built) and is
 * computed here, not left to the API, so a query bug can never leak a row
 * that hasn't cleared it. Returns rows upserted.
 */
export async function rollupPersonMetrics(accPool: pg.Pool, windowDays: number, minResolved: number, minDistinctCitizens: number): Promise<number> {
  const n = await exclusive(accPool, LOCK.accRollupPerson, async (c) => {
    const r = await c.query(
      `INSERT INTO accountability.person_metrics
         (assignee_user_id, node_id, window_days, assigned_count, resolved_count, sla_met_count, sla_breached_count,
          avg_time_to_resolution_hours, distinct_citizens, evidence_met, computed_at)
       SELECT a.assignee_user_id,
         (array_agg(a.node_id ORDER BY a.assigned_at DESC))[1] AS node_id,
         $1::int,
         count(*) AS assigned_count,
         count(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED')) AS resolved_count,
         count(*) FILTER (WHERE g.sla_due_at IS NOT NULL AND g.resolved_at IS NOT NULL AND g.resolved_at <= g.sla_due_at) AS sla_met_count,
         count(*) FILTER (WHERE g.sla_due_at IS NOT NULL AND g.resolved_at IS NOT NULL AND g.resolved_at > g.sla_due_at) AS sla_breached_count,
         avg(EXTRACT(EPOCH FROM g.resolved_at - g.created_at)) FILTER (WHERE g.resolved_at IS NOT NULL) / 3600.0 AS avg_time_to_resolution_hours,
         count(DISTINCT g.citizen_id) FILTER (WHERE g.citizen_id IS NOT NULL) AS distinct_citizens,
         (count(*) FILTER (WHERE g.status IN ('RESOLVED','CLOSED')) >= $2::int
           AND count(DISTINCT g.citizen_id) FILTER (WHERE g.citizen_id IS NOT NULL) >= $3::int) AS evidence_met,
         now()
       FROM "case".assignments a JOIN intake.grievances g ON g.id = a.grievance_id
       WHERE a.assigned_at >= now() - make_interval(days => $1::int)
       GROUP BY a.assignee_user_id
       ON CONFLICT (assignee_user_id) DO UPDATE SET
         node_id = EXCLUDED.node_id, window_days = EXCLUDED.window_days, assigned_count = EXCLUDED.assigned_count,
         resolved_count = EXCLUDED.resolved_count, sla_met_count = EXCLUDED.sla_met_count, sla_breached_count = EXCLUDED.sla_breached_count,
         avg_time_to_resolution_hours = EXCLUDED.avg_time_to_resolution_hours, distinct_citizens = EXCLUDED.distinct_citizens,
         evidence_met = EXCLUDED.evidence_met, computed_at = now()`,
      [windowDays, minResolved, minDistinctCitizens]
    );
    // Clear stale evidence_met flags for officers with no assignments in the trailing window.
    await c.query(
      `UPDATE accountability.person_metrics pm SET evidence_met = false, computed_at = now()
        WHERE pm.evidence_met AND NOT EXISTS (
          SELECT 1 FROM "case".assignments a
           WHERE a.assignee_user_id = pm.assignee_user_id AND a.assigned_at >= now() - make_interval(days => $1::int)
        )`,
      [windowDays]
    );
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}


/**
 * Accountability: fires one immediate alert per (grievance, escalation
 * level) the first time case engine's escalation sweep reaches it --
 * additional to the monthly push, per the confirmed decision that breach
 * visibility should not wait a month. Idempotent: a level already alerted
 * is skipped. Returns alerts fired.
 */
export async function fireSlaAlerts(accPool: pg.Pool): Promise<number> {
  const n = await exclusive(accPool, LOCK.accAlerts, async (c) => {
    const r = await c.query(
      `INSERT INTO accountability.sla_alerts (grievance_id, node_id, escalation_level, alerted_at)
       SELECT se.grievance_id, g.node_id, se.to_level, now()
         FROM "case".sla_escalations se JOIN intake.grievances g ON g.id = se.grievance_id
         WHERE NOT EXISTS (
           SELECT 1 FROM accountability.sla_alerts al WHERE al.grievance_id = se.grievance_id AND al.escalation_level = se.to_level
         )
       ON CONFLICT (grievance_id, escalation_level) DO NOTHING`
    );
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}


/**
 * Accountability: the scheduled upward push (district -> state -> national),
 * monthly per the confirmed cadence decision. This codebase builds a single
 * district pod with no state/national hub to send to yet, so for now this
 * materializes and logs an audited local snapshot of the last COMPLETED
 * calendar month per district node (accountability.monthly_pushes) -- once a
 * real hub or external endpoint exists, this is the job to point at it.
 * Idempotent per (node, period): a period already pushed is never
 * overwritten. Returns pushes written.
 */
export async function pushMonthlyRollup(accPool: pg.Pool): Promise<number> {
  const n = await exclusive(accPool, LOCK.accPush, async (c) => {
    const r = await c.query(
      `INSERT INTO accountability.monthly_pushes (node_id, period, payload)
       SELECT n.id, date_trunc('month', CURRENT_DATE - interval '1 month')::date,
         coalesce((
           SELECT jsonb_agg(to_jsonb(m) - 'id')
             FROM accountability.process_metrics_daily m
             JOIN platform.scope_nodes sn ON sn.id = m.node_id
             WHERE sn.path <@ n.path
               AND m.metric_date >= date_trunc('month', CURRENT_DATE - interval '1 month')
               AND m.metric_date < date_trunc('month', CURRENT_DATE)
         ), '[]'::jsonb)
         FROM platform.scope_nodes n WHERE n.level = 'DISTRICT'
       ON CONFLICT (node_id, period) DO NOTHING`
    );
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}


/**
 * Aggregator (Phase 6): computes the most recently completed 15-minute window
 * using k=20 suppression + Laplace noise and seals it with a Merkle root.
 */
export async function rollupAggregates(
  aggPool: pg.Pool,
  opts: { podId: string; signingKeyFile?: string; pqcKeyFile?: string; hubPodId?: string; hubUrl?: string; ring?: KeyRing }
): Promise<boolean> {
  const ran = await exclusive(aggPool, LOCK.aggRollup, async (c) => {
    const endMs = Math.floor(Date.now() / 900_000) * 900_000;
    const start = new Date(endMs - 900_000);
    const end = new Date(endMs);
    const exists = await c.query("SELECT 1 FROM agg.batches WHERE period_start = $1 AND period_kind = '15M'", [start.toISOString()]);
    if (exists.rowCount) return false;
    await runAggregationWindow(aggPool, {
      podId: opts.podId,
      periodStart: start,
      periodEnd: end,
      periodKind: '15M',
      signingKeyFile: opts.signingKeyFile,
      pqcKeyFile: opts.pqcKeyFile,
      hubPodId: opts.hubPodId,
      hubUrl: opts.hubUrl,
      ring: opts.ring
    });
    return true;
  });
  return ran ?? false;
}

/**
 * Data Mover (Phase 6): dispatches due signed/encrypted M2â€“M10 envelopes to
 * allowlisted peer or hub `/api/v1/mover/inbound` receivers and classifies
 * failures into transient retries or dual-control dead-letters.
 */
export async function deliverOutboundMovements(
  moverPool: pg.Pool,
  ring: KeyRing | undefined,
  opts: { allowedHosts: string[]; log: Logger; maxBatch?: number }
): Promise<{ acked: number; retried: number; deadLettered: number }> {
  type DueRow = {
    id: string; contract_id: string; sender_pod: string; receiver_pod: string; receiver_url: string | null;
    idempotency_key: string; lineage_id: string; payload_enc: string; payload_hash: Buffer;
    signature: Buffer | null; expires_at: string; attempts: number;
    kem_wrapped: string | null; payload_enc_pqc: string | null; signature_pqc: Buffer | null;
    // M2 (aggregate-to-hub rollup) only: the BATCH-level hybrid signature
    // (hybridSign over batchSignMessage(podId, periodStart, periodKind,
    // merkleRoot), stored in agg.batches.signature_pqc) -- this is NOT the
    // same bytes as o.signature_pqc above, which is the ENVELOPE-level
    // hybrid signature from sealEnvelopeHybrid (authenticating the mover
    // envelope's own ciphertext/KEM-wrap, used by mover/inbound's M3-style
    // confidential handoff verification). /api/v1/hub/ingest verifies the
    // Merkle batch, so it needs the batch-level signature, never the
    // envelope-level one -- conflating the two was a real bug: both are
    // well-formed hybrid signatures of correct byte length, so it passed
    // every structural check and still failed verification.
    agg_signature_pqc: Buffer | null;
  };
  // Claim a batch and release DB locks/advisory lock before issuing outbound HTTP requests.
  const rows = (await exclusive(moverPool, LOCK.moverDeliver, async (c) => {
    const due = await c.query<DueRow>(
      `SELECT o.id, o.contract_id, o.sender_pod, o.receiver_pod,
              coalesce(o.receiver_url, CASE WHEN pr.endpoint_url IS NOT NULL THEN rtrim(pr.endpoint_url, '/') || '/api/v1/mover/inbound' ELSE NULL END) AS receiver_url,
              o.idempotency_key, o.lineage_id, o.payload_enc, o.payload_hash, o.signature, o.expires_at, o.attempts,
              o.kem_wrapped, o.payload_enc_pqc, o.signature_pqc, ab.signature_pqc AS agg_signature_pqc
         FROM mover.outbound o
         LEFT JOIN platform.pod_roots pr ON pr.pod_id = o.receiver_pod AND pr.status = 'ACTIVE'
         LEFT JOIN agg.batches ab ON ab.envelope_id = o.id
        WHERE o.state = 'PENDING' AND o.next_attempt_at <= now()
        ORDER BY o.next_attempt_at ASC
        LIMIT $1
        FOR UPDATE OF o SKIP LOCKED`,
      [opts.maxBatch ?? 25]
    );
    if (due.rows.length > 0) {
      await c.query(
        `UPDATE mover.outbound SET next_attempt_at = now() + interval '2 minutes', updated_at = now()
          WHERE id = ANY($1::uuid[]) AND state = 'PENDING'`,
        [due.rows.map((r) => r.id)]
      );
    }
    return due.rows;
  })) ?? [];

  let acked = 0;
  let retried = 0;
  let deadLettered = 0;

  const deadLetter = async (rowId: string, contractId: string, cls: 'SCHEMA' | 'POLICY' | 'TRANSIENT', code: string, detail: string) => {
    await inTx(moverPool, async (c) => {
      const upd = await c.query(
        `UPDATE mover.outbound SET state = 'DEAD_LETTER', last_error_code = $2, updated_at = now()
          WHERE id = $1 AND state = 'PENDING'`,
        [rowId, code]
      );
      if (!upd.rowCount) return;
      await c.query(
        'INSERT INTO mover.dead_letters (outbound_id, contract_id, failure_class, error_code, detail) VALUES ($1,$2,$3,$4,$5)',
        [rowId, contractId, cls, code, detail.slice(0, 1000)]
      );
      await c.query(
        `INSERT INTO mover.audit_outbox (action, target_type, target_id, detail) VALUES ('mover.envelope.dead_lettered', 'mover_outbound', $1, $2)`,
        [rowId, { contractId, failureClass: cls, errorCode: code }]
      );
      deadLettered++;
    });
  };

  const retryOrDeadLetter = async (row: DueRow, detail: string) => {
    if (row.attempts + 1 >= 5) {
      await deadLetter(row.id, row.contract_id, 'TRANSIENT', 'NP-MOVER-0001', detail);
      return;
    }
    const delaySec = 30 * (2 ** Math.min(row.attempts, 6));
    await moverPool.query(
      `UPDATE mover.outbound SET attempts = attempts + 1, last_error_code = 'NP-MOVER-0001', next_attempt_at = now() + make_interval(secs => $2), updated_at = now()
        WHERE id = $1 AND state = 'PENDING'`,
      [row.id, delaySec]
    );
    retried++;
  };

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx]!;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await deadLetter(row.id, row.contract_id, 'POLICY', 'NP-MOVER-0002', 'envelope expired before delivery');
      continue;
    }
    if (!row.signature) {
      await deadLetter(row.id, row.contract_id, 'POLICY', 'NP-MOVER-0002', 'missing Ed25519 envelope signature');
      continue;
    }
    if (!ring) {
      opts.log.warn({ errCode: 'NP-WORK-0001' }, 'mover delivery skipped: field encryption keys not configured');
      await moverPool.query(
        `UPDATE mover.outbound SET next_attempt_at = now() WHERE id = ANY($1::uuid[]) AND state = 'PENDING'`,
        [rows.slice(idx).map((r) => r.id)]
      );
      break;
    }
    if (!row.receiver_url) {
      if (row.attempts + 1 >= 10) {
        await deadLetter(row.id, row.contract_id, 'TRANSIENT', 'NP-MOVER-0004', 'no receiver_url or active pod endpoint');
      } else {
        await moverPool.query(
          `UPDATE mover.outbound SET attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes', updated_at = now()
            WHERE id = $1 AND state = 'PENDING'`,
          [row.id]
        );
        retried++;
      }
      continue;
    }

    let host = '';
    try {
      const u = new URL(row.receiver_url);
      if (u.protocol !== 'https:' && process.env.NODE_ENV === 'production') {
        await deadLetter(row.id, row.contract_id, 'POLICY', 'NP-MOVER-0004', 'non-HTTPS receiver rejected in production');
        continue;
      }
      host = u.host;
    } catch {
      await deadLetter(row.id, row.contract_id, 'SCHEMA', 'NP-MOVER-0004', 'invalid receiver URL');
      continue;
    }
    if ((opts.allowedHosts.length === 0 && process.env.NODE_ENV === 'production') || (opts.allowedHosts.length > 0 && !opts.allowedHosts.includes(host))) {
      await deadLetter(row.id, row.contract_id, 'POLICY', 'NP-MOVER-0004', `host ${host} not in FEDERATION_ALLOWED_HOSTS`);
      continue;
    }

    // A hybrid-PQC-sealed envelope (ML-KEM-768/ML-DSA-65, FIPS 203/204) is sent
    // as its application-layer ciphertext instead of plaintext: the payload
    // then never exists as TLS-protected plaintext on the wire at all, so a
    // "harvest now, decrypt later" break of today's classical TLS key
    // exchange gives an attacker nothing to decrypt. Only the envelope's
    // creation time (mover/routes.ts POST /movements) decides whether a given
    // outbound row is hybrid-sealed, based on whether the receiver pod had
    // already published a hybrid KEM key then.
    const isPqcSealed = Boolean(row.kem_wrapped && row.payload_enc_pqc && row.signature_pqc);
    // The M2 aggregate-to-hub rollup is not a confidential handoff like M3's
    // case transfer -- it is a k=20-suppressed, Laplace-noised, publicly
    // verifiable Merkle-signed batch, and its receiver is POST
    // /api/v1/hub/ingest, which expects that batch as a flat, signed,
    // PLAINTEXT JSON body (podId/periodStart/periodKind/merkleRootHex/
    // signatureHex/cells/...), never the generic encrypted mover envelope
    // body below. The envelope is still always sealed classically (and
    // hybrid-sealed when the hub has a published hybrid key) so the
    // plaintext payload can always be recovered by decrypting the classical
    // envelope here, the same way the non-PQC branch below already does.
    const isHubRollup = row.contract_id === 'M2';
    let payload: unknown;
    if (!isPqcSealed || isHubRollup) {
      try {
        payload = decryptEnvelopePayload(ring, row.contract_id, row.idempotency_key, row.payload_enc);
      } catch (err) {
        await deadLetter(row.id, row.contract_id, 'SCHEMA', 'NP-MOVER-0001', String(err));
        continue;
      }
    }

    try {
      const resp = await fetch(row.receiver_url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          isHubRollup
            ? {
                ...(payload as object),
                // Use the BATCH-level hybrid signature (agg.batches.signature_pqc),
                // never o.signature_pqc (the envelope-level hybrid signature) --
                // see the DueRow.agg_signature_pqc doc-comment above for why.
                ...(row.agg_signature_pqc ? { signaturePqcHex: row.agg_signature_pqc.toString('hex') } : {})
              }
            : {
                contractId: row.contract_id,
                senderPod: row.sender_pod,
                idempotencyKey: row.idempotency_key,
                lineageId: row.lineage_id,
                expiresAt: new Date(row.expires_at).toISOString(),
                payloadHashHex: row.payload_hash.toString('hex'),
                ...(isPqcSealed
                  ? { kemWrapped: row.kem_wrapped, payloadEncPqc: row.payload_enc_pqc, signaturePqcHex: row.signature_pqc!.toString('hex') }
                  : { signatureHex: row.signature!.toString('hex'), payload })
              }
        ),
        signal: AbortSignal.timeout(10_000)
      });
      const text = await resp.text();
      if (resp.ok) {
        let receipt: unknown = { ok: true, status: resp.status };
        try { receipt = JSON.parse(text); } catch { /* leave compact receipt */ }
        await inTx(moverPool, async (c) => {
          const upd = await c.query(
            `UPDATE mover.outbound SET state = 'ACKED', receipt = $2, updated_at = now() WHERE id = $1 AND state = 'PENDING'`,
            [row.id, JSON.stringify(receipt)]
          );
          if (!upd.rowCount) return;
          await c.query(
            `INSERT INTO mover.audit_outbox (action, target_type, target_id, detail) VALUES ('mover.envelope.delivered', 'mover_outbound', $1, $2)`,
            [row.id, { contractId: row.contract_id, receiverPod: row.receiver_pod }]
          );
          acked++;
        });
      } else if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
        await deadLetter(row.id, row.contract_id, resp.status === 403 ? 'POLICY' : 'SCHEMA', 'NP-MOVER-0002', `HTTP ${resp.status}: ${text}`);
      } else {
        await retryOrDeadLetter(row, `HTTP ${resp.status}: ${text}`);
      }
    } catch (err) {
      await retryOrDeadLetter(row, String(err));
    }
  }
  return { acked, retried, deadLettered };
}

/**
 * Bridge (Phase 6, F111): flips OPEN external reference entries past
 * `statutory_due_on` to OVERDUE so the public unanswered ledger reflects SLA status.
 */
export async function sweepBridgeUnanswered(bridgePool: pg.Pool): Promise<number> {
  const n = await exclusive(bridgePool, LOCK.bridgeSweep, async (c) => {
    const r = await c.query<{ id: string; grievance_id: string; node_id: string }>(
      `UPDATE bridge.references SET status = 'OVERDUE'
        WHERE status = 'OPEN' AND statutory_due_on < CURRENT_DATE
       RETURNING id, grievance_id, node_id`
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO bridge.audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ('bridge.reference.overdue', (SELECT path::text FROM platform.scope_nodes WHERE id = $2), 'bridge_reference', $1, $3)`,
        [row.id, row.node_id, { grievanceId: row.grievance_id, nodeId: row.node_id }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}


/**
 * Case Engine (Phase 6, F123): creates daily caseload alerts for officers
 * holding at least `threshold` open active cases at a node.
 */
export async function checkCaseloadAlerts(casePool: pg.Pool, threshold = 25): Promise<number> {
  const n = await exclusive(casePool, LOCK.caseloadAlerts, async (c) => {
    const r = await c.query<{ id: string; assignee_user_id: string; node_id: string; open_count: number; overdue_count: number }>(
      `INSERT INTO "case".caseload_alerts (assignee_user_id, node_id, open_count, overdue_count, threshold)
       SELECT a.assignee_user_id,
              a.node_id,
              count(*)::int AS open_count,
              count(*) FILTER (WHERE g.sla_due_at IS NOT NULL AND g.sla_due_at < now())::int AS overdue_count,
              $1::int AS threshold
         FROM "case".assignments a
         JOIN intake.grievances g ON g.id = a.grievance_id
        WHERE a.unassigned_at IS NULL AND g.status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS')
        GROUP BY a.assignee_user_id, a.node_id
       HAVING count(*) >= $1::int
       ON CONFLICT (assignee_user_id, node_id, alert_date) DO NOTHING
       RETURNING id, assignee_user_id, node_id, open_count, overdue_count`,
      [threshold]
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO "case".audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ('case.caseload.alerted', (SELECT path::text FROM platform.scope_nodes WHERE id = $2), 'caseload_alert', $1, $3)`,
        [row.id, row.node_id, { assigneeUserId: row.assignee_user_id, openCount: row.open_count, overdueCount: row.overdue_count, threshold }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

/**
 * Forum (Phase 7): flags unanswered formal questions past their statutory deadline.
 */
export async function sweepQuestionDeadlines(forumPool: pg.Pool): Promise<number> {
  const n = await exclusive(forumPool, LOCK.forumQuestions, async (c) => {
    const r = await c.query<{ id: string; node_id: string }>(
      `UPDATE forum.formal_questions SET late = true
        WHERE answered_at IS NULL AND NOT late AND due_at < now()
       RETURNING id, node_id`
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO forum.audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ('forum.question_late', (SELECT path::text FROM platform.scope_nodes WHERE id = $2), 'formal_question', $1, $3)`,
        [row.id, row.node_id, { nodeId: row.node_id }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

/**
 * Governance (Phase 7): dissolves expired interim councils, ends lapsed appointments,
 * and expires ended council memberships.
 */
export async function expireInterimCouncils(govPool: pg.Pool): Promise<{ councils: number; appointments: number; members: number }> {
  const res = await exclusive(govPool, LOCK.govExpire, async (c) => {
    const co = await c.query<{ id: string; node_id: string }>(
      `UPDATE gov.councils SET status = 'DISSOLVED'
        WHERE interim AND status = 'INTERIM' AND interim_expires_at IS NOT NULL AND interim_expires_at <= now()
       RETURNING id, node_id`
    );
    for (const row of co.rows) {
      await c.query(
        `INSERT INTO gov.audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ('gov.interim_expired', (SELECT path::text FROM platform.scope_nodes WHERE id = $2), 'council', $1, $3)`,
        [row.id, row.node_id, { nodeId: row.node_id }]
      );
    }
    const ap = await c.query<{ id: string; user_id: string; role: string }>(
      `UPDATE gov.appointments SET revoked_at = now()
        WHERE revoked_at IS NULL AND term_end < CURRENT_DATE
       RETURNING id, user_id, role`
    );
    for (const row of ap.rows) {
      await c.query(
        `INSERT INTO gov.audit_outbox (action, target_type, target_id, detail)
         VALUES ('gov.appointment_expired', 'gov_appointment', $1, $2)`,
        [row.id, { userId: row.user_id, role: row.role }]
      );
    }
    const mb = await c.query<{ id: string; council_id: string; seat_id: string; person_kind: string }>(
      `UPDATE gov.members SET removed_at = now(), removal_reason = coalesce(removal_reason, 'term expired')
        WHERE removed_at IS NULL AND term_end < CURRENT_DATE
       RETURNING id, council_id, seat_id, person_kind`
    );
    for (const row of mb.rows) {
      await c.query(
        `INSERT INTO gov.audit_outbox (action, target_type, target_id, detail)
         VALUES ('gov.member_term_expired', 'gov_member', $1, $2)`,
        [row.id, { councilId: row.council_id, seatId: row.seat_id, personKind: row.person_kind }]
      );
    }
    return { councils: co.rowCount ?? 0, appointments: ap.rowCount ?? 0, members: mb.rowCount ?? 0 };
  });
  return res ?? { councils: 0, appointments: 0, members: 0 };
}

/**
 * Forum (Phase 7): marks unresolved public promises past `due_on` as OVERDUE.
 */
export async function sweepOverduePromises(forumPool: pg.Pool): Promise<number> {
  const n = await exclusive(forumPool, LOCK.forumPromises, async (c) => {
    const r = await c.query<{ id: string; node_id: string }>(
      `UPDATE forum.promises SET status = 'OVERDUE'
        WHERE status = 'OPEN' AND due_on < CURRENT_DATE
       RETURNING id, node_id`
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO forum.audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ('forum.promise_overdue', (SELECT path::text FROM platform.scope_nodes WHERE id = $2), 'forum_promise', $1, $3)`,
        [row.id, row.node_id, { nodeId: row.node_id }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

/**
 * Public Works (Phase 8): expires lapsed contractor debarments and restores
 * DEBARRED contractors that have no remaining ACTIVE debarments.
 */
export async function sweepExpiredDebarments(worksPool: pg.Pool): Promise<{ expired: number; restored: number }> {
  const res = await exclusive(worksPool, LOCK.worksExpire, async (c) => {
    const exp = await c.query<{ id: string; contractor_id: string }>(
      `UPDATE works.debarments SET status = 'EXPIRED'
        WHERE status = 'ACTIVE' AND effective_to < CURRENT_DATE
       RETURNING id, contractor_id`
    );
    for (const row of exp.rows) {
      await c.query(
        `INSERT INTO works.audit_outbox (action, target_type, target_id, detail)
         VALUES ('works.debarment.expired', 'works_debarment', $1, $2)`,
        [row.id, { contractorId: row.contractor_id }]
      );
    }
    const cIds = [...new Set(exp.rows.map((r) => r.contractor_id))];
    let restored = 0;
    if (cIds.length > 0) {
      const rest = await c.query<{ id: string }>(
        `UPDATE works.contractors c SET status = 'ACTIVE'
          WHERE c.id = ANY($1::uuid[]) AND c.status = 'DEBARRED'
            AND NOT EXISTS (SELECT 1 FROM works.debarments d WHERE d.contractor_id = c.id AND d.status = 'ACTIVE')
         RETURNING c.id`,
        [cIds]
      );
      for (const row of rest.rows) {
        await c.query(
          `INSERT INTO works.audit_outbox (action, target_type, target_id, detail)
           VALUES ('works.contractor.restored', 'works_contractor', $1, $2)`,
          [row.id, { reason: 'all_debarments_expired' }]
        );
      }
      restored = rest.rowCount ?? 0;
    }
    return { expired: exp.rowCount ?? 0, restored };
  });
  return res ?? { expired: 0, restored: 0 };
}

/**
 * Civic Polls (Phase 9): auto-closes OPEN polls whose `closes_at` has elapsed.
 */
export async function sweepExpiredPolls(pollPool: pg.Pool): Promise<number> {
  const n = await exclusive(pollPool, LOCK.pollClose, async (c) => {
    const r = await c.query<{ id: string; node_id: string }>(
      `UPDATE poll.polls SET status = 'CLOSED'
        WHERE status = 'OPEN' AND closes_at <= now()
       RETURNING id, node_id`
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO poll.audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ('poll.auto_closed', (SELECT path::text FROM platform.scope_nodes WHERE id = $2), 'poll', $1, $3)`,
        [row.id, row.node_id, { nodeId: row.node_id }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

/**
 * Crisis Mode (Phase 9): ends ACTIVE crisis activations once `active_until` passes.
 */
export async function sweepExpiredCrises(crisisPool: pg.Pool): Promise<number> {
  const n = await exclusive(crisisPool, LOCK.crisisExpire, async (c) => {
    const r = await c.query<{ id: string; node_ids: string[] }>(
      `UPDATE crisis.activations SET status = 'ENDED'
        WHERE status = 'ACTIVE' AND active_until IS NOT NULL AND active_until <= now()
       RETURNING id, node_ids`
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO crisis.audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ('crisis.activation.expired', (SELECT path::text FROM platform.scope_nodes WHERE id = $2::text), 'crisis_activation', $1, $3)`,
        [row.id, row.node_ids[0] ?? null, { nodeIds: row.node_ids }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

const MODULE_RATE_LIMIT_TABLES: readonly { poolKey: string; table: string }[] = [
  { poolKey: 'intake', table: 'intake.rate_limits' },
  { poolKey: 'case', table: '"case".rate_limits' },
  { poolKey: 'accountability', table: 'accountability.rate_limits' },
  { poolKey: 'media', table: 'media.rate_limits' },
  { poolKey: 'notify', table: 'notify.rate_limits' },
  { poolKey: 'consent', table: 'consent.rate_limits' },
  { poolKey: 'appeal', table: 'appeal.rate_limits' },
  { poolKey: 'ai', table: 'ai.rate_limits' },
  { poolKey: 'mover', table: 'mover.rate_limits' },
  { poolKey: 'hub', table: 'hub.rate_limits' },
  { poolKey: 'bridge', table: 'bridge.rate_limits' },
  { poolKey: 'geo', table: 'geo.rate_limits' },
  { poolKey: 'party', table: 'party.rate_limits' },
  { poolKey: 'mcc', table: 'mcc.rate_limits' },
  { poolKey: 'gov', table: 'gov.rate_limits' },
  { poolKey: 'forum', table: 'forum.rate_limits' },
  { poolKey: 'learn', table: 'learn.rate_limits' },
  { poolKey: 'works', table: 'works.rate_limits' },
  { poolKey: 'audit_ground', table: 'audit_ground.rate_limits' },
  { poolKey: 'integrity', table: 'integrity.rate_limits' },
  { poolKey: 'emergency', table: 'emergency.rate_limits' },
  { poolKey: 'dropbox', table: 'dropbox.rate_limits' },
  { poolKey: 'files', table: 'files.rate_limits' },
  { poolKey: 'vault', table: 'vault.rate_limits' },
  { poolKey: 'poll', table: 'poll.rate_limits' },
  { poolKey: 'pub', table: 'pub.rate_limits' },
  { poolKey: 'channel', table: 'channel.rate_limits' },
  { poolKey: 'intel', table: 'intel.rate_limits' },
  { poolKey: 'crisis', table: 'crisis.rate_limits' }
];

/**
 * Deletes expired (>1 day) rate-limit buckets across all Phase 1–10 module schemas
 * (skipping `iam` and `citizen` which have their own dedicated session cleanup jobs).
 */
export async function cleanupModuleRateLimits(pools: Partial<Record<string, pg.Pool | undefined>>): Promise<number> {
  let total = 0;
  for (const { poolKey, table } of MODULE_RATE_LIMIT_TABLES) {
    const pool = pools[poolKey];
    if (!pool) continue;
    const r = await pool.query(`DELETE FROM ${table} WHERE window_start < now() - interval '1 day'`);
    total += r.rowCount ?? 0;
  }
  return total;
}

/**
 * Automatically expires elapsed JIT / Break-Glass elevated access requests
 * and logs an immutable IAM audit event for post-access review.
 */
export async function expireJitAccess(iamPool: pg.Pool): Promise<number> {
  const n = await exclusive(iamPool, LOCK.jitExpire, async (c) => {
    const r = await c.query<{ id: string; requester_id: string; requested_role: string; node_id: string }>(
      `UPDATE iam.jit_requests
          SET status = 'EXPIRED'
        WHERE status IN ('APPROVED', 'ACTIVE')
          AND expires_at IS NOT NULL
          AND expires_at <= now()
       RETURNING id, requester_id, requested_role, node_id`
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO iam.audit_outbox (action, actor_id, target_type, target_id, detail)
         VALUES ('iam.jit.expired', $1, 'jit_request', $2, $3)`,
        [row.requester_id, row.id, { role: row.requested_role, nodeId: row.node_id }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

/**
 * Background retention maintenance: flags due items as REVIEW_DUE and honors legal holds
 * and active PRESERVATION legal orders cleanly.
 */
export async function sweepDueRetentionItems(consentPool: pg.Pool): Promise<number> {
  const n = await exclusive(consentPool, LOCK.retentionSweep, async (c) => {
    const preserved = await c.query<{ target_ref: string }>(
      `SELECT DISTINCT target_ref FROM consent.legal_orders WHERE kind = 'PRESERVATION' AND status = 'RECEIVED'`
    );
    const heldRefs = preserved.rows.map((r) => r.target_ref);
    if (heldRefs.length > 0) {
      await c.query(
        `UPDATE consent.retention_items
            SET legal_hold = true, legal_hold_reason = COALESCE(legal_hold_reason, 'Active PRESERVATION legal order'), disposal_status = 'LEGAL_HOLD'
          WHERE shredded_at IS NULL AND legal_hold = false AND (node_id = ANY($1::text[]) OR entity_id::text = ANY($1::text[]) OR 'ALL' = ANY($1::text[]))`,
        [heldRefs]
      );
    }
    const r = await c.query<{ id: string }>(
      `UPDATE consent.retention_items
          SET disposal_status = 'REVIEW_DUE'
        WHERE shredded_at IS NULL AND legal_hold = false AND disposal_status = 'ACTIVE' AND due_at <= now()
       RETURNING id`
    );
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

// ---------------------------------------------------------------------------
// Workflow end states (see docs/workflow-state-machines.md).
//
// Each sweep below exists because a record in that module had no path to any
// terminal state: the row was written in its starting state and the step that
// would have finished it was only ever taken on the happy path, by a process
// that can crash, or by a party who may never answer.
// ---------------------------------------------------------------------------

/**
 * Integrations: a connector run is inserted RUNNING and updated to
 * OK/PARTIAL/FAILED when it finishes, so a worker that died mid-run (or lost
 * the database between the fetch and the final UPDATE) left the row RUNNING
 * for ever. Anything still RUNNING past `maxMinutes` is recorded as FAILED
 * with NP-FLOW-0006, which is what it is: a run that never reported back.
 */
export async function sweepStaleConnectorRuns(integPool: pg.Pool, maxMinutes = 120): Promise<number> {
  const n = await exclusive(integPool, LOCK.integRunSweep, async (c) => {
    const r = await c.query<{ id: string; connector: string }>(
      `UPDATE integ.runs
          SET status = 'FAILED', finished_at = now(), error_code = 'NP-FLOW-0006',
              error_detail = coalesce(error_detail, 'Run never reported a terminal status; marked failed by the lifecycle sweep.')
        WHERE status = 'RUNNING' AND started_at < now() - make_interval(mins => $1::int)
       RETURNING id, connector`,
      [maxMinutes]
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO integ.audit_outbox (action, target_type, target_id, detail)
         VALUES ('integ.run.abandoned', 'integ_run', $1, $2)`,
        [String(row.id), { connector: row.connector, maxMinutes }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

/**
 * Evidence and media: an object is created PENDING with a one-time upload
 * link, and PENDING -> READY happens in the upload transaction. An upload that
 * never arrived left the row PENDING with nothing to move it, so the file
 * tracker and the retention schedule both had a record with no end. Past its
 * upload deadline the object becomes REJECTED, which is terminal and is what
 * the citizen's own view already knows how to show.
 *
 * ('UPLOADED' is in the CHECK constraint but no code path writes it; the
 * upload is one transaction. It is left unused rather than invented.)
 */
export async function sweepStaleMediaUploads(mediaPool: pg.Pool): Promise<number> {
  const n = await exclusive(mediaPool, LOCK.mediaUploadSweep, async (c) => {
    const r = await c.query<{ id: string; owner_kind: string }>(
      `UPDATE media.objects
          SET status = 'REJECTED', reject_reason = 'Upload window lapsed before the file arrived'
        WHERE status = 'PENDING'
          AND coalesce(upload_deadline_at, created_at + interval '24 hours') < now()
       RETURNING id, owner_kind`
    );
    for (const row of r.rows) {
      await c.query(
        `INSERT INTO media.audit_outbox (action, target_type, target_id, detail)
         VALUES ('media.upload.expired', 'media_object', $1, $2)`,
        [row.id, { ownerKind: row.owner_kind }]
      );
    }
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}

/**
 * Case engine: a cross-pod transfer wrote `"case".transfers` with state
 * INITIATED and nothing ever advanced it, so every transfer ever made is still
 * "in flight" on the record even once its envelope was delivered or dead
 * lettered days earlier.
 *
 * The case engine reads the state of its own envelope through the column-level
 * SELECT grant added in migration 0050 and writes only its own schema; the
 * mover module's own terminal states (`mover.outbound`, `mover.sagas`) are
 * mover's concern, not this job's.
 */
export async function sweepCaseTransfers(casePool: pg.Pool): Promise<{ completed: number; failed: number }> {
  const r = await exclusive(casePool, LOCK.caseTransferSweep, async (c) => {
    const rows = await c.query<{ id: string; grievance_id: string; node_id: string; state: string; env_state: string; last_error_code: string | null }>(
      `SELECT t.id, t.grievance_id, t.from_node_id AS node_id, t.state, o.state AS env_state, o.last_error_code
         FROM "case".transfers t JOIN mover.outbound o ON o.id = t.envelope_id
        WHERE t.state IN ('INITIATED','SENT') AND o.state IN ('ACKED','DEAD_LETTER')
        ORDER BY t.created_at
        LIMIT 200
        FOR UPDATE OF t`
    );
    let completed = 0;
    let failed = 0;
    for (const row of rows.rows) {
      const next = row.env_state === 'ACKED' ? 'COMPLETED' : 'FAILED';
      const upd = await c.query(
        `UPDATE "case".transfers SET state = $2, completed_at = now() WHERE id = $1 AND state IN ('INITIATED','SENT')`,
        [row.id, next]
      );
      if (!upd.rowCount) continue;
      await c.query(
        `INSERT INTO "case".audit_outbox (action, scope_path, target_type, target_id, detail)
         VALUES ($1, (SELECT path::text FROM platform.scope_nodes WHERE id = $3), 'case_transfer', $2, $4)`,
        [
          next === 'COMPLETED' ? 'case.transfer.completed' : 'case.transfer.failed',
          row.id, row.node_id,
          { grievanceId: row.grievance_id, envelopeState: row.env_state, errorCode: row.last_error_code }
        ]
      );
      if (next === 'COMPLETED') completed++; else failed++;
    }
    return { completed, failed };
  });
  return r ?? { completed: 0, failed: 0 };
}

/**
 * Notifications: QUEUED -> SENT / FAILED / SUPPRESSED always terminates on a
 * healthy install (the recipient row cannot disappear -- notify.outbox has a
 * foreign key to citizen.citizens). It does not terminate when dispatch is not
 * running at all, or when a deferral keeps re-arming: a row deferred past quiet
 * hours, then past the one-per-day rule, then deferred again, can stay QUEUED
 * indefinitely with nothing recording that the citizen was never told.
 *
 * Past `maxDays` the row is recorded as FAILED, which the operator console
 * already surfaces, instead of sitting invisible in the queue for ever.
 */
export async function sweepUndeliverableNotifications(notifyPool: pg.Pool, maxDays = 30): Promise<number> {
  const n = await exclusive(notifyPool, LOCK.notifyStuckSweep, async (c) => {
    const r = await c.query(
      `UPDATE notify.outbox
          SET status = 'FAILED', reason = 'NP-FLOW-0006 never dispatched within the retention window'
        WHERE status = 'QUEUED' AND created_at < now() - make_interval(days => $1::int)`,
      [maxDays]
    );
    return r.rowCount ?? 0;
  });
  return n ?? 0;
}
