/**
 * Build scope_nodes from real LGD (Local Government Directory) data.
 *
 * Replaces the placeholder buildAllIndiaScopeNodes() with real administrative
 * hierarchy: 36 States/UTs → 763 Districts → 6,921 Subdistricts + 7,223 Blocks.
 * Every node carries its official LGD code.
 *
 * Source: https://github.com/planemad/india-local-government-directory
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { ScopeLevel } from '@np/shared';
import { LGD_STATES, LGD_DISTRICTS } from './lgd-lookup.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface LgdScopeNodeSeed {
  id: string;
  parentId: string;
  level: ScopeLevel;
  lgdCode: string | null;
  nameEn: string;
  nameHi: string;
}

interface LgdSubdistrict {
  id: string;
  lgdCode: string;
  districtId: string;
  nameEn: string;
}

interface LgdBlock {
  id: string;
  lgdCode: string;
  districtId: string;
  nameEn: string;
}

interface LgdData {
  subdistricts: LgdSubdistrict[];
  blocks: LgdBlock[];
}

let _lgdData: LgdData | null = null;

function loadLgdData(): LgdData {
  if (_lgdData) return _lgdData;
  const raw = readFileSync(join(__dirname, 'lgd-data.json'), 'utf-8');
  _lgdData = JSON.parse(raw) as LgdData;
  return _lgdData;
}

/**
 * Metro municipal corporations that are hand-curated (they don't come from
 * the administrative hierarchy CSVs). These reference the NEW LGD-based
 * district IDs (D{lgdCode}).
 */
const FEATURED_LOCAL_BODIES: Array<{
  id: string;
  parentDistrictId: string;
  level: ScopeLevel;
  nameEn: string;
  nameHi: string;
}> = [
  // Delhi — MCD covers all of Delhi, parented under state-level UT_DL
  { id: 'ULB_MCD_DL', parentDistrictId: 'UT_DL', level: 'URBAN_BODY', nameEn: 'Municipal Corporation of Delhi (MCD)', nameHi: 'दिल्ली नगर निगम' },
  // Mumbai (LGD district code 482)
  { id: 'ULB_MCGM_MH', parentDistrictId: 'D482', level: 'URBAN_BODY', nameEn: 'Municipal Corporation of Greater Mumbai (MCGM)', nameHi: 'बृहन्मुंबई नगर निगम' },
  // Bengaluru Urban (LGD district code 525)
  { id: 'ULB_BBMP_KA', parentDistrictId: 'D525', level: 'URBAN_BODY', nameEn: 'Bruhat Bengaluru Mahanagara Palike (BBMP)', nameHi: 'बृहत बेंगलुरु महानगर पालिके' },
  // Chennai (LGD district code 568)
  { id: 'ULB_GCC_TN', parentDistrictId: 'D568', level: 'URBAN_BODY', nameEn: 'Greater Chennai Corporation (GCC)', nameHi: 'ग्रेटर चेन्नई निगम' },
  // Hyderabad (LGD district code 507)
  { id: 'ULB_GHMC_TS', parentDistrictId: 'D507', level: 'URBAN_BODY', nameEn: 'Greater Hyderabad Municipal Corporation (GHMC)', nameHi: 'ग्रेटर हैदराबाद नगर निगम' },
  // Kolkata (LGD district code 315)
  { id: 'ULB_KMC_WB', parentDistrictId: 'D315', level: 'URBAN_BODY', nameEn: 'Kolkata Municipal Corporation (KMC)', nameHi: 'कोलकाता नगर निगम' },
  // Ahmedabad (LGD district code 438)
  { id: 'ULB_AMC_GJ', parentDistrictId: 'D438', level: 'URBAN_BODY', nameEn: 'Ahmedabad Municipal Corporation (AMC)', nameHi: 'अहमदाबाद नगर निगम' },
  // Pune (LGD district code 490)
  { id: 'ULB_PMC_MH', parentDistrictId: 'D490', level: 'URBAN_BODY', nameEn: 'Pune Municipal Corporation (PMC)', nameHi: 'पुणे नगर निगम' },
  // Lucknow (LGD district code 162)
  { id: 'ULB_LMC_UP', parentDistrictId: 'D162', level: 'URBAN_BODY', nameEn: 'Lucknow Municipal Corporation (LMC)', nameHi: 'लखनऊ नगर निगम' },
  // Jaipur (LGD district code 102)
  { id: 'ULB_JMC_RJ', parentDistrictId: 'D102', level: 'URBAN_BODY', nameEn: 'Jaipur Municipal Corporation (JMC)', nameHi: 'जयपुर नगर निगम' },
  // Noida (already has GB Nagar D144 package, adding NOIDA Authority)
  { id: 'ULB_NOIDA', parentDistrictId: 'D144', level: 'AUTHORITY', nameEn: 'New Okhla Industrial Development Authority (NOIDA)', nameHi: 'नोएडा प्राधिकरण' },
];

