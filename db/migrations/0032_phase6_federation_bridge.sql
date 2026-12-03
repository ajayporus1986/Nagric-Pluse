-- 0032 Phase 6 modules:
--   * agg    — k=20 suppressed, Laplace-noised, Merkle-signed aggregates (F80, M2)
--   * mover  — signed/encrypted inter-tier envelopes, sagas & dual-control DLQ (F79, M2–M10)
--   * hub    — state/national pod roster, batch ingest, checkpoint anchor log & logged drilldowns (F41, F42, F74)
--   * bridge — official channels, consent-bound submission packs & public unanswered ledger (F109, F111)

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_agg_rw') THEN CREATE ROLE np_agg_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_mover_rw') THEN CREATE ROLE np_mover_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_hub_rw') THEN CREATE ROLE np_hub_rw NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_bridge_rw') THEN CREATE ROLE np_bridge_rw NOLOGIN; END IF;
END $$;

-- =========================================================================
-- 1. agg (Privacy-preserving aggregator)
-- =========================================================================
CREATE SCHEMA agg;
REVOKE ALL ON SCHEMA agg FROM PUBLIC;

CREATE TABLE agg.batches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start  timestamptz NOT NULL,
  period_end    timestamptz NOT NULL,
  period_kind   text NOT NULL CHECK (period_kind IN ('15M','DAILY')),
  merkle_root   bytea NOT NULL,
  signature     bytea,
  key_id        text,
  row_count     integer NOT NULL CHECK (row_count >= 0),
  envelope_id   uuid,
  sent_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_start, period_kind)
);

CREATE TABLE agg.cells (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id             uuid NOT NULL REFERENCES agg.batches(id),
  period_start         timestamptz NOT NULL,
  period_kind          text NOT NULL CHECK (period_kind IN ('15M','DAILY')),
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  entity_code          text NOT NULL DEFAULT 'UNASSIGNED',
  category             text NOT NULL DEFAULT 'STANDARD',
  filed_raw            integer NOT NULL CHECK (filed_raw >= 0),
  filed_published      integer CHECK (filed_published IS NULL OR filed_published >= 0),
  resolved_published   integer CHECK (resolved_published IS NULL OR resolved_published >= 0),
  overdue_published    integer CHECK (overdue_published IS NULL OR overdue_published >= 0),
  escalated_published  integer CHECK (escalated_published IS NULL OR escalated_published >= 0),
  avg_resolution_hours numeric(8,2),
  suppressed           boolean NOT NULL DEFAULT false,
  epsilon              numeric(4,2) NOT NULL DEFAULT 1.00,
  leaf_hash            bytea NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_start, period_kind, node_id, entity_code, category)
);
CREATE INDEX agg_cells_node ON agg.cells (node_id, period_start DESC);
SELECT audit.create_outbox('agg');

GRANT USAGE ON SCHEMA public TO np_agg_rw;
GRANT USAGE ON SCHEMA agg TO np_agg_rw;
GRANT SELECT, INSERT, UPDATE ON agg.batches, agg.cells TO np_agg_rw;
GRANT INSERT ON agg.audit_outbox TO np_agg_rw;
GRANT USAGE ON SEQUENCE agg.audit_outbox_id_seq TO np_agg_rw;
GRANT USAGE ON SCHEMA agg TO np_audit_relay;
GRANT SELECT, DELETE ON agg.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, intake, org TO np_agg_rw;
GRANT SELECT ON platform.scope_nodes TO np_agg_rw;
GRANT SELECT (id, node_id, entity_id, subtype, status, sla_due_at, created_at, resolved_at, escalation_level) ON intake.grievances TO np_agg_rw;
GRANT SELECT (id, canonical_code) ON org.entities TO np_agg_rw;

-- =========================================================================
-- 2. mover (Signed, encrypted inter-tier Data Mover + DLQ)
-- =========================================================================
CREATE SCHEMA mover;
REVOKE ALL ON SCHEMA mover FROM PUBLIC;

