-- 0017 Intake, Phase 5 (spec F01, F03):
--   * receipt_hash: anonymous filings get a 256-bit receipt secret, shown once;
--     only its SHA-256 is stored. Tracking by receipt uses this hash.
--   * summary_scrubbed: the description with phone, Aadhaar, PAN and e-mail
--     patterns replaced, for any view that must not carry personal data.
--   * area_unsure: the filer chose "not sure" instead of drilling down to the
--     finest area available; the office then routes it.
--   * intake.idempotency: Idempotency-Key replay store for POST /grievances.
--     The stored response is field-encrypted (it may hold a receipt secret)
--     and kept for 24 hours only.
-- Anonymous filings no longer keep the filer's IP (F03: "no IP stored").

ALTER TABLE intake.grievances
  ADD COLUMN receipt_hash     bytea UNIQUE,
  ADD COLUMN summary_scrubbed text CHECK (summary_scrubbed IS NULL OR length(summary_scrubbed) <= 5000),
  ADD COLUMN area_unsure      boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT grievances_receipt_only_anonymous CHECK (receipt_hash IS NULL OR complainant_type = 'ANONYMOUS');

UPDATE intake.grievances SET created_by_ip = NULL WHERE complainant_type = 'ANONYMOUS';
ALTER TABLE intake.grievances ADD CONSTRAINT grievances_anonymous_no_ip CHECK (complainant_type <> 'ANONYMOUS' OR created_by_ip IS NULL);

CREATE TABLE intake.idempotency (
  key_hash      bytea PRIMARY KEY,          -- SHA-256 of scope|Idempotency-Key
  body_hash     bytea NOT NULL,             -- SHA-256 of the request body: same key + different body is refused
  response_enc  text,                       -- field-encrypted JSON response, AAD-bound to key_hash
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idempotency_created ON intake.idempotency (created_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON intake.idempotency TO np_intake_rw;

-- Citizen tracking (own complaints, receipt lookup) shows whether a resolved
-- complaint is awaiting the filer's confirmation; intake reads that state.
GRANT USAGE ON SCHEMA "case" TO np_intake_rw;
GRANT SELECT (grievance_id, window_expires_at, confirmed, confirmed_at, auto_closed) ON "case".closure_confirmations TO np_intake_rw;
