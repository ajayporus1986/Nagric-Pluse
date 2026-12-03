-- 0024 Intake and related, Phase 5:
--   F32  SLA pause: only for a recorded document request to the citizen; resumes when they respond
--   F34  closure proof with geofence: complaint location, proof location (EXIF GPS or device), radius per service
--   F96  locality on a complaint (column added in 0023)
--   F102 sealed identity: every staff look-up and every contact unsealing is logged and shown to the citizen
--   F109 citizen-carried bridge: external references (CPGRAMS, state portal, RTI, post) the citizen tracks here
--   F18  complaints about the platform itself: a separate queue to the operator and DPO

-- ---- F32 -------------------------------------------------------------------
ALTER TABLE intake.grievances ADD COLUMN sla_paused_at timestamptz;
CREATE TABLE intake.sla_pauses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id     uuid NOT NULL REFERENCES intake.grievances(id),
  documents        text NOT NULL CHECK (length(documents) BETWEEN 5 AND 1000), -- what the citizen is asked for (shown to them)
  paused_by        uuid NOT NULL,
  paused_at        timestamptz NOT NULL DEFAULT now(),
  resumed_at       timestamptz,
  resumed_by       uuid,                         -- staff user; NULL when the citizen's response resumed it
  citizen_response text CHECK (citizen_response IS NULL OR length(citizen_response) <= 4000)
);
CREATE UNIQUE INDEX sla_pauses_one_open ON intake.sla_pauses (grievance_id) WHERE resumed_at IS NULL;

-- ---- F34 -------------------------------------------------------------------
ALTER TABLE intake.grievances
  ADD COLUMN location_lat numeric(9,6) CHECK (location_lat IS NULL OR location_lat BETWEEN -90 AND 90),
  ADD COLUMN location_lng numeric(9,6) CHECK (location_lng IS NULL OR location_lng BETWEEN -180 AND 180),
  ADD CONSTRAINT grievances_location_pair CHECK ((location_lat IS NULL) = (location_lng IS NULL));
ALTER TABLE registry.services ADD COLUMN geofence_radius_m integer CHECK (geofence_radius_m IS NULL OR geofence_radius_m BETWEEN 10 AND 50000);
ALTER TABLE media.objects
  ADD COLUMN capture_lat     numeric(9,6),
  ADD COLUMN capture_lng     numeric(9,6),
  ADD COLUMN capture_source  text CHECK (capture_source IS NULL OR capture_source IN ('EXIF','DEVICE')),
  ADD COLUMN distance_m      integer,            -- from the complaint location, computed when attached
  ADD COLUMN off_site        boolean;            -- distance beyond the service radius (or no location to check)

-- ---- F102 -------------------------------------------------------------------
CREATE TABLE intake.access_log (
  id            bigserial PRIMARY KEY,
  grievance_id  uuid NOT NULL REFERENCES intake.grievances(id),
  user_id       uuid NOT NULL,
  roles         text[] NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('VIEWED','CONTACT_UNSEALED')),
  reason        text CHECK (reason IS NULL OR length(reason) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX access_log_grievance ON intake.access_log (grievance_id, created_at);

-- ---- F109 -------------------------------------------------------------------
CREATE TABLE intake.external_refs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id  uuid NOT NULL REFERENCES intake.grievances(id),
  channel       text NOT NULL CHECK (channel IN ('CPGRAMS','STATE_PORTAL','RTI','POST','OTHER')),
  reference     text NOT NULL CHECK (length(reference) BETWEEN 1 AND 200),
  submitted_on  date NOT NULL,
  remind_after  date,                            -- the citizen is reminded to check status from this day
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (grievance_id, channel, reference)
);

-- ---- F18 --------------------------------------------------------------------
CREATE TABLE consent.platform_complaints (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  citizen_id   uuid REFERENCES citizen.citizens(id),          -- NULL when filed without signing in
  category     text NOT NULL CHECK (category IN ('BUG','ACCESS','MISUSE','PRIVACY','OTHER')),
  text         text NOT NULL CHECK (length(text) BETWEEN 10 AND 4000),
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ANSWERED','CLOSED')),
  response     text CHECK (response IS NULL OR length(response) <= 4000),
  answered_by  uuid,
  answered_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_complaints_open ON consent.platform_complaints (status, created_at);

-- New notification for a document request (F32).
INSERT INTO notify.templates (code, locale, body) VALUES
  ('DOCUMENTS_REQUESTED', 'hi', 'नागरिक पल्स: शिकायत {ref} के लिए कार्यालय ने दस्तावेज़ माँगे हैं। ऐप में देखें और उत्तर दें। तब तक समय-सीमा रुकी है।'),
  ('DOCUMENTS_REQUESTED', 'en', 'Nagrik Pulse: the office needs documents for complaint {ref}. See the app and reply. The deadline is paused until then.');

GRANT SELECT, INSERT, UPDATE ON intake.sla_pauses TO np_intake_rw;
GRANT SELECT, INSERT ON intake.access_log, intake.external_refs TO np_intake_rw;
GRANT USAGE ON SEQUENCE intake.access_log_id_seq TO np_intake_rw;
GRANT SELECT (geofence_radius_m) ON registry.services TO np_intake_rw;
GRANT UPDATE (geofence_radius_m) ON registry.services TO np_registry_rw;
GRANT SELECT (id, grievance_id, purpose, status, off_site, distance_m, capture_source) ON media.objects TO np_intake_rw;
GRANT SELECT (location_lat, location_lng, service_id) ON intake.grievances TO np_media_rw;
GRANT USAGE ON SCHEMA registry TO np_media_rw;
GRANT SELECT (id, geofence_radius_m) ON registry.services TO np_media_rw;
GRANT SELECT ON intake.sla_pauses TO np_notify_rw;
GRANT SELECT ON intake.sla_pauses TO np_case_rw;
GRANT SELECT (sla_paused_at) ON intake.grievances TO np_case_rw;
GRANT SELECT (sla_paused_at) ON intake.grievances TO np_accountability_rw;
-- Unsealing a contact checks the citizen's consent and reads the encrypted number.
GRANT USAGE ON SCHEMA consent TO np_intake_rw;
GRANT SELECT (citizen_id, purpose, granted, id) ON consent.records TO np_intake_rw;
GRANT USAGE ON SCHEMA citizen TO np_intake_rw;
GRANT SELECT (id, mobile_number_enc, status) ON citizen.citizens TO np_intake_rw;
GRANT SELECT, INSERT, UPDATE ON consent.platform_complaints TO np_consent_rw;
