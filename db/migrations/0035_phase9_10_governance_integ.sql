-- 0035 Phase 9 & 10 Operational Maturity, Vault, Polls, Public Outputs, Omnichannel, Intelligence, Crisis & External Connectors:
--   * vault   — OID-keyed officer career vault (append-only hash chain), access log, M4 transfer packages & HRMS feed
--   * poll    — decoupled civic/party/system polls (responses & nullifiers physically separate), neutrality reviews, k=20 floor
--   * pub     — "You said, we did" action records, public commendations, 24h-lagged k=20 snapshots & signed dossiers (F39, F48, F58)
--   * channel — omnichannel IVR / SMS / WhatsApp session state & scrubbed message ledger (anonymity-preserving)
--   * intel   — advisory category/entity predictions & semantic clusters (reads scrubbed text only, never auto-closes/rejects)
--   * crisis  — emergency crisis activations & hierarchical relief resource transfers (F67)
--   * Extensions to "case", intake & integ for external legal referrals (F57/F59/F60), portal links (F131), sensitive flags (F130), paper slips (F129) & webhook ingestion

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_vault_rw') THEN CREATE ROLE np_vault_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_poll_rw') THEN CREATE ROLE np_poll_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_pub_rw') THEN CREATE ROLE np_pub_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_channel_rw') THEN CREATE ROLE np_channel_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_intel_rw') THEN CREATE ROLE np_intel_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_crisis_rw') THEN CREATE ROLE np_crisis_rw NOLOGIN; END IF;
END $$;

-- =========================================================================
-- 1. vault (Official Career Vault, append-only hash chain & HRMS feed)
-- =========================================================================
CREATE SCHEMA vault;
REVOKE ALL ON SCHEMA vault FROM PUBLIC;

CREATE TABLE vault.officials (
  oid         text PRIMARY KEY CHECK (oid ~ '^[0-9a-f]{16,64}$'),
  user_id     uuid NOT NULL UNIQUE REFERENCES iam.users(id),
  cadre       text NOT NULL,
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','TRANSFERRED','RETIRED')),
  custodian   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vault.postings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oid         text NOT NULL REFERENCES vault.officials(oid),
  office_ref  text NOT NULL,
  node_id     text NOT NULL REFERENCES platform.scope_nodes(id),
  from_date   date NOT NULL,
  to_date     date,
  charge_type text NOT NULL CHECK (charge_type IN ('SUBSTANTIVE','ADDITIONAL','INTERIM')),
  order_ref   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vault.record_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oid          text NOT NULL REFERENCES vault.officials(oid),
  seq          integer NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('ATTRIBUTED_REVIEW','COMMENDATION','POSTING','FINAL_ORDER','REPLY')),
  posting_ref  uuid REFERENCES vault.postings(id),
  evidence_ref jsonb NOT NULL,              -- {podId, caseOrNoticeId, auditHashHex} — never raw PII
  summary      text NOT NULL CHECK (length(summary) BETWEEN 5 AND 2000),
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','FINAL','APPEALED','OVERTURNED')),
  reviewer_id  uuid REFERENCES iam.users(id),
  prev_hash    bytea NOT NULL,
  item_hash    bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (oid, seq)
);

