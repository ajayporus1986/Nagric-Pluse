-- 0039 Bharatiya Nyaya Sanhita (BNS 2023) Crime & Suspicious Activity reporting
-- (supporting ANONYMOUS, SEMI_ANONYMOUS sealed contact, and FULL_DETAILS across
-- multiple law-enforcement & regulatory departments) + Citizen Judiciary Dashboard
-- (Supreme Court / High Courts / District & Sessions / Lok Adalat / Consumer /
-- Gram Nyayalaya / NALSA-DLSA Legal Aid & Court service requests).

-- ===========================================================================
-- 1. crime schema (BNS 2023 & Special Acts multi-department intelligence)
-- ===========================================================================
CREATE SCHEMA crime;
REVOKE ALL ON SCHEMA crime FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_crime_rw') THEN
    CREATE ROLE np_crime_rw NOLOGIN;
  END IF;
END $$;

CREATE SEQUENCE crime.report_seq;

CREATE TABLE crime.reports (
  id                           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code               text NOT NULL UNIQUE,
  citizen_id                   uuid REFERENCES citizen.citizens(id),
  node_id                      text NOT NULL REFERENCES platform.scope_nodes(id),
  target_department            text NOT NULL CHECK (target_department IN (
    'STATE_POLICE', 'CYBER_CELL_1930', 'ACB_VIGILANCE', 'NARCOTICS_NCB',
    'ECONOMIC_OFFENCES_ED', 'CUSTOMS_DRI_GST_INT', 'FOREST_WILDLIFE',
    'RAILWAY_RPF', 'WOMEN_CHILD_181', 'FOOD_SAFETY_FSSAI',
    'MUNICIPAL_ENFORCEMENT', 'NATIONAL_SECURITY_NIA'
  )),
  disclosure_mode              text NOT NULL CHECK (disclosure_mode IN ('ANONYMOUS', 'SEMI_ANONYMOUS', 'FULL_DETAILS')),
  bns_chapter                  text NOT NULL,
  bns_section                  text NOT NULL CHECK (length(bns_section) BETWEEN 2 AND 120),
  urgency                      text NOT NULL DEFAULT 'STANDARD' CHECK (urgency IN ('LOW', 'STANDARD', 'HIGH', 'IMMEDIATE_THREAT')),
  subject                      text NOT NULL CHECK (length(subject) BETWEEN 3 AND 300),
  description                  text NOT NULL CHECK (length(description) BETWEEN 1 AND 5000),
  summary_scrubbed             text NOT NULL,
  suspect_description          text CHECK (suspect_description IS NULL OR length(suspect_description) <= 2000),
  incident_at                  timestamptz,
  pin_code                     text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  post_office                  text CHECK (post_office IS NULL OR length(post_office) <= 120),
  address_line                 text CHECK (address_line IS NULL OR length(address_line) <= 500),
  location_lat                 double precision,
  location_lng                 double precision,
  reporter_alias               text CHECK (reporter_alias IS NULL OR length(reporter_alias) <= 100),
  reporter_name                text CHECK (reporter_name IS NULL OR length(reporter_name) <= 150),
  reporter_contact_enc         text,
  witness_protection_requested boolean NOT NULL DEFAULT false,
  created_by_ip                inet,
  receipt_hash                 bytea UNIQUE,
  status                       text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN (
    'SUBMITTED', 'TRIAGED', 'DISPATCHED_TO_DEPARTMENT',
    'PRELIMINARY_INQUIRY', 'ACTION_INITIATED', 'CLOSED', 'UNSUBSTANTIATED'
  )),
  assigned_department_ref      text CHECK (assigned_department_ref IS NULL OR length(assigned_department_ref) <= 120),
  locale                       text NOT NULL DEFAULT 'hi' CHECK (locale IN ('hi', 'en')),
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  CHECK (disclosure_mode <> 'ANONYMOUS' OR (reporter_name IS NULL AND reporter_contact_enc IS NULL AND created_by_ip IS NULL)),
  CHECK (disclosure_mode <> 'SEMI_ANONYMOUS' OR (reporter_name IS NULL AND created_by_ip IS NULL))
);
CREATE INDEX crime_reports_node ON crime.reports (node_id, status, created_at DESC);
CREATE INDEX crime_reports_dept ON crime.reports (target_department, status);

CREATE TABLE crime.report_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id      uuid NOT NULL REFERENCES crime.reports(id),
  from_status    text,
  to_status      text NOT NULL,
  note           text CHECK (note IS NULL OR length(note) <= 2000),
  actor_kind     text NOT NULL DEFAULT 'SYSTEM' CHECK (actor_kind IN ('SYSTEM', 'INFORMANT', 'OFFICER')),
  actor_user_id  uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crime_report_events_rep ON crime.report_events (report_id, created_at);

CREATE TABLE crime.rate_limits (
  bucket        text PRIMARY KEY,
  window_start  timestamptz NOT NULL DEFAULT now(),
  hits          integer NOT NULL DEFAULT 0
);

SELECT audit.create_outbox('crime');

GRANT USAGE ON SCHEMA crime TO np_crime_rw;
GRANT SELECT, INSERT, UPDATE ON crime.reports TO np_crime_rw;
GRANT SELECT, INSERT ON crime.report_events TO np_crime_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON crime.rate_limits TO np_crime_rw;
GRANT USAGE ON SEQUENCE crime.report_seq TO np_crime_rw;
GRANT INSERT ON crime.audit_outbox TO np_crime_rw;
GRANT USAGE ON SEQUENCE crime.audit_outbox_id_seq TO np_crime_rw;

