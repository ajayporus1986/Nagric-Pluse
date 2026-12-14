-- 0061 (NP-SEC) Restore the citizen-data lockdown that later migrations undid.
--
-- Migration 0030 deliberately narrowed np_intake_rw: it revoked table-level
-- SELECT on citizen.citizens and re-granted only (id, mobile_number_enc,
-- status), so the intake module can send a citizen an SMS but cannot read
-- `display_name` or `mobile_hash`.
--
-- `mobile_hash` is the keyed citizen-lookup HMAC (migration 0016). Holding it
-- plus one mobile number confirms whether that number is registered; holding it
-- for every row turns any list of numbers into a membership test over the whole
-- citizen register.
--
-- Three later migrations granted full table SELECT and so handed exactly those
-- two columns back:
--     0038:171  np_business_rw
--     0039:98   np_crime_rw
--     0039:186  np_judiciary_rw
-- and 0020:79 did it by accident — in
--     GRANT SELECT, UPDATE (cols) ON citizen.citizens TO np_consent_rw
-- the column list binds only to UPDATE, leaving np_consent_rw a table-wide
-- SELECT.
--
-- np_crime_rw is the worst of the four. The crime module runs anonymous and
-- witness-protected reporting, and its own CHECK constraints go to some trouble
-- to keep a reporter's name, contact and IP out of an ANONYMOUS row — while the
-- role could read the citizen register next door and match a report against it.
--
-- Verified before this change: np_business_rw, np_crime_rw, np_judiciary_rw and
-- np_consent_rw could all SELECT display_name and mobile_hash. np_intake_rw
-- could not, which is what the intent was.
--
-- Fix: the narrow column grant each module's code actually uses, established by
-- reading every query.

-- ---------------------------------------------------------------------------
-- 1. business / crime / judiciary: they query citizen.citizens nowhere at all.
--    Each stores a citizen_id on its own rows and resolves the person through
--    the citizen module's own session, so no grant is needed. (The foreign key
--    still validates: referential checks do not run with the writer's
--    privileges.)
-- ---------------------------------------------------------------------------
REVOKE SELECT ON citizen.citizens FROM np_business_rw;
REVOKE SELECT ON citizen.citizens FROM np_crime_rw;
REVOKE SELECT ON citizen.citizens FROM np_judiciary_rw;

-- ---------------------------------------------------------------------------
-- 2. consent: the DPDP access-export and erasure paths genuinely read the
--    citizen's own profile (consent/routes.ts:109) and rewrite it on erasure
--    (consent/routes.ts:261), so SELECT is narrowed to those columns rather
--    than removed. mobile_hash stays out of SELECT: erasure overwrites it, and
--    UPDATE is enough for that.
-- ---------------------------------------------------------------------------
REVOKE SELECT ON citizen.citizens FROM np_consent_rw;
GRANT SELECT (id, mobile_number_enc, display_name, preferred_locale, status, created_at)
  ON citizen.citizens TO np_consent_rw;
-- 0020's UPDATE column list is correct and is left as it is.

-- ---------------------------------------------------------------------------
-- 3. Guard rail: np_intake_rw's narrow grant is re-asserted so that a future
--    migration granting table-level SELECT shows up as a conflict with this
--    file rather than passing unnoticed.
-- ---------------------------------------------------------------------------
REVOKE SELECT ON citizen.citizens FROM np_intake_rw;
GRANT SELECT (id, mobile_number_enc, status) ON citizen.citizens TO np_intake_rw;
