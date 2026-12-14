-- 0033 Phase 7 Reach & Civic Governance schemas:
--   * geo   — constituency/SEC election area overlay, node overlap shares & elected representatives (F20)
--   * party — political party units, cadre/assisted agents, area views, Rep Desk & consent-gated contact (F21)
--   * mcc   — Election Model Code of Conduct Ed25519/threshold order bundles, enforcement & hold queue
--   * gov   — Civic Oversight Councils, citizen>=party seat rules, VRF lot draws, CROSS_GROUP decisions
--   * forum — Public threads, formal questions + deadlines, ward needs, moderation appeals, Jan Sunwai, promises
--   * learn — Bilingual role training courses & completion gates (F38)

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_geo_rw') THEN CREATE ROLE np_geo_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_party_rw') THEN CREATE ROLE np_party_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_mcc_rw') THEN CREATE ROLE np_mcc_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_gov_rw') THEN CREATE ROLE np_gov_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_forum_rw') THEN CREATE ROLE np_forum_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_learn_rw') THEN CREATE ROLE np_learn_rw NOLOGIN; END IF;
END $$;

-- =========================================================================
-- 1. geo (Constituency & delimitation overlay + elected representatives)
-- =========================================================================
CREATE SCHEMA geo;
REVOKE ALL ON SCHEMA geo FROM PUBLIC;

CREATE TABLE geo.election_areas (
  id              text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{2,64}$'),
  kind            text NOT NULL CHECK (kind IN ('PC','AC','PS_CLUSTER','ULB_WARD','PANCHAYAT_WARD')),
  code            text NOT NULL,
  name_en         text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 300),
  name_hi         text NOT NULL CHECK (length(name_hi) BETWEEN 1 AND 300),
  state_node_id   text NOT NULL REFERENCES platform.scope_nodes(id),
  constituency_id text REFERENCES platform.constituencies(id),
  source_ref      text NOT NULL CHECK (length(source_ref) BETWEEN 2 AND 300),
  active          boolean NOT NULL DEFAULT true,
  change_request_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, code)
);

CREATE TABLE geo.area_nodes (
  area_id         text NOT NULL REFERENCES geo.election_areas(id),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  overlap_share   numeric(5,4) NOT NULL DEFAULT 1.0000 CHECK (overlap_share > 0 AND overlap_share <= 1),
  PRIMARY KEY (area_id, node_id)
);
CREATE INDEX geo_area_nodes_node ON geo.area_nodes (node_id);

CREATE TABLE geo.representatives (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  area_id         text NOT NULL REFERENCES geo.election_areas(id),
  name_en         text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 200),
  name_hi         text NOT NULL CHECK (length(name_hi) BETWEEN 1 AND 200),
  office_title    text NOT NULL CHECK (length(office_title) BETWEEN 2 AND 120),
  party_code      text,
  term_from       date NOT NULL,
  term_to         date,
  office_address  text,
  office_phone    text,
  user_id         uuid REFERENCES iam.users(id),
  source_ref      text NOT NULL CHECK (length(source_ref) BETWEEN 2 AND 300),
  active          boolean NOT NULL DEFAULT true,
  change_request_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX geo_reps_area ON geo.representatives (area_id, active);

CREATE TABLE geo.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('geo');

GRANT USAGE ON SCHEMA public TO np_geo_rw;
GRANT USAGE ON SCHEMA geo TO np_geo_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON geo.election_areas, geo.area_nodes, geo.representatives TO np_geo_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON geo.rate_limits TO np_geo_rw;
GRANT INSERT ON geo.audit_outbox TO np_geo_rw;
GRANT USAGE ON SEQUENCE geo.audit_outbox_id_seq TO np_geo_rw;
GRANT USAGE ON SCHEMA geo TO np_audit_relay;
GRANT SELECT, DELETE ON geo.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, iam TO np_geo_rw;
GRANT SELECT ON platform.scope_nodes, platform.constituencies, platform.constituency_areas TO np_geo_rw;
GRANT SELECT (id, display_name, status) ON iam.users TO np_geo_rw;