CREATE TABLE vault.replies (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_item_id uuid NOT NULL REFERENCES vault.record_items(id),
  oid            text NOT NULL REFERENCES vault.officials(oid),
  reply_text     text NOT NULL CHECK (length(reply_text) BETWEEN 5 AND 4000),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vault.packages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oid         text NOT NULL REFERENCES vault.officials(oid),
  from_vault  text NOT NULL,
  to_vault    text NOT NULL,
  merkle_root bytea NOT NULL,
  signature   bytea NOT NULL,
  key_id      text NOT NULL,
  state       text NOT NULL DEFAULT 'SEALED' CHECK (state IN ('SEALED','SENT','RECEIPTED')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vault.receipts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL UNIQUE REFERENCES vault.packages(id),
  verified   boolean NOT NULL,
  signer_id  text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vault.access_log (
  id          bigserial PRIMARY KEY,
  oid         text NOT NULL REFERENCES vault.officials(oid),
  viewer_id   uuid NOT NULL REFERENCES iam.users(id),
  viewer_role text NOT NULL,
  purpose     text NOT NULL,
  accessed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vault.hr_feed_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_item_id uuid NOT NULL REFERENCES vault.record_items(id),
  mode           text NOT NULL CHECK (mode IN ('SHADOW','LIVE')),
  target_system  text NOT NULL,
  sent_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vault.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('vault');

GRANT USAGE ON SCHEMA public TO np_vault_rw;
GRANT USAGE ON SCHEMA vault TO np_vault_rw;
GRANT SELECT, INSERT, UPDATE ON vault.officials, vault.postings, vault.record_items, vault.replies, vault.packages, vault.receipts, vault.access_log, vault.hr_feed_log TO np_vault_rw;
GRANT USAGE ON SEQUENCE vault.access_log_id_seq TO np_vault_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON vault.rate_limits TO np_vault_rw;
GRANT INSERT ON vault.audit_outbox TO np_vault_rw;
GRANT USAGE ON SEQUENCE vault.audit_outbox_id_seq TO np_vault_rw;
GRANT USAGE ON SCHEMA vault TO np_audit_relay;
GRANT SELECT, DELETE ON vault.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, iam TO np_vault_rw;
GRANT SELECT ON platform.scope_nodes TO np_vault_rw;
GRANT SELECT (id, display_name) ON iam.users TO np_vault_rw;

-- =========================================================================
-- 2. poll (Decoupled civic/party/system polls with k=20 & nullifier split)
-- =========================================================================
CREATE SCHEMA poll;
REVOKE ALL ON SCHEMA poll FROM PUBLIC;

CREATE TABLE poll.polls (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  publisher_class text NOT NULL CHECK (publisher_class IN ('GOVT','PARTY','SYSTEM')),
  title_en        text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 240),
  title_hi        text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 240),
  questions       jsonb NOT NULL,            -- [{id, qEn, qHi, optionsEn[], optionsHi[]}]
  closes_at       timestamptz NOT NULL,
  neutrality_ok   boolean NOT NULL DEFAULT false,
  reviewed_by     uuid REFERENCES iam.users(id),
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','OPEN','CLOSED','PUBLISHED')),
  created_by      uuid REFERENCES iam.users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Deliberately shares NO foreign/person key with poll.responses!
CREATE TABLE poll.nullifiers (
  poll_id        uuid NOT NULL REFERENCES poll.polls(id),
  nullifier_hash bytea NOT NULL,
  voted_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, nullifier_hash)
);

CREATE TABLE poll.responses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id      uuid NOT NULL REFERENCES poll.polls(id),
  answers      jsonb NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE poll.optins (
  person_ref      text NOT NULL,
  publisher_class text NOT NULL CHECK (publisher_class IN ('GOVT','PARTY','SYSTEM')),
  opted_in        boolean NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person_ref, publisher_class)
);

CREATE TABLE poll.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('poll');

GRANT USAGE ON SCHEMA public TO np_poll_rw;
GRANT USAGE ON SCHEMA poll TO np_poll_rw;
GRANT SELECT, INSERT, UPDATE ON poll.polls, poll.nullifiers, poll.responses, poll.optins TO np_poll_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON poll.rate_limits TO np_poll_rw;
GRANT INSERT ON poll.audit_outbox TO np_poll_rw;
GRANT USAGE ON SEQUENCE poll.audit_outbox_id_seq TO np_poll_rw;
GRANT USAGE ON SCHEMA poll TO np_audit_relay;
GRANT SELECT, DELETE ON poll.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, consent TO np_poll_rw;
GRANT SELECT ON platform.scope_nodes, consent.records TO np_poll_rw;

-- =========================================================================
-- 3. pub (Public Action Records "You said, we did", Commendations & Snapshots)
-- =========================================================================
CREATE SCHEMA pub;
REVOKE ALL ON SCHEMA pub FROM PUBLIC;

CREATE TABLE pub.action_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id       text NOT NULL REFERENCES platform.scope_nodes(id),
  office_id     uuid REFERENCES registry.offices(id),
  source_type   text NOT NULL CHECK (source_type IN ('GRIEVANCE_CLUSTER','WORK','HEARING','NEED')),
  source_id     uuid NOT NULL,
  title_en      text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 240),
  title_hi      text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 240),
  summary_en    text NOT NULL,
  summary_hi    text NOT NULL,
  cost_inr      numeric(14,2),
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  published_at  timestamptz NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES iam.users(id)
);

CREATE TABLE pub.commendations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id     text NOT NULL REFERENCES platform.scope_nodes(id),
  office_id   uuid REFERENCES registry.offices(id),
  post_id     uuid REFERENCES registry.posts(id),
  person_ref  text NOT NULL,
  note        text NOT NULL CHECK (length(note) BETWEEN 5 AND 1000),
  verified    boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pub.snapshots (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      text NOT NULL REFERENCES platform.scope_nodes(id),
  period       text NOT NULL,
  payload      jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (node_id, period)
);

CREATE TABLE pub.dossiers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      text NOT NULL REFERENCES platform.scope_nodes(id),
  purpose      text NOT NULL,
  merkle_root  bytea NOT NULL,
  signature    bytea,
  requested_by uuid REFERENCES iam.users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pub.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('pub');