CREATE TABLE mover.outbound (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id     text NOT NULL CHECK (contract_id ~ '^M(10|[1-9])$'),
  version         text NOT NULL DEFAULT '1.0',
  purpose         text NOT NULL CHECK (length(purpose) BETWEEN 2 AND 120),
  sender_pod      text NOT NULL,
  receiver_pod    text NOT NULL,
  receiver_url    text CHECK (receiver_url IS NULL OR receiver_url ~ '^https?://'),
  idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  lineage_id      uuid NOT NULL DEFAULT gen_random_uuid(),
  payload_enc     text NOT NULL,
  payload_hash    bytea NOT NULL,
  signature       bytea,
  key_id          text,
  expires_at      timestamptz NOT NULL,
  state           text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','SENT','ACKED','DEAD_LETTER')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code text,
  receipt         jsonb,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mover_outbound_due ON mover.outbound (state, next_attempt_at) WHERE state = 'PENDING';

CREATE TABLE mover.inbound (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  contract_id     text NOT NULL CHECK (contract_id ~ '^M(10|[1-9])$'),
  sender_pod      text NOT NULL,
  lineage_id      uuid NOT NULL,
  payload_hash    bytea NOT NULL,
  receipt         jsonb NOT NULL,
  applied_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mover.sagas (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  saga_kind       text NOT NULL CHECK (saga_kind IN ('CASE_TRANSFER','AGG_BATCH','CHECKPOINT_ANCHOR','DRILLDOWN')),
  subject_id      uuid NOT NULL,
  state           text NOT NULL DEFAULT 'STARTED' CHECK (state IN ('STARTED','COMPLETED','COMPENSATED','FAILED')),
  steps           jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_code      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mover.dead_letters (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outbound_id     uuid REFERENCES mover.outbound(id),
  contract_id     text NOT NULL,
  failure_class   text NOT NULL CHECK (failure_class IN ('SCHEMA','POLICY','TRANSIENT')),
  error_code      text NOT NULL,
  detail          text,
  replayed_by     uuid,
  approved_by     uuid,
  replayed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> replayed_by)
);

CREATE TABLE mover.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('mover');

GRANT USAGE ON SCHEMA public TO np_mover_rw;
GRANT USAGE ON SCHEMA mover TO np_mover_rw;
GRANT SELECT, INSERT, UPDATE ON mover.outbound, mover.inbound, mover.sagas, mover.dead_letters TO np_mover_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON mover.rate_limits TO np_mover_rw;
GRANT INSERT ON mover.audit_outbox TO np_mover_rw;
GRANT USAGE ON SEQUENCE mover.audit_outbox_id_seq TO np_mover_rw;
GRANT USAGE ON SCHEMA mover TO np_audit_relay;
GRANT SELECT, DELETE ON mover.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform TO np_mover_rw;
GRANT SELECT ON platform.scope_nodes, platform.pod_roots TO np_mover_rw;
GRANT INSERT ON mover.outbound, mover.sagas TO np_case_rw;
GRANT INSERT ON mover.outbound, mover.sagas TO np_agg_rw;

-- =========================================================================
-- 3. hub (State and National Hub ingest, transparency log & drilldowns)
-- =========================================================================
CREATE SCHEMA hub;
REVOKE ALL ON SCHEMA hub FROM PUBLIC;

CREATE TABLE hub.pod_roster (
  pod_id          text PRIMARY KEY CHECK (pod_id ~ '^[A-Za-z0-9_-]{2,64}$'),
  root_node_id    text NOT NULL REFERENCES platform.scope_nodes(id),
  public_key      text NOT NULL,
  key_id          text NOT NULL,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','QUARANTINED')),
  change_request_id uuid,
  last_batch_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hub.batches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pod_id            text NOT NULL REFERENCES hub.pod_roster(pod_id),
  period_start      timestamptz NOT NULL,
  period_kind       text NOT NULL CHECK (period_kind IN ('15M','DAILY')),
  merkle_root       bytea NOT NULL,
  signature         bytea NOT NULL,
  key_id            text NOT NULL,
  verified_at       timestamptz NOT NULL DEFAULT now(),
  quarantined       boolean NOT NULL DEFAULT false,
  quarantine_reason text,
  UNIQUE (pod_id, period_start, period_kind)
);

CREATE TABLE hub.cells (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id             uuid NOT NULL REFERENCES hub.batches(id),
  pod_id               text NOT NULL REFERENCES hub.pod_roster(pod_id),
  period_start         timestamptz NOT NULL,
  period_kind          text NOT NULL CHECK (period_kind IN ('15M','DAILY')),
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  entity_code          text NOT NULL,
  category             text NOT NULL,
  filed_count          integer CHECK (filed_count IS NULL OR filed_count >= 0),
  resolved_count       integer CHECK (resolved_count IS NULL OR resolved_count >= 0),
  overdue_count        integer CHECK (overdue_count IS NULL OR overdue_count >= 0),
  escalated_count      integer CHECK (escalated_count IS NULL OR escalated_count >= 0),
  avg_resolution_hours numeric(8,2),
  suppressed           boolean NOT NULL DEFAULT false,
  UNIQUE (pod_id, period_start, period_kind, node_id, entity_code, category)
);
CREATE INDEX hub_cells_lookup ON hub.cells (node_id, entity_code, period_start DESC);

CREATE TABLE hub.transparency_log (
  id              bigserial PRIMARY KEY,
  pod_id          text NOT NULL REFERENCES hub.pod_roster(pod_id),
  checkpoint_seq  bigint NOT NULL,
  ledger_hash     bytea NOT NULL,
  signature       bytea NOT NULL,
  key_id          text NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pod_id, checkpoint_seq)
);

CREATE TABLE hub.drilldown_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id    uuid NOT NULL,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  reason_code     text NOT NULL,
  note            text CHECK (note IS NULL OR length(note) <= 1000),
  target_pods     text[] NOT NULL DEFAULT ARRAY[]::text[],
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','COMPLETED','DENIED')),
  responses       jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz
);