-- =========================================================================
-- 2. party (Party realm, assisted agents, Rep Desk & consent-gated contact)
-- =========================================================================
CREATE SCHEMA party;
REVOKE ALL ON SCHEMA party FROM PUBLIC;

CREATE TABLE party.units (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  party_code      text NOT NULL CHECK (party_code ~ '^[A-Z0-9_-]{2,40}$'),
  name_en         text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 200),
  name_hi         text NOT NULL CHECK (length(name_hi) BETWEEN 1 AND 200),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED')),
  change_request_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (party_code, node_id)
);

CREATE TABLE party.workers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id         uuid REFERENCES party.units(id),
  user_id         uuid NOT NULL UNIQUE REFERENCES iam.users(id),
  affiliation     text NOT NULL CHECK (affiliation IN ('PARTY','NONE')),
  agent_kind      text NOT NULL DEFAULT 'CADRE' CHECK (agent_kind IN ('CADRE','CSC','ASHA','ANGANWADI','SHG','PANCHAYAT','NAGRIK_MITRA')),
  appointment_id  uuid,
  training_status text NOT NULL DEFAULT 'PENDING' CHECK (training_status IN ('PENDING','CERTIFIED','REVOKED')),
  device_binding  text,
  verified_by     uuid,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((affiliation = 'PARTY' AND unit_id IS NOT NULL) OR affiliation = 'NONE')
);

CREATE TABLE party.assignments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id       uuid NOT NULL REFERENCES party.workers(id),
  area_kind       text NOT NULL CHECK (area_kind IN ('NODE','ELECTION_AREA')),
  area_id         text NOT NULL,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  valid_from      timestamptz NOT NULL DEFAULT now(),
  valid_to        timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX party_assignments_worker ON party.assignments (worker_id) WHERE revoked_at IS NULL;

CREATE TABLE party.verifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id    uuid NOT NULL REFERENCES intake.grievances(id),
  worker_id       uuid NOT NULL REFERENCES party.workers(id),
  consent_ref     text NOT NULL CHECK (length(consent_ref) BETWEEN 2 AND 120),
  outcome         text NOT NULL CHECK (outcome IN ('CONFIRMED_GENUINE','NEEDS_INFO','UNREACHABLE')),
  note_scrubbed   text CHECK (note_scrubbed IS NULL OR length(note_scrubbed) <= 1000),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE party.contact_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id    uuid NOT NULL REFERENCES intake.grievances(id),
  requester_id    uuid NOT NULL REFERENCES iam.users(id),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  purpose         text NOT NULL CHECK (length(purpose) BETWEEN 5 AND 500),
  citizen_decision text NOT NULL DEFAULT 'PENDING' CHECK (citizen_decision IN ('PENDING','GRANTED','DENIED')),
  channel_session text,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (grievance_id, requester_id)
);

