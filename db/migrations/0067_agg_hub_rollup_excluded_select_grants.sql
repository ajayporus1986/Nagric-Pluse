-- 0067_agg_hub_rollup_excluded_select_grants.sql
--
-- Completes the fix started in 0066_agg_hub_rollup_update_grants.sql, found
-- by actually running the M2 aggregate-to-hub rollup upsert
-- ("INSERT ... ON CONFLICT (idempotency_key) DO UPDATE SET col = EXCLUDED.col, ...")
-- against a live database connected as the real np_agg role, not a mocked
-- connection.
--
-- Postgres requires SELECT privilege on every column referenced through the
-- special `excluded` pseudo-table inside an ON CONFLICT DO UPDATE SET clause
-- -- this is separate from, and in addition to, the UPDATE privilege on the
-- same column. 0066 granted the missing UPDATE privileges but the upsert
-- still failed with "permission denied for table outbound" for every single
-- EXCLUDED.<col> reference, including columns that already had UPDATE
-- privilege from 0036_security_grants_and_hardening.sql (payload_enc,
-- payload_hash, signature, key_id, expires_at) -- proving the missing
-- privilege was SELECT, not UPDATE. The idempotency_key column (the ON
-- CONFLICT arbiter) also needs SELECT so Postgres can detect and resolve the
-- conflict. None of this was caught by unit tests, which mock the database
-- connection and never exercise real column-level grants.
GRANT SELECT (
  idempotency_key, receiver_url, payload_enc, payload_hash, signature, key_id,
  kem_wrapped, payload_enc_pqc, signature_pqc, expires_at
) ON mover.outbound TO np_agg_rw;
