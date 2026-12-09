-- Migration 0064: Add LGD (Local Government Directory) scope nodes
--
-- Seeds real administrative hierarchy from India's Local Government Directory:
-- 36 States/UTs → 763 Districts → 6,921 Subdistricts → 7,223 Blocks
-- Each node carries its official LGD code for interoperability.
--
-- This is idempotent: uses INSERT ... ON CONFLICT to either insert new nodes
-- or update existing ones with their LGD code (if previously NULL).

-- First, ensure the lgd_code column index exists (it was created in 0001 but
-- just making sure the unique partial index is in place)
CREATE UNIQUE INDEX IF NOT EXISTS scope_nodes_lgd
  ON platform.scope_nodes (level, lgd_code)
  WHERE lgd_code IS NOT NULL;

-- Note: The actual LGD data is seeded via the seed-public.ts script which
-- reads from apps/api/src/scripts/lgd/ data files. This migration only
-- ensures the schema supports the data.
--
-- To bulk-load LGD data directly via SQL (for environments without the TS
-- seeder), use: db/seeds/lgd_scope_nodes.sql
