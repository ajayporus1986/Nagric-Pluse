/**
 * Idempotent baseline public directory seed (ministries, departments,
 * statutory authorities, notified services, and public offices) for local
 * trial & demo pods. Safe to re-run repeatedly without overwriting admin edits.
 */
import { createHash } from 'node:crypto';
import pg from 'pg';
import { buildLgdScopeNodes } from './lgd/build-lgd-nodes.js';
import { ALL_COURTS, ALL_ENTITIES, ALL_SERVICES } from './india-ministries-services.js';
import { seedDemoCitizens, seedDemoCoverage } from './seed-demo.js';
import { seedSampleAll } from './seed-sample-all.js';
import { UMANG_ENTITIES, UMANG_SERVICES } from './umang-directory.js';
import { APISETU_ENTITIES, APISETU_SERVICES } from './apisetu-directory.js';
import { buildLocalBodyEntities, buildLocalBodyServices } from './local-body-directory.js';

/**
 * Four independent data sources (hand-curated ministries/courts, the UMANG
 * app catalogue, the API Setu registry, and the generated local-body list)
 * can legitimately describe the same real-world department under the same
 * scope node — e.g. "Swayam Prabha" appears in both the UMANG and API Setu
 * pulls with different canonical codes, so the ON CONFLICT (canonical_code)
 * dedup below never catches it, and it collides instead on the DB's
 * case-insensitive org_entities_unique_active_name index on
 * (node_id, kind, lower(name_en)). De-duplicate here, by that same composite
 * key, keeping the first occurrence in source-priority order below so no
 * legitimate entity is lost — only exact cross-source name collisions at the
 * same node+kind are dropped.
 */
function dedupeEntitiesByNodeKindName<T extends { nodeId: string; kind: string; nameEn: string }>(
  entities: readonly T[]
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const e of entities) {
    const key = `${e.nodeId}|${e.kind}|${e.nameEn.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

const ENTITIES = dedupeEntitiesByNodeKindName([
  ...ALL_ENTITIES,
  ...UMANG_ENTITIES,
  ...APISETU_ENTITIES,
  ...buildLocalBodyEntities(),
]);
/**
 * registry.services.code is constrained to `^[a-z][a-z0-9_]{1,60}$` (lowercase
 * only — see db/migrations/0007_registry.sql), but the UMANG and API Setu
 * pulls (and a handful of hand-curated/local-body entries) generated codes
 * such as 'UMANG_SVC_17' / 'APISETU_SVC_21497' with uppercase letters, which
 * the check constraint rejects outright. A smaller, separate defect in the
 * API Setu pull is worse: for ~120 entries the scraper had no short API name
 * to work with and fell back to the full free-text API description as the
 * "code" — e.g. 'APISETU_SVC_This API comes under the department of
 * SSP.This API gives the SSP previousmarks details.' — well over the
 * 60-character limit and full of spaces/punctuation the pattern forbids.
 * Normalize every code here, at the single point all four sources converge,
 * rather than rewriting codes across the four source files:
 *   1. lower-case it;
 *   2. if it still doesn't match the DB's own pattern, slugify it (non
 *      [a-z0-9] runs become single underscores, trimmed), and if that slug is
 *      still over the length limit, truncate it and append a short SHA-1
 *      hash of the original text so two different overlong descriptions that
 *      happen to share the same first ~50 characters don't collide.
 * Case-folding (or slugifying) two formerly-distinct codes for the same node
 * down to one value would just mean a real duplicate service slipped through
 * under different spelling, so also drop any (node_id, code) collision this
 * produces, keeping the first occurrence in source-priority order (mirrors
 * dedupeEntitiesByNodeKindName's reasoning above).
 */
const SERVICE_CODE_PATTERN = /^[a-z][a-z0-9_]{1,60}$/;

function slugifyServiceCode(raw: string): string {
  let slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(slug)) slug = `s_${slug}`;
  if (slug.length < 2) slug = `${slug}_x`;
  if (slug.length > 61) {
    const hash = createHash('sha1').update(raw).digest('hex').slice(0, 8);
    slug = `${slug.slice(0, 52)}_${hash}`;
  }
  return slug;
}

function normalizeServiceCode(raw: string): string {
  const lowered = raw.toLowerCase();
  if (SERVICE_CODE_PATTERN.test(lowered)) return lowered;
  return slugifyServiceCode(raw);
}

function normalizeAndDedupeServiceCodes<T extends { nodeId: string; code: string }>(services: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const s of services) {
    const code = normalizeServiceCode(s.code);
    const key = `${s.nodeId}|${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(code === s.code ? s : { ...s, code });
  }
  return out;
}

