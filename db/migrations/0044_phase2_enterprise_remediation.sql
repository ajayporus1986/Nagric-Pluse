-- ============================================================================
-- Migration 0044: Phase 2 Comprehensive Platform Remediation
--   1. Recruitment 21-Stage Lifecycle + 7 Exceptions + Transition Audit Ledger
--   2. Officer Lifecycle Location Management + Posting History + Approvals
--   3. Offices 21 Fields + Verified India Post PIN Lookup + Service Documents + Geofence Events
--   4. Org Entities Lifecycle (Ministry/Dept Hierarchy + Merge/Deactivate)
--   5. Complete JIT Request/Approval/Approver Directory + ABAC Attributes & Profile Workflow
--   6. Responder Inbox Task State Machine, Action Timeline & 4-Tier/Portfolio Escalation Ladders
--   7. Structured Accountability Leadership Pulls (Multi-Module + Step Status)
--   8. LGD Sync Runs & Mapping Conflict Resolution Queue
--   9. Multichannel Notification Providers (SMS, WhatsApp, Email, Arattai, In-App, Push, Webhook)
--  10. AI LLM/SLM Endpoint Config, Guardrail Rules & Classification Routing
--  11. Data Source Ingestion Classification/Lineage & POD Federation Onboarding/Sync
--  12. Central Integration Health Centre (Components, Probes & Owner Incidents)
-- ============================================================================

