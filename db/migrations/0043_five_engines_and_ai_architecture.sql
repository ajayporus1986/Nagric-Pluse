-- ============================================================================
-- Migration 0043: Five Centralized Platform Engines + AI Architecture Discovery
--   1. Master Data Management (MDM) Registry & Deduplication / Merge Ledger
--   2. Centralised Visual Workflow Engine (Definitions, Validations, Instances)
--   3. Multi-Channel Notification Engine (Templates, Routing Rules, In-App Bell)
--   4. Configurable Form Builder (Hierarchical Inheritable Versioned Forms)
--   5. AI Architecture Discovery, Visual Data Flow Designer, Drift & Change Plans
--   6. Analytics Scheduled Reports & New Change Request Kinds
-- ============================================================================

-- 1. Master Data Management (MDM) Engine
CREATE TABLE IF NOT EXISTS platform.mdm_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  domain        text NOT NULL CHECK (domain IN (
    'MINISTRY','DEPARTMENT','SUB_DEPARTMENT','JURISDICTION','CITY','DISTRICT',
    'BLOCK','VILLAGE','SERVICE','OFFICER','DESIGNATION','VACANCY_CATEGORY','COUNCIL','PARTY_ORG'
  )),
  canonical_key text NOT NULL,
  name_en       text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 260),
  name_hi       text NOT NULL CHECK (length(name_hi) BETWEEN 1 AND 260),
  ownership     text NOT NULL DEFAULT 'GLOBAL' CHECK (ownership IN ('GLOBAL','POD_LOCAL')),
  owner_node_id text NOT NULL REFERENCES platform.scope_nodes(id),
  parent_id     uuid REFERENCES platform.mdm_records(id),
  source_table  text,
  source_id     text,
  attributes    jsonb NOT NULL DEFAULT '{}'::jsonb,
  quality_score integer NOT NULL DEFAULT 100 CHECK (quality_score BETWEEN 0 AND 100),
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PENDING_APPROVAL','MERGED','ARCHIVED')),
  merged_into   uuid REFERENCES platform.mdm_records(id),
  version       integer NOT NULL DEFAULT 1,
  created_by    uuid,
  approved_by   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (domain, canonical_key)
);
CREATE INDEX IF NOT EXISTS idx_mdm_records_domain ON platform.mdm_records(domain, status, owner_node_id);

CREATE TABLE IF NOT EXISTS platform.mdm_merge_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id   uuid NOT NULL REFERENCES platform.mdm_records(id),
  target_id   uuid NOT NULL REFERENCES platform.mdm_records(id),
  reason      text NOT NULL,
  merged_by   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON platform.mdm_records, platform.mdm_merge_log TO np_platform_rw;

-- 2. Centralised Configurable Workflow Engine
CREATE TABLE IF NOT EXISTS platform.workflow_definitions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  name_en         text NOT NULL CHECK (length(name_en) BETWEEN 3 AND 220),
  name_hi         text NOT NULL CHECK (length(name_hi) BETWEEN 3 AND 220),
  module_id       text NOT NULL,
  pod_id          text,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  trigger_event   text NOT NULL DEFAULT 'ON_SUBMIT',
  nodes_json      jsonb NOT NULL DEFAULT '[]'::jsonb,
  edges_json      jsonb NOT NULL DEFAULT '[]'::jsonb,
  sla_hours       integer NOT NULL DEFAULT 72 CHECK (sla_hours BETWEEN 1 AND 8760),
  validation_ok   boolean NOT NULL DEFAULT false,
  validation_log  jsonb NOT NULL DEFAULT '[]'::jsonb,
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','SUPERSEDED','ARCHIVED')),
  owner_id        uuid NOT NULL,
  approved_by     uuid,
  effective_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version)
);
CREATE INDEX IF NOT EXISTS idx_workflow_defs_node ON platform.workflow_definitions(module_id, node_id, status);