GRANT USAGE ON SCHEMA platform TO np_crime_rw;
GRANT SELECT ON platform.scope_nodes TO np_crime_rw;
GRANT USAGE ON SCHEMA citizen TO np_crime_rw;
GRANT SELECT ON citizen.citizens TO np_crime_rw;

GRANT USAGE ON SCHEMA crime TO np_audit_relay;
GRANT SELECT, DELETE ON crime.audit_outbox TO np_audit_relay;

-- ===========================================================================
-- 2. judiciary schema (Citizen Judiciary Dashboard, Courts, Lok Adalat, DLSA)
-- ===========================================================================
CREATE SCHEMA judiciary;
REVOKE ALL ON SCHEMA judiciary FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_judiciary_rw') THEN
    CREATE ROLE np_judiciary_rw NOLOGIN;
  END IF;
END $$;

CREATE SEQUENCE judiciary.request_seq;

CREATE TABLE judiciary.courts (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id               text NOT NULL REFERENCES platform.scope_nodes(id),
  court_tier            text NOT NULL CHECK (court_tier IN (
    'SUPREME_COURT', 'HIGH_COURT', 'DISTRICT_SESSIONS', 'CIVIL_JMFC',
    'FAMILY_COURT', 'CONSUMER_COMMISSION', 'COMMERCIAL_COURT',
    'GRAM_NYAYALAYA', 'LOK_ADALAT', 'TRIBUNAL_RERA_NGT_CAT', 'LEGAL_SERVICES_AUTHORITY'
  )),
  code                  text NOT NULL UNIQUE,
  name_en               text NOT NULL,
  name_hi               text NOT NULL,
  complex_address       text,
  helpline              text,
  ecourts_url           text,
  pending_civil         integer NOT NULL DEFAULT 0 CHECK (pending_civil >= 0),
  pending_criminal      integer NOT NULL DEFAULT 0 CHECK (pending_criminal >= 0),
  disposed_last_12m     integer NOT NULL DEFAULT 0 CHECK (disposed_last_12m >= 0),
  oldest_pending_years  integer NOT NULL DEFAULT 0 CHECK (oldest_pending_years >= 0),
  next_lok_adalat       date,
  active                boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX judiciary_courts_node ON judiciary.courts (node_id, court_tier) WHERE active;

CREATE TABLE judiciary.legal_requests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code   text NOT NULL UNIQUE,
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  court_id         uuid REFERENCES judiciary.courts(id),
  citizen_id       uuid REFERENCES citizen.citizens(id),
  request_type     text NOT NULL CHECK (request_type IN (
    'FREE_LEGAL_AID_DLSA', 'LOK_ADALAT_REFERRAL', 'CERTIFIED_COPY_DELAY',
    'ECOURTS_FILING_HELP', 'COURT_INFRASTRUCTURE', 'VICTIM_COMPENSATION_BNS'
  )),
  case_cnr_number  text CHECK (case_cnr_number IS NULL OR length(case_cnr_number) <= 32),
  subject          text NOT NULL CHECK (length(subject) BETWEEN 3 AND 300),
  description      text NOT NULL CHECK (length(description) BETWEEN 1 AND 4000),
  pin_code         text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  address_line     text CHECK (address_line IS NULL OR length(address_line) <= 500),
  receipt_hash     bytea UNIQUE,
  status           text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN (
    'SUBMITTED', 'DLSA_REVIEW', 'PANEL_LAWYER_ASSIGNED', 'SCHEDULED', 'RESOLVED', 'CLOSED'
  )),
  note             text CHECK (note IS NULL OR length(note) <= 2000),
  locale           text NOT NULL DEFAULT 'hi' CHECK (locale IN ('hi', 'en')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX judiciary_requests_node ON judiciary.legal_requests (node_id, status, created_at DESC);

CREATE TABLE judiciary.rate_limits (
  bucket        text PRIMARY KEY,
  window_start  timestamptz NOT NULL DEFAULT now(),
  hits          integer NOT NULL DEFAULT 0
);

SELECT audit.create_outbox('judiciary');

GRANT USAGE ON SCHEMA judiciary TO np_judiciary_rw;
GRANT SELECT, INSERT, UPDATE ON judiciary.courts, judiciary.legal_requests TO np_judiciary_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON judiciary.rate_limits TO np_judiciary_rw;
GRANT USAGE ON SEQUENCE judiciary.request_seq TO np_judiciary_rw;
GRANT INSERT ON judiciary.audit_outbox TO np_judiciary_rw;
GRANT USAGE ON SEQUENCE judiciary.audit_outbox_id_seq TO np_judiciary_rw;

GRANT USAGE ON SCHEMA platform TO np_judiciary_rw;
GRANT SELECT ON platform.scope_nodes TO np_judiciary_rw;
GRANT USAGE ON SCHEMA citizen TO np_judiciary_rw;
GRANT SELECT ON citizen.citizens TO np_judiciary_rw;
GRANT USAGE ON SCHEMA appeal TO np_judiciary_rw;
GRANT SELECT ON appeal.appeals TO np_judiciary_rw;

GRANT USAGE ON SCHEMA judiciary TO np_audit_relay;
GRANT SELECT, DELETE ON judiciary.audit_outbox TO np_audit_relay;