GRANT USAGE ON SCHEMA public TO np_pub_rw;
GRANT USAGE ON SCHEMA pub TO np_pub_rw;
GRANT SELECT, INSERT, UPDATE ON pub.action_records, pub.commendations, pub.snapshots, pub.dossiers TO np_pub_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON pub.rate_limits TO np_pub_rw;
GRANT INSERT ON pub.audit_outbox TO np_pub_rw;
GRANT USAGE ON SEQUENCE pub.audit_outbox_id_seq TO np_pub_rw;
GRANT USAGE ON SCHEMA pub TO np_audit_relay;
GRANT SELECT, DELETE ON pub.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, registry, mcc, accountability TO np_pub_rw;
GRANT SELECT ON platform.scope_nodes, registry.offices, registry.posts, mcc.bundles, accountability.process_metrics_daily TO np_pub_rw;

-- =========================================================================
-- 4. channel (Omnichannel SMS / IVR / WhatsApp state & scrubbed transcripts)
-- =========================================================================
CREATE SCHEMA channel;
REVOKE ALL ON SCHEMA channel FROM PUBLIC;

CREATE TABLE channel.sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_kind text NOT NULL CHECK (channel_kind IN ('SMS','USSD','WHATSAPP','IVR','WEB_KIOSK')),
  session_ref  text NOT NULL UNIQUE,
  node_id      text REFERENCES platform.scope_nodes(id),
  locale       text NOT NULL DEFAULT 'hi' CHECK (locale IN ('hi','en')),
  state        text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','HANDED_OFF','EMERGENCY_TRANSFER','CLOSED')),
  grievance_id uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel.messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES channel.sessions(id),
  direction     text NOT NULL CHECK (direction IN ('INBOUND','OUTBOUND')),
  body_scrubbed text NOT NULL CHECK (length(body_scrubbed) BETWEEN 1 AND 2000),
  intent        text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('channel');

GRANT USAGE ON SCHEMA public TO np_channel_rw;
GRANT USAGE ON SCHEMA channel TO np_channel_rw;
GRANT SELECT, INSERT, UPDATE ON channel.sessions, channel.messages TO np_channel_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON channel.rate_limits TO np_channel_rw;
GRANT INSERT ON channel.audit_outbox TO np_channel_rw;
GRANT USAGE ON SEQUENCE channel.audit_outbox_id_seq TO np_channel_rw;
GRANT USAGE ON SCHEMA channel TO np_audit_relay;
GRANT SELECT, DELETE ON channel.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, intake TO np_channel_rw;
GRANT SELECT ON platform.scope_nodes TO np_channel_rw;
GRANT SELECT (id, reference_code, node_id, status, updated_at) ON intake.grievances TO np_channel_rw;

-- =========================================================================
-- 5. intel (Advisory AI/NLP classifications, entities & semantic clusters)
-- =========================================================================
CREATE SCHEMA intel;
REVOKE ALL ON SCHEMA intel FROM PUBLIC;

CREATE TABLE intel.predictions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id         uuid NOT NULL REFERENCES intake.grievances(id),
  model_version        text NOT NULL,
  suggested_category   text NOT NULL,
  suggested_dept_code  text,
  confidence           numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  entities             jsonb NOT NULL DEFAULT '[]'::jsonb,
  advisory_only        boolean NOT NULL DEFAULT true,
  accepted_by_staff    boolean,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE intel.clusters (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      text NOT NULL REFERENCES platform.scope_nodes(id),
  topic_label  text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  member_count integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE intel.cluster_members (
  cluster_id   uuid NOT NULL REFERENCES intel.clusters(id),
  grievance_id uuid NOT NULL REFERENCES intake.grievances(id),
  similarity   numeric(4,3) NOT NULL CHECK (similarity BETWEEN 0 AND 1),
  PRIMARY KEY (cluster_id, grievance_id)
);

CREATE TABLE intel.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('intel');

GRANT USAGE ON SCHEMA public TO np_intel_rw;
GRANT USAGE ON SCHEMA intel TO np_intel_rw;
GRANT SELECT, INSERT, UPDATE ON intel.predictions, intel.clusters, intel.cluster_members TO np_intel_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON intel.rate_limits TO np_intel_rw;
GRANT INSERT ON intel.audit_outbox TO np_intel_rw;
GRANT USAGE ON SEQUENCE intel.audit_outbox_id_seq TO np_intel_rw;
GRANT USAGE ON SCHEMA intel TO np_audit_relay;
GRANT SELECT, DELETE ON intel.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, intake TO np_intel_rw;
GRANT SELECT ON platform.scope_nodes TO np_intel_rw;
GRANT SELECT (id, node_id, subject, summary_scrubbed, subtype) ON intake.grievances TO np_intel_rw;

-- =========================================================================
-- 6. crisis (Disaster / Crisis mode & resource coordination, F67)
-- =========================================================================
CREATE SCHEMA crisis;
REVOKE ALL ON SCHEMA crisis FROM PUBLIC;

CREATE TABLE crisis.activations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind              text NOT NULL CHECK (kind IN ('FLOOD','CYCLONE','EARTHQUAKE','EPIDEMIC','HEATWAVE','INFRA_COLLAPSE','OTHER')),
  node_ids          text[] NOT NULL,
  title_en          text NOT NULL,
  title_hi          text NOT NULL,
  active_from       timestamptz NOT NULL DEFAULT now(),
  active_until      timestamptz,
  activated_by      uuid NOT NULL REFERENCES iam.users(id),
  ratified_cr_id    uuid,
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ENDED'))
);