CREATE TABLE IF NOT EXISTS platform.workflow_instances (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  definition_id      uuid NOT NULL REFERENCES platform.workflow_definitions(id),
  definition_code    text NOT NULL,
  definition_version integer NOT NULL,
  node_id            text NOT NULL REFERENCES platform.scope_nodes(id),
  subject_type       text NOT NULL,
  subject_id         text NOT NULL,
  current_state      text NOT NULL,
  status             text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','ESCALATED','COMPLETED','CANCELLED','REJECTED')),
  due_at             timestamptz NOT NULL,
  history            jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workflow_instances_subj ON platform.workflow_instances(subject_type, subject_id);
GRANT SELECT, INSERT, UPDATE ON platform.workflow_definitions, platform.workflow_instances TO np_platform_rw;

-- 3. Centralised Multi-Channel Notification Engine (IN_APP, EMAIL, SMS, PUSH, WEBHOOK)
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (SELECT conname FROM pg_constraint WHERE conrelid = 'notify.templates'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%SMS%') LOOP
    EXECUTE format('ALTER TABLE notify.templates DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE notify.templates
    ADD CONSTRAINT notify_templates_channel_check CHECK (channel IN ('SMS','EMAIL','IN_APP','PUSH','WEBHOOK'));
END $$;

INSERT INTO notify.templates (code, locale, channel, body, approved) VALUES
  ('HEARING_SCHEDULED', 'en', 'IN_APP', 'Jan Sunwai hearing {ref} is scheduled for {date}.', true),
  ('HEARING_SCHEDULED', 'hi', 'IN_APP', 'जनसुनवाई {ref} तिथि {date} को निर्धारित की गई है।', true),
  ('VACANCY_ANNOUNCED', 'en', 'IN_APP', 'New recruitment notification {ref} published cleanly; closes {date}.', true),
  ('VACANCY_ANNOUNCED', 'hi', 'IN_APP', 'नई रिक्ति अधिसूचना {ref} प्रकाशित हुई है; अंतिम तिथि {date}।', true),
  ('JIT_ACCESS_ALERT', 'en', 'IN_APP', 'Emergency JIT access {ref} activated; expires {date}. Post-review required.', true),
  ('JIT_ACCESS_ALERT', 'hi', 'IN_APP', 'आपातकालीन JIT पहुँच {ref} सक्रिय हुई; समाप्ति {date}।', true),
  ('WORKFLOW_ESCALATION', 'en', 'IN_APP', 'Task {ref} exceeded SLA threshold on {date} and escalated.', true),
  ('WORKFLOW_ESCALATION', 'hi', 'IN_APP', 'कार्य {ref} ने {date} पर SLA सीमा पार की और उच्च स्तर को भेजा गया।', true),
  ('COUNCIL_DECISION', 'en', 'IN_APP', 'Oversight Council decision {ref} recorded cleanly on {date}.', true),
  ('COUNCIL_DECISION', 'hi', 'IN_APP', 'निगरानी परिषद का निर्णय {ref} दिनांक {date} को दर्ज किया गया।', true),
  ('POLICY_REVIEW_DUE', 'en', 'IN_APP', 'Governance policy {ref} is scheduled for review by {date}.', true),
  ('POLICY_REVIEW_DUE', 'hi', 'IN_APP', 'शासन नीति {ref} की समीक्षा {date} तक निर्धारित है।', true)
ON CONFLICT (code, locale, channel) DO NOTHING;

CREATE TABLE IF NOT EXISTS notify.rules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id        text NOT NULL REFERENCES platform.scope_nodes(id),
  event_type     text NOT NULL,
  channel        text NOT NULL CHECK (channel IN ('SMS','EMAIL','IN_APP','PUSH','WEBHOOK')),
  template_code  text NOT NULL,
  target_role    text,
  entity_id      uuid,
  active         boolean NOT NULL DEFAULT true,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notify.in_app_messages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('STAFF','CITIZEN')),
  recipient_id   uuid NOT NULL,
  node_id        text NOT NULL REFERENCES platform.scope_nodes(id),
  category       text NOT NULL DEFAULT 'SYSTEM',
  title_en       text NOT NULL,
  title_hi       text NOT NULL,
  body_en        text NOT NULL,
  body_hi        text NOT NULL,
  link_hash      text,
  priority       text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL','HIGH','EMERGENCY')),
  read_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notify_in_app_recip ON notify.in_app_messages(recipient_kind, recipient_id, read_at, created_at DESC);
GRANT SELECT, INSERT, UPDATE ON notify.templates, notify.rules, notify.in_app_messages TO np_notify_rw;

-- 4. Configurable Form Builder (Hierarchical Inheritable Versioned Schemas)
CREATE TABLE IF NOT EXISTS platform.form_definitions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                     text NOT NULL,
  version                  integer NOT NULL DEFAULT 1,
  name_en                  text NOT NULL CHECK (length(name_en) BETWEEN 2 AND 220),
  name_hi                  text NOT NULL CHECK (length(name_hi) BETWEEN 2 AND 220),
  module_id                text NOT NULL,
  node_id                  text NOT NULL REFERENCES platform.scope_nodes(id),
  pod_tier                 text NOT NULL DEFAULT 'CITY' CHECK (pod_tier IN ('CITY','DISTRICT','STATE','UNION_TERRITORY','NATIONAL')),
  parent_form_id           uuid REFERENCES platform.form_definitions(id),
  fields_json              jsonb NOT NULL DEFAULT '[]'::jsonb,
  retention_classification text NOT NULL DEFAULT 'STANDARD',
  status                   text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT','ACTIVE','ARCHIVED')),
  owner_id                 uuid NOT NULL,
  approved_by              uuid,
  effective_at             timestamptz NOT NULL DEFAULT now(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, node_id, version)
);
CREATE INDEX IF NOT EXISTS idx_form_defs_lookup ON platform.form_definitions(module_id, node_id, status);

CREATE TABLE IF NOT EXISTS platform.form_submissions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id         uuid NOT NULL REFERENCES platform.form_definitions(id),
  form_code       text NOT NULL,
  form_version    integer NOT NULL,
  node_id         text NOT NULL REFERENCES platform.scope_nodes(id),
  fields_snapshot jsonb NOT NULL,
  values_json     jsonb NOT NULL,
  submitted_by    uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON platform.form_definitions, platform.form_submissions TO np_platform_rw;
GRANT SELECT, INSERT ON platform.form_definitions, platform.form_submissions TO PUBLIC;

-- 5. AI Architecture Discovery, Visual Data Flow Designer & Change Planning
CREATE TABLE IF NOT EXISTS ai.architecture_snapshots (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scanned_by     uuid,
  modules_count  integer NOT NULL,
  routes_count   integer NOT NULL,
  tables_count   integer NOT NULL,
  pods_count     integer NOT NULL,
  topology_json  jsonb NOT NULL,
  drift_findings jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai.data_flow_diagrams (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  title_en    text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 240),
  title_hi    text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 240),
  module_id   text,
  node_id     text NOT NULL DEFAULT 'IN' REFERENCES platform.scope_nodes(id),
  nodes_json  jsonb NOT NULL DEFAULT '[]'::jsonb,
  edges_json  jsonb NOT NULL DEFAULT '[]'::jsonb,
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai.change_plans (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title              text NOT NULL CHECK (length(title) BETWEEN 3 AND 260),
  requirement_text   text NOT NULL,
  dfd_id             uuid REFERENCES ai.data_flow_diagrams(id),
  analysis_json      jsonb NOT NULL DEFAULT '{}'::jsonb,
  impacted_modules   text[] NOT NULL DEFAULT '{}'::text[],
  impacted_pods      text[] NOT NULL DEFAULT '{}'::text[],
  risk_level         text NOT NULL DEFAULT 'MEDIUM' CHECK (risk_level IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  status             text NOT NULL DEFAULT 'ANALYZED'
    CHECK (status IN ('ANALYZED','TECH_APPROVED','BUSINESS_APPROVED','SECURITY_APPROVED','READY_TO_DEPLOY','DEPLOYED','ROLLED_BACK','REJECTED')),
  tech_reviewer_id   uuid,
  business_approver  uuid,
  security_approver  uuid,
  deploy_approver    uuid,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON ai.architecture_snapshots, ai.data_flow_diagrams, ai.change_plans TO np_ai_rw;

-- 6. Scheduled BI Analytics Reports
CREATE TABLE IF NOT EXISTS agg.scheduled_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id     text NOT NULL REFERENCES platform.scope_nodes(id),
  title       text NOT NULL,
  report_kind text NOT NULL DEFAULT 'EXECUTIVE_SUMMARY',
  format      text NOT NULL DEFAULT 'CSV' CHECK (format IN ('CSV','XLSX','PDF','JSON')),
  frequency   text NOT NULL DEFAULT 'WEEKLY' CHECK (frequency IN ('DAILY','WEEKLY','MONTHLY')),
  filters     jsonb NOT NULL DEFAULT '{}'::jsonb,
  active      boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON agg.scheduled_reports TO np_agg_rw;

-- Ensure custom CR kind codes are accepted if added later
INSERT INTO platform.change_request_kinds (kind, module, added_in) VALUES
  ('NODE_CLASSIFICATION_SET', 'platform', '0010')
ON CONFLICT (kind) DO NOTHING;