CREATE TABLE party.rep_actions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id    uuid NOT NULL REFERENCES intake.grievances(id),
  area_id         text NOT NULL REFERENCES geo.election_areas(id),
  actor_id        uuid NOT NULL REFERENCES iam.users(id),
  action_kind     text NOT NULL CHECK (action_kind IN ('ESCALATE','ENDORSE','FOLLOW_UP')),
  note            text NOT NULL CHECK (length(note) BETWEEN 5 AND 1000),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE party.access_log (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES iam.users(id),
  party_code      text NOT NULL,
  view_name       text NOT NULL,
  filters         jsonb NOT NULL DEFAULT '{}'::jsonb,
  rows_returned   integer NOT NULL CHECK (rows_returned >= 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX party_access_log_at ON party.access_log (created_at DESC);

CREATE TABLE party.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('party');

GRANT USAGE ON SCHEMA public TO np_party_rw;
GRANT USAGE ON SCHEMA party TO np_party_rw;
GRANT SELECT, INSERT, UPDATE ON party.units, party.workers, party.assignments, party.verifications, party.contact_requests, party.rep_actions, party.access_log TO np_party_rw;
GRANT USAGE ON SEQUENCE party.access_log_id_seq TO np_party_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON party.rate_limits TO np_party_rw;
GRANT INSERT ON party.audit_outbox TO np_party_rw;
GRANT USAGE ON SEQUENCE party.audit_outbox_id_seq TO np_party_rw;
GRANT USAGE ON SCHEMA party TO np_audit_relay;
GRANT SELECT, DELETE ON party.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, geo, intake, consent, iam TO np_party_rw;
GRANT SELECT ON platform.scope_nodes, geo.election_areas, geo.area_nodes, geo.representatives, consent.records TO np_party_rw;
GRANT SELECT (id, display_name, status) ON iam.users TO np_party_rw;
GRANT SELECT (id, reference_code, node_id, service_id, entity_id, complainant_type, citizen_id, receipt_hash, subject, summary_scrubbed, status, sla_due_at, escalation_level, created_at, locality_id) ON intake.grievances TO np_party_rw;
GRANT UPDATE (escalation_level, updated_at) ON intake.grievances TO np_party_rw;
GRANT INSERT ON intake.grievance_events TO np_party_rw;

-- =========================================================================
-- 3. mcc (Election Model Code of Conduct overlay)
-- =========================================================================
CREATE SCHEMA mcc;
REVOKE ALL ON SCHEMA mcc FROM PUBLIC;

CREATE TABLE mcc.signer_keys (
  key_id          text PRIMARY KEY CHECK (length(key_id) BETWEEN 4 AND 64),
  authority_name  text NOT NULL,
  public_key      text NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  change_request_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mcc.bundles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_seq      bigint NOT NULL UNIQUE CHECK (bundle_seq >= 1),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  order_ref       text NOT NULL CHECK (length(order_ref) BETWEEN 2 AND 120),
  order_set_hash  bytea NOT NULL,
  rules           jsonb NOT NULL,            -- [{featureCode, mode: 'ALLOW'|'ALLOW_AUDITED'|'LIMIT'|'BLOCK', limitPerHour?}]
  valid_from      timestamptz NOT NULL,
  valid_to        timestamptz NOT NULL,
  key_id          text NOT NULL REFERENCES mcc.signer_keys(key_id),
  signature       bytea NOT NULL,
  state           text NOT NULL DEFAULT 'STAGED' CHECK (state IN ('STAGED','ACTIVE','LIFTED','REVOKED')),
  issued_by       uuid REFERENCES iam.users(id),
  approved_by     uuid REFERENCES iam.users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to > valid_from)
);
CREATE INDEX mcc_bundles_active ON mcc.bundles (node_id, state, valid_from, valid_to);

CREATE TABLE mcc.enforcement_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id       uuid NOT NULL REFERENCES mcc.bundles(id),
  feature_code    text NOT NULL,
  actor_role      text NOT NULL,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  decision        text NOT NULL CHECK (decision IN ('ALLOW','ALLOW_AUDITED','LIMIT','BLOCK')),
  order_ref       text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mcc.held_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id       uuid NOT NULL REFERENCES mcc.bundles(id),
  feature_code    text NOT NULL,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  payload_ref     text NOT NULL,
  payload         jsonb NOT NULL,
  scheduled_for   timestamptz,
  state           text NOT NULL DEFAULT 'HELD' CHECK (state IN ('HELD','RELEASED','CANCELLED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  released_at     timestamptz
);

CREATE TABLE mcc.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('mcc');

GRANT USAGE ON SCHEMA public TO np_mcc_rw;
GRANT USAGE ON SCHEMA mcc TO np_mcc_rw;
GRANT SELECT, INSERT, UPDATE ON mcc.signer_keys, mcc.bundles, mcc.enforcement_events, mcc.held_items TO np_mcc_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON mcc.rate_limits TO np_mcc_rw;
GRANT INSERT ON mcc.audit_outbox TO np_mcc_rw;
GRANT USAGE ON SEQUENCE mcc.audit_outbox_id_seq TO np_mcc_rw;
GRANT USAGE ON SCHEMA mcc TO np_audit_relay;
GRANT SELECT, DELETE ON mcc.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform TO np_mcc_rw;
GRANT SELECT ON platform.scope_nodes TO np_mcc_rw;

-- =========================================================================
-- 4. gov (Civic Oversight Councils, VRF lot draws, CROSS_GROUP decisions)
-- =========================================================================
CREATE SCHEMA gov;
REVOKE ALL ON SCHEMA gov FROM PUBLIC;

CREATE TABLE gov.councils (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  level               text NOT NULL CHECK (level IN ('DISTRICT','STATE','NATIONAL','WARD_COMMITTEE')),
  node_id             text NOT NULL REFERENCES platform.scope_nodes(id),
  charter_version     integer NOT NULL DEFAULT 1,
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INTERIM','DISSOLVED')),
  interim             boolean NOT NULL DEFAULT false,
  interim_expires_at  timestamptz,
  change_request_id   uuid,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gov.seats (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  council_id      uuid NOT NULL REFERENCES gov.councils(id),
  seat_group      text NOT NULL CHECK (seat_group IN ('CITIZEN','PARTY','GOVERNMENT','JUDICIAL')),
  party_code      text,
  term_months     integer NOT NULL DEFAULT 12 CHECK (term_months BETWEEN 1 AND 60),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gov.members (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seat_id         uuid NOT NULL REFERENCES gov.seats(id),
  council_id      uuid NOT NULL REFERENCES gov.councils(id),
  person_kind     text NOT NULL CHECK (person_kind IN ('CITIZEN','STAFF','PARTY','JUDICIAL')),
  user_id         uuid REFERENCES iam.users(id),
  party_code      text,
  selected_by     text NOT NULL CHECK (selected_by IN ('LOT','PARTY_NOMINATION','DM_NOMINATION','DLSA_NOMINATION','COUNCIL_CONSENSUS')),
  draw_seed       text,
  pool_hash       bytea,
  term_start      date NOT NULL DEFAULT CURRENT_DATE,
  term_end        date NOT NULL,
  removed_at      timestamptz,
  removal_reason  text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gov_members_council ON gov.members (council_id) WHERE removed_at IS NULL;

CREATE TABLE gov.conflicts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id       uuid NOT NULL REFERENCES gov.members(id),
  kind            text NOT NULL CHECK (kind IN ('FINANCIAL','FAMILY','POLITICAL','CONTRACTOR','EMPLOYMENT','OTHER')),
  description     text NOT NULL CHECK (length(description) BETWEEN 5 AND 1000),
  declared_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gov.meetings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  council_id      uuid NOT NULL REFERENCES gov.councils(id),
  held_at         timestamptz NOT NULL,
  agenda          text NOT NULL CHECK (length(agenda) BETWEEN 5 AND 4000),
  attendance      jsonb NOT NULL DEFAULT '[]'::jsonb,
  minutes_text    text,
  published_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gov.decisions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  council_id        uuid NOT NULL REFERENCES gov.councils(id),
  meeting_id        uuid REFERENCES gov.meetings(id),
  subject_kind      text NOT NULL CHECK (subject_kind IN ('APPOINTMENT','REMOVAL','THRESHOLD','CHARTER','APPEAL','PUBLISHING','POLICY')),
  subject_ref       text NOT NULL,
  summary           text NOT NULL CHECK (length(summary) BETWEEN 5 AND 2000),
  outcome           text NOT NULL DEFAULT 'PENDING' CHECK (outcome IN ('PENDING','PASSED','REJECTED')),
  reasons           text,
  change_request_id uuid,
  decided_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gov.votes (
  decision_id     uuid NOT NULL REFERENCES gov.decisions(id),
  member_id       uuid NOT NULL REFERENCES gov.members(id),
  seat_group      text NOT NULL CHECK (seat_group IN ('CITIZEN','PARTY','GOVERNMENT','JUDICIAL')),
  vote            text NOT NULL CHECK (vote IN ('APPROVE','REJECT','ABSTAIN')),
  recused         boolean NOT NULL DEFAULT false,
  voted_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (decision_id, member_id)
);

CREATE TABLE gov.appointments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  council_id      uuid NOT NULL REFERENCES gov.councils(id),
  role            text NOT NULL CHECK (role IN ('MODERATOR','RETALIATION_CELL','NEUTRALITY_PANEL','NAGRIK_MITRA')),
  user_id         uuid NOT NULL REFERENCES iam.users(id),
  decision_id     uuid NOT NULL REFERENCES gov.decisions(id),
  term_end        date NOT NULL,
  eligibility     jsonb NOT NULL DEFAULT '{}'::jsonb,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gov.appeals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  council_id      uuid NOT NULL REFERENCES gov.councils(id),
  subject_kind    text NOT NULL,
  subject_id      uuid NOT NULL,
  appellant_kind  text NOT NULL,
  bench           jsonb NOT NULL DEFAULT '[]'::jsonb,
  decision        text NOT NULL DEFAULT 'PENDING' CHECK (decision IN ('PENDING','UPHELD','OVERTURNED','REMANDED')),
  reasons         text,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gov.charters (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                text NOT NULL CHECK (kind IN ('COUNCIL','DATA_TRUST')),
  version             integer NOT NULL CHECK (version >= 1),
  text_en             text NOT NULL,
  text_hi             text NOT NULL,
  adopted_decision_id uuid REFERENCES gov.decisions(id),
  effective_from      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, version)
);

CREATE TABLE gov.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('gov');

GRANT USAGE ON SCHEMA public TO np_gov_rw;
GRANT USAGE ON SCHEMA gov TO np_gov_rw;
GRANT SELECT, INSERT, UPDATE ON gov.councils, gov.seats, gov.members, gov.conflicts, gov.meetings, gov.decisions, gov.votes, gov.appointments, gov.appeals, gov.charters TO np_gov_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON gov.rate_limits TO np_gov_rw;
GRANT INSERT ON gov.audit_outbox TO np_gov_rw;
GRANT USAGE ON SEQUENCE gov.audit_outbox_id_seq TO np_gov_rw;
GRANT USAGE ON SCHEMA gov TO np_audit_relay;
GRANT SELECT, DELETE ON gov.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, iam TO np_gov_rw;
GRANT SELECT, INSERT, UPDATE ON platform.change_requests TO np_gov_rw;
GRANT SELECT ON platform.scope_nodes, platform.change_request_kinds, iam.role_assignments TO np_gov_rw;
GRANT SELECT (id, display_name, status) ON iam.users TO np_gov_rw;

-- =========================================================================
-- 5. forum (Public threads, formal questions, needs, moderation, Jan Sunwai, promises)
-- =========================================================================
CREATE SCHEMA forum;
REVOKE ALL ON SCHEMA forum FROM PUBLIC;

CREATE TABLE forum.moderation_rules (
  code            text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{2,40}$'),
  text_en         text NOT NULL,
  text_hi         text NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  effective_from  timestamptz NOT NULL DEFAULT now(),
  active          boolean NOT NULL DEFAULT true
);
INSERT INTO forum.moderation_rules (code, text_en, text_hi) VALUES
  ('PII_DOX', 'Personal names, phone numbers or addresses cannot be published without consent.', 'बिना सहमति निजी नाम, फोन नंबर या पता प्रकाशित नहीं किया जा सकता।'),
  ('HATE_SPEECH', 'Abusive, hateful or communal remarks are hidden under moderation policy.', 'अपमानजनक, घृणास्पद या सांप्रदायिक टिप्पणियाँ नीति के तहत छिपाई जाती हैं।'),
  ('SPAM', 'Repeated automated or off-subject promotional posts.', 'दोहराए गए स्वचालित या अप्रासंगिक प्रचार पोस्ट।'),
  ('CAMPAIGN_VIOLATION', 'Election campaigning or MCC-restricted political material.', 'चुनाव प्रचार या आचार संहिता द्वारा प्रतिबंधित राजनीतिक सामग्री।')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE forum.threads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_kind    text NOT NULL CHECK (subject_kind IN ('WORK','ISSUE','WARD','LOCALITY')),
  subject_id      text NOT NULL,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  title           text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
  created_by_ref  text NOT NULL,
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','LOCKED','ARCHIVED')),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX forum_threads_node ON forum.threads (node_id, created_at DESC);

CREATE TABLE forum.posts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id       uuid NOT NULL REFERENCES forum.threads(id),
  author_ref      text NOT NULL,
  author_kind     text NOT NULL CHECK (author_kind IN ('CITIZEN','OFFICER_POST','CONTRACTOR','REPRESENTATIVE','PARTY')),
  party_tag       text,
  badge           text,
  body_scrubbed   text NOT NULL CHECK (length(body_scrubbed) BETWEEN 2 AND 8000),
  lang            text NOT NULL DEFAULT 'hi' CHECK (lang IN ('hi','en')),
  media_ids       uuid[] NOT NULL DEFAULT '{}'::uuid[],
  is_official     boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'VISIBLE' CHECK (status IN ('VISIBLE','HIDDEN','QUARANTINED')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE forum.supports (
  post_id         uuid NOT NULL REFERENCES forum.posts(id),
  person_ref      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, person_ref)
);

CREATE TABLE forum.formal_questions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id        uuid NOT NULL REFERENCES forum.threads(id),
  post_id          uuid NOT NULL REFERENCES forum.posts(id),
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  office_id        uuid REFERENCES registry.offices(id),
  due_at           timestamptz NOT NULL,
  answered_post_id uuid REFERENCES forum.posts(id),
  answered_at      timestamptz,
  late             boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX forum_questions_due ON forum.formal_questions (answered_at, due_at);

CREATE TABLE forum.needs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  title           text NOT NULL CHECK (length(title) BETWEEN 3 AND 240),
  body            text NOT NULL CHECK (length(body) BETWEEN 5 AND 4000),
  created_by_ref  text NOT NULL,
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PLANNED','IN_WORK','FULFILLED')),
  linked_work_id  uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE forum.need_supports (
  need_id           uuid NOT NULL REFERENCES forum.needs(id),
  person_ref        text NOT NULL,
  resident_verified boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (need_id, person_ref)
);

CREATE TABLE forum.moderation_cases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id         uuid NOT NULL REFERENCES forum.posts(id),
  reason_code     text NOT NULL REFERENCES forum.moderation_rules(code),
  reported_by_ref text NOT NULL,
  decision        text NOT NULL DEFAULT 'PENDING' CHECK (decision IN ('PENDING','KEEP','HIDE','QUARANTINE')),
  decided_by      uuid REFERENCES iam.users(id),
  decided_at      timestamptz,
  appeal_decision text CHECK (appeal_decision IS NULL OR appeal_decision IN ('UPHELD','OVERTURNED')),
  appeal_by       uuid REFERENCES iam.users(id),
  appealed_at     timestamptz,
  order_ref       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (appeal_by IS NULL OR appeal_by <> decided_by)
);

CREATE TABLE forum.hearings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  title_en        text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 240),
  title_hi        text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 240),
  host_title      text NOT NULL,
  place           text NOT NULL,
  starts_at       timestamptz NOT NULL,
  max_slots       integer NOT NULL DEFAULT 30 CHECK (max_slots BETWEEN 1 AND 500),
  status          text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','IN_PROGRESS','COMPLETED','CANCELLED')),
  created_by      uuid REFERENCES iam.users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE forum.hearing_slots (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hearing_id      uuid NOT NULL REFERENCES forum.hearings(id),
  citizen_ref     text NOT NULL,
  grievance_id    uuid REFERENCES intake.grievances(id),
  slot_no         integer NOT NULL,
  outcome         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hearing_id, citizen_ref),
  UNIQUE (hearing_id, slot_no)
);

