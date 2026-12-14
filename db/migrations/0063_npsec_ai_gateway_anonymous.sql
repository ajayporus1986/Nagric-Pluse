-- 0063 (NP-SEC) Make the two public AI voice routes accountable and ownable.
--
-- 1. `POST /api/v1/public/voice/transcribe` is public and called callProvider
--    directly instead of run(), so it skipped the egress classification check,
--    the ai.invocations row, the audit record and the human-decides labelling.
--    Audio cannot be scrubbed — a scrubber works on text — so spoken names and
--    addresses went verbatim to a model with no record that it had happened.
--    Routing it through run() needs an actor kind for a caller who has no
--    session at all; the CHECK allowed only STAFF and CITIZEN.
--
-- 2. `GET /api/v1/public/voice/session/:id` returned any voice session by id,
--    with the draft report and its gpsLat/gpsLng/addressLine, to anybody. A
--    uuid is unguessable, so this is not an enumeration hole, but a uuid also
--    travels in logs, proxies, browser history and shared links, and it is the
--    only thing standing between a stranger and a half-written grievance with a
--    location on it. A session now carries a one-time secret, returned when it
--    is created, and reading it requires that secret — the same shape the
--    dropbox and the intake receipt already use.

-- ---------------------------------------------------------------------------
-- 1. ai.invocations: an actor with no session.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'ai.invocations'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%actor_kind%'
  ) LOOP
    EXECUTE format('ALTER TABLE ai.invocations DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE ai.invocations
  ADD CONSTRAINT ai_invocations_actor_kind
    CHECK (actor_kind IN ('STAFF', 'CITIZEN', 'ANONYMOUS'));

-- An ANONYMOUS invocation has no actor id, and must not acquire one later.
ALTER TABLE ai.invocations
  ADD CONSTRAINT ai_invocations_anonymous_has_no_actor
    CHECK (actor_kind <> 'ANONYMOUS' OR actor_id IS NULL);

-- ---------------------------------------------------------------------------
-- 2. ai.voice_sessions: a one-time read secret, stored only as its SHA-256.
--    Nullable so sessions created before this migration simply stop being
--    readable through the public route, which is the safe direction.
-- ---------------------------------------------------------------------------
ALTER TABLE ai.voice_sessions
  ADD COLUMN IF NOT EXISTS receipt_hash bytea;

COMMENT ON COLUMN ai.voice_sessions.receipt_hash IS
  'SHA-256 of the session secret handed to the caller once, at creation. Reading the session through GET /api/v1/public/voice/session/:id requires the secret.';
