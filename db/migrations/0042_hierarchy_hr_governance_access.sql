-- ============================================================================
-- Migration 0042:
--   1. Expandable Administrative Hierarchy (Union Territory, Division, City,
--      Municipality, Historical Lineage, Office/Post Links, Archive Flags)
--   2. Hierarchical LEGO Metadata, Child POD Overrides, Config Change Ledger
--   3. Policy Simulator Persistence & Outcome Tracking
--   4. Governance Registry & Versioned Administrative Instruments
--   5. Retention Legal Holds, Dual-Control Disposal Approvals & DSR Eradication
--   6. Officer Lifecycle Extensions & Full Vacancy Management Pipeline
--   7. Political Party Cadre, Assisted Agents & Representative Desk Enhancements
--   8. Civic Oversight Councils (Attendance, Quorum Enforcement, Decisions, Actions)
--   9. ABAC User Attributes, Delegations, JIT Emergency Access & Approval Register
--  10. Jansunwai Structured Date/Time Slot Scheduling & Reschedule History
-- ============================================================================

-- 1. Expandable Administrative Hierarchy & Historical Lineage
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'platform.scope_nodes'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%NATION%'
  ) LOOP
    EXECUTE format('ALTER TABLE platform.scope_nodes DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE platform.scope_nodes
    ADD CONSTRAINT scope_nodes_level_check CHECK (level IN (
      'NATION','STATE','UNION_TERRITORY','DIVISION','DISTRICT','CITY','MUNICIPALITY',
      'SUBDISTRICT','BLOCK','GRAM_PANCHAYAT','URBAN_BODY','AUTHORITY','WARD','VILLAGE'
    ));

  FOR r IN (
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'platform.lgd_units'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%STATE%'
  ) LOOP
    EXECUTE format('ALTER TABLE platform.lgd_units DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE platform.lgd_units
    ADD CONSTRAINT lgd_units_level_check CHECK (level IN (
      'STATE','UNION_TERRITORY','DIVISION','DISTRICT','CITY','MUNICIPALITY',
      'SUBDISTRICT','BLOCK','GRAM_PANCHAYAT','URBAN_BODY','AUTHORITY','WARD','VILLAGE'
    ));
END $$;

ALTER TABLE platform.scope_nodes
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_reason text,
  ADD COLUMN IF NOT EXISTS replaced_by_node_id text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS platform.hierarchy_history (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_kind   text NOT NULL CHECK (entity_kind IN ('SCOPE_NODE','ORG_ENTITY','OFFICE','POST','SERVICE','LOCALITY','CLASSIFICATION')),
  entity_id     text NOT NULL,
  node_id       text NOT NULL REFERENCES platform.scope_nodes(id),
  action        text NOT NULL CHECK (action IN ('CREATED','UPDATED','DEACTIVATED','REACTIVATED','ARCHIVED','REASSIGNED')),
  previous_data jsonb,
  new_data      jsonb,
  reason        text,
  actor_id      uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hierarchy_history_node ON platform.hierarchy_history(node_id, created_at DESC);
GRANT SELECT, INSERT ON platform.hierarchy_history TO np_platform_rw, np_org_rw, np_registry_rw;

ALTER TABLE org.entities
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS org_entities_unique_active_name
  ON org.entities (node_id, kind, lower(name_en)) WHERE active = true AND archived_at IS NULL;

ALTER TABLE registry.offices
  ADD COLUMN IF NOT EXISTS entity_id uuid REFERENCES org.entities(id),
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

ALTER TABLE registry.posts
  ADD COLUMN IF NOT EXISTS parent_post_id uuid REFERENCES registry.posts(id),
  ADD COLUMN IF NOT EXISTS sanctioned_strength integer NOT NULL DEFAULT 1 CHECK (sanctioned_strength >= 1),
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'REGULAR';

ALTER TABLE registry.localities
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

GRANT SELECT (id, node_id, name_en, name_hi, kind, active) ON org.entities TO np_registry_rw;
GRANT SELECT, INSERT, UPDATE ON platform.classification_axes, platform.classification_values TO np_platform_rw;
GRANT INSERT, UPDATE ON registry.localities TO np_registry_rw;

-- 2. Hierarchical LEGO Blocks, Mandates, Overrides & POD Config Change Ledger
ALTER TABLE platform.module_settings
  ADD COLUMN IF NOT EXISTS mandated boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS override_parent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS override_reason text,
  ADD COLUMN IF NOT EXISTS updated_by uuid,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE platform.feature_settings
  ADD COLUMN IF NOT EXISTS mandated boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS override_parent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS override_reason text,
  ADD COLUMN IF NOT EXISTS updated_by uuid,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS platform.lego_blocks (
  module_id          text PRIMARY KEY REFERENCES platform.modules(id),
  category           text NOT NULL DEFAULT 'CORE',
  description_en     text NOT NULL DEFAULT '',
  description_hi     text NOT NULL DEFAULT '',
  supported_levels   text[] NOT NULL DEFAULT ARRAY['CITY','DISTRICT','STATE','UNION_TERRITORY','NATIONAL']::text[],
  api_deps           text[] NOT NULL DEFAULT '{}'::text[],
  db_deps            text[] NOT NULL DEFAULT '{}'::text[],
  config_schema      jsonb NOT NULL DEFAULT '{}'::jsonb,
  default_config     jsonb NOT NULL DEFAULT '{}'::jsonb,
  compatibility      jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_requirements text[] NOT NULL DEFAULT '{}'::text[],
  deployment_status  text NOT NULL DEFAULT 'ACTIVE' CHECK (deployment_status IN ('ACTIVE','STAGED','DEPRECATED')),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON platform.lego_blocks TO np_platform_rw;
GRANT SELECT ON platform.lego_blocks TO PUBLIC;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (SELECT conname FROM pg_constraint WHERE conrelid = 'platform.pod_roots'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%pod_tier%') LOOP
    EXECUTE format('ALTER TABLE platform.pod_roots DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE platform.pod_roots
    ADD CONSTRAINT pod_roots_pod_tier_check CHECK (pod_tier IN ('CITY','DISTRICT','STATE','UNION_TERRITORY','NATIONAL'));

  FOR r IN (SELECT conname FROM pg_constraint WHERE conrelid = 'hub.pod_roster'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%pod_tier%') LOOP
    EXECUTE format('ALTER TABLE hub.pod_roster DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE hub.pod_roster
    ADD CONSTRAINT pod_roster_pod_tier_check CHECK (pod_tier IN ('CITY','DISTRICT','STATE','UNION_TERRITORY','NATIONAL'));

  FOR r IN (SELECT conname FROM pg_constraint WHERE conrelid = 'hub.pod_collections'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%governance_level%') LOOP
    EXECUTE format('ALTER TABLE hub.pod_collections DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE hub.pod_collections
    ADD CONSTRAINT pod_collections_governance_level_check CHECK (governance_level IN ('CITY','DISTRICT','STATE','UNION_TERRITORY','NATIONAL'));
END $$;

ALTER TABLE platform.pod_roots
  ADD COLUMN IF NOT EXISTS config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS config_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS mandated_features text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS last_sync_at timestamptz;

ALTER TABLE hub.pod_roster
  ADD COLUMN IF NOT EXISTS config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS config_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS mandated_features text[] NOT NULL DEFAULT '{}'::text[];

CREATE TABLE IF NOT EXISTS platform.config_changes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pod_id         text,
  node_id        text NOT NULL REFERENCES platform.scope_nodes(id),
  config_scope   text NOT NULL CHECK (config_scope IN ('GLOBAL','NATIONAL','STATE','UT','CITY','DEPARTMENT','MODULE','USER')),
  config_key     text NOT NULL,
  previous_value jsonb,
  new_value      jsonb NOT NULL,
  version        integer NOT NULL DEFAULT 1,
  rollback_of    uuid REFERENCES platform.config_changes(id),
  reason         text NOT NULL,
  author_id      uuid NOT NULL,
  approver_id    uuid,
  effective_at   timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_config_changes_node ON platform.config_changes(node_id, created_at DESC);
GRANT SELECT, INSERT ON platform.config_changes TO np_platform_rw;

-- 3. Policy Simulator Persistence & Outcome Comparison
CREATE TABLE IF NOT EXISTS platform.simulations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  title                text NOT NULL CHECK (length(title) BETWEEN 3 AND 240),
  cr_kind              text NOT NULL,
  payload              jsonb NOT NULL,
  objectives           text,
  stakeholders         text[] NOT NULL DEFAULT '{}'::text[],
  financial_impact_inr numeric(16,2) NOT NULL DEFAULT 0,
  feasibility_score    numeric(4,2) NOT NULL DEFAULT 75.00,
  risk_level           text NOT NULL DEFAULT 'MEDIUM' CHECK (risk_level IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  timeline_days        integer NOT NULL DEFAULT 30 CHECK (timeline_days BETWEEN 1 AND 3650),
  impact_summary       jsonb NOT NULL DEFAULT '{}'::jsonb,
  projected_outcomes   jsonb NOT NULL DEFAULT '{}'::jsonb,
  actual_outcomes      jsonb,
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','REVIEWED','APPROVED','IMPLEMENTED','ARCHIVED')),
  supporting_media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  created_by           uuid NOT NULL,
  approved_by          uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_platform_simulations_node ON platform.simulations(node_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON platform.simulations TO np_platform_rw;

-- 4. Governance Registry (Centralized Policies, Rules, Circulars, Notifications & Versions)
CREATE TABLE IF NOT EXISTS gov.registry_items (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  item_kind            text NOT NULL CHECK (item_kind IN ('POLICY','RULE','REGULATION','ORDER','CIRCULAR','NOTIFICATION','SCHEME','DECISION')),
  code                 text NOT NULL UNIQUE,
  title_en             text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 260),
  title_hi             text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 260),
  summary              text NOT NULL CHECK (length(summary) BETWEEN 5 AND 4000),
  entity_id            uuid,
  department_name      text NOT NULL DEFAULT 'General Administration',
  applicable_levels    text[] NOT NULL DEFAULT ARRAY['DISTRICT']::text[],
  status               text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT','ACTIVE','UNDER_REVIEW','SUPERSEDED','ARCHIVED')),
  current_version      integer NOT NULL DEFAULT 1,
  effective_date       date NOT NULL DEFAULT CURRENT_DATE,
  review_date          date,
  supporting_media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  created_by           uuid NOT NULL,
  approved_by          uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gov_registry_items_node ON gov.registry_items(node_id, item_kind, status);

CREATE TABLE IF NOT EXISTS gov.registry_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id        uuid NOT NULL REFERENCES gov.registry_items(id) ON DELETE CASCADE,
  version_no     integer NOT NULL,
  change_summary text NOT NULL,
  content        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version_no)
);
GRANT SELECT, INSERT, UPDATE ON gov.registry_items, gov.registry_versions TO np_gov_rw;
GRANT SELECT ON gov.registry_items, gov.registry_versions TO np_platform_rw;
GRANT INSERT ON platform.approvals TO np_gov_rw;
GRANT INSERT, UPDATE, DELETE ON gov.appointments TO np_platform_rw;
GRANT SELECT, INSERT ON gov.charters TO np_platform_rw;

-- 5. Retention Legal Holds, Dual-Control Disposal & Missing DSR Shredding Grants
ALTER TABLE consent.retention_items
  ADD COLUMN IF NOT EXISTS classification text NOT NULL DEFAULT 'STANDARD'
    CHECK (classification IN ('PUBLIC','STANDARD','PERSONAL','SENSITIVE','LEGAL_EVIDENCE')),
  ADD COLUMN IF NOT EXISTS legal_basis text NOT NULL DEFAULT 'DPDP Act 2023 s.8(7)',
  ADD COLUMN IF NOT EXISTS retention_days integer NOT NULL DEFAULT 365 CHECK (retention_days >= 1),
  ADD COLUMN IF NOT EXISTS owner_user_id uuid,
  ADD COLUMN IF NOT EXISTS review_at timestamptz,
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS legal_hold_reason text,
  ADD COLUMN IF NOT EXISTS legal_hold_by uuid,
  ADD COLUMN IF NOT EXISTS legal_hold_at timestamptz,
  ADD COLUMN IF NOT EXISTS disposal_status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (disposal_status IN ('ACTIVE','REVIEW_DUE','LEGAL_HOLD','PENDING_APPROVAL','APPROVED_DISPOSAL','DISPOSED')),
  ADD COLUMN IF NOT EXISTS disposal_approved_by uuid,
  ADD COLUMN IF NOT EXISTS disposal_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS disposal_note text;

CREATE TABLE IF NOT EXISTS consent.disposal_approvals (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  retention_item_id uuid NOT NULL REFERENCES consent.retention_items(id),
  requested_by      uuid NOT NULL,
  approver_id       uuid NOT NULL,
  decision          text NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
  reason            text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (approver_id <> requested_by)
);
CREATE INDEX IF NOT EXISTS idx_disposal_approvals_item ON consent.disposal_approvals(retention_item_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON consent.disposal_approvals TO np_consent_rw;
GRANT SELECT, UPDATE (detail, nominee_enc, receipt_hash) ON consent.dsr_requests TO np_consent_rw;
GRANT SELECT (id, node_id, created_at) ON media.objects TO np_consent_rw;

-- 6. Officer Management & Full Vacancy Pipeline
ALTER TABLE vault.officials
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS phone_enc bytea,
  ADD COLUMN IF NOT EXISTS appointment_date date,
  ADD COLUMN IF NOT EXISTS tenure_end_date date,
  ADD COLUMN IF NOT EXISTS employment_status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (employment_status IN ('ACTIVE','ON_LEAVE','DEPUTATION','ADDITIONAL_CHARGE','SUSPENDED','TRANSFERRED','RETIRED')),
  ADD COLUMN IF NOT EXISTS reporting_official_oid text,
  ADD COLUMN IF NOT EXISTS additional_responsibilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS transfer_promotion_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS node_id text REFERENCES platform.scope_nodes(id),
  ADD COLUMN IF NOT EXISTS entity_id uuid REFERENCES org.entities(id),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

GRANT SELECT (id, node_id, name_en, name_hi, kind, active) ON org.entities TO np_vault_rw;
GRANT SELECT (id, status, node_id) ON business.cases TO np_vault_rw;
GRANT SELECT (id, status, node_id) ON crime.reports TO np_vault_rw;
GRANT SELECT (id, status, node_id) ON judiciary.legal_requests TO np_vault_rw;

CREATE TABLE IF NOT EXISTS registry.vacancies (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  entity_id            uuid REFERENCES org.entities(id),
  office_id            uuid REFERENCES registry.offices(id),
  post_id              uuid REFERENCES registry.posts(id),
  title_en             text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 220),
  title_hi             text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 220),
  designation          text NOT NULL,
  department_name      text NOT NULL,
  ministry_name        text,
  category             text NOT NULL DEFAULT 'DIRECT' CHECK (category IN ('DIRECT','PROMOTION','DEPUTATION','CONTRACT','ADDITIONAL_CHARGE')),
  sanctioned_posts     integer NOT NULL CHECK (sanctioned_posts >= 1),
  actual_vacancies     integer NOT NULL CHECK (actual_vacancies >= 0),
  advertised_posts     integer NOT NULL CHECK (advertised_posts >= 0 AND advertised_posts <= sanctioned_posts),
  announcement_no      text,
  announced_at         date NOT NULL DEFAULT CURRENT_DATE,
  opens_at             date,
  closes_at            date,
  stage                text NOT NULL DEFAULT 'ANNOUNCED'
    CHECK (stage IN ('ANNOUNCED','APPLICATION','EXAMINATION','SELECTION','APPOINTMENT','FILLED','CANCELLED')),
  supporting_media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  stage_history        jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by           uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_registry_vacancies_node ON registry.vacancies(node_id, stage, closes_at);
GRANT SELECT, INSERT, UPDATE ON registry.vacancies TO np_registry_rw;
GRANT SELECT (id, status, node_id) ON intake.grievances TO np_registry_rw;
GRANT SELECT (id, status, node_id) ON business.cases TO np_registry_rw;
GRANT SELECT (id, status, node_id) ON crime.reports TO np_registry_rw;
GRANT SELECT (id, status, node_id) ON judiciary.legal_requests TO np_registry_rw;

-- 7. Political Party Cadre, Assisted Agents & Representative Desk
ALTER TABLE party.workers
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS phone_enc bytea,
  ADD COLUMN IF NOT EXISTS email_enc bytea,
  ADD COLUMN IF NOT EXISTS designation text,
  ADD COLUMN IF NOT EXISTS position_category text NOT NULL DEFAULT 'CADRE'
    CHECK (position_category IN ('CADRE','ASSISTED_AGENT','REPRESENTATIVE_DESK')),
  ADD COLUMN IF NOT EXISTS selection_mode text NOT NULL DEFAULT 'NOMINATED'
    CHECK (selection_mode IN ('NOMINATED','ELECTED','APPOINTED')),
  ADD COLUMN IF NOT EXISTS appointing_authority text,
  ADD COLUMN IF NOT EXISTS appointed_at date,
  ADD COLUMN IF NOT EXISTS tenure_start date,
  ADD COLUMN IF NOT EXISTS tenure_end date,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE','EXPIRED','SUSPENDED','ARCHIVED')),
  ADD COLUMN IF NOT EXISTS state_node_id text,
  ADD COLUMN IF NOT EXISTS district_node_id text,
  ADD COLUMN IF NOT EXISTS city_node_id text,
  ADD COLUMN IF NOT EXISTS node_id text REFERENCES platform.scope_nodes(id),
  ADD COLUMN IF NOT EXISTS associated_office text,
  ADD COLUMN IF NOT EXISTS additional_responsibilities text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS supporting_media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN IF NOT EXISTS nomination_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE TABLE IF NOT EXISTS party.designation_types (
  code        text PRIMARY KEY,
  category    text NOT NULL CHECK (category IN ('CADRE','ASSISTED_AGENT','REPRESENTATIVE_DESK')),
  name_en     text NOT NULL,
  name_hi     text NOT NULL,
  active      boolean NOT NULL DEFAULT true
);
INSERT INTO party.designation_types (code, category, name_en, name_hi) VALUES
  ('WARD_INCHARGE', 'CADRE', 'Ward Coordinator', 'वार्ड प्रभारी'),
  ('BOOTH_AGENT', 'CADRE', 'Booth Level Agent', 'बूथ स्तरीय एजेंट'),
  ('NAGRIK_MITRA', 'ASSISTED_AGENT', 'Nagrik Mitra Assisted Agent', 'नागरिक मित्र सहायता एजेंट'),
  ('CSC_OPERATOR', 'ASSISTED_AGENT', 'Common Service Centre Assisted Agent', 'सीएससी सहायता ऑपरेटर'),
  ('MP_MLA_DESK', 'REPRESENTATIVE_DESK', 'MP/MLA Representative Desk Officer', 'सांसद/विधायक प्रतिनिधि डेस्क अधिकारी'),
  ('PARSHAD_DESK', 'REPRESENTATIVE_DESK', 'Councillor / Corporator Desk', 'पार्षद प्रतिनिधि डेस्क')
ON CONFLICT (code) DO NOTHING;
GRANT SELECT, INSERT, UPDATE ON party.designation_types TO np_party_rw;

-- 8. Civic Oversight Councils: Quorum, Meetings, Attendance, Decisions, Action Tracker & Immutable Vote Corrections
ALTER TABLE gov.councils
  ADD COLUMN IF NOT EXISTS quorum_fraction numeric(4,3) NOT NULL DEFAULT 0.500,
  ADD COLUMN IF NOT EXISTS quorum_min_members integer NOT NULL DEFAULT 3;

ALTER TABLE gov.members
  ADD COLUMN IF NOT EXISTS member_name text,
  ADD COLUMN IF NOT EXISTS designation text,
  ADD COLUMN IF NOT EXISTS organisation text,
  ADD COLUMN IF NOT EXISTS phone_enc bytea,
  ADD COLUMN IF NOT EXISTS email_enc bytea,
  ADD COLUMN IF NOT EXISTS membership_type text NOT NULL DEFAULT 'VOTING'
    CHECK (membership_type IN ('VOTING','NON_VOTING','EX_OFFICIO','SPECIAL_INVITEE')),
  ADD COLUMN IF NOT EXISTS appointment_detail text;

ALTER TABLE gov.meetings
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS reference_no text,
  ADD COLUMN IF NOT EXISTS meeting_date date,
  ADD COLUMN IF NOT EXISTS start_time time,
  ADD COLUMN IF NOT EXISTS end_time time,
  ADD COLUMN IF NOT EXISTS venue text,
  ADD COLUMN IF NOT EXISTS virtual_link text,
  ADD COLUMN IF NOT EXISTS topics jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS supporting_media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN IF NOT EXISTS chairperson_member_id uuid,
  ADD COLUMN IF NOT EXISTS coordinator_member_id uuid,
  ADD COLUMN IF NOT EXISTS eligible_members integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS required_quorum integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS present_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS absent_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS virtual_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS substitute_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS quorum_achieved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS attendance_confirmed boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS gov.meeting_attendance (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id           uuid NOT NULL REFERENCES gov.meetings(id) ON DELETE CASCADE,
  member_id            uuid NOT NULL REFERENCES gov.members(id),
  status               text NOT NULL CHECK (status IN ('PRESENT','ABSENT','VIRTUAL','SUBSTITUTE')),
  substitute_name      text,
  substitute_authority text,
  confirmed_by         uuid,
  confirmed_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (meeting_id, member_id)
);

ALTER TABLE gov.decisions
  ADD COLUMN IF NOT EXISTS topic text,
  ADD COLUMN IF NOT EXISTS background text,
  ADD COLUMN IF NOT EXISTS discussion_summary text,
  ADD COLUMN IF NOT EXISTS proposals text,
  ADD COLUMN IF NOT EXISTS recommendations text,
  ADD COLUMN IF NOT EXISTS responsible_entity_id uuid,
  ADD COLUMN IF NOT EXISTS responsible_department text,
  ADD COLUMN IF NOT EXISTS assigned_officer_user_id uuid,
  ADD COLUMN IF NOT EXISTS deadline_at date,
  ADD COLUMN IF NOT EXISTS decision_status text NOT NULL DEFAULT 'PROPOSED'
    CHECK (decision_status IN ('PROPOSED','APPROVED','IN_PROGRESS','IMPLEMENTED','REJECTED','DEFERRED')),
  ADD COLUMN IF NOT EXISTS voting_method text NOT NULL DEFAULT 'ROLL_CALL'
    CHECK (voting_method IN ('ROLL_CALL','SECRET_BALLOT','CONSENSUS','VOICE_VOTE')),
  ADD COLUMN IF NOT EXISTS votes_for integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS votes_against integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS abstentions integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS not_voting integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dissenting_opinions text,
  ADD COLUMN IF NOT EXISTS supporting_media_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];

CREATE TABLE IF NOT EXISTS gov.decision_actions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  decision_id              uuid NOT NULL REFERENCES gov.decisions(id) ON DELETE CASCADE,
  title                    text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
  assigned_officer_user_id uuid,
  assigned_officer_name    text,
  deadline_at              date,
  progress_pct             integer NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  status                   text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','COMPLETED','OVERDUE','BLOCKED')),
  evidence_media_ids       uuid[] NOT NULL DEFAULT '{}'::uuid[],
  closure_note             text,
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS gov.vote_corrections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  decision_id   uuid NOT NULL REFERENCES gov.decisions(id),
  member_id     uuid NOT NULL REFERENCES gov.members(id),
  previous_vote text NOT NULL CHECK (previous_vote IN ('APPROVE','REJECT','ABSTAIN')),
  new_vote      text NOT NULL CHECK (new_vote IN ('APPROVE','REJECT','ABSTAIN')),
  reason        text NOT NULL CHECK (length(reason) BETWEEN 5 AND 1000),
  approved_by   uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON gov.meeting_attendance, gov.decision_actions TO np_gov_rw;
GRANT SELECT, INSERT ON gov.vote_corrections TO np_gov_rw;
GRANT UPDATE ON gov.meetings, gov.members, gov.decisions TO np_gov_rw;

-- 9. ABAC User Attributes, Delegations, JIT Emergency Access & Approval Register
CREATE TABLE IF NOT EXISTS iam.user_attributes (
  user_id            uuid PRIMARY KEY REFERENCES iam.users(id) ON DELETE CASCADE,
  entity_ids         uuid[] NOT NULL DEFAULT '{}'::uuid[],
  department_codes   text[] NOT NULL DEFAULT '{}'::text[],
  max_classification text NOT NULL DEFAULT 'RESTRICTED'
    CHECK (max_classification IN ('PUBLIC','INTERNAL','RESTRICTED','CONFIDENTIAL')),
  designation        text,
  employee_code      text,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE iam.delegations
  ADD COLUMN IF NOT EXISTS scope_modules text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS read_only boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS approval_scope text NOT NULL DEFAULT 'OPERATIONAL';

CREATE TABLE IF NOT EXISTS iam.jit_requests (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id         uuid NOT NULL REFERENCES iam.users(id),
  requested_role       text NOT NULL,
  requested_features   text[] NOT NULL DEFAULT '{}'::text[],
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  entity_id            uuid,
  duration_minutes     integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 1440),
  reason               text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  justification        text NOT NULL CHECK (length(justification) BETWEEN 10 AND 2000),
  is_break_glass       boolean NOT NULL DEFAULT false,
  status               text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','APPROVED','REJECTED','ACTIVE','EXPIRED','REVOKED','REVIEWED')),
  approver_id          uuid REFERENCES iam.users(id),
  approver_name        text,
  approver_designation text,
  approver_role        text,
  approved_at          timestamptz,
  activated_at         timestamptz,
  expires_at           timestamptz,
  revoked_at           timestamptz,
  post_review_required boolean NOT NULL DEFAULT true,
  post_reviewed_by     uuid REFERENCES iam.users(id),
  post_review_note     text,
  post_reviewed_at     timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (approver_id IS NULL OR approver_id <> requester_id)
);
CREATE INDEX IF NOT EXISTS idx_iam_jit_requests_active ON iam.jit_requests(requester_id, status, expires_at);

CREATE TABLE IF NOT EXISTS iam.access_approval_register (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_kind           text NOT NULL CHECK (event_kind IN ('ROLE_GRANT','ROLE_REVOKE','CUSTOM_ROLE','PERMISSION_OVERRIDE','DELEGATION','JIT_GRANT','JIT_REVOKE','BREAK_GLASS')),
  requester_id         uuid,
  target_user_id       uuid NOT NULL,
  permissions_summary  text NOT NULL,
  justification        text NOT NULL,
  approver_id          uuid,
  approver_name        text,
  approver_designation text,
  approval_status      text NOT NULL DEFAULT 'APPROVED',
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  effective_at         timestamptz NOT NULL DEFAULT now(),
  expires_at           timestamptz,
  revoked_at           timestamptz,
  revocation_reason    text,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_iam_access_register_node ON iam.access_approval_register(node_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON iam.user_attributes, iam.jit_requests, iam.access_approval_register TO np_iam_rw;
GRANT SELECT, INSERT ON iam.access_approval_register TO np_platform_rw;

-- 10. Jansunwai Structured Date, Time Slots & Double-Booking Prevention
ALTER TABLE forum.hearing_requests
  ADD COLUMN IF NOT EXISTS requested_date date,
  ADD COLUMN IF NOT EXISTS requested_time_slot text,
  ADD COLUMN IF NOT EXISTS alt_date date,
  ADD COLUMN IF NOT EXISTS alt_time_slot text,
  ADD COLUMN IF NOT EXISTS assigned_hearing_date date,
  ADD COLUMN IF NOT EXISTS assigned_start_time time,
  ADD COLUMN IF NOT EXISTS assigned_end_time time,
  ADD COLUMN IF NOT EXISTS virtual_meeting_url text,
  ADD COLUMN IF NOT EXISTS assigned_officer_user_id uuid,
  ADD COLUMN IF NOT EXISTS confirmation_status text NOT NULL DEFAULT 'PENDING'
    CHECK (confirmation_status IN ('PENDING','CONFIRMED','RESCHEDULED','DECLINED','COMPLETED')),
  ADD COLUMN IF NOT EXISTS reschedule_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS attendance_status text NOT NULL DEFAULT 'PENDING'
    CHECK (attendance_status IN ('PENDING','ATTENDED','ABSENT','VIRTUAL')),
  ADD COLUMN IF NOT EXISTS outcome text,
  ADD COLUMN IF NOT EXISTS follow_up_actions text;

ALTER TABLE forum.hearings
  ADD COLUMN IF NOT EXISTS hearing_date date,
  ADD COLUMN IF NOT EXISTS start_time time,
  ADD COLUMN IF NOT EXISTS end_time time,
  ADD COLUMN IF NOT EXISTS ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS virtual_meeting_url text,
  ADD COLUMN IF NOT EXISTS host_user_id uuid,
  ADD COLUMN IF NOT EXISTS outcome_summary text,
  ADD COLUMN IF NOT EXISTS follow_up_actions text;