CREATE TABLE hub.transferred_cases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_pod_id   text NOT NULL,
  source_case_id  uuid NOT NULL UNIQUE,
  reference_code  text NOT NULL,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  category        text NOT NULL,
  summary_scrubbed text,
  sla_due_at      timestamptz,
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','RESOLVED','RETURNED')),
  return_reason   text,
  received_at     timestamptz NOT NULL DEFAULT now(),
  returned_at     timestamptz
);

CREATE TABLE hub.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('hub');

GRANT USAGE ON SCHEMA public TO np_hub_rw;
GRANT USAGE ON SCHEMA hub TO np_hub_rw;
GRANT SELECT, INSERT, UPDATE ON hub.pod_roster, hub.batches, hub.cells, hub.transparency_log, hub.drilldown_requests, hub.transferred_cases TO np_hub_rw;
GRANT USAGE ON SEQUENCE hub.transparency_log_id_seq TO np_hub_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON hub.rate_limits TO np_hub_rw;
GRANT INSERT ON hub.audit_outbox TO np_hub_rw;
GRANT USAGE ON SEQUENCE hub.audit_outbox_id_seq TO np_hub_rw;
GRANT USAGE ON SCHEMA hub TO np_audit_relay;
GRANT SELECT, DELETE ON hub.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform TO np_hub_rw;
GRANT SELECT ON platform.scope_nodes, platform.classification_values TO np_hub_rw;
GRANT INSERT, UPDATE ON hub.pod_roster TO np_platform_rw;

-- =========================================================================
-- 4. bridge (Citizen-carried submissions & public unanswered ledger)
-- =========================================================================
CREATE SCHEMA bridge;
REVOKE ALL ON SCHEMA bridge FROM PUBLIC;

CREATE TABLE bridge.official_channels (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  office_id       uuid REFERENCES registry.offices(id),
  entity_code     text,
  channel_kind    text NOT NULL CHECK (channel_kind IN ('CPGRAMS','STATE_PORTAL','EMAIL','POST','RTI')),
  address_or_url  text NOT NULL CHECK (length(address_or_url) BETWEEN 3 AND 500),
  source_citation text NOT NULL CHECK (length(source_citation) BETWEEN 3 AND 500),
  format_spec     jsonb NOT NULL DEFAULT '{}'::jsonb,
  active          boolean NOT NULL DEFAULT true,
  change_request_id uuid,
  verified_at     timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bridge_channels_node ON bridge.official_channels (node_id, active);

CREATE TABLE bridge.packs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id    uuid NOT NULL REFERENCES intake.grievances(id),
  channel_id      uuid NOT NULL REFERENCES bridge.official_channels(id),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  lang            text NOT NULL DEFAULT 'hi' CHECK (lang IN ('hi','en')),
  body_rendered   text NOT NULL CHECK (length(body_rendered) BETWEEN 10 AND 12000),
  consent_at      timestamptz NOT NULL DEFAULT now(),
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('CITIZEN','STAFF','ANONYMOUS')),
  created_by_id   uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bridge.references (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id             uuid NOT NULL UNIQUE REFERENCES bridge.packs(id),
  grievance_id        uuid NOT NULL REFERENCES intake.grievances(id),
  node_id             text NOT NULL REFERENCES platform.scope_nodes(id),
  official_reference  text NOT NULL CHECK (length(official_reference) BETWEEN 2 AND 120),
  submitted_on        date NOT NULL DEFAULT CURRENT_DATE,
  submitted_by_kind   text NOT NULL CHECK (submitted_by_kind IN ('CITIZEN','AGENT','VOLUNTEER')),
  statutory_due_on    date NOT NULL,
  reply_received_on   date,
  last_reminded_at    timestamptz,
  status              text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ANSWERED','OVERDUE')),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bridge_refs_unanswered ON bridge.references (node_id, status, statutory_due_on);

CREATE TABLE bridge.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), hits integer NOT NULL DEFAULT 0);
SELECT audit.create_outbox('bridge');

GRANT USAGE ON SCHEMA public TO np_bridge_rw;
GRANT USAGE ON SCHEMA bridge TO np_bridge_rw;
GRANT SELECT, INSERT, UPDATE ON bridge.official_channels, bridge.packs, bridge.references TO np_bridge_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON bridge.rate_limits TO np_bridge_rw;
GRANT INSERT ON bridge.audit_outbox TO np_bridge_rw;
GRANT USAGE ON SEQUENCE bridge.audit_outbox_id_seq TO np_bridge_rw;
GRANT USAGE ON SCHEMA bridge TO np_audit_relay;
GRANT SELECT, DELETE ON bridge.audit_outbox TO np_audit_relay;
GRANT USAGE ON SCHEMA platform, intake, registry TO np_bridge_rw;
GRANT SELECT ON platform.scope_nodes TO np_bridge_rw;
GRANT SELECT (id, reference_code, node_id, service_id, citizen_id, receipt_hash, subject, summary_scrubbed, status, created_at) ON intake.grievances TO np_bridge_rw;
GRANT SELECT ON registry.offices, registry.services TO np_bridge_rw;
GRANT SELECT, INSERT, UPDATE ON bridge.official_channels TO np_platform_rw;