CREATE TABLE forum.promises (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  made_by_kind     text NOT NULL CHECK (made_by_kind IN ('OFFICER','REPRESENTATIVE','COUNCIL','PARTY')),
  made_by_ref      text NOT NULL,
  made_at_kind     text NOT NULL CHECK (made_at_kind IN ('HEARING','COUNCIL','DESK')),
  text             text NOT NULL CHECK (length(text) BETWEEN 5 AND 2000),
  due_on           date NOT NULL,
  status           text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','KEPT','OVERDUE','BROKEN')),
  evidence_post_id uuid REFERENCES forum.posts(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE forum.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('forum');

GRANT USAGE ON SCHEMA public TO np_forum_rw;
GRANT USAGE ON SCHEMA forum TO np_forum_rw;
GRANT SELECT, INSERT, UPDATE ON forum.moderation_rules, forum.threads, forum.posts, forum.supports, forum.formal_questions, forum.needs, forum.need_supports, forum.moderation_cases, forum.hearings, forum.hearing_slots, forum.promises TO np_forum_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON forum.rate_limits TO np_forum_rw;
GRANT INSERT ON forum.audit_outbox TO np_forum_rw;
GRANT USAGE ON SEQUENCE forum.audit_outbox_id_seq TO np_forum_rw;
GRANT USAGE ON SCHEMA forum TO np_audit_relay;
GRANT SELECT, DELETE ON forum.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, registry, intake, mcc, iam TO np_forum_rw;
GRANT SELECT ON platform.scope_nodes, platform.classification_values, registry.offices, mcc.bundles, iam.role_assignments TO np_forum_rw;
GRANT SELECT (id, reference_code, node_id, subject, summary_scrubbed, status) ON intake.grievances TO np_forum_rw;
GRANT SELECT (id, display_name) ON iam.users TO np_forum_rw;

-- =========================================================================
-- 6. learn (Bilingual role training & completion gates, F38)
-- =========================================================================
CREATE SCHEMA learn;
REVOKE ALL ON SCHEMA learn FROM PUBLIC;

CREATE TABLE learn.courses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_]{3,60}$'),
  role            text NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  title_en        text NOT NULL,
  title_hi        text NOT NULL,
  modules         jsonb NOT NULL,            -- [{id, headingEn, headingHi, bodyEn, bodyHi}]
  quiz            jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{qEn, qHi, choicesEn, choicesHi, answerIndex}]
  pass_score      integer NOT NULL DEFAULT 80 CHECK (pass_score BETWEEN 1 AND 100),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