CREATE TABLE crisis.resource_transfers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activation_id  uuid NOT NULL REFERENCES crisis.activations(id),
  from_node_id   text NOT NULL REFERENCES platform.scope_nodes(id),
  to_node_id     text NOT NULL REFERENCES platform.scope_nodes(id),
  resource_kind  text NOT NULL,
  quantity       integer NOT NULL CHECK (quantity >= 1),
  status         text NOT NULL DEFAULT 'DISPATCHED' CHECK (status IN ('DISPATCHED','DELIVERED','CANCELLED')),
  dispatched_by  uuid NOT NULL REFERENCES iam.users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE crisis.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('crisis');

GRANT USAGE ON SCHEMA public TO np_crisis_rw;
GRANT USAGE ON SCHEMA crisis TO np_crisis_rw;
GRANT SELECT, INSERT, UPDATE ON crisis.activations, crisis.resource_transfers TO np_crisis_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON crisis.rate_limits TO np_crisis_rw;
GRANT INSERT ON crisis.audit_outbox TO np_crisis_rw;
GRANT USAGE ON SEQUENCE crisis.audit_outbox_id_seq TO np_crisis_rw;
GRANT USAGE ON SCHEMA crisis TO np_audit_relay;
GRANT SELECT, DELETE ON crisis.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform TO np_crisis_rw;
GRANT SELECT ON platform.scope_nodes TO np_crisis_rw;

-- =========================================================================
-- 7. Case, Intake & Integ Extensions (F57/F59/F60, F129, F130, F131 & Webhooks)
-- =========================================================================
CREATE TABLE "case".external_referrals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id    uuid NOT NULL REFERENCES intake.grievances(id),
  target_body     text NOT NULL CHECK (target_body IN ('LOKAYUKTA','OMBUDSMAN','NHRC','SHRC','DLSA','CPGRAMS')),
  consent_at      timestamptz NOT NULL,
  package_hash    bytea NOT NULL,
  receipt_ref     text,
  referred_by     uuid NOT NULL REFERENCES iam.users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE "case".external_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id uuid NOT NULL REFERENCES intake.grievances(id),
  portal       text NOT NULL,
  external_ref text NOT NULL,
  match_score  numeric(4,3),
  confirmed_by uuid REFERENCES iam.users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (grievance_id, portal, external_ref)
);

CREATE TABLE "case".sensitive_flags (
  grievance_id  uuid PRIMARY KEY REFERENCES intake.grievances(id),
  kind          text NOT NULL CHECK (kind IN ('POSH','MINOR','MEDICAL','WITNESS_SAFETY','DOMESTIC_VIOLENCE')),
  routed_to_role text NOT NULL,
  privacy_level text NOT NULL DEFAULT 'RESTRICTED' CHECK (privacy_level IN ('RESTRICTED','SEALED')),
  flagged_by    uuid NOT NULL REFERENCES iam.users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON "case".external_referrals, "case".external_links, "case".sensitive_flags TO np_case_rw;

CREATE TABLE intake.paper_slips (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      text NOT NULL REFERENCES platform.scope_nodes(id),
  media_id     uuid,
  ocr_text     text NOT NULL CHECK (length(ocr_text) BETWEEN 3 AND 8000),
  checked_by   uuid REFERENCES iam.users(id),
  grievance_id uuid REFERENCES intake.grievances(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON intake.paper_slips TO np_intake_rw;

CREATE TABLE integ.inbound_webhooks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  system_code  text NOT NULL,
  external_id  text NOT NULL,
  payload_hash bytea NOT NULL,
  payload      jsonb NOT NULL,
  verified     boolean NOT NULL DEFAULT true,
  received_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (system_code, external_id)
);
CREATE TABLE integ.dead_letters (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connector   text NOT NULL,
  external_id text,
  error_code  text NOT NULL,
  detail      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON integ.inbound_webhooks, integ.dead_letters TO np_integ_rw;

INSERT INTO platform.change_request_kinds (kind, module, added_in) VALUES
  ('CRISIS_RATIFY', 'crisis', '0035')
ON CONFLICT (kind) DO NOTHING;
GRANT USAGE ON SCHEMA crisis TO np_platform_rw;
GRANT SELECT, UPDATE ON crisis.activations TO np_platform_rw;
