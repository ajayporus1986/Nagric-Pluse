-- 0030 Production hardening: least-privilege tightening, missing cross-schema
-- grants, DPDP erasure columns, rate-limit cleanup grants, and concurrency
-- guards.

-- Allow every module role to use ltree operators installed in public.
GRANT USAGE ON SCHEMA public TO
  np_registry_rw, np_citizen_rw, np_org_rw, np_intake_rw, np_case_rw,
  np_accountability_rw, np_media_rw, np_notify_rw, np_consent_rw, np_appeal_rw, np_integ_rw;

-- Allow modules that validate or scope by node to read platform.scope_nodes.
GRANT USAGE ON SCHEMA platform TO np_org_rw, np_media_rw, np_notify_rw, np_appeal_rw, np_integ_rw;
GRANT SELECT ON platform.scope_nodes TO
  np_registry_rw, np_org_rw, np_media_rw, np_notify_rw, np_consent_rw, np_appeal_rw, np_integ_rw;

-- Enforce documented least-privilege boundaries:
-- 1) np_registry_rw must never mutate sla_days or change_request_id directly.
REVOKE UPDATE ON registry.services FROM np_registry_rw;
GRANT UPDATE (
  name_en, name_hi, department_en, department_hi,
  designated_officer_post_id, first_appeal_officer_post_id,
  second_appellate_authority_en, second_appellate_authority_hi,
  source_act_en, source_act_hi, is_notified, active, entity_id,
  geofence_radius_m, updated_at
) ON registry.services TO np_registry_rw;

-- 2) np_intake_rw must not read citizen.citizens.mobile_hash or display_name.
REVOKE SELECT ON citizen.citizens FROM np_intake_rw;
GRANT SELECT (id, mobile_number_enc, status) ON citizen.citizens TO np_intake_rw;

-- Allow worker/cleanup jobs to prune expired rate-limit windows across all modules.
GRANT DELETE ON intake.rate_limits TO np_intake_rw;
GRANT DELETE ON "case".rate_limits TO np_case_rw;
GRANT DELETE ON accountability.rate_limits TO np_accountability_rw;
GRANT DELETE ON media.rate_limits TO np_media_rw;
GRANT DELETE ON notify.rate_limits TO np_notify_rw;
GRANT DELETE ON consent.rate_limits TO np_consent_rw;
GRANT DELETE ON appeal.rate_limits TO np_appeal_rw;
GRANT DELETE ON ai.rate_limits TO np_ai_rw;

-- Classification removal support for platform role.
GRANT DELETE ON platform.node_classifications TO np_platform_rw;

-- Case engine cross-schema reads documented in 0013 and 0018.
GRANT SELECT ON intake.grievance_departments, intake.grievance_events TO np_case_rw;
GRANT USAGE ON SCHEMA media TO np_case_rw;
GRANT SELECT (id, grievance_id, purpose, status, off_site, distance_m, capture_source, created_at) ON media.objects TO np_case_rw;

-- Complete DPDP erasure access for np_consent_rw.
GRANT UPDATE (
  description, subject, summary_scrubbed, business_profile, friction_report,
  created_by_ip, location_lat, location_lng, updated_at
) ON intake.grievances TO np_consent_rw;
GRANT SELECT, UPDATE (citizen_response) ON intake.sla_pauses TO np_consent_rw;
GRANT USAGE ON SCHEMA "case" TO np_consent_rw;
GRANT SELECT, UPDATE (dispute_note) ON "case".closure_confirmations TO np_consent_rw;
GRANT USAGE ON SCHEMA appeal TO np_consent_rw;
GRANT UPDATE (grounds) ON appeal.appeals TO np_consent_rw;

-- Prevent concurrent double-assignment at the database level.
DROP INDEX IF EXISTS "case".assignments_grievance_current;
CREATE UNIQUE INDEX assignments_grievance_current ON "case".assignments (grievance_id) WHERE unassigned_at IS NULL;

-- Coordinate range & pair checks on media.objects closure-proof capture coordinates.
ALTER TABLE media.objects
  ADD CONSTRAINT media_capture_lat_range CHECK (capture_lat IS NULL OR capture_lat BETWEEN -90 AND 90),
  ADD CONSTRAINT media_capture_lng_range CHECK (capture_lng IS NULL OR capture_lng BETWEEN -180 AND 180),
  ADD CONSTRAINT media_capture_pair CHECK ((capture_lat IS NULL) = (capture_lng IS NULL));
