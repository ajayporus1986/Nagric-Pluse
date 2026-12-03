-- 0036_security_grants_and_hardening.sql
-- Least-privilege cross-schema/column GRANT additions discovered during
-- PostgreSQL role-permission auditing across Phases 6–10.

-- 1. agg: recompute cells & refresh stale mover outbound batches
GRANT DELETE ON agg.cells TO np_agg_rw;
GRANT USAGE ON SCHEMA mover TO np_agg_rw, np_case_rw;
GRANT SELECT (id) ON mover.outbound TO np_agg_rw, np_case_rw;
GRANT UPDATE (payload_enc, payload_hash, signature, key_id, expires_at, updated_at) ON mover.outbound TO np_agg_rw;

-- 2. integrity: read id in WHERE id = $1 when setting/clearing verdict quarantine
GRANT SELECT (id) ON audit_ground.verdicts TO np_integrity_rw;

-- 3. intel: read created_at for ORDER BY created_at DESC in clustering
GRANT SELECT (id, node_id, subject, summary_scrubbed, subtype, created_at) ON intake.grievances TO np_intel_rw;

-- 4. platform: schema USAGE on bridge/hub and SELECT on gov.appointments for CR execution
GRANT USAGE ON SCHEMA bridge, hub TO np_platform_rw;
GRANT SELECT ON gov.appointments TO np_platform_rw;

-- 5. audit_ground: read references for self-reporting prohibition checks (NP-GROUND-0003)
GRANT USAGE ON SCHEMA intake, "case" TO np_audit_ground_rw;
GRANT SELECT (id, citizen_id, node_id) ON intake.grievances TO np_audit_ground_rw;
GRANT SELECT (grievance_id, assignee_user_id, unassigned_at) ON "case".assignments TO np_audit_ground_rw;
GRANT SELECT (contract_id, inspector_id) ON works.inspections TO np_audit_ground_rw;

-- 6. sensitive_flags visibility enforcement across party & intake queries
GRANT USAGE ON SCHEMA "case" TO np_party_rw, np_intake_rw;
GRANT SELECT (grievance_id, kind, routed_to_role, privacy_level) ON "case".sensitive_flags TO np_party_rw, np_intake_rw;