const SERVICES = normalizeAndDedupeServiceCodes([
  ...ALL_SERVICES,
  ...UMANG_SERVICES,
  ...APISETU_SERVICES,
  ...buildLocalBodyServices(),
]);

/** Splits an array into fixed-size chunks, for batched multi-row inserts. */
function chunk<T>(arr: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * The source-act label every seeded service carries. Unmistakably demo, so a
 * citizen-facing screen or letter cannot read it as a statutory citation. See
 * db/migrations/0055_demo_provenance.sql.
 */
const DEMO_ACT = { en: 'DEMO DATA — statutory source not verified', hi: 'डेमो डेटा — वैधानिक स्रोत असत्यापित' } as const;

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL or MIGRATION_DATABASE_URL is required');
  const db = new pg.Client({ connectionString: url, application_name: 'np-seed-public' });
  await db.connect();
  try {
    const { rows: nodes } = await db.query<{ id: string }>('SELECT id FROM platform.scope_nodes');
    const haveNodes = new Set(nodes.map((n) => n.id));
    if (!haveNodes.has('D144')) {
      console.log('seed-public: D144 not present yet, skipping');
      return;
    }

    // 1. Seed all 36 States/UTs, 763 Districts, 6,921 Subdistricts, 7,223 Blocks
    //    with real LGD (Local Government Directory) codes.
    const lgdNodes = buildLgdScopeNodes(haveNodes);
    for (const n of lgdNodes) {
      await db.query(
        `INSERT INTO platform.scope_nodes (id, parent_id, level, lgd_code, name_en, name_hi)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET lgd_code = EXCLUDED.lgd_code
           WHERE platform.scope_nodes.lgd_code IS NULL AND EXCLUDED.lgd_code IS NOT NULL`,
        [n.id, n.parentId || null, n.level, n.lgdCode, n.nameEn, n.nameHi]
      );
      haveNodes.add(n.id);
    }

    // 2. Register extended orgEntityKind values cleanly in classification_values.
    await db.query(
      `INSERT INTO platform.classification_values (axis_code, code, name_en, name_hi)
       VALUES
         ('orgEntityKind', 'TAX_REVENUE', 'Tax & Revenue Department', 'कर एवं राजस्व विभाग'),
         ('orgEntityKind', 'MUNICIPAL_BODY', 'Municipal Corporation / ULB', 'नगर निगम / शहरी निकाय'),
         ('orgEntityKind', 'PANCHAYAT_BODY', 'Panchayati Raj / Rural Body', 'पंचायती राज / ग्राम पंचायत'),
         ('orgEntityKind', 'LAW_ENFORCEMENT', 'Police & Law Enforcement', 'पुलिस एवं कानून प्रवर्तन')
       ON CONFLICT (axis_code, code) DO NOTHING`
    );

    const { rows: uRows } = await db.query<{ id: string }>('SELECT id FROM iam.users LIMIT 1');
    const createdBy = uRows[0]?.id ?? '00000000-0000-4000-8000-000000000000';

    // Batched via UNNEST rather than one round trip per row: at local-body scale
    // (tens of thousands of entities, hundreds of thousands of services) a
    // query-per-row loop would take hours. Each chunk is one INSERT.
    const entityIds = new Map<string, string>();
    const liveEntities = ENTITIES.filter((e) => haveNodes.has(e.nodeId));
    for (const batch of chunk(liveEntities, 10000)) {
      await db.query(
        `INSERT INTO org.entities
           (node_id, kind, entity_level, canonical_code, name_en, name_hi, contact_en, contact_hi, created_by)
         SELECT * FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::uuid[]
         )
         ON CONFLICT (canonical_code) WHERE canonical_code IS NOT NULL DO NOTHING`,
        [
          batch.map((e) => e.nodeId),
          batch.map((e) => e.kind),
          batch.map((e) => e.entityLevel),
          batch.map((e) => e.canonicalCode),
          batch.map((e) => e.nameEn),
          batch.map((e) => e.nameHi),
          batch.map((e) => e.contactEn),
          batch.map((e) => e.contactHi),
          batch.map(() => createdBy),
        ]
      );
    }
    // One lookup pass (chunked to keep each IN-array a sane size) maps every
    // canonical code — newly inserted or already present — to its row id.
    const allCanonicalCodes = [...new Set(liveEntities.map((e) => e.canonicalCode))];
    for (const batch of chunk(allCanonicalCodes, 10000)) {
      const { rows } = await db.query<{ id: string; canonical_code: string }>(
        'SELECT id, canonical_code FROM org.entities WHERE canonical_code = ANY($1::text[])',
        [batch]
      );
      for (const r of rows) entityIds.set(r.canonical_code, r.id);
    }

    // The services themselves are real notified services, but their seeded SLA days
    // and notifying Act are not verified for any particular node — the schema used to
    // supply a UP state Act by column DEFAULT, which central services such as PAN and
    // GST inherited silently and which intake/phase5c.ts then cited to CPGRAMS as a
    // statutory deadline. 0055_demo_provenance.sql dropped that default; each seeded
    // row now carries an obviously-demo source label, source_act_verified = false (so
    // the citizen's letter asserts no legal deadline) and is_demo = true.
    const liveServices = SERVICES.filter((s) => haveNodes.has(s.nodeId));
    for (const batch of chunk(liveServices, 10000)) {
      await db.query(
        `INSERT INTO registry.services
           (node_id, code, name_en, name_hi, department_en, department_hi, sla_days, entity_id, created_by,
            source_act_en, source_act_hi, source_act_verified, is_demo)
         SELECT v.*, false, true FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::uuid[], $9::uuid[],
           $10::text[], $11::text[]
         ) AS v(node_id, code, name_en, name_hi, department_en, department_hi, sla_days, entity_id, created_by,
                source_act_en, source_act_hi)
         ON CONFLICT (node_id, code) DO NOTHING`,
        [
          batch.map((s) => s.nodeId),
          batch.map((s) => s.code),
          batch.map((s) => s.nameEn),
          batch.map((s) => s.nameHi),
          batch.map((s) => s.departmentEn),
          batch.map((s) => s.departmentHi),
          batch.map((s) => s.slaDays),
          batch.map((s) => entityIds.get(s.canonicalCode) ?? null),
          batch.map(() => createdBy),
          batch.map(() => DEMO_ACT.en),
          batch.map(() => DEMO_ACT.hi),
        ]
      );
    }
    // Re-running the seeder over a database created before 0055 relabels the rows it
    // owns, so an existing demo pod is brought in line without losing its data.
    await db.query(
      `UPDATE registry.services
          SET is_demo = true, source_act_verified = false, source_act_en = $1, source_act_hi = $2
        WHERE code = ANY($3::text[])
          AND NOT source_act_verified
          AND source_act_en <> $1`,
      [DEMO_ACT.en, DEMO_ACT.hi, liveServices.map((s) => s.code)]
    );

    // Seed sample public offices if none exist yet for D144
    const officeCheck = await db.query('SELECT 1 FROM registry.offices WHERE node_id = $1 LIMIT 1', ['D144']);
    if (!officeCheck.rowCount) {
      await db.query(
        `INSERT INTO registry.offices (node_id, name_en, name_hi, department_en, department_hi, address_en, address_hi, created_by)
         VALUES
           ('D144', 'Collectorate Public Grievance Cell', 'कलेक्ट्रेट जन शिकायत प्रकोष्ठ', 'District Collectorate & Revenue Department', 'जिलाधिकारी एवं राजस्व विभाग', 'Collectorate Complex, Surajpur, Greater Noida', 'कलेक्ट्रेट परिसर, सूरजपुर, ग्रेटर नोएडा', $1),
           ('D144', 'Jal Nigam Consumer Desk', 'जल निगम उपभोक्ता केंद्र', 'Jal Nigam & Water Supply Department', 'जल निगम एवं पेयजल आपूर्ति विभाग', 'Sector 19, Noida', 'सेक्टर 19, नोएडा', $1)`,
        [createdBy]
      );
    }

    // Seed sample Public Works, Ground-Audit Verification Tasks, Hearings, Promises & Action Records when empty
    const workCheck = await db.query('SELECT 1 FROM works.contracts WHERE node_id = $1 LIMIT 1', ['D144']);
    if (!workCheck.rowCount) {
      const ctr = await db.query<{ id: string }>(
        `INSERT INTO works.contractors (legal_name, grade, created_by, is_demo) VALUES ('GBN Civic Infra Works Pvt Ltd', 'CLASS_A', $1, true) RETURNING id`,
        [createdBy]
      );
      const cid = ctr.rows[0]!.id;
      const w1 = await db.query<{ id: string }>(
        `INSERT INTO works.contracts (contract_number, title_en, title_hi, entity_id, node_id, contractor_id, value_inr, awarded_on, dlp_months, fund_source, site_lat, site_lng, source_ref, status, is_demo)
         VALUES ('PWD-D144-2026-01', 'Surajpur–Dadri Link Road Resurfacing & Storm Drain', 'सूरजपुर-दादरी संपर्क मार्ग एवं बरसाती नाला निर्माण', $1, 'D144', $2, 4850000, '2026-09-15', 24, 'State Urban Infra Fund', 28.5172, 77.4981, 'Work Order #PWD/2026/114', 'IN_PROGRESS', true)
         ON CONFLICT (contract_number) DO NOTHING RETURNING id`,
        [entityIds.get('D144_PWD') ?? null, cid]
      );
      const w2 = await db.query<{ id: string }>(
        `INSERT INTO works.contracts (contract_number, title_en, title_hi, entity_id, node_id, contractor_id, value_inr, awarded_on, completed_on, dlp_months, fund_source, site_lat, site_lng, source_ref, status, is_demo)
         VALUES ('JAL-D144-2026-02', 'Drinking Water Pipeline Rehabilitation — Ward & Block Sectors', 'पेयजल पाइपलाइन सुदृढ़ीकरण कार्य — दादरी व सेक्टर क्षेत्र', $1, 'D144', $2, 2940000, '2026-06-01', '2026-10-20', 18, 'AMRUT 2.0', 28.5535, 77.5542, 'Work Order #JN/2026/089', 'COMPLETED', true)
         ON CONFLICT (contract_number) DO NOTHING RETURNING id`,
        [entityIds.get('D144_WATER') ?? null, cid]
      );
      if (w1.rows[0]) {
        await db.query(
          `INSERT INTO audit_ground.tasks (subject_type, subject_id, node_id, paper_claim, site_lat, site_lng, closes_at)
           VALUES ('WORK', $1, 'D144', '85% road resurfacing & covered drain slab work completed per contractor bill #2.', 28.5172, 77.4981, now() + interval '45 days')`,
          [w1.rows[0].id]
        );
      }
      if (w2.rows[0]) {
        await db.query(
          `INSERT INTO audit_ground.tasks (subject_type, subject_id, node_id, paper_claim, site_lat, site_lng, closes_at)
           VALUES ('WORK', $1, 'D144', '100% ductile-iron water feeder replacement commissioned with 18-month defect liability period.', 28.5535, 77.5542, now() + interval '45 days')`,
          [w2.rows[0].id]
        );
        await db.query(
          `INSERT INTO pub.action_records (node_id, source_type, source_id, title_en, title_hi, summary_en, summary_hi, cost_inr, created_by)
           VALUES ('D144', 'WORK', $1, 'Replaced leaking water main in Dadri feeder zone', 'दादरी फीडर क्षेत्र में पुरानी पेयजल पाइपलाइन बदली गई', 'Following repeated citizen water-pressure complaints, 1.8 km feeder line was replaced under 18-month DLP.', 'नागरिकों की पेयजल दबाव शिकायतों के बाद 1.8 किमी फीडर लाइन 18 माह की दोष-दायित्व अवधि के साथ बदली गई।', 2940000, $2)`,
          [w2.rows[0].id, createdBy]
        );
      }
    }

    const milestoneCheck = await db.query('SELECT 1 FROM works.milestones LIMIT 1');
    if (!milestoneCheck.rowCount) {
      const existingW1 = await db.query<{ id: string }>(
        'SELECT id FROM works.contracts WHERE contract_number = $1 LIMIT 1',
        ['PWD-D144-2026-01']
      );
      if (existingW1.rows[0]) {
        await db.query(
          `INSERT INTO works.milestones (contract_id, name, due_on, claimed_pct, paid_amount, source_ref)
           VALUES
             ($1, 'Sub-base compaction & storm drain RCC slab casting', '2026-10-15', 100, 2400000, 'MB-2026-01/RA-1'),
             ($1, 'Bituminous macadam wearing coat & shoulder marking', '2026-11-30', 85, 1720000, 'MB-2026-01/RA-2')`,
          [existingW1.rows[0].id]
        );
        await db.query(
          `INSERT INTO works.inspections (contract_id, inspector_id, distance_m, progress_pct, grade, notes)
           VALUES ($1, $2, 18, 84, 'SATISFACTORY', 'Core thickness and camber verified at Surajpur junction; drain slab curing ongoing.')`,
          [existingW1.rows[0].id, createdBy]
        );
      }
      const existingW2 = await db.query<{ id: string }>(
        'SELECT id FROM works.contracts WHERE contract_number = $1 LIMIT 1',
        ['JAL-D144-2026-02']
      );
      if (existingW2.rows[0]) {
        await db.query(
          `INSERT INTO works.milestones (contract_id, name, due_on, claimed_pct, paid_amount, source_ref)
           VALUES ($1, '1.8 km ductile-iron feeder commissioning & pressure test', '2026-10-20', 100, 2940000, 'MB-2026-02/FINAL')`,
          [existingW2.rows[0].id]
        );
      }
    }

    const hearingCheck = await db.query('SELECT 1 FROM forum.hearings WHERE node_id = $1 LIMIT 1', ['D144']);
    if (!hearingCheck.rowCount) {
      await db.query(
        `INSERT INTO forum.hearings (node_id, title_en, title_hi, host_title, place, starts_at, created_by)
         VALUES ('D144', 'District Jan Sunwai & Civic Utilities Review', 'ज़िला जन सुनवाई एवं नागरिक सेवा समीक्षा', 'District Magistrate, GBN', 'Collectorate Auditorium, Surajpur', now() + interval '7 days', $1)`,
        [createdBy]
      );
      await db.query(
        `INSERT INTO forum.promises (node_id, made_by_kind, made_by_ref, made_at_kind, text, due_on, status)
         VALUES ('D144', 'OFFICER', 'District Administration D144', 'HEARING', 'Replace all non-functional high-mast streetlights along Dadri–Surajpur corridor and publish inspection photos.', (now() + interval '21 days')::date, 'OPEN')`
      );
    }

    // Seed Civic Forum threads, Ward Needs, Approved Open Poll, and Staff Commendations when empty
    const threadCheck = await db.query('SELECT 1 FROM forum.threads WHERE node_id = $1 LIMIT 1', ['D144']);
    if (!threadCheck.rowCount) {
      const th1 = await db.query<{ id: string }>(
        `INSERT INTO forum.threads (subject_kind, subject_id, node_id, title, created_by_ref)
         VALUES ('ISSUE', 'D144-DRAINAGE-2026', 'D144', 'Monsoon waterlogging & covered drain maintenance across Surajpur–Dadri stretch', 'system:seed')
         RETURNING id`
      );
      if (th1.rows[0]) {
        await db.query(
          `INSERT INTO forum.posts (thread_id, author_ref, author_kind, badge, body_scrubbed, lang, is_official)
           VALUES ($1, 'post:EE_PWD', 'OFFICER_POST', 'Official Update', 'Desilting of primary roadside drains is scheduled ahead of pre-monsoon inspection; citizens may attach photos of choked culverts.', 'en', true)`,
          [th1.rows[0].id]
        );
      }
      await db.query(
        `INSERT INTO forum.threads (subject_kind, subject_id, node_id, title, created_by_ref)
         VALUES ('WARD', 'WARD-12-LIGHTS', 'D144', 'LED Streetlight uptime & evening market pedestrian safety discussion', 'system:seed')`
      );
    }

    const needCheck = await db.query('SELECT 1 FROM forum.needs WHERE node_id = $1 LIMIT 1', ['D144']);
    if (!needCheck.rowCount) {
      await db.query(
        `INSERT INTO forum.needs (node_id, title, body, created_by_ref, status)
         VALUES
           ('D144', 'Solar LED streetlights near Dadri-Surajpur crossing', 'Install 24 dusk-to-dawn solar streetlights with battery backup at high-footfall bus stops.', 'system:seed', 'OPEN'),
           ('D144', 'Covered citizen waiting shed at Dadri CHC gate', 'Provide shaded seating and drinking water ATM outside the Community Health Centre OPD.', 'system:seed', 'PLANNED')`
      );
    }

    const pollCheck = await db.query('SELECT 1 FROM poll.polls WHERE node_id = $1 LIMIT 1', ['D144']);
    if (!pollCheck.rowCount) {
      const questions = [
        {
          id: 'q1',
          qEn: 'Which neighbourhood civic upgrade should receive first priority this quarter?',
          qHi: 'इस तिमाही में किस मोहल्ला नागरिक सुधार को पहली प्राथमिकता मिलनी चाहिए?',
          optionsEn: ['Covered stormwater drains', 'Additional drinking water bore/booster', 'Solar LED streetlighting', 'Footpath & school crossing safety'],
          optionsHi: ['ढकी हुई बरसाती नालियाँ', 'अतिरिक्त पेयजल बूस्टर', 'सोलर एलईडी स्ट्रीट लाइट', 'फुटपाथ व स्कूल क्रॉसिंग सुरक्षा']
        }
      ];
      await db.query(
        `INSERT INTO poll.polls (node_id, publisher_class, title_en, title_hi, questions, closes_at, neutrality_ok, status, created_by)
         VALUES ('D144', 'GOVT', 'Q4 Neighbourhood Infrastructure Priority Poll', 'तिमाही मोहल्ला अवसंरचना प्राथमिकता सर्वेक्षण', $1, now() + interval '30 days', true, 'OPEN', $2)`,
        [JSON.stringify(questions), createdBy]
      );
    }

    const commCheck = await db.query('SELECT 1 FROM pub.commendations WHERE node_id = $1 LIMIT 1', ['D144']);
    if (!commCheck.rowCount) {
      await db.query(
        `INSERT INTO pub.commendations (node_id, person_ref, note)
         VALUES
           ('D144', 'system:seed', 'Rapid 48-hour pipeline leak isolation and clean pressure restoration by the Jal Nigam Consumer Desk team.'),
           ('D144', 'system:seed', 'Prompt, transparent certificate verification without middlemen at the Collectorate Public Grievance Cell.')`
      );
    }

    // 3. Ensure Supreme Court, High Courts, District & Sessions Courts, Consumer Commissions, Lok Adalat & DLSA
    //
    // These are REAL courts, but every pendency, disposal and oldest-case figure in
    // ALL_COURTS is invented: no eCourts/NJDG feed is wired up. They are therefore
    // stamped is_demo = true, which keeps them in the public court directory (so the
    // Lok Adalat and legal-aid flows stay testable) while the judiciary dashboard
    // counts their figures under a separate, labelled demoKpis block and never into
    // the citizen-facing clearance rate. See db/migrations/0055_demo_provenance.sql.
    for (const ct of ALL_COURTS) {
      if (!haveNodes.has(ct.nodeId)) continue;
      await db.query(
        `INSERT INTO judiciary.courts
           (node_id, court_tier, code, name_en, name_hi, complex_address, helpline, ecourts_url,
            pending_civil, pending_criminal, disposed_last_12m, oldest_pending_years, next_lok_adalat, is_demo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,true)
         ON CONFLICT (code) DO UPDATE SET is_demo = true`,
        [
          ct.nodeId, ct.courtTier, ct.code, ct.nameEn, ct.nameHi, ct.complexAddress, ct.helpline, ct.ecourtsUrl,
          ct.pendingCivil, ct.pendingCriminal, ct.disposedLast12m, ct.oldestPendingYears, ct.nextLokAdalat
        ]
      );
    }

    // 4. Seed complete permutation sample dataset across every schema & API flow
    await seedSampleAll(db, haveNodes);

    // 5. Fixed-OTP demo citizens in distinct states, then one traceable journey
    //    per module table the seeders above leave empty. See seed-demo.ts.
    await seedDemoCitizens(db, haveNodes);
    await seedDemoCoverage(db, haveNodes);

    // Trigger API PolicyService live reload so newly seeded States/Districts/Towns are visible immediately.
    await db.query(`SELECT pg_notify('policy_changed', 'seed-public')`);

    console.log(`seed-public: ${lgdNodes.length} geo nodes added (${haveNodes.size} total), ${entityIds.size} entities, ${SERVICES.length} services, ${ALL_COURTS.length} courts ensured`);
  } finally {
    await db.end();
  }
}

void main();
