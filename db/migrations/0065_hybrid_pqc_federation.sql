-- Hybrid post-quantum cryptography for inter-pod federation and data-at-rest
-- key wrapping. FIPS-certified algorithms only: ML-KEM-768 (FIPS 203) for key
-- encapsulation, ML-DSA-65 (FIPS 204) for signatures, each combined with a
-- classical primitive (X25519 / Ed25519) so neither half alone is trusted.
--
-- No existing column is removed or repurposed: every pod and payload that
-- predates this migration keeps working exactly as before (pqc_* columns are
-- nullable; code treats a NULL hybrid key as "this peer has not yet rotated
-- onto hybrid federation" and falls back to the existing Ed25519-only path).

ALTER TABLE platform.pod_roots
  ADD COLUMN pqc_kem_public_key text,
  ADD COLUMN pqc_sig_public_key text;

ALTER TABLE hub.pod_roster
  ADD COLUMN pqc_sig_public_key text;

ALTER TABLE hub.batches
  ADD COLUMN signature_pqc bytea;

ALTER TABLE agg.batches
  ADD COLUMN signature_pqc bytea;

ALTER TABLE mover.outbound
  ADD COLUMN kem_wrapped text,
  ADD COLUMN payload_enc_pqc text,
  ADD COLUMN signature_pqc bytea;

ALTER TABLE mover.inbound
  ADD COLUMN kem_wrapped text,
  ADD COLUMN signature_pqc bytea,
  ADD COLUMN payload_was_pqc_sealed boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN platform.pod_roots.pqc_kem_public_key IS
  'Hybrid ML-KEM-768 (FIPS 203) + X25519 public key, hkem-v1 wire format (security/pqc.ts). Lets a sending pod encrypt a Data Mover envelope end-to-end to this specific pod, independent of transport TLS.';
COMMENT ON COLUMN platform.pod_roots.pqc_sig_public_key IS
  'Hybrid ML-DSA-65 (FIPS 204) + Ed25519 public key, hsig-v1 wire format (security/pqc.ts). Verifying a hybrid signature requires both halves to hold.';
COMMENT ON COLUMN mover.outbound.kem_wrapped IS
  'hkemenc-v1 wrapped one-time AES-256-GCM key, encapsulated to the receiver pod''s pqc_kem_public_key. NULL when the receiver has not yet published a hybrid KEM key (pre-hybrid peers keep working on payload_enc + Ed25519 alone).';
COMMENT ON COLUMN mover.outbound.payload_enc_pqc IS
  'hkemaes-v1 payload ciphertext, encrypted under the one-time key wrapped in kem_wrapped. This -- not payload_enc, which stays encrypted under the pod''s local shared KeyRing for at-rest storage only -- is what travels over the wire to the receiver pod when both peers have published hybrid keys.';
COMMENT ON COLUMN mover.inbound.payload_was_pqc_sealed IS
  'true when this envelope arrived with real hybrid-KEM-wrapped, application-layer encrypted payload (not merely TLS-protected plaintext) and a verified hybrid signature.';
COMMENT ON COLUMN agg.batches.signature_pqc IS
  'hsigv-v1 hybrid (ML-DSA-65 + Ed25519) signature over the same batch-signing message as the classical signature column, when this pod has a hybrid signing key configured. NULL for a pod still on Ed25519-only signing.';
COMMENT ON COLUMN hub.batches.signature_pqc IS
  'hsigv-v1 hybrid (ML-DSA-65 + Ed25519) signature as verified against the ingesting pod''s hub.pod_roster.pqc_sig_public_key at ingest time. NULL when the sender pod had not yet published a hybrid key.';
