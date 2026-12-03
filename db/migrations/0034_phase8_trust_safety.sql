-- 0034 Phase 8 Citizen Oversight, Works, Integrity, Emergency, Whistleblower & Application Tracker:
--   * works        — contractors, public works, milestones, geo-inspections, DLP links, dual-control penalties/debarment (F61–F64, F126)
--   * audit_ground — community ground-truthing tasks, nullifier verdicts, reality scores, social audits & scheme checks (F65)
--   * integrity    — behaviour-only campaigns, quarantine, labels/appeals, sanctions, harassment & retaliation cell (F70, F75, F106)
--   * emergency    — 112/108 fast-lane dispatch with consented location & latency tracking (invariant)
--   * dropbox      — isolated AES-256-GCM whistleblower dropbox & two-way receipt secret messaging (invariant)
--   * files        — Citizen Application Tracker, desk transit visits & statutory desk rules (F66)

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_works_rw') THEN CREATE ROLE np_works_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_audit_ground_rw') THEN CREATE ROLE np_audit_ground_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_integrity_rw') THEN CREATE ROLE np_integrity_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_emergency_rw') THEN CREATE ROLE np_emergency_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_dropbox_rw') THEN CREATE ROLE np_dropbox_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_files_rw') THEN CREATE ROLE np_files_rw NOLOGIN; END IF;
END $$;

-- =========================================================================
-- 1. works (Public works ledger, contractors, inspections, DLP & sanctions)
-- =========================================================================
CREATE SCHEMA works;
REVOKE ALL ON SCHEMA works FROM PUBLIC;

CREATE TABLE works.contractors (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name   text NOT NULL CHECK (length(legal_name) BETWEEN 2 AND 300),
  pan_hash     bytea UNIQUE,
  pan_enc      text,
  gstin_hash   bytea UNIQUE,
  gstin_enc    text,
  phone_hash   bytea,
  grade        text NOT NULL DEFAULT 'CLASS_A',
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','DEBARRED')),
  created_by   uuid REFERENCES iam.users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE works.identity_flags (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id         uuid NOT NULL REFERENCES works.contractors(id),
  matched_contractor_id uuid NOT NULL REFERENCES works.contractors(id),
  reason                text NOT NULL,
  reviewed_by           uuid REFERENCES iam.users(id),
  outcome               text NOT NULL DEFAULT 'PENDING' CHECK (outcome IN ('PENDING','MERGED','DISMISSED')),
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE works.contracts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_number  text NOT NULL UNIQUE CHECK (length(contract_number) BETWEEN 3 AND 120),
  title_en         text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 300),
  title_hi         text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 300),
  entity_id        uuid REFERENCES org.entities(id),
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  contractor_id    uuid NOT NULL REFERENCES works.contractors(id),
  value_inr        numeric(14,2) NOT NULL CHECK (value_inr >= 0),
  security_deposit numeric(14,2) NOT NULL DEFAULT 0,
  awarded_on       date NOT NULL,
  completed_on     date,
  dlp_months       integer NOT NULL DEFAULT 12 CHECK (dlp_months BETWEEN 0 AND 120),
  fund_source      text CHECK (fund_source IS NULL OR length(fund_source) <= 120),
  fund_ref         text CHECK (fund_ref IS NULL OR length(fund_ref) <= 120),
  site_lat         numeric(9,6),
  site_lng         numeric(9,6),
  source_ref       text NOT NULL CHECK (length(source_ref) BETWEEN 2 AND 300),
  status           text NOT NULL DEFAULT 'AWARDED' CHECK (status IN ('AWARDED','IN_PROGRESS','COMPLETED','TERMINATED')),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX works_contracts_node ON works.contracts (node_id, created_at DESC);