INSERT INTO learn.courses (code, role, title_en, title_hi, modules, quiz, pass_score) VALUES
  ('COURSE_ASSISTED_AGENT_V1', 'ASSISTED_AGENT', 'Assisted Filing & Consent Rules', 'सहायक शिकायत प्रविष्टि एवं सहमति नियम',
   '[{"id":"m1","headingEn":"Consent First","headingHi":"पहले सहमति","bodyEn":"Never file or read a citizen complaint without recording consent and keeping personal numbers private.","bodyHi":"बिना सहमति के कभी शिकायत दर्ज न करें और फोन नंबर गोपनीय रखें।"}]'::jsonb,
   '[{"qEn":"Can an agent view citizen phone numbers without explicit approval?","qHi":"क्या एजेंट बिना सहमति के नागरिक का फोन देख सकता है?","choicesEn":["No","Yes"],"choicesHi":["नहीं","हाँ"],"answerIndex":0}]'::jsonb,
   80),
  ('COURSE_PARTY_WORKER_V1', 'PARTY_WORKER', 'Party Worker Boundary & Privacy', 'दल कार्यकर्ता सीमाएँ एवं गोपनीयता',
   '[{"id":"m1","headingEn":"Parity & Scrubbed Views","headingHi":"समानता और छिपी पहचान","bodyEn":"All parties receive identical non-personal area views. Request citizen contact only with informed opt-in.","bodyHi":"सभी दलों को समान गैर-निजी क्षेत्रीय दृश्य मिलते हैं। संपर्क अनुरोध केवल नागरिक सहमति से ही करें।"}]'::jsonb,
   '[{"qEn":"Are bulk downloads of citizen identities permitted for party workers?","qHi":"क्या दल कार्यकर्ताओं को नागरिकों की पहचान बल्क में डाउनलोड करने की अनुमति है?","choicesEn":["No","Yes"],"choicesHi":["नहीं","हाँ"],"answerIndex":0}]'::jsonb,
   80),
  ('COURSE_OFFICER_SLA_V1', 'OFFICER', 'Grievance Triage, SLA & Audit Integrity', 'शिकायत निस्तारण, SLA एवं ऑडिट नियम',
   '[{"id":"m1","headingEn":"Truthful Closures","headingHi":"सत्यनिष्ठ निस्तारण","bodyEn":"Attach geo-verified site proof when resolving field issues. Retaliation or fake closures are logged immutably.","bodyHi":"निस्तारण के समय स्थल-प्रमाण संलग्न करें। प्रतिशोध या झूठा निस्तारण ऑडिट में दर्ज होता है।"}]'::jsonb,
   '[{"qEn":"Can an officer delete an audit trail entry?","qHi":"क्या कोई अधिकारी ऑडिट प्रविष्टि हटा सकता है?","choicesEn":["No","Yes"],"choicesHi":["नहीं","हाँ"],"answerIndex":0}]'::jsonb,
   80)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE learn.completions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES iam.users(id),
  course_id       uuid NOT NULL REFERENCES learn.courses(id),
  score           integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  passed          boolean NOT NULL,
  completed_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, course_id)
);

