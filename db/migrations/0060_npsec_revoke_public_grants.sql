-- 0060 (NP-SEC) Remove GRANT ... TO PUBLIC from platform and registry tables.
--
-- PUBLIC in Postgres is not "the public internet" but "every role in this
-- cluster", which here means all forty least-privilege module logins at once.
-- A single `GRANT ... TO PUBLIC` therefore cancels the Lego rule that each
-- module reaches another module's data only through an explicit column-level
-- SELECT, and it does so silently: nothing in the module's own migration
-- mentions the table.
--
-- Verified on a live catalog before this change: np_notify_rw could both SELECT
-- and INSERT platform.form_submissions, whose `values_json` holds whatever a
-- citizen typed into a dynamic form. A bug or an injection anywhere in the
-- notification module could read every form submission in the pod, and forge
-- new ones.
--
-- Each grant below is replaced by the narrowest set of roles that actually
-- queries the table (established by reading every call site), so nothing that
-- worked stops working.
--
-- hub.pod_collections and platform.pod_roots are deliberately NOT touched here:
-- they belong to the pod zero-trust change set.

-- ---------------------------------------------------------------------------
-- 1. platform.form_definitions / platform.form_submissions  (0043:185)
--    Only the platform module reads or writes these (platform/enterprise.ts).
-- ---------------------------------------------------------------------------
REVOKE SELECT, INSERT ON platform.form_definitions FROM PUBLIC;
REVOKE SELECT, INSERT ON platform.form_submissions FROM PUBLIC;
-- np_platform_rw already holds SELECT, INSERT, UPDATE from 0043.

-- ---------------------------------------------------------------------------
-- 2. platform.custom_roles  (0031:47)
--    Read by the policy snapshot loader, the change-request validator and the
--    case referral check — all three on the platform pool.
-- ---------------------------------------------------------------------------
REVOKE SELECT ON platform.custom_roles FROM PUBLIC;
-- 0031 granted np_platform_rw only INSERT and UPDATE here: its SELECT came
-- through PUBLIC, so it has to be granted explicitly now.
GRANT SELECT ON platform.custom_roles TO np_platform_rw;

-- ---------------------------------------------------------------------------
-- 3. platform.lego_blocks  (0042:122)
--    Read only by platform/enterprise.ts on the platform pool.
-- ---------------------------------------------------------------------------
REVOKE SELECT ON platform.lego_blocks FROM PUBLIC;
-- np_platform_rw already holds SELECT, INSERT, UPDATE from 0042.

-- ---------------------------------------------------------------------------
-- 4. registry.pin_codes / registry.service_documents  (0044:279)
--    registry/routes.ts and registry/phase5.ts use them on the registry pool;
--    np_case_rw was separately granted SELECT on registry.pin_codes in 0044 and
--    keeps it.
-- ---------------------------------------------------------------------------
REVOKE SELECT ON registry.pin_codes FROM PUBLIC;
REVOKE SELECT ON registry.service_documents FROM PUBLIC;
-- np_registry_rw and np_case_rw already hold what they need from 0044.

-- ---------------------------------------------------------------------------
-- 5. Re-assert that PUBLIC holds nothing on the two schemas themselves. 0001
--    and 0007 already did this; repeating it is idempotent and makes the
--    invariant checkable in one place.
-- ---------------------------------------------------------------------------
REVOKE ALL ON SCHEMA platform FROM PUBLIC;
REVOKE ALL ON SCHEMA registry FROM PUBLIC;
