-- 0050 Workflow end states.
--
-- Every stateful record in this platform must have a path to a terminal
-- state. docs/workflow-state-machines.md is the register of those states;
-- this migration adds the database guarantees that register depends on.
--
--   1. "case".sla_escalations becomes one row per (grievance, step). The
--      worker sweep used to re-escalate the same breach on every tick (it
--      never advanced sla_due_at), so a case one second past its deadline
--      walked 0 -> ceiling in a few sweeps. The unique constraint makes the
--      step idempotent even if two replicas race, and the sweep now moves
--      sla_due_at forward by one escalation interval.
--
--   2. intake.grievances.escalation_level gets a ceiling. Above the top rung
--      of the ladder a case used to fall out of /case/escalations/mine
--      entirely -- the most urgent cases became invisible. The ladder now
--      clamps to its top rung, and the level itself can no longer run away.
--
--   3. "case".task_states records who asked for a deadline extension, so the
--      approval can be refused to the same officer (separation of duties),
--      and how many extensions the case has had is already counted there.
--
--   4. media.objects gets an upload deadline. A PENDING object whose upload
--      never arrived had no path to any terminal state at all; a sweep now
--      rejects it once the deadline passes. ('UPLOADED' was never written by
--      any code path and stays unused: PENDING -> READY is one transaction.)
--
--   5. integ.runs gets a heartbeat deadline. A run is inserted RUNNING and
--      updated to OK/PARTIAL/FAILED at the end, so a worker that dies
--      mid-run left the row RUNNING forever.
--
--   6. "case".transfers can reach COMPLETED / FAILED. The row was inserted
--      INITIATED and never advanced. The case engine reads the state of its
--      own mover envelope through a column-level SELECT grant (it never
--      writes into mover; mover's own terminal states are mover's concern).
--
--   7. notify.outbox rows whose recipient row no longer exists can be
--      retired. dispatchNotifications INNER JOINs citizen.citizens, so such
--      a row was never selected and never left QUEUED.

-- ---------------------------------------------------------------------------
-- 1. One escalation row per step.
-- ---------------------------------------------------------------------------
-- escalation_level only ever increases, so duplicates should not exist; this
-- is defensive so the constraint can be added on an existing database.
DELETE FROM "case".sla_escalations a
 USING "case".sla_escalations b
 WHERE a.grievance_id = b.grievance_id AND a.to_level = b.to_level AND a.id > b.id;

ALTER TABLE "case".sla_escalations
  ADD CONSTRAINT sla_escalations_step_unique UNIQUE (grievance_id, to_level);

-- ---------------------------------------------------------------------------
-- 2. Escalation ceiling (matches "case".escalation_ladder levels 1..4).
-- ---------------------------------------------------------------------------
UPDATE intake.grievances SET escalation_level = 4 WHERE escalation_level > 4;

ALTER TABLE intake.grievances
  ADD CONSTRAINT grievances_escalation_ceiling CHECK (escalation_level <= 4);

-- ---------------------------------------------------------------------------
-- 3. Who requested the extension (separation of duties on approval).
-- ---------------------------------------------------------------------------
ALTER TABLE "case".task_states
  ADD COLUMN IF NOT EXISTS extension_requested_by uuid;

-- ---------------------------------------------------------------------------
-- 4. Upload deadline for evidence objects.
-- ---------------------------------------------------------------------------
-- A one-time upload link is short-lived; the row must not outlive it as
-- PENDING. The default covers every future insert without the media routes
-- having to remember it.
ALTER TABLE media.objects
  ADD COLUMN IF NOT EXISTS upload_deadline_at timestamptz DEFAULT (now() + interval '24 hours');

UPDATE media.objects
   SET upload_deadline_at = created_at + interval '24 hours'
 WHERE upload_deadline_at IS NULL;

CREATE INDEX IF NOT EXISTS media_objects_upload_due
  ON media.objects (upload_deadline_at) WHERE status = 'PENDING';

-- ---------------------------------------------------------------------------
-- 5. Heartbeat deadline for connector runs.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS integ_runs_in_flight
  ON integ.runs (started_at) WHERE status = 'RUNNING';

-- ---------------------------------------------------------------------------
-- 6. Case transfers reach a terminal state.
-- ---------------------------------------------------------------------------
-- Read-only, column-scoped view of the case engine's own envelope in mover.
GRANT USAGE ON SCHEMA mover TO np_case_rw;
GRANT SELECT (id, state, last_error_code) ON mover.outbound TO np_case_rw;

-- ---------------------------------------------------------------------------
-- 7. Notify: retiring a row whose recipient no longer exists.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS notify_outbox_stuck
  ON notify.outbox (created_at) WHERE status = 'QUEUED';