-- 1. Recruitment 21-Stage Lifecycle + 7 Exceptions + Transition Audit Trail
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'registry.vacancies'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%ANNOUNCED%'
  ) LOOP
    EXECUTE format('ALTER TABLE registry.vacancies DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE registry.vacancies
    ADD CONSTRAINT registry_vacancies_stage_check CHECK (stage IN (
      -- 21 Canonical Recruitment Stages
      'SANCTIONED_POSITION','ACTUAL_POSITION','IDENTIFIED_VACANCY','RECRUITMENT_PROPOSAL',
      'ADMINISTRATIVE_APPROVAL','FINANCIAL_APPROVAL','RECRUITMENT_REQUISITION','VACANCY_ADVERTISEMENT',
      'APPLICATION_WINDOW_OPEN','APPLICATION_WINDOW_CLOSED','APPLICATION_SCREENING','EXAMINATION_ASSESSMENT',
      'INTERVIEW_SELECTION','MERIT_LIST_APPROVAL','APPOINTMENT_OFFER','DOCUMENT_VERIFICATION',
      'APPOINTMENT_CONFIRMED','JOINING_PENDING','JOINED','POSITION_FILLED','RECRUITMENT_CLOSED',
      -- 7 Exceptional Outcomes
      'RECRUITMENT_CANCELLED','RECRUITMENT_ON_HOLD','RECRUITMENT_REJECTED','RECRUITMENT_RE_ADVERTISED',
      'CANDIDATE_DID_NOT_JOIN','WAITING_LIST_ACTIVATED','PARTIALLY_FILLED',
      -- Legacy compatibility aliases
      'ANNOUNCED','APPLICATION','EXAMINATION','SELECTION','APPOINTMENT','FILLED','CANCELLED'
    ));
END $$;

ALTER TABLE registry.vacancies
  ADD COLUMN IF NOT EXISTS occupied_posts integer NOT NULL DEFAULT 0 CHECK (occupied_posts >= 0),
  ADD COLUMN IF NOT EXISTS approved_posts integer NOT NULL DEFAULT 0 CHECK (approved_posts >= 0),
  ADD COLUMN IF NOT EXISTS applications_received integer NOT NULL DEFAULT 0 CHECK (applications_received >= 0),
  ADD COLUMN IF NOT EXISTS candidates_under_assessment integer NOT NULL DEFAULT 0 CHECK (candidates_under_assessment >= 0),
  ADD COLUMN IF NOT EXISTS candidates_selected integer NOT NULL DEFAULT 0 CHECK (candidates_selected >= 0),
  ADD COLUMN IF NOT EXISTS offers_issued integer NOT NULL DEFAULT 0 CHECK (offers_issued >= 0),
  ADD COLUMN IF NOT EXISTS candidates_awaiting_joining integer NOT NULL DEFAULT 0 CHECK (candidates_awaiting_joining >= 0),
  ADD COLUMN IF NOT EXISTS candidates_joined integer NOT NULL DEFAULT 0 CHECK (candidates_joined >= 0),
  ADD COLUMN IF NOT EXISTS financial_approval_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS financial_approval_ref text,
  ADD COLUMN IF NOT EXISTS administrative_approval_ref text,
  ADD COLUMN IF NOT EXISTS requisition_ref text,
  ADD COLUMN IF NOT EXISTS responsible_officer_name text,
  ADD COLUMN IF NOT EXISTS responsible_officer_designation text,
  ADD COLUMN IF NOT EXISTS blocked_reason text,
  ADD COLUMN IF NOT EXISTS stage_entered_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS registry.vacancy_transitions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vacancy_id          uuid NOT NULL REFERENCES registry.vacancies(id) ON DELETE CASCADE,
  from_stage          text NOT NULL,
  to_stage            text NOT NULL,
  transition_kind     text NOT NULL DEFAULT 'ADVANCE' CHECK (transition_kind IN ('ADVANCE','EXCEPTION','CORRECTION','APPROVAL')),
  actor_user_id       uuid NOT NULL,
  officer_name        text NOT NULL,
  designation         text NOT NULL,
  reason              text NOT NULL CHECK (length(reason) BETWEEN 3 AND 1000),
  supporting_docs     jsonb NOT NULL DEFAULT '[]'::jsonb,
  approval_details    jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_detail        text,
  is_exception_skip   boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vacancy_transitions_vac ON registry.vacancy_transitions(vacancy_id, created_at DESC);
GRANT SELECT, INSERT ON registry.vacancy_transitions TO np_registry_rw;
GRANT USAGE ON SCHEMA iam TO np_registry_rw;
GRANT SELECT (id, username, display_name, status) ON iam.users TO np_registry_rw;

-- 2. Officer Lifecycle Location Management & Posting History
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'vault.officials'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%DEPUTATION%'
  ) LOOP
    EXECUTE format('ALTER TABLE vault.officials DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE vault.officials
    ADD CONSTRAINT vault_officials_emp_status_check CHECK (employment_status IN (
      'ACTIVE','INITIAL_APPOINTMENT','POSTED','ON_LEAVE','LEAVE','DEPUTATION',
      'ADDITIONAL_CHARGE','PROMOTED','SUSPENDED','TRANSFERRED','RESIGNED','RETIRED','DECEASED'
    ));
END $$;

ALTER TABLE vault.officials
  ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'India',
  ADD COLUMN IF NOT EXISTS state_ut text,
  ADD COLUMN IF NOT EXISTS division text,
  ADD COLUMN IF NOT EXISTS district text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS municipality text,
  ADD COLUMN IF NOT EXISTS block_name text,
  ADD COLUMN IF NOT EXISTS village text,
  ADD COLUMN IF NOT EXISTS ministry_name text,
  ADD COLUMN IF NOT EXISTS office_id uuid,
  ADD COLUMN IF NOT EXISTS office_name text,
  ADD COLUMN IF NOT EXISTS office_address text,
  ADD COLUMN IF NOT EXISTS pin_code text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  ADD COLUMN IF NOT EXISTS latitude numeric(10,7),
  ADD COLUMN IF NOT EXISTS longitude numeric(10,7),
  ADD COLUMN IF NOT EXISTS current_posting_location text,
  ADD COLUMN IF NOT EXISTS previous_posting_location text;

CREATE TABLE IF NOT EXISTS vault.posting_history (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oid                  text NOT NULL REFERENCES vault.officials(oid) ON DELETE CASCADE,
  movement_type        text NOT NULL CHECK (movement_type IN (
    'INITIAL_APPOINTMENT','POSTING','TRANSFER','PROMOTION','DEPUTATION',
    'ADDITIONAL_CHARGE','LEAVE','RETIREMENT','RESIGNATION','SUSPENSION','STATUS_CHANGE'
  )),
  country              text NOT NULL DEFAULT 'India',
  state_ut             text,
  division             text,
  district             text,
  city                 text,
  municipality         text,
  block_name           text,
  village              text,
  department_en        text,
  ministry_name        text,
  office_id            uuid,
  office_name          text,
  office_address       text,
  pin_code             text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  latitude             numeric(10,7),
  longitude            numeric(10,7),
  designation_en       text,
  node_id              text REFERENCES platform.scope_nodes(id),
  order_ref            text,
  effective_from       date NOT NULL DEFAULT CURRENT_DATE,
  effective_to         date,
  is_current           boolean NOT NULL DEFAULT true,
  approval_status      text NOT NULL DEFAULT 'APPROVED' CHECK (approval_status IN ('PENDING','APPROVED','REJECTED')),
  requested_by         uuid NOT NULL,
  approver_id          uuid,
  approver_name        text,
  approver_designation text,
  decision_note        text,
  decided_at           timestamptz,
  reason               text,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vault_posting_history_oid ON vault.posting_history(oid, effective_from DESC);
GRANT SELECT, INSERT, UPDATE ON vault.posting_history TO np_vault_rw;
GRANT USAGE ON SCHEMA iam TO np_vault_rw;
GRANT SELECT (id, username, display_name, status) ON iam.users TO np_vault_rw;

-- 3. Offices (21-Field Enhancement), Verified PIN Lookup, Service Document Repository & Geofence Events
ALTER TABLE registry.offices
  ADD COLUMN IF NOT EXISTS office_code text,
  ADD COLUMN IF NOT EXISTS office_type text NOT NULL DEFAULT 'ADMINISTRATIVE',
  ADD COLUMN IF NOT EXISTS department_code text,
  ADD COLUMN IF NOT EXISTS ministry_name text,
  ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'India',
  ADD COLUMN IF NOT EXISTS state_ut text,
  ADD COLUMN IF NOT EXISTS division text,
  ADD COLUMN IF NOT EXISTS district text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS municipality text,
  ADD COLUMN IF NOT EXISTS block_name text,
  ADD COLUMN IF NOT EXISTS village text,
  ADD COLUMN IF NOT EXISTS pin_code text CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  ADD COLUMN IF NOT EXISTS latitude numeric(10,7),
  ADD COLUMN IF NOT EXISTS longitude numeric(10,7),
  ADD COLUMN IF NOT EXISTS official_email text,
  ADD COLUMN IF NOT EXISTS parent_office_id uuid REFERENCES registry.offices(id),
  ADD COLUMN IF NOT EXISTS head_designation text,
  ADD COLUMN IF NOT EXISTS operational_status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (operational_status IN ('ACTIVE','INACTIVE','SUSPENDED','MERGED','ARCHIVED'));
CREATE UNIQUE INDEX IF NOT EXISTS idx_registry_offices_code_unique ON registry.offices(office_code) WHERE office_code IS NOT NULL AND active;

CREATE TABLE IF NOT EXISTS registry.pin_codes (
  pin_code        text PRIMARY KEY CHECK (pin_code ~ '^[1-9][0-9]{5}$'),
  post_office     text NOT NULL,
  block_name      text,
  city            text,
  municipality    text,
  district        text NOT NULL,
  division        text,
  state_ut        text NOT NULL,
  country         text NOT NULL DEFAULT 'India',
  latitude        numeric(10,7),
  longitude       numeric(10,7),
  verified_source text NOT NULL DEFAULT 'India Post PIN Directory Seed',
  updated_at      timestamptz NOT NULL DEFAULT now()
);

INSERT INTO registry.pin_codes (pin_code, post_office, block_name, city, municipality, district, division, state_ut, latitude, longitude) VALUES
  ('110001', 'Connaught Place H.O.', 'Chanakyapuri', 'New Delhi', 'NDMC', 'New Delhi', 'Delhi', 'Delhi', 28.6328000, 77.2197000),
  ('110011', 'Nirman Bhawan S.O.', 'Central Secretariat', 'New Delhi', 'NDMC', 'New Delhi', 'Delhi', 'Delhi', 28.6119000, 77.2181000),
  ('201301', 'Noida Sector 16 S.O.', 'Bisrakh', 'Noida', 'Noida Authority', 'Gautam Buddh Nagar', 'Meerut', 'Uttar Pradesh', 28.5797000, 77.3178000),
  ('201306', 'Greater Noida H.O.', 'Greater Noida', 'Greater Noida', 'Greater Noida Authority', 'Gautam Buddh Nagar', 'Meerut', 'Uttar Pradesh', 28.4744000, 77.5040000),
  ('201308', 'Knowledge Park S.O.', 'Greater Noida', 'Greater Noida', 'Greater Noida Authority', 'Gautam Buddh Nagar', 'Meerut', 'Uttar Pradesh', 28.4601000, 77.4923000),
  ('226001', 'Lucknow G.P.O.', 'Lucknow Urban', 'Lucknow', 'Lucknow Municipal Corporation', 'Lucknow', 'Lucknow', 'Uttar Pradesh', 26.8467000, 80.9462000),
  ('221001', 'Varanasi G.P.O.', 'Kashi Vidyapeeth', 'Varanasi', 'Varanasi Nagar Nigam', 'Varanasi', 'Varanasi', 'Uttar Pradesh', 25.3176000, 82.9739000),
  ('400001', 'Mumbai G.P.O.', 'South Mumbai', 'Mumbai', 'BMC', 'Mumbai', 'Konkan', 'Maharashtra', 18.9389000, 72.8355000),
  ('560001', 'Bengaluru G.P.O.', 'Bengaluru North', 'Bengaluru', 'BBMP', 'Bengaluru Urban', 'Bengaluru', 'Karnataka', 12.9716000, 77.5946000),
  ('600001', 'Chennai G.P.O.', 'George Town', 'Chennai', 'Greater Chennai Corporation', 'Chennai', 'Chennai', 'Tamil Nadu', 13.0827000, 80.2707000)
ON CONFLICT (pin_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS registry.service_documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id          uuid NOT NULL REFERENCES registry.services(id) ON DELETE CASCADE,
  entity_id           uuid REFERENCES org.entities(id),
  node_id             text NOT NULL REFERENCES platform.scope_nodes(id),
  version_no          integer NOT NULL DEFAULT 1,
  doc_code            text NOT NULL,
  title_en            text NOT NULL CHECK (length(title_en) BETWEEN 2 AND 240),
  title_hi            text NOT NULL CHECK (length(title_hi) BETWEEN 2 AND 240),
  category            text NOT NULL CHECK (category IN (
    'APPLICATION_FORM','CHECKLIST','WORKFLOW','ELIGIBILITY_CRITERIA','FEE_STRUCTURE','STATUTORY_ACT','SAMPLE_FORM','CIRCULAR','FAQ'
  )),
  format              text NOT NULL DEFAULT 'PDF' CHECK (format IN ('PDF','DOCX','XLSX','HTML','LINK')),
  description_en      text,
  description_hi      text,
  file_id             uuid,
  external_url        text,
  sample_pii_scrubbed boolean NOT NULL DEFAULT true,
  status              text NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('DRAFT','PUBLISHED','ARCHIVED')),
  supersedes_id       uuid REFERENCES registry.service_documents(id),
  published_by        uuid NOT NULL,
  published_at        timestamptz NOT NULL DEFAULT now(),
  archived_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, doc_code, version_no)
);
CREATE INDEX IF NOT EXISTS idx_service_documents_svc ON registry.service_documents(service_id, status, category);