CREATE TABLE learn.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('learn');

GRANT USAGE ON SCHEMA public TO np_learn_rw;
GRANT USAGE ON SCHEMA learn TO np_learn_rw;
GRANT SELECT, INSERT, UPDATE ON learn.courses, learn.completions TO np_learn_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON learn.rate_limits TO np_learn_rw;
GRANT INSERT ON learn.audit_outbox TO np_learn_rw;
GRANT USAGE ON SEQUENCE learn.audit_outbox_id_seq TO np_learn_rw;
GRANT USAGE ON SCHEMA learn TO np_audit_relay;
GRANT SELECT, DELETE ON learn.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, iam TO np_learn_rw;
GRANT SELECT ON platform.scope_nodes TO np_learn_rw;
GRANT SELECT (id, display_name, status) ON iam.users TO np_learn_rw;

-- =========================================================================
-- 7. platform CROSS_GROUP quorum & Phase 7 change-request kinds
-- =========================================================================
ALTER TABLE platform.change_requests
  ADD COLUMN IF NOT EXISTS quorum_kind text NOT NULL DEFAULT 'GOVERNOR' CHECK (quorum_kind IN ('GOVERNOR','CROSS_GROUP')),
  ADD COLUMN IF NOT EXISTS gov_decision_id uuid;

INSERT INTO platform.change_request_kinds (kind, module, added_in) VALUES
  ('GEO_AREA_SET', 'geo', '0033'),
  ('GEO_REP_SET', 'geo', '0033'),
  ('PARTY_UNIT_SET', 'party', '0033'),
  ('MCC_KEY_SET', 'mcc', '0033'),
  ('GOV_COUNCIL_SET', 'gov', '0033'),
  ('GOV_DECISION_ENFORCE', 'gov', '0033'),
  ('FORUM_RULE_SET', 'forum', '0033')
ON CONFLICT (kind) DO NOTHING;

GRANT USAGE ON SCHEMA geo, party, mcc, gov, forum TO np_platform_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON geo.election_areas, geo.area_nodes, geo.representatives TO np_platform_rw;
GRANT SELECT, INSERT, UPDATE ON party.units, mcc.signer_keys, gov.councils, forum.moderation_rules TO np_platform_rw;
GRANT SELECT ON gov.seats, gov.members, gov.decisions, gov.votes TO np_platform_rw;
GRANT INSERT, UPDATE ON gov.appointments TO np_platform_rw;
GRANT USAGE ON SCHEMA party TO np_iam_rw;
GRANT SELECT, UPDATE ON party.assignments TO np_iam_rw;