CREATE TABLE works.milestones (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id  uuid NOT NULL REFERENCES works.contracts(id),
  name         text NOT NULL,
  due_on       date NOT NULL,
  claimed_pct  integer NOT NULL DEFAULT 0 CHECK (claimed_pct BETWEEN 0 AND 100),
  paid_amount  numeric(14,2) NOT NULL DEFAULT 0,
  source_ref   text NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE works.defect_links (
  contract_id  uuid NOT NULL REFERENCES works.contracts(id),
  grievance_id uuid NOT NULL REFERENCES intake.grievances(id),
  linked_by    uuid REFERENCES iam.users(id),
  within_dlp   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contract_id, grievance_id)
);

CREATE TABLE works.inspections (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id  uuid NOT NULL REFERENCES works.contracts(id),
  inspector_id uuid NOT NULL REFERENCES iam.users(id),
  inspected_at timestamptz NOT NULL DEFAULT now(),
  lat          numeric(9,6),
  lng          numeric(9,6),
  distance_m   integer,
  progress_pct integer NOT NULL CHECK (progress_pct BETWEEN 0 AND 100),
  grade        text NOT NULL CHECK (grade IN ('SATISFACTORY','MINOR_DEFECT','SUBSTANDARD','STOP_WORK')),
  notes        text NOT NULL CHECK (length(notes) BETWEEN 3 AND 2000)
);

CREATE TABLE works.penalties (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id  uuid NOT NULL REFERENCES works.contracts(id),
  clause_ref   text NOT NULL,
  amount_inr   numeric(14,2) NOT NULL CHECK (amount_inr >= 0),
  proposed_by  uuid NOT NULL REFERENCES iam.users(id),
  order_ref    text,
  approved_by  uuid REFERENCES iam.users(id),
  status       text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','WAIVED')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> proposed_by)
);

CREATE TABLE works.debarments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id  uuid NOT NULL REFERENCES works.contractors(id),
  order_ref      text NOT NULL,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  effective_to   date NOT NULL,
  proposed_by    uuid NOT NULL REFERENCES iam.users(id),
  approved_by    uuid REFERENCES iam.users(id),
  status         text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','ACTIVE','EXPIRED','LIFTED')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> proposed_by)
);

CREATE TABLE works.contractor_replies (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES works.contractors(id),
  subject_kind  text NOT NULL,
  subject_id    uuid NOT NULL,
  body          text NOT NULL CHECK (length(body) BETWEEN 3 AND 4000),
  posted_by     uuid REFERENCES iam.users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE works.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('works');

GRANT USAGE ON SCHEMA public TO np_works_rw;
GRANT USAGE ON SCHEMA works TO np_works_rw;
GRANT SELECT, INSERT, UPDATE ON works.contractors, works.identity_flags, works.contracts, works.milestones, works.defect_links, works.inspections, works.penalties, works.debarments, works.contractor_replies TO np_works_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON works.rate_limits TO np_works_rw;
GRANT INSERT ON works.audit_outbox TO np_works_rw;
GRANT USAGE ON SEQUENCE works.audit_outbox_id_seq TO np_works_rw;
GRANT USAGE ON SCHEMA works TO np_audit_relay;
GRANT SELECT, DELETE ON works.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, org, intake TO np_works_rw;
GRANT SELECT ON platform.scope_nodes, org.entities TO np_works_rw;
GRANT SELECT (id, node_id, status, created_at) ON intake.grievances TO np_works_rw;

-- =========================================================================
-- 2. audit_ground (Ground-truthing, social audits & village scheme checks)
-- =========================================================================
CREATE SCHEMA audit_ground;
REVOKE ALL ON SCHEMA audit_ground FROM PUBLIC;

CREATE TABLE audit_ground.tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CHECK (subject_type IN ('WORK','CASE')),
  subject_id   uuid NOT NULL,
  node_id      text NOT NULL REFERENCES platform.scope_nodes(id),
  paper_claim  text NOT NULL CHECK (length(paper_claim) BETWEEN 3 AND 1000),
  site_lat     numeric(9,6),
  site_lng     numeric(9,6),
  opened_at    timestamptz NOT NULL DEFAULT now(),
  closes_at    timestamptz NOT NULL
);