ALTER TABLE registry.services
  ADD COLUMN IF NOT EXISTS geofence_enforce boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS geofence_center_lat numeric(10,7),
  ADD COLUMN IF NOT EXISTS geofence_center_lng numeric(10,7),
  ADD COLUMN IF NOT EXISTS geofence_allow_exception boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS registry.closure_geofence_events (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id            uuid NOT NULL,
  service_id              uuid REFERENCES registry.services(id),
  node_id                 text NOT NULL REFERENCES platform.scope_nodes(id),
  officer_id              uuid NOT NULL,
  target_lat              numeric(10,7),
  target_lng              numeric(10,7),
  officer_lat             numeric(10,7),
  officer_lng             numeric(10,7),
  radius_m                integer NOT NULL,
  distance_m              integer,
  within_geofence         boolean NOT NULL,
  exception_requested     boolean NOT NULL DEFAULT false,
  exception_reason        text,
  exception_status        text NOT NULL DEFAULT 'NONE' CHECK (exception_status IN ('NONE','PENDING','APPROVED','REJECTED')),
  approved_by             uuid,
  approved_at             timestamptz,
  decision_note           text,
  created_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_closure_geofence_griev ON registry.closure_geofence_events(grievance_id, created_at DESC);

GRANT UPDATE (geofence_enforce, geofence_center_lat, geofence_center_lng, geofence_allow_exception) ON registry.services TO np_registry_rw;
GRANT SELECT, INSERT, UPDATE ON registry.pin_codes, registry.service_documents, registry.closure_geofence_events TO np_registry_rw;
GRANT SELECT ON registry.pin_codes, registry.service_documents TO PUBLIC;
GRANT USAGE ON SCHEMA registry TO np_case_rw;
GRANT SELECT ON registry.services, registry.offices, registry.pin_codes TO np_case_rw;
GRANT SELECT, INSERT, UPDATE ON registry.closure_geofence_events TO np_case_rw;

-- 4. Org Entities Lifecycle & Dependency Check Grants
ALTER TABLE org.entities
  ADD COLUMN IF NOT EXISTS ministry_code text,
  ADD COLUMN IF NOT EXISTS head_designation text,
  ADD COLUMN IF NOT EXISTS official_email text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS office_address text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE','MERGED','ARCHIVED')),
  ADD COLUMN IF NOT EXISTS merged_into_entity_id uuid REFERENCES org.entities(id),
  ADD COLUMN IF NOT EXISTS deactivation_reason text;

GRANT USAGE ON SCHEMA registry, vault, intake TO np_org_rw;
GRANT SELECT (id, entity_id, active) ON registry.offices, registry.services TO np_org_rw;
GRANT SELECT (id, entity_id, stage) ON registry.vacancies TO np_org_rw;
GRANT SELECT (oid, entity_id, employment_status) ON vault.officials TO np_org_rw;
GRANT SELECT (id, entity_id, status) ON intake.grievances TO np_org_rw;

-- 5. JIT Complete Request/Approver Flow + ABAC Profile Change Workflow
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'iam.jit_requests'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%PENDING%'
  ) LOOP
    EXECUTE format('ALTER TABLE iam.jit_requests DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE iam.jit_requests
    ADD CONSTRAINT iam_jit_requests_status_check CHECK (status IN (
      'PENDING','INFO_REQUESTED','APPROVED','REJECTED','ACTIVE','EXPIRED','REVOKED','REVIEWED'
    ));
END $$;

ALTER TABLE iam.jit_requests
  ADD COLUMN IF NOT EXISTS requester_designation text,
  ADD COLUMN IF NOT EXISTS requester_current_role text,
  ADD COLUMN IF NOT EXISTS requester_department text,
  ADD COLUMN IF NOT EXISTS requester_pod_id text,
  ADD COLUMN IF NOT EXISTS requested_module text,
  ADD COLUMN IF NOT EXISTS requested_actions text[] NOT NULL DEFAULT ARRAY['view']::text[],
  ADD COLUMN IF NOT EXISTS target_pod_id text,
  ADD COLUMN IF NOT EXISTS data_scope text NOT NULL DEFAULT 'OWN_JURISDICTION',
  ADD COLUMN IF NOT EXISTS starts_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS designated_approver_id uuid REFERENCES iam.users(id),
  ADD COLUMN IF NOT EXISTS info_request_note text,
  ADD COLUMN IF NOT EXISTS decision_note text,
  ADD COLUMN IF NOT EXISTS emergency_category text;

CREATE TABLE IF NOT EXISTS iam.approver_rules (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_id            text NOT NULL DEFAULT '*',
  requested_role       text NOT NULL DEFAULT '*',
  pod_tier             text NOT NULL DEFAULT '*',
  primary_approver_role text NOT NULL,
  backup_approver_role text NOT NULL DEFAULT 'SUPER_ADMIN',
  sla_minutes          integer NOT NULL DEFAULT 60 CHECK (sla_minutes BETWEEN 5 AND 10080),
  require_break_glass_review boolean NOT NULL DEFAULT true,
  active               boolean NOT NULL DEFAULT true,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (module_id, requested_role, pod_tier)
);

INSERT INTO iam.approver_rules (module_id, requested_role, pod_tier, primary_approver_role, backup_approver_role, sla_minutes) VALUES
  ('*', '*', 'NATIONAL', 'NATIONAL_LEADERSHIP', 'SUPER_ADMIN', 60),
  ('*', '*', 'STATE', 'STATE_LEADERSHIP', 'REALM_GOVERNOR', 60),
  ('*', '*', 'UNION_TERRITORY', 'STATE_LEADERSHIP', 'REALM_GOVERNOR', 60),
  ('*', '*', 'DISTRICT', 'DISTRICT_MAGISTRATE', 'REALM_GOVERNOR', 60),
  ('*', '*', 'CITY', 'DISTRICT_MAGISTRATE', 'ULB_COMMISSIONER', 60),
  ('iam', '*', '*', 'REALM_GOVERNOR', 'SUPER_ADMIN', 30),
  ('audit', '*', '*', 'DATA_PROTECTION_OFFICER', 'INTEGRITY_REVIEWER', 30)
ON CONFLICT (module_id, requested_role, pod_tier) DO NOTHING;

ALTER TABLE iam.user_attributes
  ADD COLUMN IF NOT EXISTS jurisdiction_scope text NOT NULL DEFAULT 'OWN_NODE',
  ADD COLUMN IF NOT EXISTS location_pin text,
  ADD COLUMN IF NOT EXISTS service_status text NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS posting_office_id uuid,
  ADD COLUMN IF NOT EXISTS posting_office_name text,
  ADD COLUMN IF NOT EXISTS data_classification_clearances text[] NOT NULL DEFAULT ARRAY['PUBLIC','INTERNAL','RESTRICTED']::text[],
  ADD COLUMN IF NOT EXISTS attribute_source text NOT NULL DEFAULT 'ADMIN_CONSOLE',
  ADD COLUMN IF NOT EXISTS effective_from timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS validation_status text NOT NULL DEFAULT 'VERIFIED',
  ADD COLUMN IF NOT EXISTS history jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_by uuid;

CREATE TABLE IF NOT EXISTS iam.profile_change_requests (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id       uuid NOT NULL REFERENCES iam.users(id),
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  previous_snapshot    jsonb NOT NULL DEFAULT '{}'::jsonb,
  proposed_attributes  jsonb NOT NULL DEFAULT '{}'::jsonb,
  proposed_roles       jsonb NOT NULL DEFAULT '[]'::jsonb,
  impact_preview       jsonb NOT NULL DEFAULT '{}'::jsonb,
  justification        text NOT NULL CHECK (length(justification) BETWEEN 5 AND 1000),
  status               text NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL','APPROVED','REJECTED','APPLIED')),
  requested_by         uuid NOT NULL REFERENCES iam.users(id),
  approver_id          uuid REFERENCES iam.users(id),
  approver_designation text,
  decision_note        text,
  decided_at           timestamptz,
  applied_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (approver_id IS NULL OR approver_id <> requested_by)
);
CREATE INDEX IF NOT EXISTS idx_iam_profile_changes_user ON iam.profile_change_requests(target_user_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON iam.approver_rules, iam.profile_change_requests TO np_iam_rw;
GRANT USAGE ON SCHEMA platform TO np_iam_rw;

-- 6. Responder Inbox Task Workflow + 4-Tier & Portfolio Escalation Ladders
CREATE TABLE IF NOT EXISTS "case".task_states (
  grievance_id            uuid PRIMARY KEY REFERENCES intake.grievances(id) ON DELETE CASCADE,
  node_id                 text NOT NULL REFERENCES platform.scope_nodes(id),
  workflow_state          text NOT NULL DEFAULT 'ASSIGNED' CHECK (workflow_state IN (
    'ASSIGNED','ACCEPTED','ACKNOWLEDGED','IN_PROGRESS','PENDING_INFO','ESCALATED',
    'AWAITING_APPROVAL','RESPONSE_SUBMITTED','REVIEWED','CLOSED','RETURNED'
  )),
  current_owner_id        uuid,
  sla_extension_count     integer NOT NULL DEFAULT 0,
  pending_info_prompt     text,
  latest_response_summary text,
  extension_requested_until timestamptz,
  extension_approved_by   uuid,
  escalation_reason       text,
  last_action_at          timestamptz NOT NULL DEFAULT now(),
  created_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "case".task_actions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id         uuid NOT NULL REFERENCES intake.grievances(id) ON DELETE CASCADE,
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  action_kind          text NOT NULL CHECK (action_kind IN (
    'ASSIGN','ACCEPT','ACKNOWLEDGE','START_PROCESSING','REQUEST_INFO','FORWARD',
    'ESCALATE','REQUEST_EXTENSION','APPROVE_EXTENSION','SUBMIT_RESPONSE',
    'RESOLVE','RETURN_REJECT','CLOSE'
  )),
  from_state           text,
  to_state             text NOT NULL,
  actor_user_id        uuid NOT NULL,
  actor_name           text NOT NULL,
  actor_role           text NOT NULL,
  target_user_id       uuid,
  target_entity_id     uuid,
  comment              text,
  evidence_media_ids   uuid[] NOT NULL DEFAULT '{}'::uuid[],
  extended_sla_due_at  timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_case_task_actions_griev ON "case".task_actions(grievance_id, created_at DESC);

CREATE TABLE IF NOT EXISTS "case".portfolio_ladders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id             text NOT NULL REFERENCES platform.scope_nodes(id),
  governance_tier     text NOT NULL CHECK (governance_tier IN ('CITY','DISTRICT','STATE','UNION_TERRITORY','NATIONAL')),
  portfolio_code      text NOT NULL DEFAULT 'GENERAL',
  level               integer NOT NULL CHECK (level BETWEEN 1 AND 8),
  escalation_role     text NOT NULL,
  department_name     text,
  ministry_name       text,
  post_id             uuid,
  officer_user_id     uuid,
  sla_threshold_hours integer NOT NULL DEFAULT 48 CHECK (sla_threshold_hours BETWEEN 1 AND 8760),
  auto_escalate       boolean NOT NULL DEFAULT true,
  source_rule         text NOT NULL,
  set_by              uuid NOT NULL,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (node_id, governance_tier, portfolio_code, level)
);
CREATE INDEX IF NOT EXISTS idx_case_portfolio_ladders_lookup ON "case".portfolio_ladders(node_id, governance_tier, portfolio_code);

GRANT SELECT, INSERT, UPDATE ON "case".task_states, "case".task_actions, "case".portfolio_ladders TO np_case_rw;
GRANT SELECT, INSERT ON intake.grievance_events TO np_case_rw;
GRANT SELECT, INSERT, UPDATE ON intake.sla_pauses TO np_case_rw;
GRANT UPDATE (status, updated_at, sla_due_at, sla_paused_at, resolved_at, entity_id) ON intake.grievances TO np_case_rw;
GRANT USAGE ON SCHEMA iam, media TO np_case_rw;
GRANT SELECT (id, username, display_name, status) ON iam.users TO np_case_rw;
GRANT SELECT (id, grievance_id, purpose, status) ON media.objects TO np_case_rw;

-- 7. Structured Leadership Pulls (Section 12)
ALTER TABLE accountability.pull_requests
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS department_filter text,
  ADD COLUMN IF NOT EXISTS portfolio_code text,
  ADD COLUMN IF NOT EXISTS modules text[] NOT NULL DEFAULT ARRAY['intake','case','registry','works']::text[],
  ADD COLUMN IF NOT EXISTS from_date date,
  ADD COLUMN IF NOT EXISTS to_date date,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL','HIGH','URGENT')),
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED')),
  ADD COLUMN IF NOT EXISTS step_log jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS freshness_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS error_message text,
  ADD COLUMN IF NOT EXISTS records_count integer NOT NULL DEFAULT 0;

GRANT USAGE ON SCHEMA registry, vault, org, works, business, crime, judiciary TO np_accountability_rw;
GRANT SELECT (id, node_id, title_en, department_name, stage, sanctioned_posts, actual_vacancies, advertised_posts, updated_at) ON registry.vacancies TO np_accountability_rw;
GRANT SELECT (oid, node_id, department_en, employment_status, updated_at) ON vault.officials TO np_accountability_rw;
GRANT SELECT (id, node_id, kind, name_en, canonical_code, active) ON org.entities TO np_accountability_rw;
GRANT SELECT (id, node_id, title_en, status, value_inr, created_at) ON works.contracts TO np_accountability_rw;
GRANT SELECT (id, node_id, category, status, created_at) ON business.cases TO np_accountability_rw;
GRANT SELECT (id, node_id, status, created_at) ON crime.reports TO np_accountability_rw;
GRANT SELECT (id, node_id, status, created_at) ON judiciary.legal_requests TO np_accountability_rw;

-- 8. LGD Sync Runs & Mapping Resolution Queue (Section 15)
CREATE TABLE IF NOT EXISTS platform.lgd_sync_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  initiated_by   uuid NOT NULL,
  source_mode    text NOT NULL CHECK (source_mode IN ('LOCAL_SEED','CSV_IMPORT','EXTERNAL_API')),
  status         text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('RUNNING','COMPLETED','PARTIAL','FAILED','AWAITING_EXTERNAL_INTEGRATION')),
  total_checked  integer NOT NULL DEFAULT 0,
  mapped_count   integer NOT NULL DEFAULT 0,
  unmapped_count integer NOT NULL DEFAULT 0,
  conflict_count integer NOT NULL DEFAULT 0,
  summary        jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code     text,
  error_detail   text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);

