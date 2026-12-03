-- 0037_runtime_grants_fix.sql
-- Additional least-privilege cross-schema GRANTs surfaced by strict
-- PostgreSQL role-permission integration tests across Phases 4–10.

-- 1. appeal: select sla_paused_at when computing SLA expiry for first appeals
GRANT SELECT (sla_paused_at) ON intake.grievances TO np_appeal_rw;

-- 2. platform: SELECT on hub.pod_roster is required by PostgreSQL for
--    INSERT ... ON CONFLICT (pod_id) DO UPDATE during HUB_POD_SET change requests
GRANT SELECT ON hub.pod_roster TO np_platform_rw;

-- 3. integrity: read v.task_id and join audit_ground.tasks(id, node_id) when
--    quarantining/releasing verdicts in integrity.routes.ts
GRANT SELECT (task_id) ON audit_ground.verdicts TO np_integrity_rw;
GRANT SELECT (id, node_id) ON audit_ground.tasks TO np_integrity_rw;

-- 4. hub: allow replacing batch cells cleanly on re-ingest in hub.routes.ts
GRANT DELETE ON hub.cells TO np_hub_rw;

-- 5. integ: webhook route calls moduleRateLimit(pools.integ, 'integ', ...)
CREATE TABLE IF NOT EXISTS integ.rate_limits (
  bucket       text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  hits         integer NOT NULL DEFAULT 0
);
GRANT SELECT, INSERT, UPDATE, DELETE ON integ.rate_limits TO np_integ_rw;

-- 6. case: read registry.offices(id, node_id) in /api/v1/case/workload vacancy query
GRANT SELECT (id, node_id) ON registry.offices TO np_case_rw;
