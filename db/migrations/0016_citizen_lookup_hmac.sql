-- 0016 Citizen lookup hashes become keyed (HMAC-SHA256) instead of plain SHA-256.
--
-- An Indian mobile number has only ~10^10 possible values and a 6-digit OTP
-- only 10^6, so a plain SHA-256 of either can be reversed by brute force by
-- anyone holding a database copy. Both are now HMAC-SHA256 under
-- CITIZEN_LOOKUP_KEY, which lives only in the application's secrets, never in
-- the database (security/crypto.ts lookupHash / citizenLookupKey).
--
-- Rollout:
--   1. Apply this migration. It deletes outstanding OTP challenges (they were
--      hashed the old way and expire within minutes anyway; citizens just ask
--      for a new code).
--   2. Run `pnpm --filter @np/api citizen:rehash` with the same
--      FIELD_ENCRYPTION_KEYS and CITIZEN_LOOKUP_KEY as the API, before the new
--      API takes traffic. It decrypts each mobile number and rewrites
--      mobile_hash. It is idempotent and safe to re-run.

DELETE FROM citizen.otp_challenges;

COMMENT ON COLUMN citizen.citizens.mobile_hash IS
  'HMAC-SHA256 of the normalised mobile number under CITIZEN_LOOKUP_KEY (purpose "mobile"); lookup only, never reversed';
COMMENT ON COLUMN citizen.otp_challenges.mobile_hash IS
  'HMAC-SHA256 of the normalised mobile number under CITIZEN_LOOKUP_KEY (purpose "mobile")';
COMMENT ON COLUMN citizen.otp_challenges.otp_hash IS
  'HMAC-SHA256 of mobile_hash|otp under CITIZEN_LOOKUP_KEY (purpose "otp"); the OTP itself is never stored';