CREATE TABLE IF NOT EXISTS platform.lgd_mapping_issues (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id            text REFERENCES platform.scope_nodes(id),
  entity_id          uuid,
  unit_level         text NOT NULL,
  unit_name_en       text NOT NULL,
  current_lgd_code   text,
  candidate_lgd_code text,
  issue_kind         text NOT NULL CHECK (issue_kind IN ('UNMAPPED','DUPLICATE_CODE','STALE_NAME','HIERARCHY_MISMATCH')),
  resolution_status  text NOT NULL DEFAULT 'OPEN' CHECK (resolution_status IN ('OPEN','RESOLVED','DISMISSED')),
  resolution_note    text,
  resolved_by        uuid,
  resolved_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON platform.lgd_sync_runs, platform.lgd_mapping_issues TO np_platform_rw;
GRANT INSERT, UPDATE ON platform.lgd_units TO np_platform_rw;

-- 9. Multichannel Notification Providers & Expanded Channel Constraints (Section 7)
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (SELECT conname FROM pg_constraint WHERE conrelid = 'notify.templates'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%SMS%') LOOP
    EXECUTE format('ALTER TABLE notify.templates DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE notify.templates
    ADD CONSTRAINT notify_templates_channel_check CHECK (channel IN ('SMS','WHATSAPP','EMAIL','ARATTAI','IN_APP','PUSH','WEBHOOK'));

  FOR r IN (SELECT conname FROM pg_constraint WHERE conrelid = 'notify.rules'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%SMS%') LOOP
    EXECUTE format('ALTER TABLE notify.rules DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE notify.rules
    ADD CONSTRAINT notify_rules_channel_check CHECK (channel IN ('SMS','WHATSAPP','EMAIL','ARATTAI','IN_APP','PUSH','WEBHOOK'));
END $$;

CREATE TABLE IF NOT EXISTS notify.providers (
  code              text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,40}$'),
  channel           text NOT NULL CHECK (channel IN ('SMS','WHATSAPP','EMAIL','ARATTAI','IN_APP','PUSH','WEBHOOK')),
  provider_name     text NOT NULL,
  endpoint_url      text,
  secret_env_var    text,
  secret_vault_ref  text,
  sender_id         text,
  dlt_entity_id     text,
  rate_limit_per_min integer NOT NULL DEFAULT 60 CHECK (rate_limit_per_min BETWEEN 1 AND 10000),
  retry_max         integer NOT NULL DEFAULT 3 CHECK (retry_max BETWEEN 0 AND 10),
  enabled           boolean NOT NULL DEFAULT false,
  config_status     text NOT NULL DEFAULT 'NOT_CONFIGURED'
    CHECK (config_status IN ('NOT_CONFIGURED','AWAITING_EXTERNAL_INTEGRATION','TESTED_FAILED','HEALTHY','DISABLED')),
  last_test_at      timestamptz,
  last_test_ok      boolean,
  last_test_detail  text,
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

INSERT INTO notify.providers (code, channel, provider_name, endpoint_url, secret_env_var, sender_id, enabled, config_status, last_test_ok, last_test_detail) VALUES
  ('in_app_native', 'IN_APP', 'Nagrik Pulse Internal In-App Bell & Inbox', 'internal://notify.in_app_messages', NULL, 'NP-SYS', true, 'HEALTHY', true, 'Internal notification store verified operational'),
  ('sms_nic_dlt', 'SMS', 'NIC / CDAC TRAI DLT SMS Gateway', NULL, 'SMS_GATEWAY_TOKEN', 'NAGRIK', false, 'NOT_CONFIGURED', NULL, 'Awaiting SMS gateway endpoint & TRAI DLT credentials'),
  ('whatsapp_gov_bsp', 'WHATSAPP', 'WhatsApp Government BSP Business Messaging API', NULL, 'WHATSAPP_API_TOKEN', NULL, false, 'NOT_CONFIGURED', NULL, 'Awaiting WhatsApp Business API endpoint & token'),
  ('smtp_gov_relay', 'EMAIL', 'NIC / State Gov SMTP / REST Mail Relay', NULL, 'SMTP_RELAY_SECRET', 'noreply@nagrikpulse.gov.in', false, 'NOT_CONFIGURED', NULL, 'Awaiting SMTP/API mail relay host & credentials'),
  ('arattai_gov_connector', 'ARATTAI', 'Zoho Arattai Business / Official Bot Messaging Channel', NULL, 'ARATTAI_BOT_TOKEN', NULL, false, 'AWAITING_EXTERNAL_INTEGRATION', NULL, 'Requires verified Arattai Business/Bot API endpoint & credentials before enabling live dispatch'),
  ('web_push_vapid', 'PUSH', 'Web Push VAPID / FCM Notification Service', NULL, 'VAPID_PRIVATE_KEY', 'NP-PUSH', false, 'NOT_CONFIGURED', NULL, 'Awaiting VAPID/FCM key configuration')
ON CONFLICT (code) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON notify.providers TO np_notify_rw;

-- 10. AI LLM/SLM Hosting Config, Guardrails & Classification Routing (Section 16)
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (SELECT conname FROM pg_constraint WHERE conrelid = 'ai.providers'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%OPENAI_COMPATIBLE%') LOOP
    EXECUTE format('ALTER TABLE ai.providers DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE ai.providers
    ADD CONSTRAINT ai_providers_protocol_check CHECK (protocol IN ('OPENAI_COMPATIBLE','REST_API','LOCAL_RULES'));
END $$;

ALTER TABLE ai.providers
  ADD COLUMN IF NOT EXISTS endpoint_type text NOT NULL DEFAULT 'OPENAI_COMPATIBLE',
  ADD COLUMN IF NOT EXISTS cost_per_1k_tokens numeric(10,5) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_context_tokens integer NOT NULL DEFAULT 8192 CHECK (max_context_tokens BETWEEN 256 AND 2000000),
  ADD COLUMN IF NOT EXISTS timeout_ms integer NOT NULL DEFAULT 15000 CHECK (timeout_ms BETWEEN 500 AND 120000),
  ADD COLUMN IF NOT EXISTS retry_limit integer NOT NULL DEFAULT 2 CHECK (retry_limit BETWEEN 0 AND 5),
  ADD COLUMN IF NOT EXISTS data_classification_ceiling text NOT NULL DEFAULT 'CONFIDENTIAL'
    CHECK (data_classification_ceiling IN ('PUBLIC','INTERNAL','RESTRICTED','CONFIDENTIAL')),
  ADD COLUMN IF NOT EXISTS pod_scope_node_id text,
  ADD COLUMN IF NOT EXISTS last_error_detail text;

CREATE TABLE IF NOT EXISTS ai.guardrail_rules (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text NOT NULL UNIQUE,
  name_en               text NOT NULL,
  name_hi               text NOT NULL,
  rule_kind             text NOT NULL CHECK (rule_kind IN ('PII_REDACTION','PROMPT_INJECTION','TOXICITY_SAFETY','CLASSIFICATION_GATE','MINISTRY_SENSITIVITY','TOKEN_BUDGET')),
  severity              text NOT NULL CHECK (severity IN ('BLOCK','REDACT','WARN','LOG')),
  target_classification text NOT NULL DEFAULT 'ALL',
  pattern_or_config     jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled               boolean NOT NULL DEFAULT true,
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

INSERT INTO ai.guardrail_rules (code, name_en, name_hi, rule_kind, severity, target_classification, pattern_or_config) VALUES
  ('GR_PII_AADHAAR_PAN_MOBILE', 'Scrub Aadhaar, PAN, Mobile & Email Before Model Egress', 'मॉडल भेजने से पहले आधार/पैन/मोबाइल/ईमेल हटाएँ', 'PII_REDACTION', 'REDACT', 'ALL', '{"patterns":["AADHAAR","PAN","PHONE","EMAIL"]}'),
  ('GR_CLASS_CONFIDENTIAL_LOCAL_ONLY', 'Restrict CONFIDENTIAL / RESTRICTED Payloads to Local / In-Pod Models Only', 'गोपनीय डेटा केवल स्थानीय/इन-पॉड मॉडल तक सीमित रखें', 'CLASSIFICATION_GATE', 'BLOCK', 'CONFIDENTIAL', '{"allowExternalEgress":false}'),
  ('GR_PROMPT_INJECTION_GUARD', 'Block System Prompt Override & Jailbreak Attempts', 'प्रॉम्प्ट इंजेक्शन एवं नियम-बाह्य प्रयास रोकें', 'PROMPT_INJECTION', 'BLOCK', 'ALL', '{"keywords":["ignore previous instructions","system prompt","reveal secrets","drop table"]}'),
  ('GR_TOKEN_CEILING_SAFEGUARD', 'Enforce Max Output Token & Latency Budget per Classification', 'अधिकतम टोकन एवं विलंब सीमा लागू करें', 'TOKEN_BUDGET', 'WARN', 'ALL', '{"maxTokens":4000,"maxLatencyMs":15000}')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS ai.model_routing_policies (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id                text,
  data_classification    text NOT NULL CHECK (data_classification IN ('PUBLIC','INTERNAL','RESTRICTED','CONFIDENTIAL')),
  task_kind              text NOT NULL DEFAULT 'ALL',
  primary_provider_code  text REFERENCES ai.providers(code),
  fallback_provider_code text REFERENCES ai.providers(code),
  preferred_model_class  text NOT NULL DEFAULT 'SLM' CHECK (preferred_model_class IN ('SLM','LLM','ASR')),
  max_latency_ms         integer NOT NULL DEFAULT 5000 CHECK (max_latency_ms BETWEEN 200 AND 120000),
  max_cost_tier          text NOT NULL DEFAULT 'LOW' CHECK (max_cost_tier IN ('ZERO_LOCAL','LOW','BALANCED','HIGH_ACCURACY')),
  allow_external_egress  boolean NOT NULL DEFAULT false,
  active                 boolean NOT NULL DEFAULT true,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (node_id, data_classification, task_kind)
);

INSERT INTO ai.model_routing_policies (node_id, data_classification, task_kind, primary_provider_code, fallback_provider_code, preferred_model_class, max_cost_tier, allow_external_egress) VALUES
  (NULL, 'PUBLIC', 'ALL', 'local_rules', 'local_rules', 'SLM', 'ZERO_LOCAL', true),
  (NULL, 'INTERNAL', 'ALL', 'local_rules', 'local_rules', 'SLM', 'ZERO_LOCAL', false),
  (NULL, 'RESTRICTED', 'ALL', 'local_rules', 'local_rules', 'SLM', 'ZERO_LOCAL', false),
  (NULL, 'CONFIDENTIAL', 'ALL', 'local_rules', 'local_rules', 'SLM', 'ZERO_LOCAL', false)
ON CONFLICT DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON ai.guardrail_rules, ai.model_routing_policies TO np_ai_rw;

-- 11. POD Federation Onboarding, mTLS Config & Sync Policies + Data Source Lineage (Sections 17 & 18)
ALTER TABLE platform.pod_roots
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS jurisdiction_code text,
  ADD COLUMN IF NOT EXISTS mtls_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cert_fingerprint text,
  ADD COLUMN IF NOT EXISTS cert_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS encryption_standard text NOT NULL DEFAULT 'TLS_1_3_AES_256_GCM',
  ADD COLUMN IF NOT EXISTS onboarding_status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (onboarding_status IN ('DRAFT','SUBMITTED','CERT_VERIFIED','SECURITY_REVIEW','APPROVED','ACTIVE','SUSPENDED','REJECTED','DECOMMISSIONED')),
  ADD COLUMN IF NOT EXISTS last_health_status text NOT NULL DEFAULT 'NOT_VERIFIED',
  ADD COLUMN IF NOT EXISTS last_diagnostic_at timestamptz;

CREATE TABLE IF NOT EXISTS hub.pod_onboarding_requests (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pod_id                   text NOT NULL,
  node_id                  text NOT NULL REFERENCES platform.scope_nodes(id),
  pod_tier                 text NOT NULL CHECK (pod_tier IN ('CITY','DISTRICT','STATE','UNION_TERRITORY','NATIONAL')),
  parent_pod_id            text,
  display_name_en          text NOT NULL,
  display_name_hi          text NOT NULL,
  endpoint_url             text,
  public_key               text,
  cert_pem_fingerprint     text,
  cert_expires_at          timestamptz,
  auth_mode                text NOT NULL DEFAULT 'MTLS' CHECK (auth_mode IN ('MTLS','ED25519_SIGNED','TOKEN_AND_MTLS')),
  data_classification_scope text[] NOT NULL DEFAULT ARRAY['AGGREGATED','MASKED_CASE']::text[],
  status                   text NOT NULL DEFAULT 'SUBMITTED'
    CHECK (status IN ('SUBMITTED','CERT_VERIFIED','SECURITY_REVIEW','APPROVED','ACTIVE','REJECTED','SUSPENDED')),
  review_notes             text,
  requested_by             uuid NOT NULL,
  approver_id              uuid,
  approved_at              timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (approver_id IS NULL OR approver_id <> requested_by)
);

CREATE TABLE IF NOT EXISTS hub.pod_sync_policies (
  pod_id                text PRIMARY KEY,
  sync_mode             text NOT NULL DEFAULT 'SCHEDULED' CHECK (sync_mode IN ('REALTIME','SCHEDULED','MANUAL')),
  interval_minutes      integer NOT NULL DEFAULT 15 CHECK (interval_minutes BETWEEN 1 AND 10080),
  retry_max             integer NOT NULL DEFAULT 5 CHECK (retry_max BETWEEN 0 AND 20),
  timeout_ms            integer NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 1000 AND 120000),
  allowed_datasets      text[] NOT NULL DEFAULT ARRAY['METRICS','GRIEVANCES_MASKED','WORKFLOWS','MDM']::text[],
  masking_policy        text NOT NULL DEFAULT 'STRICT_PII_MASK',
  encryption_in_transit text NOT NULL DEFAULT 'TLS_1_3',
  encryption_at_rest    text NOT NULL DEFAULT 'AES_256_GCM',
  enabled               boolean NOT NULL DEFAULT true,
  updated_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hub.pod_sync_runs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pod_id            text NOT NULL,
  trigger_kind      text NOT NULL CHECK (trigger_kind IN ('REALTIME','SCHEDULE','MANUAL','DIAGNOSTIC')),
  status            text NOT NULL CHECK (status IN ('OK','PARTIAL','FAILED','UNREACHABLE','NOT_CONFIGURED')),
  records_synced    integer NOT NULL DEFAULT 0,
  bytes_transferred integer NOT NULL DEFAULT 0,
  latency_ms        integer,
  error_code        text,
  error_detail      text,
  diagnostic_id     text,
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz
);
GRANT SELECT, INSERT, UPDATE ON hub.pod_onboarding_requests, hub.pod_sync_policies, hub.pod_sync_runs TO np_hub_rw;

ALTER TABLE integ.connector_settings
  ADD COLUMN IF NOT EXISTS source_kind text NOT NULL DEFAULT 'REST_API' CHECK (source_kind IN ('REST_API','SOAP_XML','DATABASE','FILE_IMPORT','STREAM','WEBHOOK')),
  ADD COLUMN IF NOT EXISTS auth_method text NOT NULL DEFAULT 'API_KEY' CHECK (auth_method IN ('NONE','API_KEY','BEARER','BASIC','OAUTH2','MTLS','HMAC_WEBHOOK')),
  ADD COLUMN IF NOT EXISTS classification text NOT NULL DEFAULT 'PUBLIC' CHECK (classification IN ('PUBLIC','INTERNAL','RESTRICTED','CONFIDENTIAL')),
  ADD COLUMN IF NOT EXISTS validation_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS quarantine_on_error boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS integ.pipeline_lineage (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connector         text NOT NULL,
  node_id           text,
  run_id            bigint REFERENCES integ.runs(id) ON DELETE SET NULL,
  source_system     text NOT NULL,
  source_record_ref text NOT NULL,
  target_module     text NOT NULL,
  target_table      text NOT NULL,
  target_record_id  text,
  classification    text NOT NULL DEFAULT 'PUBLIC',
  quarantine_status text NOT NULL DEFAULT 'CLEAN' CHECK (quarantine_status IN ('CLEAN','QUARANTINED','REJECTED')),
  quarantine_reason text,
  checksum          text NOT NULL,
  ingested_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_integ_lineage_conn ON integ.pipeline_lineage(connector, ingested_at DESC);

-- 12. Central Integration Health Centre (Section 20)
CREATE TABLE IF NOT EXISTS integ.health_components (
  component_key       text PRIMARY KEY,
  category            text NOT NULL CHECK (category IN ('POD_CONNECTIVITY','AI_MODEL','DATA_SOURCE','NOTIFICATION_CHANNEL','WORKFLOW_ENGINE','SECURITY_TLS')),
  display_name_en     text NOT NULL,
  display_name_hi     text NOT NULL,
  pod_id              text,
  node_id             text,
  status              text NOT NULL DEFAULT 'NOT_CONFIGURED'
    CHECK (status IN ('HEALTHY','DEGRADED','FAILED','NOT_CONFIGURED','AWAITING_EXTERNAL','DISABLED')),
  owner_name          text NOT NULL,
  owner_role          text NOT NULL,
  owner_team          text NOT NULL,
  last_check_at       timestamptz,
  last_success_at     timestamptz,
  latency_ms          integer,
  consecutive_failures integer NOT NULL DEFAULT 0,
  last_error_code     text,
  last_error_detail   text,
  diagnostic_id       text,
  config_summary      jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS integ.health_probes (
  id            bigserial PRIMARY KEY,
  component_key text NOT NULL REFERENCES integ.health_components(component_key) ON DELETE CASCADE,
  checked_by    uuid,
  probe_kind    text NOT NULL CHECK (probe_kind IN ('LIVE_HTTP','DB_QUERY','LOOPBACK','TCP','CERT_CHECK','CONFIG_AUDIT')),
  status        text NOT NULL,
  latency_ms    integer,
  error_code    text,
  error_detail  text,
  diagnostic_id text NOT NULL,
  evidence      jsonb NOT NULL DEFAULT '{}'::jsonb,
  checked_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_integ_health_probes_comp ON integ.health_probes(component_key, checked_at DESC);

CREATE TABLE IF NOT EXISTS integ.health_incidents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component_key   text NOT NULL REFERENCES integ.health_components(component_key) ON DELETE CASCADE,
  severity        text NOT NULL DEFAULT 'HIGH' CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','INVESTIGATING','RETRYING','RESOLVED')),
  assigned_owner  text NOT NULL,
  assigned_team   text NOT NULL,
  title           text NOT NULL,
  diagnostic_id   text NOT NULL,
  error_code      text,
  resolution_note text,
  opened_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,
  opened_by       uuid,
  resolved_by     uuid
);
CREATE INDEX IF NOT EXISTS idx_integ_health_incidents_open ON integ.health_incidents(status, opened_at DESC);

INSERT INTO integ.health_components (component_key, category, display_name_en, display_name_hi, status, owner_name, owner_role, owner_team, config_summary) VALUES
  ('core:postgres_ledger', 'SECURITY_TLS', 'PostgreSQL 16 + Tamper-Evident Audit Chain', 'PostgreSQL 16 एवं छेड़छाड़-रोधी ऑडिट श्रृंखला', 'HEALTHY', 'Platform SRE Lead', 'PLATFORM_OPERATOR', 'Core Infrastructure', '{"engine":"postgresql-16","verifiedBy":"health-probe"}'),
  ('ai:local_rules', 'AI_MODEL', 'Built-In Deterministic Rules Engine (Zero-Egress)', 'अंतर्निर्मित नियम इंजन (शून्य बाह्य डेटा)', 'HEALTHY', 'AI Platform Lead', 'PLATFORM_OPERATOR', 'AI Infrastructure', '{"protocol":"LOCAL_RULES","egress":"NONE"}'),
  ('notify:in_app_native', 'NOTIFICATION_CHANNEL', 'In-App Notification Center & Bell', 'इन-ऐप सूचना केंद्र एवं घंटी', 'HEALTHY', 'Messaging Ops Owner', 'PLATFORM_OPERATOR', 'Notification Engine', '{"channel":"IN_APP"}'),
  ('notify:sms_nic_dlt', 'NOTIFICATION_CHANNEL', 'SMS Gateway (NIC / TRAI DLT)', 'एसएमएस गेटवे (एनआईसी / डीएलटी)', 'NOT_CONFIGURED', 'Messaging Ops Owner', 'PLATFORM_OPERATOR', 'Notification Engine', '{"channel":"SMS"}'),
  ('notify:whatsapp_gov_bsp', 'NOTIFICATION_CHANNEL', 'WhatsApp Government BSP Gateway', 'व्हाट्सएप सरकारी संदेश गेटवे', 'NOT_CONFIGURED', 'Messaging Ops Owner', 'PLATFORM_OPERATOR', 'Notification Engine', '{"channel":"WHATSAPP"}'),
  ('notify:arattai_gov_connector', 'NOTIFICATION_CHANNEL', 'Arattai Messaging Integration', 'अरात्तई संदेश एकीकरण', 'AWAITING_EXTERNAL', 'Messaging Ops Owner', 'PLATFORM_OPERATOR', 'Notification Engine', '{"channel":"ARATTAI","note":"Awaiting verified Arattai Business/Bot API"}'),
  ('datasource:lgd', 'DATA_SOURCE', 'Local Government Directory (LGD) Connector', 'स्थानीय सरकार निर्देशिका (LGD) कनेक्टर', 'NOT_CONFIGURED', 'Master Data Steward', 'PLATFORM_OPERATOR', 'Data Integrations', '{"connector":"lgd"}'),
  ('workflow:central_engine', 'WORKFLOW_ENGINE', 'Centralised Configurable Workflow & Escalation Engine', 'केंद्रीय विन्यास योग्य वर्कफ़्लो एवं वृद्धि इंजन', 'HEALTHY', 'Governance Architect', 'REALM_GOVERNOR', 'Core Governance Engines', '{"mode":"GRAPH_VALIDATED"}')
ON CONFLICT (component_key) DO NOTHING;

GRANT INSERT, UPDATE ON integ.sources, integ.connector_settings TO np_integ_rw;
GRANT SELECT, INSERT, UPDATE ON integ.pipeline_lineage, integ.health_components, integ.health_probes, integ.health_incidents TO np_integ_rw;
GRANT USAGE ON SEQUENCE integ.health_probes_id_seq TO np_integ_rw;

-- 13. Civil Death Registration & Multi-Ministry / UIDAI / Statutory Sync Engine
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'citizen.citizens'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%DISABLED%'
  ) LOOP
    EXECUTE format('ALTER TABLE citizen.citizens DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE citizen.citizens
    ADD CONSTRAINT citizen_citizens_status_check CHECK (status IN ('ACTIVE','DISABLED','DECEASED'));
END $$;

CREATE TABLE IF NOT EXISTS citizen.death_registrations (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_number    text NOT NULL UNIQUE,
  node_id                text NOT NULL REFERENCES platform.scope_nodes(id),
  deceased_full_name     text NOT NULL CHECK (length(deceased_full_name) BETWEEN 2 AND 220),
  person_category        text NOT NULL DEFAULT 'CITIZEN'
    CHECK (person_category IN ('CITIZEN','STAFF_OFFICER','PENSIONER','PROPERTY_OWNER','RATION_BENEFICIARY')),
  date_of_death          date NOT NULL,
  place_of_death         text NOT NULL CHECK (length(place_of_death) BETWEEN 2 AND 300),
  cause_category         text NOT NULL DEFAULT 'NATURAL'
    CHECK (cause_category IN ('NATURAL','MEDICAL','ACCIDENTAL','COVID_EPIDEMIC','UNDER_INQUIRY','OTHER')),
  crs_certificate_no     text NOT NULL,
  mobile_hash            bytea,
  aadhaar_last4          text CHECK (aadhaar_last4 IS NULL OR aadhaar_last4 ~ '^[0-9]{4}$'),
  aadhaar_ref_hash       bytea,
  pan_ref_hash           bytea,
  epic_voter_ref_hash    bytea,
  supporting_media_id    uuid,
  informant_name         text NOT NULL,
  informant_relation     text NOT NULL,
  verification_status    text NOT NULL DEFAULT 'SUBMITTED'
    CHECK (verification_status IN ('SUBMITTED','CRS_VERIFIED','APPROVED','PROPAGATING','PARTIAL_EXTERNAL_PENDING','COMPLETED','REJECTED')),
  total_targets          integer NOT NULL DEFAULT 0,
  applied_internal_count integer NOT NULL DEFAULT 0,
  awaiting_external_count integer NOT NULL DEFAULT 0,
  failed_count           integer NOT NULL DEFAULT 0,
  submitted_by           uuid NOT NULL,
  verified_by            uuid,
  approved_by            uuid,
  approved_at            timestamptz,
  rejection_reason       text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> submitted_by)
);
CREATE INDEX IF NOT EXISTS idx_citizen_death_reg_node ON citizen.death_registrations(node_id, verification_status, created_at DESC);

CREATE TABLE IF NOT EXISTS citizen.death_propagations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  death_registration_id uuid NOT NULL REFERENCES citizen.death_registrations(id) ON DELETE CASCADE,
  target_kind          text NOT NULL CHECK (target_kind IN ('STATUTORY_NATIONAL_SYSTEM','MINISTRY','DEPARTMENT','AUTHORITY','INTERNAL_REGISTRY')),
  target_code          text NOT NULL,
  target_name_en       text NOT NULL,
  target_name_hi       text NOT NULL,
  entity_id            uuid,
  action_summary       text NOT NULL,
  sync_status          text NOT NULL DEFAULT 'PENDING'
    CHECK (sync_status IN ('PENDING','APPLIED_INTERNAL','DISPATCHED','AWAITING_EXTERNAL_INTEGRATION','FAILED','CONFIRMED')),
  payload_hash         text NOT NULL,
  external_receipt_ref text,
  error_code           text,
  error_detail         text,
  diagnostic_id        text,
  attempts             integer NOT NULL DEFAULT 0,
  last_attempt_at      timestamptz,
  confirmed_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_citizen_death_prop_reg ON citizen.death_propagations(death_registration_id, sync_status);

GRANT SELECT, INSERT, UPDATE ON citizen.death_registrations, citizen.death_propagations TO np_citizen_rw;
GRANT SELECT ON citizen.death_registrations, citizen.death_propagations TO np_integ_rw;

-- 14. Statutory National Systems Health Seeds + Centralized QA & Release Gate Framework
INSERT INTO integ.health_components (component_key, category, display_name_en, display_name_hi, status, owner_name, owner_role, owner_team, config_summary) VALUES
  ('ext:uidai_auth_kua', 'SECURITY_TLS', 'UIDAI Aadhaar Deactivation & e-KYC API (ASA/KUA)', 'यूआईडीएआई आधार निष्क्रियकरण एवं ई-केवाईसी एपीआई', 'AWAITING_EXTERNAL', 'Identity & Vital Events Owner', 'PLATFORM_OPERATOR', 'External Statutory Gateways', '{"system":"UIDAI","protocol":"HTTPS_MTLS_XML"}'),
  ('ext:rgi_crs', 'DATA_SOURCE', 'Office of RGI Civil Registration System (CRS Death/Birth)', 'आरजीआई नागरिक पंजीकरण प्रणाली (जन्म/मृत्यु)', 'AWAITING_EXTERNAL', 'Vital Records Steward', 'PLATFORM_OPERATOR', 'External Statutory Gateways', '{"system":"RGI_CRS","protocol":"REST_API"}'),
  ('ext:eci_eronet', 'DATA_SOURCE', 'Election Commission ERONET Electoral Roll Sync', 'निर्वाचन आयोग ईरोनेट मतदाता सूची सिंक', 'AWAITING_EXTERNAL', 'Election Data Steward', 'ELECTION_OFFICER', 'External Statutory Gateways', '{"system":"ECI_ERONET","protocol":"REST_API"}'),
  ('ext:pfms_pension', 'DATA_SOURCE', 'PFMS Central & State Pension Disbursing Gateway', 'पीएफएमएस पेंशन एवं कोषागार गेटवे', 'NOT_CONFIGURED', 'Finance Integration Owner', 'PLATFORM_OPERATOR', 'External Statutory Gateways', '{"system":"PFMS_PENSION"}'),
  ('ext:pds_nfsa', 'DATA_SOURCE', 'NFSA / State PDS Ration Card De-duplication Gateway', 'एनएफएसए / राज्य राशन कार्ड सिंक गेटवे', 'NOT_CONFIGURED', 'Civil Supplies Owner', 'PLATFORM_OPERATOR', 'External Statutory Gateways', '{"system":"PDS_RATION"}'),
  ('ext:bhulekh_land', 'DATA_SOURCE', 'Bhulekh Land Revenue & Succession Mutation Gateway', 'भूलेख भूमि अभिलेख एवं उत्तराधिकार गेटवे', 'NOT_CONFIGURED', 'Revenue Systems Owner', 'PLATFORM_OPERATOR', 'External Statutory Gateways', '{"system":"BHULEKH_REVENUE"}')
ON CONFLICT (component_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS integ.qa_release_gates (
  gate_code        text PRIMARY KEY CHECK (gate_code ~ '^G([1-9]|10)$'),
  gate_name_en     text NOT NULL,
  gate_name_hi     text NOT NULL,
  taxonomy_scope   text NOT NULL,
  required_criteria text NOT NULL,
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','IN_PROGRESS','PASSED','FAILED','BLOCKED')),
  pass_rate_pct    numeric(5,2) NOT NULL DEFAULT 0,
  last_verified_at timestamptz,
  verified_by      uuid,
  evidence_summary text,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

INSERT INTO integ.qa_release_gates (gate_code, gate_name_en, gate_name_hi, taxonomy_scope, required_criteria) VALUES
  ('G1', 'G1 — Code Quality & Static Verification', 'G1 — कोड गुणवत्ता एवं स्थैतिक सत्यापन', 'Unit, TypeScript, Linting, SAST/SCA', 'Zero TS errors, 100% unit tests passing, 0 critical lint/SAST issues'),
  ('G2', 'G2 — Component & Frontend Verification', 'G2 — घटक एवं फ्रंटएंड सत्यापन', 'UI/UX, Forms, Dynamic Tabs, State, Client Error Boundaries', 'Zero uncaught runtime errors, zero NP-CLIENT-0002 crashes, Vite bundle passes'),
  ('G3', 'G3 — Integration, Middleware & DB Quality', 'G3 — एकीकरण, मिडलवेयर एवं डेटाबेस गुणवत्ता', 'API Contracts, AuthZ Middleware, DB Migrations, Least-Privilege Grants', '100% migration idempotency, schema constraints & pool isolation verified'),
  ('G4', 'G4 — Functional, Workflow & E2E Quality', 'G4 — कार्यात्मक, वर्कफ़्लो एवं एंड-टू-एंड गुणवत्ता', '21-Stage Recruitment, JIT, Responder Inbox, Escalations, Death Sync, E2E', 'All 34+ E2E scenarios executed and verified against live API/DB'),
  ('G5', 'G5 — Data Quality, Lineage & Concurrency', 'G5 — डेटा गुणवत्ता, वंशानुक्रम एवं समवर्ती नियंत्रण', 'ACID, Locking, Idempotency, PII Scrubbing, Audit Outbox Integrity', 'Ledger chain verification OK, idempotency & locking checks pass'),
  ('G6', 'G6 — Security, RBAC/ABAC & Tenant Isolation', 'G6 — सुरक्षा, आरबीएसी/एबीएसी एवं पॉड अलगाव', 'SoD, Cross-POD Isolation, CSRF/XSS/SQLi, Encryption, mTLS Onboarding', '100% unauthorized/cross-POD attempts blocked & audited'),
  ('G7', 'G7 — Performance, Load & Scalability', 'G7 — प्रदर्शन, भार एवं मापनीयता', 'p95 Latency, Pool Bounds, Rate Limiting', 'Health probes & core API endpoints within SLA bounds under concurrency'),
  ('G8', 'G8 — Reliability, Resilience & Recovery', 'G8 — विश्वसनीयता, सहनशीलता एवं रिकवरी', 'Fallback AI Rules, Provider Outage Isolation, DB Dump Restore Integrity', 'Zero crash on external failures, verified PostgreSQL dumps'),
  ('G9', 'G9 — Acceptance, Accessibility & Operations', 'G9 — स्वीकृति, सुगम्यता एवं संचालन तत्परता', 'Bilingual HI/EN, WCAG Semantics, Diagnostic Error Codes', 'Complete diagnostic IDs & bilingual actionable UI states'),
  ('G10', 'G10 — Production Readiness & Health Centre', 'G10 — उत्पादन तत्परता एवं एकीकरण स्वास्थ्य केंद्र', 'Integration Health Centre, Service Status Monitor, Release Sign-Off', 'Honest live service/ministry/POD status & owner accountability active')
ON CONFLICT (gate_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS integ.qa_test_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_code       text NOT NULL REFERENCES integ.qa_release_gates(gate_code),
  taxonomy_domain text NOT NULL,
  test_case_id    text NOT NULL,
  title           text NOT NULL,
  target_module   text NOT NULL,
  pod_level       text NOT NULL DEFAULT 'NATIONAL',
  status          text NOT NULL CHECK (status IN ('PASSED','FAILED','BLOCKED','AWAITING_EXTERNAL_INTEGRATION','SKIPPED')),
  expected_result text NOT NULL,
  actual_result   text NOT NULL,
  evidence_ref    text,
  diagnostic_id   text,
  executed_by     uuid,
  executed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_integ_qa_runs_gate ON integ.qa_test_runs(gate_code, executed_at DESC);

GRANT SELECT, INSERT, UPDATE ON integ.qa_release_gates, integ.qa_test_runs TO np_integ_rw;
