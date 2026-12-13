-- 0038 Business & MSME dedicated portal schema + extended India administrative
-- hierarchy (including GRAM_PANCHAYAT) + structured PIN/Post-Office/Address/GPS
-- fields on intake grievances.
--
-- Keeps Business & MSME grievances, profiles, inspections, clarifications, and
-- SLA workflows physically isolated from citizen civic grievances at the
-- PostgreSQL schema and least-privilege role level (np_business_rw).

-- 1. Align platform.scope_nodes CHECK constraint with @np/shared SCOPE_LEVELS
--    by permitting GRAM_PANCHAYAT alongside NATION..VILLAGE.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'platform.scope_nodes'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%level%'
  LOOP
    EXECUTE format('ALTER TABLE platform.scope_nodes DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE platform.scope_nodes
    ADD CONSTRAINT scope_nodes_level_check
    CHECK (level IN (
      'NATION', 'STATE', 'DISTRICT', 'SUBDISTRICT', 'BLOCK',
      'GRAM_PANCHAYAT', 'URBAN_BODY', 'AUTHORITY', 'WARD', 'VILLAGE'
    ));
END $$;

-- 2. Structured PIN code, India Post office, street address & GPS coordinates
--    on citizen grievances as well (all nullable for backward compatibility).
ALTER TABLE intake.grievances
  ADD COLUMN IF NOT EXISTS pin_code text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  ADD COLUMN IF NOT EXISTS post_office text CHECK (post_office IS NULL OR length(post_office) <= 120),
  ADD COLUMN IF NOT EXISTS address_line text CHECK (address_line IS NULL OR length(address_line) <= 500),
  ADD COLUMN IF NOT EXISTS location_lat double precision,
  ADD COLUMN IF NOT EXISTS location_lng double precision;

-- 3. Dedicated business schema & least-privilege role.
CREATE SCHEMA business;
REVOKE ALL ON SCHEMA business FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_business_rw') THEN
    CREATE ROLE np_business_rw NOLOGIN;
  END IF;
END $$;

CREATE SEQUENCE business.case_seq;

CREATE TABLE business.profiles (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  citizen_id         uuid REFERENCES citizen.citizens(id),
  node_id            text NOT NULL REFERENCES platform.scope_nodes(id),
  enterprise_name    text NOT NULL CHECK (length(enterprise_name) BETWEEN 2 AND 200),
  enterprise_type    text NOT NULL CHECK (enterprise_type IN (
    'MICRO', 'SMALL', 'MEDIUM', 'STARTUP', 'TRADER',
    'STREET_VENDOR', 'COOPERATIVE', 'LARGE_INDUSTRY', 'OTHER'
  )),
  sector_formality   text NOT NULL DEFAULT 'MSME_REGISTERED',
  operating_context  text NOT NULL DEFAULT 'SHOP_MARKET',
  udyam_number       text CHECK (udyam_number IS NULL OR length(udyam_number) <= 30),
  gstin              text CHECK (gstin IS NULL OR length(gstin) <= 20),
  pan_tan            text CHECK (pan_tan IS NULL OR length(pan_tan) <= 20),
  cin_llpin          text CHECK (cin_llpin IS NULL OR length(cin_llpin) <= 30),
  trade_license_no   text CHECK (trade_license_no IS NULL OR length(trade_license_no) <= 60),
  pin_code           text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  post_office        text CHECK (post_office IS NULL OR length(post_office) <= 120),
  address_line       text CHECK (address_line IS NULL OR length(address_line) <= 500),
  location_lat       double precision,
  location_lng       double precision,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX business_profiles_node ON business.profiles (node_id);
CREATE INDEX business_profiles_citizen ON business.profiles (citizen_id) WHERE citizen_id IS NOT NULL;

CREATE TABLE business.cases (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code        text NOT NULL UNIQUE,
  profile_id            uuid REFERENCES business.profiles(id),
  citizen_id            uuid REFERENCES citizen.citizens(id),
  node_id               text NOT NULL REFERENCES platform.scope_nodes(id),
  entity_id             uuid REFERENCES org.entities(id),
  service_id            uuid REFERENCES registry.services(id),
  enterprise_name       text NOT NULL CHECK (length(enterprise_name) BETWEEN 2 AND 200),
  enterprise_type       text NOT NULL CHECK (enterprise_type IN (
    'MICRO', 'SMALL', 'MEDIUM', 'STARTUP', 'TRADER',
    'STREET_VENDOR', 'COOPERATIVE', 'LARGE_INDUSTRY', 'OTHER'
  )),
  category              text NOT NULL CHECK (category IN (
    'TAX_GST', 'INCOME_TAX_TDS', 'CUSTOMS_DGFT', 'MUNICIPAL_LICENSE',
    'POLLUTION_NOC', 'FIRE_NOC', 'LAND_INDUSTRIAL_ESTATE', 'POWER_LOAD',
    'LABOUR_EPFO_ESIC', 'SUBSIDY_INCENTIVE', 'PAYMENT_DELAY_MSEFC',
    'INSPECTION_HARASSMENT', 'ROC_MCA', 'OTHER'
  )),
  priority              text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  subject               text NOT NULL CHECK (length(subject) BETWEEN 3 AND 300),
  description           text NOT NULL CHECK (length(description) BETWEEN 1 AND 5000),
  summary_scrubbed      text NOT NULL,
  financial_impact_inr  numeric(14,2) CHECK (financial_impact_inr IS NULL OR financial_impact_inr >= 0),
  business_profile      jsonb NOT NULL,
  friction_report       jsonb,
  pin_code              text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  post_office           text CHECK (post_office IS NULL OR length(post_office) <= 120),
  address_line          text CHECK (address_line IS NULL OR length(address_line) <= 500),
  location_lat          double precision,
  location_lng          double precision,
  locale                text NOT NULL DEFAULT 'hi' CHECK (locale IN ('hi', 'en')),
  status                text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN (
    'SUBMITTED', 'SCRUTINY', 'DEPARTMENT_ACTION', 'INSPECTION_SCHEDULED',
    'CLARIFICATION_REQUESTED', 'RESOLVED', 'CLOSED', 'REJECTED'
  )),
  receipt_hash          bytea UNIQUE,
  assigned_user_id      uuid,
  sla_days              integer NOT NULL DEFAULT 15 CHECK (sla_days BETWEEN 1 AND 365),
  sla_due_at            timestamptz NOT NULL,
  inspection_date       timestamptz,
  clarification_prompt  text CHECK (clarification_prompt IS NULL OR length(clarification_prompt) <= 2000),
  clarification_reply   text CHECK (clarification_reply IS NULL OR length(clarification_reply) <= 2000),
  resolution_note       text CHECK (resolution_note IS NULL OR length(resolution_note) <= 2000),
  closure_confirmed     boolean,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  resolved_at           timestamptz,
  closed_at             timestamptz
);
CREATE INDEX business_cases_node ON business.cases (node_id, status, created_at DESC);
CREATE INDEX business_cases_citizen ON business.cases (citizen_id) WHERE citizen_id IS NOT NULL;
CREATE INDEX business_cases_entity ON business.cases (entity_id) WHERE entity_id IS NOT NULL;
CREATE INDEX business_cases_category ON business.cases (category, status);

CREATE TABLE business.case_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id        uuid NOT NULL REFERENCES business.cases(id),
  from_status    text,
  to_status      text NOT NULL,
  note           text CHECK (note IS NULL OR length(note) <= 2000),
  actor_kind     text NOT NULL DEFAULT 'SYSTEM' CHECK (actor_kind IN ('SYSTEM', 'BUSINESS', 'STAFF')),
  actor_user_id  uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX business_case_events_case ON business.case_events (case_id, created_at);

CREATE TABLE business.rate_limits (
  bucket        text PRIMARY KEY,
  window_start  timestamptz NOT NULL DEFAULT now(),
  hits          integer NOT NULL DEFAULT 0
);

SELECT audit.create_outbox('business');

-- Grants for np_business_rw
GRANT USAGE ON SCHEMA business TO np_business_rw;
GRANT SELECT, INSERT, UPDATE ON business.profiles, business.cases TO np_business_rw;
GRANT SELECT, INSERT ON business.case_events TO np_business_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON business.rate_limits TO np_business_rw;
GRANT USAGE ON SEQUENCE business.case_seq TO np_business_rw;
GRANT INSERT ON business.audit_outbox TO np_business_rw;
GRANT USAGE ON SEQUENCE business.audit_outbox_id_seq TO np_business_rw;

-- Cross-schema read-only lookups
GRANT USAGE ON SCHEMA registry TO np_business_rw;
GRANT SELECT ON registry.services TO np_business_rw;
GRANT USAGE ON SCHEMA org TO np_business_rw;
GRANT SELECT ON org.entities TO np_business_rw;
GRANT USAGE ON SCHEMA citizen TO np_business_rw;
GRANT SELECT ON citizen.citizens TO np_business_rw;
GRANT USAGE ON SCHEMA platform TO np_business_rw;
GRANT SELECT ON platform.classification_values, platform.scope_nodes TO np_business_rw;
GRANT USAGE ON SCHEMA iam TO np_business_rw;
GRANT SELECT (id, display_name, status) ON iam.users TO np_business_rw;

-- Audit relay access
GRANT USAGE ON SCHEMA business TO np_audit_relay;
GRANT SELECT, DELETE ON business.audit_outbox TO np_audit_relay;
