-- 0040 Multi-agent Upgrade:
--   * GPS-first location resolution & strict GPS-locked photo/video ground reporting
--   * Government Employee / Officer / Contractor lifecycle KPIs, Top-10 Issues,
--     declared Financial Disclosures, Oversight (CAG/Lokayukta/Leadership), & Citizen Evidence Tips
--   * Works Public Portal Sync (GeM/CPP/e-GramSwaraj/PMGSY/PWD) & Contractor Dossiers
--   * Citizen-opened Polls + GPS/Area Voting + Jan Sunwai Department/Ministry Hearing Requests
--   * Media support for video/webm, image/webp & ground-audit/official-tip evidence

-- 1. Media extensions (video/webm, image/webp, GROUND_AUDIT & OFFICIAL_TIP purposes)
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'media.objects'::regclass
       AND contype = 'c'
       AND (
         pg_get_constraintdef(oid) LIKE '%mime%'
         OR pg_get_constraintdef(oid) LIKE '%purpose%'
       )
  LOOP
    EXECUTE format('ALTER TABLE media.objects DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE media.objects
    ADD CONSTRAINT media_objects_purpose_check
      CHECK (purpose IN ('EVIDENCE','CLOSURE_PROOF','GROUND_AUDIT','OFFICIAL_TIP')),
    ADD CONSTRAINT media_objects_mime_check
      CHECK (mime IN ('image/jpeg','image/png','image/webp','application/pdf','video/mp4','video/webm','audio/mp4','audio/ogg')),
    ADD CONSTRAINT media_objects_anon_mime_check
      CHECK (owner_kind <> 'ANONYMOUS' OR mime IN ('image/jpeg','image/png','image/webp','application/pdf','video/mp4','video/webm'));
END $$;

-- 2. Vault lifecycle extensions, declared financial disclosures & public citizen tips/evidence
ALTER TABLE vault.officials
  ADD COLUMN IF NOT EXISTS employee_code text,
  ADD COLUMN IF NOT EXISTS designation_en text,
  ADD COLUMN IF NOT EXISTS designation_hi text,
  ADD COLUMN IF NOT EXISTS department_en text,
  ADD COLUMN IF NOT EXISTS department_hi text,
  ADD COLUMN IF NOT EXISTS entity_code text,
  ADD COLUMN IF NOT EXISTS joining_date date,
  ADD COLUMN IF NOT EXISTS email_official text,
  ADD COLUMN IF NOT EXISTS kpi_citizen_rating numeric(4,2) DEFAULT 4.20;

CREATE TABLE IF NOT EXISTS vault.financial_disclosures (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oid                  text NOT NULL REFERENCES vault.officials(oid),
  fiscal_year          text NOT NULL CHECK (fiscal_year ~ '^[0-9]{4}-[0-9]{2,4}$'),
  immovable_assets_inr bigint NOT NULL DEFAULT 0 CHECK (immovable_assets_inr >= 0),
  movable_assets_inr   bigint NOT NULL DEFAULT 0 CHECK (movable_assets_inr >= 0),
  liabilities_inr      bigint NOT NULL DEFAULT 0 CHECK (liabilities_inr >= 0),
  annual_income_inr    bigint NOT NULL DEFAULT 0 CHECK (annual_income_inr >= 0),
  property_summary     text NOT NULL CHECK (length(property_summary) BETWEEN 3 AND 2000),
  business_interests   text CHECK (business_interests IS NULL OR length(business_interests) <= 1000),
  declaration_ref      text NOT NULL CHECK (length(declaration_ref) BETWEEN 3 AND 120),
  doc_media_id         uuid,
  verification_status  text NOT NULL DEFAULT 'DECLARED' CHECK (verification_status IN ('DECLARED','CA_VERIFIED','CAG_FLAGGED','UNDER_INQUIRY')),
  declared_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (oid, fiscal_year)
);
CREATE INDEX IF NOT EXISTS vault_financial_oid ON vault.financial_disclosures (oid, fiscal_year DESC);

CREATE TABLE IF NOT EXISTS vault.public_tips (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_kind       text NOT NULL CHECK (target_kind IN ('OFFICIAL','CONTRACTOR')),
  target_ref        text NOT NULL CHECK (length(target_ref) BETWEEN 2 AND 120),
  node_id           text NOT NULL REFERENCES platform.scope_nodes(id),
  category          text NOT NULL CHECK (category IN (
    'UNDECLARED_ASSET','DISPROPORTIONATE_WEALTH','CONFLICT_OF_INTEREST',
    'BRIBERY_EVIDENCE','SERVICE_LAPSE','WORK_DEFECT','COMMENDATION'
  )),
  summary_scrubbed  text NOT NULL CHECK (length(summary_scrubbed) BETWEEN 5 AND 3000),
  reporter_alias    text CHECK (reporter_alias IS NULL OR length(reporter_alias) <= 100),
  media_ids         jsonb NOT NULL DEFAULT '[]'::jsonb,
  gps_lat           double precision,
  gps_lng           double precision,
  receipt_hash      bytea,
  status            text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','UNDER_REVIEW','VERIFIED','DISMISSED')),
  reviewed_by       uuid REFERENCES iam.users(id),
  review_note       text CHECK (review_note IS NULL OR length(review_note) <= 1000),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vault_public_tips_target ON vault.public_tips (target_kind, target_ref, created_at DESC);
CREATE INDEX IF NOT EXISTS vault_public_tips_node ON vault.public_tips (node_id, status);

GRANT SELECT, INSERT, UPDATE ON vault.financial_disclosures, vault.public_tips TO np_vault_rw;
GRANT SELECT ON platform.scope_nodes TO np_vault_rw;

-- 3. Works Government Portal sync & Strict GPS Photo/Video Ground Reporting
ALTER TABLE works.contractors
  ADD COLUMN IF NOT EXISTS registration_no text,
  ADD COLUMN IF NOT EXISTS cin_gst_masked text,
  ADD COLUMN IF NOT EXISTS primary_node_id text REFERENCES platform.scope_nodes(id),
  ADD COLUMN IF NOT EXISTS years_active integer DEFAULT 5;

ALTER TABLE works.contracts
  ADD COLUMN IF NOT EXISTS source_portal text,
  ADD COLUMN IF NOT EXISTS source_url text,
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz;

CREATE TABLE IF NOT EXISTS works.portal_sync_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portal_code      text NOT NULL,
  node_id          text NOT NULL REFERENCES platform.scope_nodes(id),
  records_upserted integer NOT NULL DEFAULT 0,
  status           text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED','PARTIAL','FAILED')),
  source_url       text,
  synced_by        uuid,
  synced_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS works_sync_runs_node ON works.portal_sync_runs (node_id, synced_at DESC);
GRANT SELECT, INSERT, UPDATE ON works.portal_sync_runs TO np_works_rw;

ALTER TABLE audit_ground.verdicts
  ADD COLUMN IF NOT EXISTS media_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS location_source text NOT NULL DEFAULT 'GPS' CHECK (location_source = 'GPS');

-- 4. Polls (Citizen-opened + GPS/Area verified voting) & Jan Sunwai Requests (Dept/Ministry)
ALTER TABLE poll.polls
  ADD COLUMN IF NOT EXISTS created_by_kind text NOT NULL DEFAULT 'STAFF' CHECK (created_by_kind IN ('STAFF','CITIZEN')),
  ADD COLUMN IF NOT EXISTS created_by_ref text,
  ADD COLUMN IF NOT EXISTS area_gps_lat double precision,
  ADD COLUMN IF NOT EXISTS area_gps_lng double precision,
  ADD COLUMN IF NOT EXISTS location_source text NOT NULL DEFAULT 'MANUAL' CHECK (location_source IN ('GPS','PINCODE','MANUAL'));

ALTER TABLE poll.responses
  ADD COLUMN IF NOT EXISTS voter_location_source text NOT NULL DEFAULT 'GPS' CHECK (voter_location_source IN ('GPS','AREA_SELECT')),
  ADD COLUMN IF NOT EXISTS voter_node_id text,
  ADD COLUMN IF NOT EXISTS voter_lat double precision,
  ADD COLUMN IF NOT EXISTS voter_lng double precision;

CREATE TABLE IF NOT EXISTS forum.hearing_requests (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id              text NOT NULL REFERENCES platform.scope_nodes(id),
  entity_id            uuid REFERENCES org.entities(id),
  department_name      text NOT NULL CHECK (length(department_name) BETWEEN 2 AND 200),
  title_en             text NOT NULL CHECK (length(title_en) BETWEEN 3 AND 240),
  title_hi             text NOT NULL CHECK (length(title_hi) BETWEEN 3 AND 240),
  topic                text NOT NULL CHECK (length(topic) BETWEEN 5 AND 2000),
  proposed_place       text CHECK (proposed_place IS NULL OR length(proposed_place) <= 300),
  preferred_window     text CHECK (preferred_window IS NULL OR length(preferred_window) <= 120),
  created_by_ref       text NOT NULL,
  status               text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','SCHEDULED','DECLINED')),
  scheduled_hearing_id uuid REFERENCES forum.hearings(id),
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS forum_hearing_requests_node ON forum.hearing_requests (node_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS forum.hearing_request_supports (
  request_id uuid NOT NULL REFERENCES forum.hearing_requests(id),
  person_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, person_ref)
);

GRANT SELECT, INSERT, UPDATE ON forum.hearing_requests, forum.hearing_request_supports TO np_forum_rw;
GRANT SELECT ON org.entities TO np_forum_rw;
