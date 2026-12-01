-- 0028 Foundation for Phases 6-10.
--   * Change-request kinds become rows, not a CHECK list, so each module adds its own kinds
--     with one INSERT instead of rewriting a shared constraint.
--   * Constituencies (parliamentary, assembly, municipal and panchayat wards, gram panchayats)
--     and the areas each covers: the shared contract between geography and representatives.

CREATE TABLE platform.change_request_kinds (
  kind      text PRIMARY KEY CHECK (kind ~ '^[A-Z][A-Z0-9_]{2,60}$'),
  module    text NOT NULL,
  added_in  text NOT NULL
);
INSERT INTO platform.change_request_kinds (kind, module, added_in) VALUES
  ('MODULE_SETTING','platform','0001'),('FEATURE_SETTING','platform','0001'),('REALM_SETTING','platform','0001'),
  ('PERMISSION','platform','0001'),('ROLE_GRANT','iam','0001'),('ROLE_REVOKE','iam','0001'),
  ('KILL_SWITCH_RATIFY','platform','0001'),('QUORUM_CONFIG','platform','0001'),('USER_ENABLE','iam','0001'),
  ('USER_RESET_CREDENTIALS','iam','0001'),('USER_DISABLE','iam','0001'),('SERVICE_SLA_SET','registry','0001'),
  ('NODE_CLASSIFICATION_SET','platform','0001'),('OFFICE_PARTICIPATION_SET','registry','0023'),('LOCALITY_ADD','registry','0023'),
  ('SCOPE_NODE_ADD','platform','0023'),('CHARTER_PUBLISH','platform','0026'),('VOLUME_LIMIT_SET','platform','0026'),
  ('AI_PROVIDER_SET','ai','0027'),('AI_BINDING_SET','ai','0027'),
  ('CONNECTOR_SET','integ','0028');

ALTER TABLE platform.change_requests DROP CONSTRAINT change_requests_kind_check;
ALTER TABLE platform.change_requests ADD CONSTRAINT change_requests_kind_fk FOREIGN KEY (kind) REFERENCES platform.change_request_kinds(kind);
GRANT SELECT ON platform.change_request_kinds TO np_platform_rw;

CREATE TABLE platform.constituencies (
  id              text PRIMARY KEY CHECK (id ~ '^[A-Z]{2,4}_[A-Za-z0-9_]{1,40}$'),   -- e.g. PC_58, AC_401, ULBW_123456, GP_98765
  kind            text NOT NULL CHECK (kind IN ('PARLIAMENTARY','ASSEMBLY','MUNICIPAL_WARD','GRAM_PANCHAYAT','PANCHAYAT_WARD','BLOCK_PANCHAYAT_WARD','DISTRICT_PANCHAYAT_WARD','COUNCIL')),
  lgd_code        text,
  eci_code        text,                          -- ECI number within the state, where the kind has one
  state_node_id   text REFERENCES platform.scope_nodes(id),
  name_en         text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 300),
  name_hi         text,
  reserved_for    text CHECK (reserved_for IS NULL OR reserved_for IN ('SC','ST','OBC','WOMEN','SC_WOMEN','ST_WOMEN','OBC_WOMEN','GENERAL')),
  active          boolean NOT NULL DEFAULT true,
  source          text NOT NULL,                 -- where the row came from (e.g. 'LGD 2026-11-30')
  loaded_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, lgd_code)
);
CREATE INDEX constituencies_state ON platform.constituencies (state_node_id, kind);
CREATE TABLE platform.constituency_areas (
  constituency_id  text NOT NULL REFERENCES platform.constituencies(id),
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  coverage         text NOT NULL DEFAULT 'FULL' CHECK (coverage IN ('FULL','PART')),
  PRIMARY KEY (constituency_id, node_id)
);
CREATE INDEX constituency_areas_node ON platform.constituency_areas (node_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.constituencies, platform.constituency_areas TO np_platform_rw;
