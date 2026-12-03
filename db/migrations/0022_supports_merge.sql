-- 0022 "Add my voice" and duplicate merge (Phase 5, spec F08, rule-based part).
--
--   * shareable: the filer chose to let neighbours see the problem (scrubbed
--     title, area, service, date) so they can add their voice. Off by default.
--   * supports: one per person per complaint, stored only as a nullifier
--     (HMAC of citizen and complaint under the lookup key): the count is real,
--     but who supported what is not recorded.
--   * merge: an officer merges a duplicate into the main complaint (same area).
--     The duplicate becomes MERGED; its filer becomes a co-reporter of the main
--     complaint and gets the same updates. Supports carry over as a count.

ALTER TABLE intake.grievances DROP CONSTRAINT grievances_status_check;
ALTER TABLE intake.grievances ADD CONSTRAINT grievances_status_check
  CHECK (status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS','RESOLVED','REJECTED','CLOSED','MERGED'));
ALTER TABLE intake.grievances
  ADD COLUMN shareable        boolean NOT NULL DEFAULT false,
  ADD COLUMN merged_into      uuid REFERENCES intake.grievances(id),
  ADD COLUMN carried_supports integer NOT NULL DEFAULT 0 CHECK (carried_supports >= 0),
  ADD CONSTRAINT grievances_merge_consistent CHECK ((status = 'MERGED') = (merged_into IS NOT NULL)),
  ADD CONSTRAINT grievances_not_merged_into_self CHECK (merged_into IS NULL OR merged_into <> id);

CREATE TABLE intake.supports (
  grievance_id  uuid NOT NULL REFERENCES intake.grievances(id),
  nullifier     bytea NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (grievance_id, nullifier)
);

CREATE TABLE intake.co_reporters (
  grievance_id     uuid NOT NULL REFERENCES intake.grievances(id),
  citizen_id       uuid NOT NULL REFERENCES citizen.citizens(id),
  from_grievance   uuid NOT NULL REFERENCES intake.grievances(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (grievance_id, citizen_id)
);

GRANT SELECT, INSERT ON intake.supports TO np_intake_rw;
GRANT SELECT, INSERT ON intake.co_reporters TO np_intake_rw;
GRANT SELECT ON intake.co_reporters TO np_notify_rw;
