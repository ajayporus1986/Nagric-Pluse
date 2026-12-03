-- ============================================================================
-- Migration 0041:
--   1. Super Admin password-only (mfa_exempt) authentication flag on iam.users
--   2. City / District / State / National Pod Hierarchy + governance collection logs
--   3. Local SLM / LLM metadata + health check fields + conversational speech sessions
-- ============================================================================

-- 1. Password-only demo/service Super Admin support (never applied automatically to standard staff)
ALTER TABLE iam.users
  ADD COLUMN IF NOT EXISTS mfa_exempt boolean NOT NULL DEFAULT false;

-- 2. Multi-tier Pod Registry (National -> State -> District / City / ULB Pods)
ALTER TABLE platform.pod_roots
  ADD COLUMN IF NOT EXISTS pod_tier text NOT NULL DEFAULT 'DISTRICT'
    CHECK (pod_tier IN ('CITY', 'DISTRICT', 'STATE', 'NATIONAL')),
  ADD COLUMN IF NOT EXISTS parent_pod_id text REFERENCES platform.pod_roots(pod_id),
  ADD COLUMN IF NOT EXISTS display_name_en text,
  ADD COLUMN IF NOT EXISTS display_name_hi text;

ALTER TABLE hub.pod_roster
  ADD COLUMN IF NOT EXISTS pod_tier text NOT NULL DEFAULT 'DISTRICT'
    CHECK (pod_tier IN ('CITY', 'DISTRICT', 'STATE', 'NATIONAL')),
  ADD COLUMN IF NOT EXISTS parent_pod_id text;

CREATE TABLE IF NOT EXISTS hub.pod_collections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collector_pod_id  text NOT NULL,
  collector_node_id text NOT NULL REFERENCES platform.scope_nodes(id),
  governance_level  text NOT NULL CHECK (governance_level IN ('CITY', 'DISTRICT', 'STATE', 'NATIONAL')),
  collected_by      uuid,
  pods_polled       integer NOT NULL DEFAULT 0,
  summary           jsonb NOT NULL DEFAULT '{}'::jsonb,
  collected_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hub_pod_collections_node ON hub.pod_collections(collector_node_id, collected_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON hub.pod_collections TO np_hub_rw;
GRANT SELECT ON hub.pod_collections TO PUBLIC;

-- 3. BYO Local SLM / LLM metadata & Conversational Voice Sessions
ALTER TABLE ai.providers
  ADD COLUMN IF NOT EXISTS is_local boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS runtime_kind text NOT NULL DEFAULT 'HOSTED'
    CHECK (runtime_kind IN ('LOCAL_RULES', 'OLLAMA', 'VLLM', 'LLAMACPP', 'LMSTUDIO', 'WHISPER_LOCAL', 'HOSTED')),
  ADD COLUMN IF NOT EXISTS workload_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS last_health_ok boolean,
  ADD COLUMN IF NOT EXISTS last_health_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_latency_ms integer,
  ADD COLUMN IF NOT EXISTS description text;

UPDATE ai.providers
   SET is_local = true,
       runtime_kind = 'LOCAL_RULES',
       workload_tags = '["intake.classify","case.summarise","citizen.translate","dashboard.narrate","voice.conversation","triage.route"]'::jsonb,
       description = 'Zero-egress built-in deterministic rules fallback running inside API process'
 WHERE code = 'local_rules';

CREATE TABLE IF NOT EXISTS ai.voice_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  locale          text NOT NULL DEFAULT 'hi' CHECK (locale IN ('hi', 'en')),
  workflow        text NOT NULL DEFAULT 'AUTO'
    CHECK (workflow IN ('AUTO', 'GRIEVANCE', 'BUSINESS_CASE', 'CRIME_REPORT', 'JUDICIARY_REQUEST', 'HEARING_REQUEST', 'COMMUNITY_POLL', 'GROUND_AUDIT')),
  captured        jsonb NOT NULL DEFAULT '{}'::jsonb,
  turns           jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider_used   text,
  ready_to_submit boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_voice_sessions_node ON ai.voice_sessions(node_id, updated_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON ai.voice_sessions TO np_ai_rw;
GRANT INSERT, UPDATE ON ai.providers, ai.bindings TO np_ai_rw;
GRANT INSERT ON ai.bindings_history TO np_ai_rw;
GRANT USAGE ON SEQUENCE ai.bindings_history_id_seq TO np_ai_rw;
