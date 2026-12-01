-- 0027 AI gateway: choose a language model (LLM) or small model (SLM) per feature, per area.
--
--   * ai.providers: model endpoints the platform may call. Added or changed only by a
--     national quorum change request (AI_PROVIDER_SET). API keys are NEVER stored here:
--     key_env names the environment variable that holds the key on the server.
--   * ai.bindings: which provider serves which AI feature at which area. Changed only
--     by a quorum change request (AI_BINDING_SET) at that area; the nearest binding up
--     the tree applies, so a state can choose for all its districts and a district can
--     override. A binding with no provider switches that feature off for the area.
--   * ai.invocations: one row per call, with NO prompt or output text: who, which
--     feature, which provider, sizes, latency, outcome.
--   * Every text is scrubbed of phone, Aadhaar, PAN and e-mail before it leaves the
--     platform; AI output is a suggestion and never decides anything by itself.

CREATE SCHEMA ai;
REVOKE ALL ON SCHEMA ai FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_ai_rw') THEN CREATE ROLE np_ai_rw NOLOGIN; END IF;
END $$;

CREATE TABLE ai.providers (
  code               text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,40}$'),
  name               text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  model_class        text NOT NULL CHECK (model_class IN ('LLM','SLM','ASR')),
  protocol           text NOT NULL CHECK (protocol IN ('OPENAI_COMPATIBLE','LOCAL_RULES')),
  endpoint           text CHECK (endpoint IS NULL OR (endpoint ~ '^https?://[^[:space:]]+$' AND length(endpoint) <= 500)),
  model              text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  hosted_in_india    boolean NOT NULL,
  key_env            text CHECK (key_env IS NULL OR key_env ~ '^AI_KEY_[A-Z0-9_]{1,40}$'),
  enabled            boolean NOT NULL DEFAULT true,
  change_request_id  uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (protocol = 'LOCAL_RULES' OR endpoint IS NOT NULL)
);
-- Built-in rule-based "model": runs inside the platform, sends nothing anywhere.
-- Lets every AI feature be tried before any external model is approved.
INSERT INTO ai.providers (code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env)
VALUES ('local_rules', 'Built-in rules (no external model)', 'SLM', 'LOCAL_RULES', NULL, 'np-rules-1', true, NULL);

CREATE TABLE ai.bindings (
  node_id            text NOT NULL REFERENCES platform.scope_nodes(id),
  feature            text NOT NULL CHECK (feature ~ '^[a-z]+\.[a-z_]+$'),
  provider_code      text REFERENCES ai.providers(code),   -- NULL = this AI feature is off here
  fallback_code      text REFERENCES ai.providers(code),
  max_output_tokens  integer NOT NULL DEFAULT 400 CHECK (max_output_tokens BETWEEN 16 AND 4000),
  change_request_id  uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (node_id, feature)
);
CREATE TABLE ai.bindings_history (
  id                 bigserial PRIMARY KEY,
  node_id            text NOT NULL,
  feature            text NOT NULL,
  provider_code      text,
  fallback_code      text,
  max_output_tokens  integer NOT NULL,
  change_request_id  uuid,
  at                 timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai.invocations (
  id             bigserial PRIMARY KEY,
  feature        text NOT NULL,
  node_id        text NOT NULL,
  provider_code  text NOT NULL,
  actor_kind     text NOT NULL CHECK (actor_kind IN ('STAFF','CITIZEN')),
  actor_id       uuid,
  input_chars    integer NOT NULL,
  output_chars   integer NOT NULL,
  scrubbed       text[] NOT NULL DEFAULT '{}',
  latency_ms     integer NOT NULL,
  outcome        text NOT NULL CHECK (outcome IN ('OK','FALLBACK','ERROR','TIMEOUT')),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invocations_usage ON ai.invocations (node_id, feature, created_at);

CREATE TABLE ai.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL, hits integer NOT NULL);

SELECT audit.create_outbox('ai');

ALTER TABLE platform.change_requests DROP CONSTRAINT change_requests_kind_check;
ALTER TABLE platform.change_requests ADD CONSTRAINT change_requests_kind_check CHECK (kind IN (
  'MODULE_SETTING','FEATURE_SETTING','REALM_SETTING','PERMISSION','ROLE_GRANT','ROLE_REVOKE',
  'KILL_SWITCH_RATIFY','QUORUM_CONFIG','USER_ENABLE','USER_RESET_CREDENTIALS','USER_DISABLE','SERVICE_SLA_SET',
  'NODE_CLASSIFICATION_SET','OFFICE_PARTICIPATION_SET','LOCALITY_ADD','SCOPE_NODE_ADD','CHARTER_PUBLISH','VOLUME_LIMIT_SET',
  'AI_PROVIDER_SET','AI_BINDING_SET'));

GRANT USAGE ON SCHEMA ai TO np_ai_rw;
GRANT USAGE ON SCHEMA public TO np_ai_rw;   -- ltree operators for the area tree
GRANT SELECT ON ai.providers, ai.bindings, ai.bindings_history TO np_ai_rw;
GRANT SELECT, INSERT ON ai.invocations TO np_ai_rw;
GRANT USAGE ON SEQUENCE ai.invocations_id_seq TO np_ai_rw;
GRANT SELECT, INSERT, UPDATE ON ai.rate_limits TO np_ai_rw;
GRANT INSERT ON ai.audit_outbox TO np_ai_rw;
GRANT USAGE ON SEQUENCE ai.audit_outbox_id_seq TO np_ai_rw;
GRANT USAGE ON SCHEMA platform TO np_ai_rw;
GRANT SELECT (id, parent_id, path, level, name_en, name_hi, active) ON platform.scope_nodes TO np_ai_rw;
GRANT USAGE ON SCHEMA intake TO np_ai_rw;
GRANT SELECT (id, node_id, summary_scrubbed, status, created_at) ON intake.grievances TO np_ai_rw;

-- Quorum change requests are applied by the platform module.
GRANT USAGE ON SCHEMA ai TO np_platform_rw;
GRANT SELECT, INSERT, UPDATE ON ai.providers, ai.bindings TO np_platform_rw;
GRANT SELECT, INSERT ON ai.bindings_history TO np_platform_rw;
GRANT USAGE ON SEQUENCE ai.bindings_history_id_seq TO np_platform_rw;

GRANT USAGE ON SCHEMA ai TO np_audit_relay;
GRANT SELECT, DELETE ON ai.audit_outbox TO np_audit_relay;
