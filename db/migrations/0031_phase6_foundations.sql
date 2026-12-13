-- 0031 Phase 6 foundations:
--   * GRAM_PANCHAYAT scope level + quorum config (v2 §3a / Architecture §3a)
--   * platform.pod_roots (pod-to-area ownership registry)
--   * platform.custom_roles (custom roles defined by quorum, F72)
--   * org.entities.canonical_code & entity_level (vertical state/ministry views, F41)
--   * intake.grievances TRANSFERRED status + tombstone redirect hash (M3, F37)
--   * "case".transfers, "case".case_partners (F119), "case".caseload_alerts (F123)
--   * consent.retention_items (DPO retention schedule dashboard, F138)

-- 1. Scope level GRAM_PANCHAYAT
ALTER TABLE platform.scope_nodes DROP CONSTRAINT IF EXISTS scope_nodes_level_check;
ALTER TABLE platform.scope_nodes ADD CONSTRAINT scope_nodes_level_check
  CHECK (level IN ('NATION','STATE','DISTRICT','SUBDISTRICT','BLOCK','GRAM_PANCHAYAT','URBAN_BODY','AUTHORITY','WARD','VILLAGE'));

ALTER TABLE platform.quorum_config DROP CONSTRAINT IF EXISTS quorum_config_level_check;
ALTER TABLE platform.quorum_config ADD CONSTRAINT quorum_config_level_check
  CHECK (level IN ('NATION','STATE','DISTRICT','SUBDISTRICT','BLOCK','GRAM_PANCHAYAT','URBAN_BODY','AUTHORITY','WARD','VILLAGE'));
INSERT INTO platform.quorum_config (level, required) VALUES ('GRAM_PANCHAYAT', 2) ON CONFLICT (level) DO NOTHING;

-- 2. Pod roots (each LGD pod claims one subtree root)
CREATE TABLE platform.pod_roots (
  pod_id            text PRIMARY KEY CHECK (pod_id ~ '^[A-Za-z0-9_-]{2,64}$'),
  node_id           text NOT NULL UNIQUE REFERENCES platform.scope_nodes(id),
  public_key        text,
  endpoint_url      text CHECK (endpoint_url IS NULL OR endpoint_url ~ '^https?://'),
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','RETIRED')),
  change_request_id uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON platform.pod_roots TO PUBLIC;
GRANT INSERT, UPDATE, DELETE ON platform.pod_roots TO np_platform_rw;

-- 3. Custom roles managed by quorum
CREATE TABLE platform.custom_roles (
  code              text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{2,40}$'),
  realm             text NOT NULL CHECK (realm IN ('CITIZEN','GOVERNMENT','PARTY','OBSERVER','ELECTION_AUTHORITY','PLATFORM','GOVERNANCE','OPERATIONS')),
  name_en           text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 120),
  name_hi           text NOT NULL CHECK (length(name_hi) BETWEEN 1 AND 120),
  levels            text[] NOT NULL CHECK (levels <@ ARRAY['NATION','STATE','DISTRICT','SUBDISTRICT','BLOCK','GRAM_PANCHAYAT','URBAN_BODY','AUTHORITY','WARD','VILLAGE']),
  sensitive         boolean NOT NULL DEFAULT true,
  active            boolean NOT NULL DEFAULT true,
  change_request_id uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON platform.custom_roles TO PUBLIC;
GRANT INSERT, UPDATE ON platform.custom_roles TO np_platform_rw;

-- 4. Org canonical codes & levels for vertical aggregation across pods
ALTER TABLE org.entities
  ADD COLUMN IF NOT EXISTS canonical_code text CHECK (canonical_code IS NULL OR canonical_code ~ '^[A-Z0-9_]{2,40}$'),
  ADD COLUMN IF NOT EXISTS entity_level text NOT NULL DEFAULT 'DISTRICT' CHECK (entity_level IN ('CENTRAL','STATE','DISTRICT','LOCAL'));
CREATE UNIQUE INDEX IF NOT EXISTS org_entities_canonical_unique ON org.entities (canonical_code) WHERE canonical_code IS NOT NULL;
GRANT UPDATE (canonical_code, entity_level) ON org.entities TO np_org_rw;

-- 5. Grievance TRANSFERRED tombstone state
ALTER TABLE intake.grievances DROP CONSTRAINT IF EXISTS grievances_status_check;
ALTER TABLE intake.grievances ADD CONSTRAINT grievances_status_check
  CHECK (status IN ('NEW','ACKNOWLEDGED','IN_PROGRESS','RESOLVED','REJECTED','CLOSED','MERGED','TRANSFERRED'));
ALTER TABLE intake.grievances
  ADD COLUMN IF NOT EXISTS transferred_to_node text,
  ADD COLUMN IF NOT EXISTS transfer_envelope_id uuid,
  ADD COLUMN IF NOT EXISTS redirect_token_hash bytea;
CREATE INDEX IF NOT EXISTS grievances_transferred_redirect ON intake.grievances (redirect_token_hash) WHERE redirect_token_hash IS NOT NULL;
GRANT UPDATE (status, transferred_to_node, transfer_envelope_id, redirect_token_hash, updated_at) ON intake.grievances TO np_case_rw;

-- 6. Case transfers (F37, M3), joint-case partners (F119), and caseload alerts (F123)
CREATE TABLE "case".transfers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id        uuid NOT NULL UNIQUE REFERENCES intake.grievances(id),
  from_node_id        text NOT NULL REFERENCES platform.scope_nodes(id),
  to_node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  target_pod_id       text NOT NULL CHECK (target_pod_id ~ '^[A-Za-z0-9_-]{2,64}$'),
  reason              text NOT NULL CHECK (length(reason) BETWEEN 5 AND 1000),
  envelope_id         uuid NOT NULL UNIQUE,
  redirect_token_hash bytea NOT NULL UNIQUE,
  state               text NOT NULL DEFAULT 'INITIATED' CHECK (state IN ('INITIATED','SENT','ACKNOWLEDGED','COMPLETED','FAILED')),
  initiated_by        uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  CHECK (from_node_id <> to_node_id)
);
CREATE INDEX transfers_state ON "case".transfers (state, created_at);