CREATE TABLE audit_ground.verdicts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id          uuid NOT NULL REFERENCES audit_ground.tasks(id),
  nullifier_hash   bytea NOT NULL,
  verdict          text NOT NULL CHECK (verdict IN ('REAL','GHOST','SUBSTANDARD','INCOMPLETE')),
  observed_pct     integer CHECK (observed_pct IS NULL OR observed_pct BETWEEN 0 AND 100),
  lat              numeric(9,6),
  lng              numeric(9,6),
  distance_m       integer,
  media_id         uuid,
  comment_scrubbed text,
  quarantined      boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, nullifier_hash)
);

CREATE TABLE audit_ground.scores (
  task_id       uuid PRIMARY KEY REFERENCES audit_ground.tasks(id),
  verdict_count integer NOT NULL DEFAULT 0,
  reality_score numeric(5,2),
  alert_level   text NOT NULL DEFAULT 'INSUFFICIENT' CHECK (alert_level IN ('INSUFFICIENT','OK','DISPUTED','RED_FLAG')),
  published     boolean NOT NULL DEFAULT false,
  computed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_ground.social_audits (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id             text NOT NULL REFERENCES platform.scope_nodes(id),
  period              text NOT NULL,
  facilitator_user_id uuid NOT NULL REFERENCES iam.users(id),
  rule_citation       text NOT NULL,
  hearing_at          timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_ground.social_findings (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_id   uuid NOT NULL REFERENCES audit_ground.social_audits(id),
  work_id    uuid REFERENCES works.contracts(id),
  summary    text NOT NULL CHECK (length(summary) BETWEEN 5 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_ground.scheme_checks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scheme_code     text NOT NULL,
  village_node_id text NOT NULL REFERENCES platform.scope_nodes(id),
  beneficiary_ref bytea NOT NULL,
  period          text NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('RECEIVED','PARTIAL','NOT_RECEIVED','POOR_QUALITY')),
  money_demanded  boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scheme_code, beneficiary_ref, period)
);

CREATE TABLE audit_ground.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('audit_ground');

GRANT USAGE ON SCHEMA public TO np_audit_ground_rw;
GRANT USAGE ON SCHEMA audit_ground TO np_audit_ground_rw;
GRANT SELECT, INSERT, UPDATE ON audit_ground.tasks, audit_ground.verdicts, audit_ground.scores, audit_ground.social_audits, audit_ground.social_findings, audit_ground.scheme_checks TO np_audit_ground_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_ground.rate_limits TO np_audit_ground_rw;
GRANT INSERT ON audit_ground.audit_outbox TO np_audit_ground_rw;
GRANT USAGE ON SEQUENCE audit_ground.audit_outbox_id_seq TO np_audit_ground_rw;
GRANT USAGE ON SCHEMA audit_ground TO np_audit_relay;
GRANT SELECT, DELETE ON audit_ground.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, works TO np_audit_ground_rw;
GRANT SELECT ON platform.scope_nodes, works.contracts TO np_audit_ground_rw;
GRANT SELECT ON audit_ground.scores TO np_works_rw;

-- =========================================================================
-- 3. integrity (Campaign detectors, quarantine, labels/appeals & anti-retaliation)
-- =========================================================================
CREATE SCHEMA integrity;
REVOKE ALL ON SCHEMA integrity FROM PUBLIC;

CREATE TABLE integrity.clusters (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id       text NOT NULL REFERENCES platform.scope_nodes(id),
  subject_kind  text NOT NULL CHECK (subject_kind IN ('GRIEVANCE','WORK','POST','OFFICER')),
  subject_id    uuid NOT NULL,
  detector      text NOT NULL CHECK (detector IN ('BURST','TEMPLATE','DEVICE','OUTSIDER','POSITIVE_WAVE')),
  direction     text NOT NULL DEFAULT 'NEGATIVE' CHECK (direction IN ('NEGATIVE','POSITIVE')),
  members_count integer NOT NULL CHECK (members_count >= 1),
  decision      text NOT NULL DEFAULT 'OPEN' CHECK (decision IN ('OPEN','CONFIRMED_CAMPAIGN','BENIGN')),
  decided_by    uuid REFERENCES iam.users(id),
  opened_at     timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);

CREATE TABLE integrity.quarantine (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_kind   text NOT NULL CHECK (item_kind IN ('GRIEVANCE','GROUND_VERDICT','FORUM_POST')),
  item_id     uuid NOT NULL,
  cluster_id  uuid REFERENCES integrity.clusters(id),
  reason      text NOT NULL,
  held_at     timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  released_by uuid REFERENCES iam.users(id)
);

CREATE TABLE integrity.labels (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      text NOT NULL REFERENCES platform.scope_nodes(id),
  item_kind    text NOT NULL,
  item_id      uuid NOT NULL,
  label        text NOT NULL CHECK (label IN ('SUBSTANTIATED','NOT_SUBSTANTIATED','FALSE','SPAM','DUPLICATE')),
  labelled_by  uuid NOT NULL REFERENCES iam.users(id),
  evidence_ref text,
  reply_due    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE integrity.appeals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label_id    uuid NOT NULL REFERENCES integrity.labels(id),
  person_ref  text NOT NULL,
  reason_text text NOT NULL CHECK (length(reason_text) BETWEEN 5 AND 2000),
  decided_by  uuid REFERENCES iam.users(id),
  outcome     text NOT NULL DEFAULT 'PENDING' CHECK (outcome IN ('PENDING','UPHELD','OVERTURNED')),
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE integrity.sanctions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_ref      text NOT NULL,
  level           text NOT NULL CHECK (level IN ('WARNING','WEIGHT','COOLDOWN','SUSPEND_POSTING')),
  starts_at       timestamptz NOT NULL DEFAULT now(),
  ends_at         timestamptz NOT NULL,
  basis_label_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  issued_by       uuid NOT NULL REFERENCES iam.users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE integrity.harassment_reports (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id           text NOT NULL REFERENCES platform.scope_nodes(id),
  officer_user_id   uuid NOT NULL REFERENCES iam.users(id),
  item_refs         jsonb NOT NULL DEFAULT '[]'::jsonb,
  officer_consented boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','REVIEWED','ESCALATED_POLICE','CLOSED')),
  reviewer          uuid REFERENCES iam.users(id),
  outcome           text,
  police_link_ref   text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE integrity.retaliation_reports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  person_ref      text NOT NULL,
  related_case_id uuid REFERENCES intake.grievances(id),
  body_enc        text NOT NULL,
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','INVESTIGATING','PROTECTED','CLOSED')),
  cell_assignee   uuid REFERENCES iam.users(id),
  actions         jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);

CREATE TABLE integrity.adverse_watch (
  person_ref text NOT NULL,
  office_id  uuid NOT NULL REFERENCES registry.offices(id),
  consent_at timestamptz NOT NULL DEFAULT now(),
  window_end timestamptz NOT NULL,
  PRIMARY KEY (person_ref, office_id)
);

CREATE TABLE integrity.neutrality_samples (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id       text NOT NULL REFERENCES platform.scope_nodes(id),
  month         text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  item_kind     text NOT NULL,
  item_id       uuid NOT NULL,
  party_tag     text,
  panel_finding text NOT NULL CHECK (panel_finding IN ('NEUTRAL','BIAS_DETECTED','INCONCLUSIVE')),
  reviewed_by   uuid REFERENCES iam.users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE integrity.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('integrity');

GRANT USAGE ON SCHEMA public TO np_integrity_rw;
GRANT USAGE ON SCHEMA integrity TO np_integrity_rw;
GRANT SELECT, INSERT, UPDATE ON integrity.clusters, integrity.quarantine, integrity.labels, integrity.appeals, integrity.sanctions, integrity.harassment_reports, integrity.retaliation_reports, integrity.adverse_watch, integrity.neutrality_samples TO np_integrity_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON integrity.rate_limits TO np_integrity_rw;
GRANT INSERT ON integrity.audit_outbox TO np_integrity_rw;
GRANT USAGE ON SEQUENCE integrity.audit_outbox_id_seq TO np_integrity_rw;
GRANT USAGE ON SCHEMA integrity TO np_audit_relay;
GRANT SELECT, DELETE ON integrity.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, registry, intake, audit_ground TO np_integrity_rw;
GRANT SELECT ON platform.scope_nodes, registry.offices TO np_integrity_rw;
GRANT SELECT (id, node_id, status) ON intake.grievances TO np_integrity_rw;
GRANT UPDATE (quarantined) ON audit_ground.verdicts TO np_integrity_rw;

-- =========================================================================
-- 4. emergency (Reserved fast lane with consented location)
-- =========================================================================
CREATE SCHEMA emergency;
REVOKE ALL ON SCHEMA emergency FROM PUBLIC;

CREATE TABLE emergency.events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id     uuid REFERENCES intake.grievances(id),
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  category         text NOT NULL CHECK (category IN ('MEDICAL','FIRE','POLICE','DISASTER','SAFETY')),
  dispatched_to    text NOT NULL DEFAULT '112' CHECK (dispatched_to IN ('112','108','100','101','1098','LOCAL_CR')),
  location_consent boolean NOT NULL DEFAULT false,
  lat              numeric(9,6),
  lng              numeric(9,6),
  summary_scrubbed text NOT NULL,
  response_ms      integer,
  status           text NOT NULL DEFAULT 'DISPATCHED' CHECK (status IN ('DISPATCHED','ACKNOWLEDGED','RESPONDED','CLOSED')),
  outcome          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  responded_at     timestamptz
);
CREATE INDEX emergency_events_node ON emergency.events (node_id, created_at DESC);

CREATE TABLE emergency.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('emergency');

GRANT USAGE ON SCHEMA public TO np_emergency_rw;
GRANT USAGE ON SCHEMA emergency TO np_emergency_rw;
GRANT SELECT, INSERT, UPDATE ON emergency.events TO np_emergency_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON emergency.rate_limits TO np_emergency_rw;
GRANT INSERT ON emergency.audit_outbox TO np_emergency_rw;
GRANT USAGE ON SEQUENCE emergency.audit_outbox_id_seq TO np_emergency_rw;
GRANT USAGE ON SCHEMA emergency TO np_audit_relay;
GRANT SELECT, DELETE ON emergency.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, intake TO np_emergency_rw;
GRANT SELECT ON platform.scope_nodes TO np_emergency_rw;
GRANT SELECT (id, node_id) ON intake.grievances TO np_emergency_rw;

-- =========================================================================
-- 5. dropbox (Isolated encrypted whistleblower dropbox; never linked to intake/citizen)
-- =========================================================================
CREATE SCHEMA dropbox;
REVOKE ALL ON SCHEMA dropbox FROM PUBLIC;

CREATE TABLE dropbox.reports (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_hash   bytea NOT NULL UNIQUE,
  category       text NOT NULL CHECK (category IN ('CORRUPTION','RETALIATION','COVERUP','COERCION','OTHER')),
  scope_level    text NOT NULL DEFAULT 'STATE' CHECK (scope_level IN ('DISTRICT','STATE','NATIONAL')),
  body_enc       text NOT NULL,
  state          text NOT NULL DEFAULT 'NEW' CHECK (state IN ('NEW','UNDER_REVIEW','ESCALATED_EXTERNAL','CLOSED')),
  assigned_cell  uuid REFERENCES iam.users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dropbox.messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id    uuid NOT NULL REFERENCES dropbox.reports(id),
  sender_kind  text NOT NULL CHECK (sender_kind IN ('REPORTER','CELL')),
  body_enc     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dropbox_messages_report ON dropbox.messages (report_id, created_at);

CREATE TABLE dropbox.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('dropbox');

GRANT USAGE ON SCHEMA public TO np_dropbox_rw;
GRANT USAGE ON SCHEMA dropbox TO np_dropbox_rw;
GRANT SELECT, INSERT, UPDATE ON dropbox.reports, dropbox.messages TO np_dropbox_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON dropbox.rate_limits TO np_dropbox_rw;
GRANT INSERT ON dropbox.audit_outbox TO np_dropbox_rw;
GRANT USAGE ON SEQUENCE dropbox.audit_outbox_id_seq TO np_dropbox_rw;
GRANT USAGE ON SCHEMA dropbox TO np_audit_relay;
GRANT SELECT, DELETE ON dropbox.audit_outbox TO np_audit_relay;

-- =========================================================================
-- 6. files (Citizen Application File Tracker, desk visits & desk SLA rules)
-- =========================================================================
CREATE SCHEMA files;
REVOKE ALL ON SCHEMA files FROM PUBLIC;

CREATE TABLE files.applications (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system    text NOT NULL CHECK (length(source_system) BETWEEN 2 AND 80),
  external_ref     text NOT NULL,
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  office_id        uuid REFERENCES registry.offices(id),
  service_id       uuid REFERENCES registry.services(id),
  applicant_ref    text NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now(),
  statutory_due_at timestamptz NOT NULL,
  status           text NOT NULL DEFAULT 'IN_PROCESS' CHECK (status IN ('IN_PROCESS','APPROVED','REJECTED','RETURNED')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_system, external_ref)
);
CREATE INDEX files_apps_node ON files.applications (node_id, status, statutory_due_at);

CREATE TABLE files.desk_visits (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES files.applications(id),
  post_id        uuid REFERENCES registry.posts(id),
  office_id      uuid REFERENCES registry.offices(id),
  step_name      text NOT NULL,
  in_at          timestamptz NOT NULL DEFAULT now(),
  out_at         timestamptz,
  outcome_note   text
);

CREATE TABLE files.desk_rules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id  uuid NOT NULL REFERENCES registry.offices(id),
  step       text NOT NULL,
  max_days   integer NOT NULL CHECK (max_days BETWEEN 1 AND 365),
  source_ref text NOT NULL,
  UNIQUE (office_id, step)
);

CREATE TABLE files.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('files');

GRANT USAGE ON SCHEMA public TO np_files_rw;
GRANT USAGE ON SCHEMA files TO np_files_rw;
GRANT SELECT, INSERT, UPDATE ON files.applications, files.desk_visits, files.desk_rules TO np_files_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON files.rate_limits TO np_files_rw;
GRANT INSERT ON files.audit_outbox TO np_files_rw;
GRANT USAGE ON SEQUENCE files.audit_outbox_id_seq TO np_files_rw;
GRANT USAGE ON SCHEMA files TO np_audit_relay;
GRANT SELECT, DELETE ON files.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, registry TO np_files_rw;
GRANT SELECT ON platform.scope_nodes, registry.offices, registry.services, registry.posts TO np_files_rw;
GRANT SELECT ON files.applications TO np_integrity_rw;

-- Phase 8 change-request kinds
INSERT INTO platform.change_request_kinds (kind, module, added_in) VALUES
  ('DESK_RULE_SET', 'files', '0034')
ON CONFLICT (kind) DO NOTHING;
GRANT USAGE ON SCHEMA files TO np_platform_rw;
GRANT INSERT, UPDATE ON files.desk_rules TO np_platform_rw;
