-- ============================================================================
-- Migration 0055: demo-data provenance
--
-- The seeded sample dataset pairs REAL institutions with INVENTED figures. That
-- is fine for testing and the owner wants it kept, but a demo database must
-- never be mistakable for a real one. This migration adds the provenance marker
-- the read paths use to label such rows, and removes the one place where the
-- schema itself manufactured a false statutory claim.
--
--   1. `is_demo boolean NOT NULL DEFAULT false` on the tables that carry seeded
--      government-looking figures. Default false, so a real deployment's own
--      rows are untouched; the seeder sets it true for the rows it owns.
--   2. `registry.services.source_act_en/_hi` lose their column DEFAULT. The
--      default was 'Uttar Pradesh Janhit Guarantee Adhiniyam, 2011', which 59
--      seeded services inherited silently — including central services such as
--      PAN and GST that the Act does not govern — and which intake/phase5c.ts
--      then wrote into a citizen's outgoing CPGRAMS letter as a statutory
--      deadline. Rows still carrying that inherited value are rewritten to an
--      explicitly unverified label, and a new `source_act_verified` flag gates
--      the statutory sentence in that letter.
--
-- Self-contained: no dependency on the numbering or content of any other
-- module's migration.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Provenance marker.
-- ---------------------------------------------------------------------------
ALTER TABLE judiciary.courts    ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE works.contracts     ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE works.contractors   ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE registry.services   ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN judiciary.courts.is_demo IS
  'True for demonstration rows. The pendency/disposal figures on such a row are invented and must never be published or cited as an official court statistic; the public dashboard labels them.';
COMMENT ON COLUMN works.contracts.is_demo IS
  'True for demonstration rows. Such a contract was not synced from any government portal: the public read path suppresses source_url and last_synced_at so no false provenance is claimed.';
COMMENT ON COLUMN works.contractors.is_demo IS
  'True for demonstration rows. The legal name and registration number are invented.';
COMMENT ON COLUMN registry.services.is_demo IS
  'True for demonstration rows. The service may be real but its seeded SLA and statutory source are not verified.';

-- Partial indexes so a read path can cheaply ask for "real rows only".
CREATE INDEX IF NOT EXISTS courts_real          ON judiciary.courts  (node_id) WHERE NOT is_demo;
CREATE INDEX IF NOT EXISTS works_contracts_real ON works.contracts   (node_id) WHERE NOT is_demo;

-- ---------------------------------------------------------------------------
-- 2. registry.services: no more schema-manufactured statutory claim.
-- ---------------------------------------------------------------------------
ALTER TABLE registry.services ALTER COLUMN source_act_en DROP DEFAULT;
ALTER TABLE registry.services ALTER COLUMN source_act_hi DROP DEFAULT;

ALTER TABLE registry.services
  ADD COLUMN IF NOT EXISTS source_act_verified boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN registry.services.source_act_verified IS
  'True only when a human has confirmed that source_act_en/_hi is the Act actually notifying this service at this node. intake/phase5c.ts asserts the statutory time limit in a citizen''s outgoing letter ONLY when this is true; otherwise the letter asks for action without claiming a legal deadline.';

-- Any row still carrying the old inherited default was never a deliberate
-- statement about the law, so it is relabelled rather than trusted. A value an
-- operator set by hand is left exactly as it is.
UPDATE registry.services
   SET source_act_en = 'Statutory source not verified',
       source_act_hi = 'वैधानिक स्रोत असत्यापित'
 WHERE source_act_en = 'Uttar Pradesh Janhit Guarantee Adhiniyam, 2011'
   AND source_act_hi = 'उत्तर प्रदेश जनहित गारंटी अधिनियम, 2011';

-- ---------------------------------------------------------------------------
-- 3. Grants. Each module keeps writing only into its own schema; the new
--    columns follow the grants the surrounding columns already have
--    (0030_production_hardening.sql narrowed registry.services UPDATE to a
--    column list, so the two new columns must be named explicitly).
-- ---------------------------------------------------------------------------
GRANT UPDATE (is_demo, source_act_verified) ON registry.services TO np_registry_rw;
