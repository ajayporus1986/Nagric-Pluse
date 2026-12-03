-- 0018 Media module (Phase 5, spec F07 evidence upload).
--
-- Photos, documents, short video and audio attached to a complaint (evidence)
-- or to a closure (proof). Rules from the spec:
--   * allowed types only (JPEG, PNG, PDF, MP4, M4A, Opus); size caps are config
--   * nothing opens until it has been checked: type by content (not by the
--     declared header), virus scan, metadata stripped from images
--   * per-object data key: each file is encrypted with its own AES-256-GCM key,
--     stored here only wrapped by the field-encryption key ring. Erasing a file
--     (DPDP erasure, F12) destroys the wrapped key: the bytes become unreadable
--     even in old backups (crypto-shredding)
--   * viewers get short-lived signed links, never a permanent URL
--
-- Anonymous filers can attach only JPEG or PNG, because those are the formats
-- whose identifying metadata (camera, GPS, timestamps) this module can strip
-- reliably; a PDF or video can carry an author or location the filer did not
-- mean to share.
--
-- File bytes live outside the database (MEDIA_DIR on the pod's own storage);
-- they never leave the pod.

CREATE SCHEMA media;
REVOKE ALL ON SCHEMA media FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_media_rw') THEN CREATE ROLE np_media_rw NOLOGIN; END IF;
END $$;

CREATE TABLE media.objects (
  id                 uuid PRIMARY KEY,
  owner_kind         text NOT NULL CHECK (owner_kind IN ('CITIZEN','ANONYMOUS','STAFF')),
  owner_id           uuid,                    -- citizen id or staff user id; NULL for anonymous
  upload_token_hash  bytea,                   -- anonymous only: SHA-256 of the one-time upload token
  purpose            text NOT NULL CHECK (purpose IN ('EVIDENCE','CLOSURE_PROOF')),
  mime               text NOT NULL CHECK (mime IN ('image/jpeg','image/png','application/pdf','video/mp4','audio/mp4','audio/ogg')),
  declared_size      integer NOT NULL CHECK (declared_size > 0),
  size               integer,                 -- after metadata stripping
  sha256             bytea,                   -- of the clean content, recorded at READY
  status             text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','UPLOADED','READY','REJECTED','INFECTED','ERASED')),
  reject_reason      text CHECK (reject_reason IS NULL OR length(reject_reason) <= 200),
  key_enc            text,                    -- per-object data key, wrapped (field encryption, AAD-bound to id); NULL once erased
  metadata_stripped  boolean NOT NULL DEFAULT false,
  grievance_id       uuid REFERENCES intake.grievances(id),
  linked_at          timestamptz,
  node_id            text REFERENCES platform.scope_nodes(id), -- grievance node once linked (for staff access checks)
  created_at         timestamptz NOT NULL DEFAULT now(),
  uploaded_at        timestamptz,
  ready_at           timestamptz,
  erased_at          timestamptz,
  CHECK ((owner_kind = 'ANONYMOUS') = (owner_id IS NULL)),
  CHECK (owner_kind <> 'ANONYMOUS' OR upload_token_hash IS NOT NULL),
  CHECK (owner_kind <> 'ANONYMOUS' OR mime IN ('image/jpeg','image/png')),
  CHECK (status <> 'ERASED' OR key_enc IS NULL)
);
CREATE INDEX media_objects_grievance ON media.objects (grievance_id) WHERE grievance_id IS NOT NULL;
CREATE INDEX media_objects_pending ON media.objects (uploaded_at) WHERE status = 'UPLOADED';
CREATE INDEX media_objects_owner ON media.objects (owner_kind, owner_id);

-- One row per check run on an object (append-only).
CREATE TABLE media.scans (
  id          bigserial PRIMARY KEY,
  object_id   uuid NOT NULL REFERENCES media.objects(id),
  scanner     text NOT NULL,                  -- 'clamd', 'none' (development only), 'builtin'
  result      text NOT NULL CHECK (result IN ('CLEAN','INFECTED','ERROR','SKIPPED','TYPE_MISMATCH')),
  signature   text CHECK (signature IS NULL OR length(signature) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_scans_object ON media.scans (object_id);

CREATE TABLE media.rate_limits (
  bucket        text PRIMARY KEY,
  window_start  timestamptz NOT NULL,
  hits          integer NOT NULL
);

SELECT audit.create_outbox('media');

GRANT USAGE ON SCHEMA media TO np_media_rw;
GRANT SELECT, INSERT, UPDATE ON media.objects TO np_media_rw;
GRANT SELECT, INSERT ON media.scans TO np_media_rw;
GRANT USAGE ON SEQUENCE media.scans_id_seq TO np_media_rw;
GRANT SELECT, INSERT, UPDATE ON media.rate_limits TO np_media_rw;
GRANT INSERT ON media.audit_outbox TO np_media_rw;
GRANT USAGE ON SEQUENCE media.audit_outbox_id_seq TO np_media_rw;

-- Linking checks who may attach to which complaint.
GRANT USAGE ON SCHEMA intake TO np_media_rw;
GRANT SELECT (id, node_id, citizen_id, receipt_hash, status, complainant_type) ON intake.grievances TO np_media_rw;

-- Intake and case views list a complaint's evidence.
GRANT USAGE ON SCHEMA media TO np_intake_rw;
GRANT SELECT (id, purpose, mime, size, status, grievance_id, ready_at, owner_kind) ON media.objects TO np_intake_rw;

GRANT USAGE ON SCHEMA media TO np_audit_relay;
GRANT SELECT, DELETE ON media.audit_outbox TO np_audit_relay;
