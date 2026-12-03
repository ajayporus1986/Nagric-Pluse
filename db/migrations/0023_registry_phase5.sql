-- 0023 Registry and platform, Phase 5:
--   F06  service templates: documents, fees, who decides, how to apply, with a citation
--   F17  citizen charter per office: timings and grievance officer post (the charter itself is generated)
--   F107/F108  operating mode per office: participation level L0..L4, changed by quorum, history public
--   F110 an office claims its inbox: request, verification by a district officer, then L2
--   F109 citizen-carried bridge: where to send a complaint the office cannot receive in the app
--   F96  localities below ward/village (mohalla, tola, colony, hamlet, sector), added by quorum
--   F81  LGD snapshot and coverage: units missing from the tree are proposed as change requests

-- ---- F06 -------------------------------------------------------------------
CREATE TABLE registry.service_templates (
  service_id      uuid PRIMARY KEY REFERENCES registry.services(id),
  documents_en    jsonb NOT NULL DEFAULT '[]',   -- ["Aadhaar card (copy)", ...]
  documents_hi    jsonb NOT NULL DEFAULT '[]',
  fee_en          text CHECK (fee_en IS NULL OR length(fee_en) <= 300),
  fee_hi          text CHECK (fee_hi IS NULL OR length(fee_hi) <= 300),
  how_to_apply_en text CHECK (how_to_apply_en IS NULL OR length(how_to_apply_en) <= 2000),
  how_to_apply_hi text CHECK (how_to_apply_hi IS NULL OR length(how_to_apply_hi) <= 2000),
  citation        text NOT NULL CHECK (length(citation) BETWEEN 3 AND 500), -- notification / G.O. the content comes from
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(documents_en) = 'array' AND jsonb_typeof(documents_hi) = 'array')
);

-- ---- F17, F107/F108, F109, F110 ------------------------------------------
ALTER TABLE registry.offices
  ADD COLUMN timings_en               text CHECK (timings_en IS NULL OR length(timings_en) <= 300),
  ADD COLUMN timings_hi               text CHECK (timings_hi IS NULL OR length(timings_hi) <= 300),
  ADD COLUMN grievance_officer_post_id uuid REFERENCES registry.posts(id),
  -- L0 civic only (office not on the platform) · L1 notified (services listed) · L2 responder (answers in the app)
  -- · L3 integrated (system-to-system) · L4 full. Changed only by change request OFFICE_PARTICIPATION_SET.
  ADD COLUMN participation_level      text NOT NULL DEFAULT 'L0' CHECK (participation_level IN ('L0','L1','L2','L3','L4')),
  ADD COLUMN official_email           text CHECK (official_email IS NULL OR official_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- Where a citizen can take a complaint the office cannot receive in the app (F109).
  ADD COLUMN cpgrams_org              text CHECK (cpgrams_org IS NULL OR length(cpgrams_org) <= 200),
  ADD COLUMN state_portal_url         text CHECK (state_portal_url IS NULL OR state_portal_url ~ '^https://'),
  ADD COLUMN rti_pio_post_id          uuid REFERENCES registry.posts(id);

CREATE TABLE registry.participation_history (
  id                 bigserial PRIMARY KEY,
  office_id          uuid NOT NULL REFERENCES registry.offices(id),
  from_level         text NOT NULL,
  to_level           text NOT NULL,
  change_request_id  uuid,
  note               text CHECK (note IS NULL OR length(note) <= 500),
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE registry.office_claims (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id        uuid NOT NULL REFERENCES registry.offices(id),
  claimed_by       uuid NOT NULL,                 -- staff user (MFA-verified) of that office
  evidence         text NOT NULL CHECK (evidence IN ('OFFICIAL_EMAIL','OFFICE_ORDER')),
  evidence_ref     text NOT NULL CHECK (length(evidence_ref) BETWEEN 3 AND 300), -- email address or order number
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VERIFIED','REJECTED')),
  decided_by       uuid,
  decided_at       timestamptz,
  note             text CHECK (note IS NULL OR length(note) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX office_claims_one_pending ON registry.office_claims (office_id) WHERE status = 'PENDING';

-- ---- F96 -------------------------------------------------------------------
CREATE TABLE registry.localities (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id            text NOT NULL REFERENCES platform.scope_nodes(id), -- a WARD or VILLAGE (or the finest LGD unit present)
  kind               text NOT NULL CHECK (kind IN ('MOHALLA','TOLA','COLONY','HAMLET','SECTOR','OTHER')),
  name_en            text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 200),
  name_hi            text NOT NULL CHECK (length(name_hi) BETWEEN 1 AND 200),
  active             boolean NOT NULL DEFAULT true,
  change_request_id  uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (node_id, name_en)
);
ALTER TABLE intake.grievances ADD COLUMN locality_id uuid REFERENCES registry.localities(id);

-- ---- F81 -------------------------------------------------------------------
-- The latest LGD directory loaded by the lgd-sync script (one row per unit).
CREATE TABLE platform.lgd_units (
  lgd_code     text PRIMARY KEY CHECK (lgd_code ~ '^[0-9]{1,12}$'),
  level        text NOT NULL CHECK (level IN ('STATE','DISTRICT','SUBDISTRICT','BLOCK','URBAN_BODY','WARD','VILLAGE')),
  parent_code  text,
  name_en      text NOT NULL,
  name_hi      text,
  loaded_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE platform.change_requests DROP CONSTRAINT change_requests_kind_check;
ALTER TABLE platform.change_requests ADD CONSTRAINT change_requests_kind_check CHECK (kind IN (
  'MODULE_SETTING','FEATURE_SETTING','REALM_SETTING','PERMISSION','ROLE_GRANT','ROLE_REVOKE',
  'KILL_SWITCH_RATIFY','QUORUM_CONFIG','USER_ENABLE','USER_RESET_CREDENTIALS','USER_DISABLE','SERVICE_SLA_SET',
  'NODE_CLASSIFICATION_SET','OFFICE_PARTICIPATION_SET','LOCALITY_ADD','SCOPE_NODE_ADD'));

GRANT SELECT, INSERT, UPDATE ON registry.service_templates, registry.office_claims TO np_registry_rw;
GRANT SELECT ON registry.participation_history, registry.localities TO np_registry_rw;
-- Change requests are applied by the platform role.
GRANT SELECT, UPDATE (participation_level, updated_at) ON registry.offices TO np_platform_rw;
GRANT SELECT, INSERT ON registry.participation_history TO np_platform_rw;
GRANT USAGE ON SEQUENCE registry.participation_history_id_seq TO np_platform_rw;
GRANT SELECT, INSERT ON registry.localities TO np_platform_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.lgd_units TO np_platform_rw;
-- Public pages (charter, area picker, bridge pack) read through the intake role.
GRANT SELECT ON registry.service_templates, registry.localities, registry.offices, registry.posts, registry.participation_history TO np_intake_rw;
GRANT INSERT ON registry.participation_history TO np_registry_rw;
GRANT USAGE ON SEQUENCE registry.participation_history_id_seq TO np_registry_rw;
GRANT SELECT ON registry.post_holders TO np_intake_rw;