/**
 * Build all LGD-based scope nodes.
 *
 * Returns nodes that should be inserted. Skips any node whose ID is already
 * in `existingNodeIds`. This makes it safe to run alongside the old seeder
 * or after a previous run.
 */
export function buildLgdScopeNodes(existingNodeIds: ReadonlySet<string>): LgdScopeNodeSeed[] {
  const out: LgdScopeNodeSeed[] = [];
  const seenIds = new Set<string>(existingNodeIds);

  const pushUnique = (node: LgdScopeNodeSeed) => {
    if (seenIds.has(node.id)) return;
    seenIds.add(node.id);
    out.push(node);
  };

  // Nation root
  pushUnique({
    id: 'IN', parentId: '', level: 'NATION',
    lgdCode: null, nameEn: 'India', nameHi: 'भारत'
  });

  // Legacy state IDs that a district package may already have created before
  // this LGD builder runs (today: only the GB Nagar pilot's own 'UP' node,
  // lgdCode '9', installed by districts/UP-144/district.json via
  // platform/district-package.ts). Map each LGD state id to the legacy id
  // already present, so we neither create a duplicate state node for the
  // same real-world state nor leave its districts pointing at a parent
  // that was never created.
  const LEGACY_STATE_ALIAS: Record<string, string> = { ST_UP: 'UP' };
  const stateIdFor = (lgdStateId: string): string => {
    const legacy = LEGACY_STATE_ALIAS[lgdStateId];
    return legacy && existingNodeIds.has(legacy) ? legacy : lgdStateId;
  };

  // States and Union Territories
  for (const st of LGD_STATES) {
    const id = stateIdFor(st.id);
    if (id !== st.id) {
      // Legacy node already exists under a different id for this same
      // state (e.g. 'UP' instead of 'ST_UP') — don't create a duplicate.
      continue;
    }
    pushUnique({
      id: st.id,
      parentId: 'IN',
      level: 'STATE',  // All including UTs use STATE level (matches DB constraint)
      lgdCode: st.lgdCode,
      nameEn: st.nameEn,
      nameHi: st.nameHi,
    });
  }

  // Districts
  for (const d of LGD_DISTRICTS) {
    // Skip GB Nagar D144 — has its own detailed district package
    if (d.lgdCode === '144') continue;

    pushUnique({
      id: d.id,
      parentId: stateIdFor(d.stateId),
      level: 'DISTRICT',
      lgdCode: d.lgdCode,
      nameEn: d.nameEn,
      nameHi: d.nameHi,
    });
  }

  // Subdistricts and Blocks from JSON data file
  const lgdData = loadLgdData();

  for (const sd of lgdData.subdistricts) {
    // Skip nodes under D144
    if (sd.districtId === 'D144') continue;

    pushUnique({
      id: sd.id,
      parentId: sd.districtId,
      level: 'SUBDISTRICT',
      lgdCode: sd.lgdCode,
      nameEn: sd.nameEn,
      nameHi: sd.nameEn,  // Hindi names TBD — using English as placeholder
    });
  }

  for (const b of lgdData.blocks) {
    // Skip nodes under D144
    if (b.districtId === 'D144') continue;

    pushUnique({
      id: b.id,
      parentId: b.districtId,
      level: 'BLOCK',
      lgdCode: b.lgdCode,
      nameEn: b.nameEn,
      nameHi: b.nameEn,
    });
  }

  // Metro municipal corporations
  for (const lb of FEATURED_LOCAL_BODIES) {
    if (!seenIds.has(lb.parentDistrictId)) continue;
    pushUnique({
      id: lb.id,
      parentId: lb.parentDistrictId,
      level: lb.level,
      lgdCode: null,
      nameEn: lb.nameEn,
      nameHi: lb.nameHi,
    });
  }

  return out;
}