CREATE TABLE "case".case_partners (
  grievance_id        uuid NOT NULL REFERENCES intake.grievances(id),
  entity_id           uuid NOT NULL REFERENCES org.entities(id),
  role                text NOT NULL DEFAULT 'PARTNER' CHECK (role IN ('LEAD','PARTNER')),
  sla_due_at          timestamptz,
  status              text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED')),
  note                text CHECK (note IS NULL OR length(note) <= 1000),
  added_by            uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (grievance_id, entity_id)
);

CREATE TABLE "case".caseload_alerts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignee_user_id    uuid NOT NULL REFERENCES iam.users(id),
  node_id             text NOT NULL REFERENCES platform.scope_nodes(id),
  open_count          integer NOT NULL CHECK (open_count >= 0),
  overdue_count       integer NOT NULL CHECK (overdue_count >= 0),
  threshold           integer NOT NULL CHECK (threshold >= 1),
  alert_date          date NOT NULL DEFAULT CURRENT_DATE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignee_user_id, node_id, alert_date)
);

GRANT SELECT, INSERT, UPDATE ON "case".transfers, "case".case_partners TO np_case_rw;
GRANT SELECT, INSERT ON "case".caseload_alerts TO np_case_rw;
GRANT USAGE ON SCHEMA org TO np_case_rw;
GRANT SELECT ON org.entities TO np_case_rw;
GRANT SELECT ON platform.pod_roots TO np_case_rw;

-- 7. Consent retention schedule tracking (F138)
CREATE TABLE consent.retention_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_kind         text NOT NULL CHECK (entity_kind IN ('GRIEVANCE','MEDIA','CITIZEN','DSR')),
  entity_id           uuid NOT NULL,
  node_id             text NOT NULL REFERENCES platform.scope_nodes(id),
  due_at              timestamptz NOT NULL,
  shredded_at         timestamptz,
  ledger_event_id     uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_kind, entity_id)
);
CREATE INDEX retention_items_due ON consent.retention_items (due_at) WHERE shredded_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON consent.retention_items TO np_consent_rw;
GRANT SELECT (id, node_id, status, resolved_at, created_at) ON intake.grievances TO np_consent_rw;

-- 8. Phase 6 change-request kinds
INSERT INTO platform.change_request_kinds (kind, module, added_in) VALUES
  ('CUSTOM_ROLE_SET', 'platform', '0031'),
  ('POD_ROOT_SET', 'platform', '0031'),
  ('BRIDGE_CHANNEL_SET', 'bridge', '0031'),
  ('HUB_POD_SET', 'hub', '0031')
ON CONFLICT (kind) DO NOTHING;
