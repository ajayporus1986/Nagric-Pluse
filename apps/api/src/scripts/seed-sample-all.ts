/**
 * Comprehensive, idempotent sample data generator across ALL schemas, statuses,
 * categories, tiers, and API flows so every workflow, queue, filter, dropdown,
 * escalation, appeal, dashboard, and tracking mechanism can be exercised live.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { buildKeyRing, citizenLookupKey, decryptField, encryptField, hashPassword, lookupHash, sha256, type KeyRing } from '../security/crypto.js';
import { computeVaultItemHash } from '../vault/routes.js';

/**
 * Builds the key ring the sample data is encrypted under. Shared by
 * seed-demo.ts so both seeders derive the same lookup hashes — which is also
 * why the hardening below covers both.
 *
 * The fallbacks used to be `Buffer.alloc(32, 7)` as the AES-256-GCM field key
 * and `Buffer.alloc(32, 9)` as the citizen lookup HMAC key — thirty-two bytes
 * of 0x07 and of 0x09, in the repository. Anyone holding a dump of a database
 * seeded without the environment set could decrypt every encrypted field and
 * recompute every `mobile_hash`, which is the whole point of that HMAC. A
 * seeded demo pod is exactly the sort of thing that gets a real mobile number
 * typed into it, so "it is only sample data" is not an answer.
 *
 * There is no safe constant to fall back to, so there is no fallback: the
 * caller sets the same keys the API runs with, or the seeder refuses. One
 * exception, narrowly drawn — a random ring is generated when no keys are
 * configured at all AND this is clearly not production, so a developer running
 * the seeder for the first time still gets working sample data. The ciphertext
 * is then unreadable by a later run with different keys, which is the honest
 * consequence and is why it is printed.
 */
export function envRingAndLookup(): { ring: KeyRing; hmacKey: Buffer } {
  const keysRaw = process.env.FIELD_ENCRYPTION_KEYS;
  const lookupRaw = process.env.CITIZEN_LOOKUP_KEY;
  if (!keysRaw) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FIELD_ENCRYPTION_KEYS must be set: refusing to seed with a key committed to the repository');
    }
    const generated = `v1:${randomBytes(32).toString('base64')}`;
    console.warn(
      'FIELD_ENCRYPTION_KEYS is not set; generating a single-use random ring. Sample ciphertext and mobile lookup hashes will not be readable by a run with different keys.'
    );
    const ring = buildKeyRing([generated], 'v1');
    return { ring, hmacKey: citizenLookupKey(lookupRaw, ring) };
  }
  const keys = keysRaw.split(',').map((s) => s.trim()).filter(Boolean);
  const active = process.env.FIELD_ENCRYPTION_ACTIVE_KEY ?? keys[0]?.split(':')[0] ?? 'v1';
  const ring = buildKeyRing(keys, active);
  // When CITIZEN_LOOKUP_KEY is unset, citizenLookupKey derives one by HKDF from
  // the active field key — which is what the API does outside production too,
  // so the seeder and the API agree. It is never a constant.
  const hmacKey = citizenLookupKey(lookupRaw, ring);
  return { ring, hmacKey };
}

// 43-char URL-safe deterministic secrets matching ^[A-Za-z0-9_-]{43}$ for live receipt lookups
export const SAMPLE_RECEIPT_SECRETS = {
  citizenAnon: 'NP_Sample_Citizen_Anon_Receipt_2026_0000001',
  businessAnon: 'BIZ_Sample_MSME_Anon_Receipt_2026_000000001',
  businessClarification: 'BIZ_Sample_Clarify_Receipt_2026_00000000002',
  businessResolved: 'BIZ_Sample_Resolved_Receipt_2026_0000000003',
  crimeAnon: 'BNS_Sample_Crime_Anon_Secret_2026_000000001',
  crimeSemi: 'BNS_Sample_Crime_Semi_Secret_2026_000000002',
  dropboxCorr: 'DROP_Sample_Corruption_Secret_2026_00000001',
  dropboxRetal: 'DROP_Sample_Retaliation_Secret_2026_0000002'
} as const;

export async function seedSampleAll(db: pg.Client, haveNodes: ReadonlySet<string>): Promise<void> {
  for (const [k, secret] of Object.entries(SAMPLE_RECEIPT_SECRETS)) {
    if (secret.length !== 43) {
      throw new Error(`SAMPLE_RECEIPT_SECRETS.${k} must be 43 chars, got ${secret.length}`);
    }
  }
  const { ring, hmacKey } = envRingAndLookup();
  const userRows = await db.query<{ id: string; username: string }>('SELECT id, username FROM iam.users');
  const users = new Map(userRows.rows.map((u) => [u.username, u.id]));
  const fallbackUser = userRows.rows[0]?.id ?? '00000000-0000-4000-8000-000000000000';
  const u = (name: string, alt?: string) => users.get(name) ?? (alt ? users.get(alt) : undefined) ?? fallbackUser;

  // Fast idempotency check using the final seeded record of baseline sample set
  const marker = await db.query('SELECT 1 FROM bridge.references WHERE official_reference = $1 LIMIT 1', ['PMOPG/E/2026/0091421']);
  if (marker.rowCount) {
    console.log('seed-sample-all: baseline permutation sample set already present');
    await seedUpgrade0040Samples(db, haveNodes, hmacKey, ring, u);
    return;
  }

  await db.query('BEGIN');
  try {
  const node = (id: string, fallback = 'D144') => (haveNodes.has(id) ? id : fallback);

  const officerId = u('demo_officer', 'governor1');
  const oheadId = u('demo_ohead', 'governor2');
  const deptheadId = u('demo_depthead', 'governor1');
  const dmId = u('demo_dm', 'governor1');
  const integrityId = u('demo_integrity', 'governor2');
  const modId = u('demo_moderator', 'governor1');
  const whistleId = u('demo_whistle', 'governor2');
  const partyWorkerId = u('demo_partyworker', 'operator1');
  const repId = u('demo_rep', 'governor2');
  const dpoId = u('demo_dpo', 'operator1');
  const gov1 = u('governor1', officerId);
  const gov2 = u('governor2', oheadId);

  // Lookup entities & services
  const entRows = await db.query<{ id: string; canonical_code: string | null }>('SELECT id, canonical_code FROM org.entities WHERE canonical_code IS NOT NULL');
  const ent = new Map(entRows.rows.map((r) => [r.canonical_code!, r.id]));
  const svcRows = await db.query<{ id: string; code: string; sla_days: number }>('SELECT id, code, sla_days FROM registry.services');
  const svc = new Map(svcRows.rows.map((r) => [r.code, r]));

  const dadriSub = node('SUB_DADRI', node('T_DADRI'));
  const dadriBlk = node('BLK_DADRI');
  const noidaAuth = node('AUTH_NOIDA');
  const gnidaAuth = node('AUTH_GNIDA');
  const mumbaiNode = node('D_ST_MH_MUMBAI_CITY');
  const delhiNode = node('D_UT_DL_CENTRAL_DELHI');
  const blrNode = node('D_ST_KA_BENGALURU_URBAN');
  const lucknowNode = node('D_UP_LUCKNOW');

  // -------------------------------------------------------------------------
  // 1. Sample Verified Citizens + DPDP Consent + DSR + Legal Orders + Platform Complaints
  // -------------------------------------------------------------------------
  const sampleCitizens = [
    { mobile: '+919876543210', name: 'Aarav Sharma', locale: 'en', node: 'D144' },
    { mobile: '+919811112233', name: 'प्रिया वर्मा', locale: 'hi', node: dadriSub },
    { mobile: '+919820004455', name: 'Rohan Deshmukh', locale: 'en', node: mumbaiNode }
  ];
  const citizenIds: string[] = [];
  for (const sc of sampleCitizens) {
    const mHash = lookupHash(hmacKey, 'mobile', sc.mobile);
    const existing = await db.query<{ id: string }>('SELECT id FROM citizen.citizens WHERE mobile_hash = $1', [mHash]);
    if (existing.rows[0]) {
      citizenIds.push(existing.rows[0].id);
    } else {
      const cid = randomUUID();
      await db.query(
        `INSERT INTO citizen.citizens (id, mobile_hash, mobile_number_enc, display_name, preferred_locale, status, registered_node_id, last_login_at)
         VALUES ($1,$2,$3,$4,$5,'ACTIVE',$6,now())`,
        [cid, mHash, encryptField(ring, sc.mobile, `citizen.citizens.mobile_number:${cid}`), sc.name, sc.locale, sc.node]
      );
      citizenIds.push(cid);
    }
  }
  const cit1 = citizenIds[0]!;
  const cit2 = citizenIds[1]!;
  const cit3 = citizenIds[2]!;

  for (const cid of citizenIds) {
    for (const [purpose, granted] of [['GOVT_FOLLOWUP', true], ['PARTY_CONTACT', cid === cit1], ['PUBLISHER_POLLS', true]] as const) {
      await db.query(
        `INSERT INTO consent.records (citizen_id, purpose, granted, notice_version)
         SELECT $1, $2, $3, 1 WHERE NOT EXISTS (SELECT 1 FROM consent.records WHERE citizen_id = $1 AND purpose = $2)`,
        [cid, purpose, granted]
      );
    }
  }

  for (const [kind, status, outcome] of [
    ['ACCESS', 'DONE', 'Complete personal data package exported under DPDP s.11.'],
    ['CORRECTION', 'DONE', 'Preferred locale & display name updated per applicant request.'],
    ['NOMINEE', 'OPEN', null],
    ['ERASURE', 'OPEN', null],
    ['GRIEVANCE', 'REJECTED', 'Statutory audit retention period applies for open appellate file.']
  ] as const) {
    await db.query(
      `INSERT INTO consent.dsr_requests (citizen_id, kind, detail, status, due_at, outcome, decided_by, decided_at)
       SELECT $1, $2, $3, $4, now() + interval '15 days', $5, $6, CASE WHEN $4 = 'OPEN' THEN NULL ELSE now() END
       WHERE NOT EXISTS (SELECT 1 FROM consent.dsr_requests WHERE citizen_id = $1 AND kind = $2 AND detail = $3)`,
      [cit1, kind, `Sample ${kind} request under DPDP Act 2023`, status, outcome, status === 'OPEN' ? null : dpoId]
    );
  }

  for (const [cat, st, resp] of [
    ['BUG', 'ANSWERED', 'Mobile OTP retry timer adjusted to 30s across all Hindi views.'],
    ['ACCESS', 'OPEN', null],
    ['PRIVACY', 'CLOSED', 'Verified PII scrubber patterns for PAN and bank accounts.']
  ] as const) {
    await db.query(
      `INSERT INTO consent.platform_complaints (citizen_id, category, text, status, response, answered_by, answered_at)
       SELECT $1, $2, $3, $4, $5, $6, CASE WHEN $4 = 'OPEN' THEN NULL ELSE now() END
       WHERE NOT EXISTS (SELECT 1 FROM consent.platform_complaints WHERE citizen_id = $1 AND category = $2 AND text = $3)`,
      [cit2, cat, `Sample platform feedback regarding ${cat.toLowerCase()} handling on portal.`, st, resp, st === 'OPEN' ? null : dpoId]
    );
  }

  await db.query(
    `INSERT INTO consent.legal_orders (kind, issuing_authority, legal_basis, reference_no, target_ref, received_at, due_at, gag, charter_version, status, action_note, recorded_by, decided_by, decided_at)
     SELECT 'INFORMATION', 'Chief Judicial Magistrate, GBN', 'BNSS s.94 Electronic Record Summons', 'CJM/2026/MISC-41', 'Ref Audit Checkpoint #42', now() - interval '5 days', now() + interval '10 days', false, 1, 'COMPLIED', 'Hash-chain integrity summary certified without disclosing sealed bystander identities.', $1, $1, now()
     WHERE NOT EXISTS (SELECT 1 FROM consent.legal_orders WHERE reference_no = 'CJM/2026/MISC-41')`,
    [dpoId]
  );
  await db.query(
    `INSERT INTO consent.legal_orders (kind, issuing_authority, legal_basis, reference_no, target_ref, received_at, due_at, gag, charter_version, status, action_note, recorded_by, decided_by, decided_at)
     SELECT 'PRESERVATION', 'Cyber Crime Investigation Cell', 'IT Act s.67C Preservation Notice', 'CYB/2026/PRES-19', 'Threat report evidence log', now() - interval '1 day', now() + interval '14 days', true, 1, 'RECEIVED', NULL, $1, NULL, NULL
     WHERE NOT EXISTS (SELECT 1 FROM consent.legal_orders WHERE reference_no = 'CYB/2026/PRES-19')`,
    [dpoId]
  );

  // -------------------------------------------------------------------------
  // 2. Offices across L0..L4, Posts (Filled & Vacant), Templates, Claims, Localities, LGD
  // -------------------------------------------------------------------------
  const officeDefs = [
    { node: dadriSub, nameEn: 'Dadri Tehsil & SDM Revenue Complex', nameHi: 'दादरी तहसील एवं एसडीएम कार्यालय', deptEn: 'Board of Revenue / Tehsil', deptHi: 'राजस्व विभाग / तहसील', level: 'L3', email: 'sdm-dadri@up.gov.example' },
    { node: noidaAuth, nameEn: 'NOIDA Authority Civic & Industrial Facilitation Cell', nameHi: 'नोएडा प्राधिकरण नागरिक एवं औद्योगिक प्रकोष्ठ', deptEn: 'NOIDA Industrial Development Authority', deptHi: 'नोएडा औद्योगिक विकास प्राधिकरण', level: 'L4', email: 'facilitation@noida.gov.example' },
    { node: gnidaAuth, nameEn: 'Greater Noida Engineering & Building Plan Desk', nameHi: 'ग्रेटर नोएडा अभियंत्रण एवं मानचित्र डेस्क', deptEn: 'GNIDA', deptHi: 'ग्रेटर नोएडा प्राधिकरण', level: 'L2', email: 'building@gnida.gov.example' },
    { node: dadriBlk, nameEn: 'Dadri Block Development & Gram Panchayat Kendra', nameHi: 'दादरी विकास खंड एवं ग्राम पंचायत केंद्र', deptEn: 'Panchayati Raj / BDO', deptHi: 'पंचायती राज / BDO', level: 'L1', email: 'bdo-dadri@up.gov.example' },
    { node: 'D144', nameEn: 'District Municipal Sanitation & Trade Wing', nameHi: 'ज़िला नगर स्वच्छता एवं व्यापार प्रकोष्ठ', deptEn: 'Municipal Sanitation & Streetlights', deptHi: 'नगर स्वच्छता प्रभाग', level: 'L0', email: null }
  ];
  const officeIds: string[] = [];
  for (const o of officeDefs) {
    const existingOff = await db.query<{ id: string }>(`SELECT id FROM registry.offices WHERE node_id = $1 AND name_en = $2 LIMIT 1`, [o.node, o.nameEn]);
    if (existingOff.rows[0]) {
      officeIds.push(existingOff.rows[0].id);
    } else {
      const ins = await db.query<{ id: string }>(
        `INSERT INTO registry.offices (node_id, name_en, name_hi, department_en, department_hi, timings_en, timings_hi, participation_level, official_email, cpgrams_org, created_by)
         VALUES ($1,$2,$3,$4,$5,'Mon-Sat 10:00-17:00 IST','सोम-शनि सुबह 10:00 - शाम 5:00',$6,$7,'GOVUP/D144',$8)
         RETURNING id`,
        [o.node, o.nameEn, o.nameHi, o.deptEn, o.deptHi, o.level, o.email, oheadId]
      );
      officeIds.push(ins.rows[0]!.id);
    }
  }

  const ensurePost = async (officeId: string, titleEn: string, titleHi: string, createdBy: string): Promise<string> => {
    const ex = await db.query<{ id: string }>(`SELECT id FROM registry.posts WHERE office_id = $1 AND title_en = $2 LIMIT 1`, [officeId, titleEn]);
    if (ex.rows[0]) return ex.rows[0].id;
    return (await db.query<{ id: string }>(`INSERT INTO registry.posts (office_id, title_en, title_hi, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [officeId, titleEn, titleHi, createdBy])).rows[0]!.id;
  };
  // Posts (3 filled + 1 intentionally vacant for appeal routing permutation)
  const post1 = await ensurePost(officeIds[0]!, 'Tehsildar Dadri', 'तहसीलदार दादरी', oheadId);
  const post2 = await ensurePost(officeIds[1]!, 'Executive Engineer Water Supply', 'अधिशासी अभियंता जल निगम', dmId);
  const post3 = await ensurePost(officeIds[0]!, 'Appellate Authority (ADM / Commissioner Desk)', 'अपीलीय प्राधिकारी (एडीएम डेस्क)', dmId);
  const postVacant = await ensurePost(officeIds[2]!, 'Vacant First Appellate Engineer Post', 'रिक्त प्रथम अपीलीय अभियंता पद', dmId);

  await db.query(`INSERT INTO registry.post_holders (post_id, user_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [post1, officerId, dmId]);
  await db.query(`INSERT INTO registry.post_holders (post_id, user_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [post2, oheadId, dmId]);
  await db.query(`INSERT INTO registry.post_holders (post_id, user_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [post3, deptheadId, dmId]);
  await db.query(`UPDATE registry.offices SET grievance_officer_post_id = $1, rti_pio_post_id = $3 WHERE id = $2`, [post1, officeIds[0], post3]);

  // Office claims across PENDING, VERIFIED
  await db.query(
    `INSERT INTO registry.office_claims (office_id, claimed_by, evidence, evidence_ref, status, decided_by, decided_at, note)
     SELECT $1, $2, 'OFFICIAL_EMAIL', 'bdo-dadri@up.gov.example', 'PENDING', NULL, NULL, 'Awaiting Collectorate verification'
     WHERE NOT EXISTS (SELECT 1 FROM registry.office_claims WHERE office_id = $1 AND evidence_ref = 'bdo-dadri@up.gov.example')`,
    [officeIds[3], officerId]
  );
  await db.query(
    `INSERT INTO registry.office_claims (office_id, claimed_by, evidence, evidence_ref, status, decided_by, decided_at, note)
     SELECT $1, $2, 'OFFICE_ORDER', 'GO/NOIDA/2026/088', 'VERIFIED', $3, now(), 'Order verified against District Gazette'
     WHERE NOT EXISTS (SELECT 1 FROM registry.office_claims WHERE office_id = $1 AND evidence_ref = 'GO/NOIDA/2026/088')`,
    [officeIds[1], oheadId, dmId]
  );

  // Service Templates & Statutory Appeal Rules for key services
  for (const code of ['water_supply_repair', 'power_fault_meter', 'sanitation_streetlight', 'road_pothole_repair', 'income_caste_domicile', 'tax_gst_reg', 'ulb_property_tax', 'biz_udyam_msme']) {
    const s = svc.get(code);
    if (!s) continue;
    await db.query(
      `INSERT INTO registry.service_templates (service_id, documents_en, documents_hi, fee_en, fee_hi, how_to_apply_en, how_to_apply_hi, citation, updated_by)
       VALUES ($1, '["Photo ID / Aadhaar or PAN","Address / PIN proof & supporting slip"]'::jsonb, '["पहचान पत्र / आधार या पैन","पता / पिन कोड प्रमाण एवं आवेदन रसीद"]'::jsonb, 'Rs. 0 - Rs. 30 as per notified schedule', '₹0 से ₹30 अधिसूचित शुल्क', 'Apply online via portal or Citizen Service Centre with location PIN code.', 'पोर्टल या जन सेवा केंद्र से पिन कोड व विवरण के साथ आवेदन करें।', 'UP Janhit Guarantee Adhiniyam / Citizen Charter G.O. 2026', $2)
       ON CONFLICT (service_id) DO NOTHING`,
      [s.id, dmId]
    );
    await db.query(
      `INSERT INTO appeal.service_rules (service_id, first_appeal_window_days, first_appeal_decision_days, second_appeal_window_days, second_appeal_decision_days, source_reference, loaded_by)
       VALUES ($1, 30, 15, 60, 30, 'Public Services Guarantee Rules Sec 6-8', $2)
       ON CONFLICT (service_id) DO NOTHING`,
      [s.id, dmId]
    );
  }

  // Localities across mohalla/sector/tola
  for (const [nId, kind, enName, hiName] of [
    ['D144', 'SECTOR', 'Sector 18 Commercial Market', 'सेक्टर 18 वाणिज्यिक बाजार'],
    ['D144', 'COLONY', 'Surajpur Collectorate Colony', 'सूरजपुर कलेक्ट्रेट कॉलोनी'],
    [dadriSub, 'MOHALLA', 'Gautam Puri Mohalla Dadri', 'गौतम पुरी मोहल्ला दादरी'],
    [dadriBlk, 'TOLA', 'Badalpur Paschim Tola', 'बादलपुर पश्चिम तोला'],
    [noidaAuth, 'SECTOR', 'Sector 62 Institutional Area', 'सेक्टर 62 संस्थागत क्षेत्र']
  ] as const) {
    await db.query(
      `INSERT INTO registry.localities (node_id, kind, name_en, name_hi) VALUES ($1,$2,$3,$4) ON CONFLICT (node_id, name_en) DO NOTHING`,
      [nId, kind, enName, hiName]
    );
  }

  // LGD coverage sample (one matched, one uncovered gap for LGD coverage report)
  await db.query(
    `INSERT INTO platform.lgd_units (lgd_code, level, parent_code, name_en, name_hi) VALUES
       ('9', 'STATE', NULL, 'Uttar Pradesh', 'उत्तर प्रदेश'),
       ('144', 'DISTRICT', '9', 'Gautam Buddha Nagar', 'गौतम बुद्ध नगर'),
       ('999144', 'VILLAGE', '144', 'Dadri North Sample Panchayat', 'दादरी उत्तर नमूना पंचायत')
     ON CONFLICT (lgd_code) DO NOTHING`
  );

  // -------------------------------------------------------------------------
  // 3. Citizen Grievances across ALL statuses, Case Assignments, SLA Escalations, Transfers & Appeals
  // -------------------------------------------------------------------------
  const svcWater = svc.get('water_supply_repair')?.id ?? null;
  const svcRoad = svc.get('road_pothole_repair')?.id ?? null;
  const svcCert = svc.get('income_caste_domicile')?.id ?? null;
  const entWater = ent.get('D144_WATER') ?? null;
  const entPwd = ent.get('D144_PWD') ?? null;
  const entRev = ent.get('D144_COLLECTORATE') ?? null;

  const insertGrievance = async (g: {
    ref: string; nodeId: string; svcId: string | null; entId: string | null; citId: string | null;
    type: 'CITIZEN' | 'BUSINESS' | 'ANONYMOUS'; status: string; subject: string; desc: string;
    escalation: number; overdue?: boolean; receipt?: string; pin?: string; po?: string; addr?: string;
    friction?: boolean;
    /** Required when status is MERGED: intake.grievances CHECKs that the two agree. */
    mergedInto?: string | null;
  }): Promise<string> => {
    const existingGr = await db.query<{ id: string }>(`SELECT id FROM intake.grievances WHERE reference_code = $1 LIMIT 1`, [g.ref]);
    if (existingGr.rows[0]) return existingGr.rows[0].id;
    const id = randomUUID();
    const slaDays = 7;
    const dueExpr = g.overdue ? "now() - interval '6 days'" : "now() + interval '5 days'";
    await db.query(
      `INSERT INTO intake.grievances
         (id, reference_code, node_id, service_id, entity_id, citizen_id, complainant_type, business_profile, friction_report,
          subject, description, locale, subtype, sla_days, sla_due_at, receipt_hash, summary_scrubbed, escalation_level, shareable, pin_code, post_office, address_line, location_lat, location_lng, status, merged_into, resolved_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'en','STANDARD',$12,${dueExpr},$13,$11,$14,true,$15,$16,$17,28.5355,77.3910, $18, $19, CASE WHEN $18 IN ('RESOLVED','CLOSED') THEN now() - interval '1 day' ELSE NULL END)`,
      [
        id, g.ref, g.nodeId, g.svcId, g.entId, g.citId, g.type,
        g.type === 'BUSINESS' ? JSON.stringify({ sectorFormality: 'MSME', operatingContext: 'SHOP_ESTABLISHMENT', gstin: '09AAACN0001A1Z5' }) : null,
        g.friction ? JSON.stringify({ occurred: true, reasonCodes: ['OTHER'], otherText: 'Middleman demanded facilitation fee at counter' }) : null,
        g.subject, g.desc, slaDays, g.receipt ? sha256(g.receipt) : null, g.escalation,
        g.pin ?? '201306', g.po ?? 'Surajpur SO', g.addr ?? 'Sector 18 / Near Collectorate', g.status,
        g.mergedInto ?? null
      ]
    );
    await db.query(`INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note) VALUES ($1, NULL, 'NEW', 'Grievance registered')`, [id]);
    if (g.status !== 'NEW') {
      await db.query(`INSERT INTO intake.grievance_events (grievance_id, from_status, to_status, note, actor_user_id) VALUES ($1, 'NEW', $2, $3, $4)`, [id, g.status, `Moved to ${g.status} in workflow demo`, officerId]);
    }
    if (g.entId) await db.query(`INSERT INTO intake.grievance_departments (grievance_id, entity_id, is_primary) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [id, g.entId]);
    return id;
  };

  const gNew = await insertGrievance({
    ref: 'NP-D144-900001', nodeId: dadriSub, svcId: svcWater, entId: entWater, citId: cit1,
    type: 'CITIZEN', status: 'NEW', subject: 'Low water pressure in Dadri Ward 4 feeder line',
    desc: 'Morning municipal drinking water supply drops below ground-floor tap level for 3 days.', escalation: 0, pin: '203207', po: 'Dadri SO'
  });
  const gAck = await insertGrievance({
    ref: 'NP-D144-900002', nodeId: 'D144', svcId: svcRoad, entId: entPwd, citId: null,
    type: 'ANONYMOUS', status: 'ACKNOWLEDGED', subject: 'Large hazardous pothole & uncovered storm drain near Surajpur intersection',
    desc: 'Deep pothole near bus bay causing two-wheeler accidents during evening rush hour.', escalation: 0,
    receipt: SAMPLE_RECEIPT_SECRETS.citizenAnon, friction: false
  });
  const gProg = await insertGrievance({
    ref: 'NP-D144-900003', nodeId: dadriSub, svcId: svcCert, entId: entRev, citId: cit2,
    type: 'CITIZEN', status: 'IN_PROGRESS', subject: 'EWS & Income certificate delayed past 7-day Janhit SLA + middleman friction',
    desc: 'Online e-District application verified by Lekhpal but pending Tehsildar digital signature.', escalation: 2, overdue: true, friction: true
  });
  const gPaused = await insertGrievance({
    ref: 'NP-D144-900004', nodeId: noidaAuth, svcId: svcWater, entId: ent.get('AUTH_NOIDA_ORG') ?? entWater, citId: cit1,
    type: 'CITIZEN', status: 'IN_PROGRESS', subject: 'Sector water meter replacement & billing adjustment waiting for consumer reading photo',
    desc: 'Water billing shows erratic spike after mechanical meter jam; inspector requested clearer dial photo.', escalation: 0
  });
  const gResolved = await insertGrievance({
    ref: 'NP-D144-900005', nodeId: 'D144', svcId: svcWater, entId: entWater, citId: cit1,
    type: 'CITIZEN', status: 'RESOLVED', subject: 'Broken main valve repaired in Block B — awaiting citizen closure confirmation',
    desc: 'Jal Nigam team replaced leaking sluice valve; awaiting citizen confirmation that pressure is restored.', escalation: 0
  });
  const gClosed = await insertGrievance({
    ref: 'NP-D144-900006', nodeId: dadriBlk, svcId: svcRoad, entId: entPwd, citId: cit1,
    type: 'CITIZEN', status: 'CLOSED', subject: 'Rural interlocking approach road culvert cleared & repaired',
    desc: 'Culvert slab replaced before monsoon and confirmed satisfactory by complainant.', escalation: 0
  });
  const gRejected = await insertGrievance({
    ref: 'NP-D144-900007', nodeId: dadriSub, svcId: svcCert, entId: entRev, citId: cit1,
    type: 'CITIZEN', status: 'REJECTED', subject: 'Domicile certificate rejected without speaking order (eligible for Level 1 Appeal)',
    desc: 'Uploaded electricity bill and Aadhaar address proof yet portal closed with generic reason.', escalation: 1, overdue: true
  });
  const gMerged = await insertGrievance({
    ref: 'NP-D144-900008', nodeId: 'D144', svcId: svcWater, entId: entWater, citId: cit2,
    type: 'CITIZEN', status: 'MERGED', subject: 'Duplicate report: Sector water pressure drop combined into primary work ticket',
    desc: 'Same feeder zone shortage merged with master ticket.', escalation: 0,
    // intake.grievances CHECKs that (status = 'MERGED') = (merged_into IS NOT NULL),
    // so the duplicate has to name the master ticket it was folded into.
    mergedInto: gNew
  });
  const gTransferred = await insertGrievance({
    ref: 'NP-D144-900009', nodeId: 'D144', svcId: svcRoad, entId: entPwd, citId: cit1,
    type: 'CITIZEN', status: 'TRANSFERRED', subject: 'State Highway NH-91 divider repair transferred to Lucknow Regional Pod',
    desc: 'Jurisdiction falls under State Highway Authority wing in Lucknow.', escalation: 0
  });

  // Case engine rows (assignments, escalations, active SLA pause, closure confirmation, joint partners, transfer, external referral)
  await db.query(`INSERT INTO "case".assignments (grievance_id, node_id, assignee_user_id, assigned_by) VALUES ($1,$2,$3,$4), ($5,$6,$3,$4) ON CONFLICT DO NOTHING`, [gProg, dadriSub, officerId, dmId, gAck, 'D144']);
  await db.query(
    `INSERT INTO "case".sla_escalations (grievance_id, from_level, to_level)
     SELECT $1, 0, 1 WHERE NOT EXISTS (SELECT 1 FROM "case".sla_escalations WHERE grievance_id = $1 AND to_level = 1)`,
    [gProg]
  );
  await db.query(
    `INSERT INTO "case".sla_escalations (grievance_id, from_level, to_level)
     SELECT $1, 1, 2 WHERE NOT EXISTS (SELECT 1 FROM "case".sla_escalations WHERE grievance_id = $1 AND to_level = 2)`,
    [gProg]
  );
  await db.query(
    `INSERT INTO intake.sla_pauses (grievance_id, documents, paused_by)
     SELECT $1, 'Upload clear photograph of functioning meter dial & previous paid bill.', $2
     WHERE NOT EXISTS (SELECT 1 FROM intake.sla_pauses WHERE grievance_id = $1)`,
    [gPaused, officerId]
  );
  await db.query(
    `INSERT INTO "case".closure_confirmations (grievance_id, window_expires_at, confirmed)
     SELECT $1, now() + interval '6 days', NULL WHERE NOT EXISTS (SELECT 1 FROM "case".closure_confirmations WHERE grievance_id = $1)`,
    [gResolved]
  );
  await db.query(
    `INSERT INTO "case".closure_confirmations (grievance_id, window_expires_at, confirmed, confirmed_at, auto_closed)
     SELECT $1, now() - interval '1 day', true, now() - interval '1 day', false WHERE NOT EXISTS (SELECT 1 FROM "case".closure_confirmations WHERE grievance_id = $1)`,
    [gClosed]
  );
  if (entPwd && entWater) {
    await db.query(`INSERT INTO "case".case_partners (grievance_id, entity_id, role, status, note, added_by) VALUES ($1,$2,'PARTNER','OPEN','Coordinating road trench backfill after pipeline weld',$3) ON CONFLICT DO NOTHING`, [gNew, entPwd, oheadId]);
  }
  // case.transfers has CHECK (from_node_id <> to_node_id): on a pod seeded
  // with only its own district's LGD hierarchy (e.g. a single-district pilot
  // pod), D_UP_LUCKNOW is absent, so node()'s fallback would resolve
  // lucknowNode to 'D144' itself — the same as the hardcoded from_node_id —
  // and violate the constraint. Only seed this sample cross-jurisdiction
  // transfer where a genuinely distinct destination node exists.
  if (lucknowNode !== 'D144') {
    await db.query(
      `INSERT INTO "case".transfers (grievance_id, from_node_id, to_node_id, target_pod_id, reason, envelope_id, redirect_token_hash, state, initiated_by)
       SELECT $1, 'D144', $2, 'UP-LKO', 'NH corridor falls under Lucknow State Highway jurisdiction', $3, $4, 'SENT', $5
       WHERE NOT EXISTS (SELECT 1 FROM "case".transfers WHERE grievance_id = $1)`,
      [gTransferred, lucknowNode, randomUUID(), sha256('sample-redirect-token-900009'), dmId]
    );
  }
  await db.query(`INSERT INTO "case".caseload_alerts (assignee_user_id, node_id, open_count, overdue_count, threshold) VALUES ($1, $2, 28, 4, 25) ON CONFLICT DO NOTHING`, [officerId, dadriSub]);
  await db.query(
    `INSERT INTO "case".external_referrals (grievance_id, target_body, consent_at, package_hash, receipt_ref, referred_by)
     SELECT $1, 'LOKAYUKTA', now(), $2, 'LOK-UP-2026-441', $3
     WHERE NOT EXISTS (SELECT 1 FROM "case".external_referrals WHERE grievance_id = $1 AND receipt_ref = 'LOK-UP-2026-441')`,
    [gProg, sha256('lokayukta-pack-1'), dmId]
  );
  await db.query(`INSERT INTO "case".sensitive_flags (grievance_id, kind, routed_to_role, privacy_level, flagged_by) VALUES ($1, 'WITNESS_SAFETY', 'INTEGRITY_REVIEWER', 'RESTRICTED', $2) ON CONFLICT DO NOTHING`, [gRejected, dmId]);
  await db.query(`INSERT INTO intake.supports (grievance_id, nullifier) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING`, [gNew, sha256('supporter-1'), sha256('supporter-2')]);
  await db.query(`INSERT INTO intake.external_refs (grievance_id, channel, reference, submitted_on, remind_after) VALUES ($1, 'CPGRAMS', 'PMOPG/E/2026/0091421', CURRENT_DATE - 3, CURRENT_DATE + 7) ON CONFLICT DO NOTHING`, [gProg]);
  await db.query(
    `INSERT INTO intake.paper_slips (node_id, ocr_text, checked_by, grievance_id)
     SELECT 'D144', 'Handwritten Jan Sunwai Slip #44: Desilt main drain behind Primary School Dadri.', $1, $2
     WHERE NOT EXISTS (SELECT 1 FROM intake.paper_slips WHERE grievance_id = $2)`,
    [officerId, gClosed]
  );
  await db.query(`UPDATE intake.grievances SET sla_paused_at = now() WHERE id = $1 AND sla_paused_at IS NULL`, [gPaused]);

  // -------------------------------------------------------------------------
  // 4. Statutory Appeals (FILED, HEARING, DECIDED L1/L2, Post Vacant, Penalties & Compensation)
  // -------------------------------------------------------------------------
  if (svcCert && svcWater && svcRoad) {
    await db.query(
      `INSERT INTO appeal.appeals (grievance_id, level, citizen_id, service_id, grounds, status, routed_post_id, routed_user_id, routed_node_id, post_vacant, decision_due_at)
       VALUES ($1, 1, $2, $3, 'Statutory 7-day SLA exceeded without speaking order despite complete revenue verification.', 'FILED', $4, $5, $6, false, now() + interval '12 days')
       ON CONFLICT DO NOTHING`,
      [gProg, cit2, svcCert, post3, deptheadId, 'D144']
    );
    const appHearing = (
      await db.query<{ id: string }>(
        `INSERT INTO appeal.appeals (grievance_id, level, citizen_id, service_id, grounds, status, routed_post_id, routed_user_id, routed_node_id, post_vacant, decision_due_at)
         VALUES ($1, 1, $2, $3, 'Domicile certificate rejected despite valid electricity bill & Aadhaar proof; requesting hearing.', 'HEARING', $4, NULL, $5, true, now() + interval '8 days')
         ON CONFLICT DO NOTHING RETURNING id`,
        [gRejected, cit1, svcCert, postVacant, gnidaAuth]
      )
    ).rows[0]?.id;
    if (appHearing) {
      await db.query(
        `INSERT INTO appeal.hearings (appeal_id, scheduled_at, mode, place_or_note, created_by)
         VALUES ($1, now() + interval '3 days', 'VIDEO', 'Video Link VC-D144-2026 (NIC Meet)', $2)`,
        [appHearing, dmId]
      );
    }
    const appDecided1 = (
      await db.query<{ id: string }>(
        `INSERT INTO appeal.appeals (grievance_id, level, citizen_id, service_id, grounds, status, routed_post_id, routed_user_id, routed_node_id, post_vacant, decision_due_at, decided_at)
         VALUES ($1, 1, $2, $3, 'Unexplained delay beyond SLA in pipeline valve repair affecting 60 households.', 'DECIDED', $4, $5, 'D144', false, now() - interval '2 days', now() - interval '1 day')
         ON CONFLICT DO NOTHING RETURNING id`,
        [gResolved, cit1, svcWater, post3, deptheadId]
      )
    ).rows[0]?.id;
    if (appDecided1) {
      const ord = (
        await db.query<{ id: string }>(
          `INSERT INTO appeal.orders (appeal_id, decision, text_en, text_hi, order_reference, ordered_on, recorded_by)
           VALUES ($1, 'ALLOWED', 'Appeal allowed under s.7(2) Janhit Guarantee Act: penalty of Rs. 2,500 imposed for 6-day unjustified delay & Rs. 1,000 compensation awarded.', 'जनहित गारंटी अधिनियम धारा 7(2) के तहत अपील स्वीकृत: 6 दिन के अनावश्यक विलंब पर ₹2,500 दंड व ₹1,000 मुआवजा आदेशित।', 'APP-ORD/D144/2026/019', CURRENT_DATE - 1, $2)
           RETURNING id`,
          [appDecided1, deptheadId]
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO appeal.penalty_register (order_id, kind, amount_paise, officer_post_id, order_reference, entered_by)
         VALUES
           ($1, 'PENALTY', 250000, $2, 'APP-ORD/D144/2026/019', $3),
           ($1, 'COMPENSATION', 100000, NULL, 'APP-ORD/D144/2026/019', $3)`,
        [ord, post2, deptheadId]
      );
    }
    const appDecided2 = (
      await db.query<{ id: string }>(
        `INSERT INTO appeal.appeals (grievance_id, level, citizen_id, service_id, grounds, status, routed_post_id, routed_user_id, routed_node_id, post_vacant, decision_due_at, decided_at)
         VALUES ($1, 1, $2, $3, 'Second milestone drainage repair delay exceeding 15-day charter.', 'DECIDED', $4, $5, 'D144', false, now() - interval '4 days', now() - interval '3 days')
         ON CONFLICT DO NOTHING RETURNING id`,
        [gClosed, cit1, svcRoad, post3, deptheadId]
      )
    ).rows[0]?.id;
    if (appDecided2) {
      const ord2 = (
        await db.query<{ id: string }>(
          `INSERT INTO appeal.orders (appeal_id, decision, text_en, text_hi, order_reference, ordered_on, recorded_by)
           VALUES ($1, 'PARTLY_ALLOWED', 'Partly allowed: culvert work completed after notice; Rs. 5,000 statutory penalty recorded for supervisor laxity.', 'आंशिक रूप से स्वीकृत: नोटिस के बाद पुलिया कार्य पूर्ण; पर्यवेक्षण लापरवाही हेतु ₹5,000 वैधानिक दंड दर्ज।', 'APP-ORD/D144/2026/012', CURRENT_DATE - 3, $2)
           RETURNING id`,
          [appDecided2, deptheadId]
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO appeal.penalty_register (order_id, kind, amount_paise, officer_post_id, order_reference, entered_by)
         VALUES ($1, 'PENALTY', 500000, $2, 'APP-ORD/D144/2026/012', $3)`,
        [ord2, post1, deptheadId]
      );
    }
  }

  // -------------------------------------------------------------------------
  // 5. Accountability Process Metrics (14 days), Evidence-Gated Person Metrics & Notices
  // -------------------------------------------------------------------------
  for (let d = 0; d < 14; d++) {
    for (const eCode of [null, 'D144_WATER', 'D144_PWD', 'D144_COLLECTORATE', 'D144_POWER'] as const) {
      const eUuid = eCode ? ent.get(eCode) ?? null : null;
      await db.query(
        `INSERT INTO accountability.process_metrics_daily
           (node_id, entity_id, metric_date, filed_count, resolved_count, closed_count, reopened_count, escalated_count, sla_met_count, sla_breached_count, avg_time_to_resolution_hours, avg_time_to_first_ack_hours, citizen_confirmed_count)
         VALUES ('D144', $1, CURRENT_DATE - $2::int, $3, $4, $5, $6, $7, $8, $9, 36.5, 4.2, $5)
         ON CONFLICT DO NOTHING`,
        [eUuid, d, 12 + (d % 5), 10 + (d % 4), 8 + (d % 3), d % 2, d % 3, 9 + (d % 3), 2 + (d % 2)]
      );
    }
  }
  await db.query(
    `INSERT INTO accountability.person_metrics (assignee_user_id, node_id, window_days, assigned_count, resolved_count, sla_met_count, sla_breached_count, avg_time_to_resolution_hours, distinct_citizens, evidence_met)
     VALUES
       ($1, 'D144', 30, 34, 29, 25, 4, 28.4, 24, true),
       ($2, 'D144', 30, 18, 16, 15, 1, 19.2, 14, true),
       ($3, 'D144', 30, 5, 4, 4, 0, 22.0, 3, false)
     ON CONFLICT (assignee_user_id) DO NOTHING`,
    [officerId, oheadId, deptheadId]
  );
  await db.query(
    `INSERT INTO accountability.notices (node_id, assignee_user_id, metric_ref, allegation_summary, issued_by, reply_due_at, reply_text, replied_at, review_status, reviewed_by, reviewed_at, review_note)
     VALUES
       ('D144', $1, 'SLA_BREACH_STREAK_D144', 'Four consecutive revenue certificates crossed 7-day SLA without document pause.', $2, now() + interval '5 days', NULL, NULL, 'PENDING_REPLY', NULL, NULL, NULL),
       ('D144', $1, 'NO_SITE_PROOF_VALVE', 'Closure uploaded without EXIF coordinates; clarification submitted by officer.', $2, now() + interval '2 days', 'Field phone GPS was disabled indoors; uploaded follow-up landmark geotag.', now() - interval '6 hours', 'UNDER_REVIEW', NULL, NULL, NULL),
       ('D144', $3, 'REOPEN_RATE_ALERT', 'Three water supply tickets reopened by residents within 48 hours of closure.', $2, now() - interval '3 days', 'Contractor valve seal failed pressure check; permanent sleeve installed.', now() - interval '4 days', 'DISMISSED', $4, now() - interval '2 days', 'Verified genuine material failure followed by permanent fix.')`,
    [officerId, dmId, oheadId, integrityId]
  );
  await db.query(
    `INSERT INTO accountability.pull_requests (requested_by, node_id, reason_code, note, result_summary)
     VALUES ($1, 'D144', 'ROUTINE_REVIEW', 'Monthly District Magistrate SLA review pull', '{"totalFiled":168,"slaCompliancePct":84,"openOverdue":7}'::jsonb)`,
    [dmId]
  );
  await db.query(
    `INSERT INTO accountability.sla_alerts (grievance_id, node_id, escalation_level) VALUES ($1, $2, 2) ON CONFLICT DO NOTHING`,
    [gProg, dadriSub]
  );

  // -------------------------------------------------------------------------
  // 6. Isolated Business & MSME Profiles & Cases across ALL 8 Statuses & Categories
  // -------------------------------------------------------------------------
  const bizProf1 = (
    await db.query<{ id: string }>(
      `INSERT INTO business.profiles (citizen_id, node_id, enterprise_name, enterprise_type, sector_formality, operating_context, udyam_number, gstin, pin_code, post_office, address_line, location_lat, location_lng)
       VALUES ($1, $2, 'Apex Auto Precision Components Pvt Ltd', 'SMALL', 'MSME', 'AUTHORITY_UNIT', 'UDYAM-UP-29-0011223', '09AAACA1122B1Z5', '201301', 'Noida Sector 16 SO', 'Plot C-42, Phase II Industrial Area, Noida', 28.5355, 77.3910)
       RETURNING id`,
      [cit1, noidaAuth]
    )
  ).rows[0]!.id;
  await db.query(
    `INSERT INTO business.profiles (citizen_id, node_id, enterprise_name, enterprise_type, sector_formality, operating_context, trade_license_no, pin_code, post_office, address_line)
     VALUES ($1, $2, 'Kalyani Artisanal Textiles & Looms', 'MICRO', 'MSME', 'SHOP_ESTABLISHMENT', 'TL-MUM-2026-8841', '400001', 'Fort GPO', 'Shop 12, Horniman Circle, Fort, Mumbai')`,
    [cit3, mumbaiNode]
  );

  const bizSeeds: Array<{
    ref: string; nodeId: string; name: string; eType: string; cat: string; prio: string;
    subj: string; desc: string; status: string; impact: number; pin: string; po: string;
    receipt?: string; clarPrompt?: string; resNote?: string;
  }> = [
    { ref: 'BIZ-D144-900001', nodeId: noidaAuth, name: 'Apex Auto Precision MSME', eType: 'SMALL', cat: 'TAX_GST', prio: 'URGENT', subj: 'GST LUT Export Refund (RFD-01) pending past 60-day statutory cap', desc: 'RFD-01 ARN AD0906260012345 with Bank Realisation Certificates verified.', status: 'CLARIFICATION_REQUESTED', impact: 1250000, pin: '201301', po: 'Noida Sector 16 SO', receipt: SAMPLE_RECEIPT_SECRETS.businessClarification, clarPrompt: 'Please attach Annexure-B invoice matching schedule for Shipping Bill #448120.' },
    { ref: 'BIZ-D144-900002', nodeId: 'D144', name: 'Navrang Agro Processing Unit', eType: 'MICRO', cat: 'POLLUTION_NOC', prio: 'HIGH', subj: 'UPPCB Orange Category CTE renewal stalled despite zero liquid discharge report', desc: 'Effluent test report from NABL lab uploaded 25 days ago.', status: 'INSPECTION_SCHEDULED', impact: 420000, pin: '201306', po: 'Surajpur SO' },
    { ref: 'BIZ-D144-900003', nodeId: 'D144', name: 'Shakti Cold Chain Logistics', eType: 'MEDIUM', cat: 'FIRE_NOC', prio: 'HIGH', subj: 'Provisional Fire Safety NOC inspection pending for 1200 MT cold storage', desc: 'Hydrant line & sprinkler pressure test certified by licensed fire auditor.', status: 'DEPARTMENT_ACTION', impact: 850000, pin: '201306', po: 'Surajpur SO' },
    { ref: 'BIZ-D144-900004', nodeId: mumbaiNode, name: 'Kalyani Artisanal Textiles', eType: 'MICRO', cat: 'CUSTOMS_DGFT', prio: 'HIGH', subj: 'RoDTEP duty credit scrip scroll mismatch at JNPT Customs ICEGATE', desc: 'Shipping bill LET EXPORT order completed; credit blocked due to HS code table sync.', status: 'SCRUTINY', impact: 310000, pin: '400001', po: 'Fort GPO' },
    { ref: 'BIZ-D144-900005', nodeId: delhiNode, name: 'VayuGrid EV Chargers Startup', eType: 'STARTUP', cat: 'INCOME_TAX_TDS', prio: 'NORMAL', subj: 'CBDT Section 80-IAC Angel Tax exemption & TDS 197 lower deduction certificate', desc: 'DPIIT recognition DPIIT99412 valid; TRACES request open since 18 days.', status: 'SUBMITTED', impact: 680000, pin: '110001', po: 'Connaught Place SO', receipt: SAMPLE_RECEIPT_SECRETS.businessAnon },
    { ref: 'BIZ-D144-900006', nodeId: blrNode, name: 'Nandi Cloud Foundry LLP', eType: 'SMALL', cat: 'ROC_MCA', prio: 'NORMAL', subj: 'MCA V3 LLP Form-3 SRN ticket locked after digital signature validation', desc: 'Challan paid (SRN AA9981204) but backend approval status stuck.', status: 'DEPARTMENT_ACTION', impact: 95000, pin: '560001', po: 'Bengaluru GPO' },
    { ref: 'BIZ-D144-900007', nodeId: gnidaAuth, name: 'Ganga PolyPack Industries', eType: 'SMALL', cat: 'PAYMENT_DELAY_MSEFC', prio: 'URGENT', subj: 'MSEFC Samadhaan delayed payment claim past 45 days (MSMED Act s.15)', desc: 'Supply completed with GST e-invoice & delivery challan 62 days ago; buyer withholding principal.', status: 'RESOLVED', impact: 1840000, pin: '201310', po: 'Greater Noida Knowledge Park SO', receipt: SAMPLE_RECEIPT_SECRETS.businessResolved, resNote: 'MSEFC conciliation award recorded; buyer remitted principal Rs. 18.40L with interest.' },
    { ref: 'BIZ-D144-900008', nodeId: lucknowNode, name: 'Awadh Craft Bazaar', eType: 'TRADER', cat: 'MUNICIPAL_LICENSE', prio: 'LOW', subj: 'Municipal Trade License & Shop Act annual renewal synced & issued', desc: 'Trade fee paid via Nagar Nigam portal; digital QR certificate downloaded.', status: 'CLOSED', impact: 15000, pin: '226001', po: 'Lucknow GPO' },
    { ref: 'BIZ-D144-900009', nodeId: 'D144', name: 'Yamuna Steel Re-Rollers', eType: 'MEDIUM', cat: 'POWER_LOAD', prio: 'NORMAL', subj: '11kV industrial feeder 250 kVA load enhancement duplicate application', desc: 'Superseded by online Nivesh Mitra single-window docket.', status: 'REJECTED', impact: 0, pin: '201306', po: 'Surajpur SO' }
  ];

  for (const bz of bizSeeds) {
    const cid = randomUUID();
    await db.query(
      `INSERT INTO business.cases
         (id, reference_code, profile_id, citizen_id, node_id, entity_id, enterprise_name, enterprise_type, category, priority,
          subject, description, summary_scrubbed, financial_impact_inr, business_profile, pin_code, post_office, address_line,
          locale, status, receipt_hash, sla_days, sla_due_at, inspection_date, clarification_prompt, resolution_note, closure_confirmed, resolved_at, closed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14,$15,$16,'Industrial / Commercial Zone','en',$17,$18,15,now() + interval '10 days',
               CASE WHEN $17 = 'INSPECTION_SCHEDULED' THEN now() + interval '2 days' ELSE NULL END,
               $19, $20, CASE WHEN $17 = 'CLOSED' THEN true ELSE NULL END,
               CASE WHEN $17 IN ('RESOLVED','CLOSED') THEN now() - interval '1 day' ELSE NULL END,
               CASE WHEN $17 = 'CLOSED' THEN now() ELSE NULL END)
       ON CONFLICT (reference_code) DO NOTHING`,
      [
        cid, bz.ref, bz.name.includes('Apex') ? bizProf1 : null, bz.receipt ? null : cit1, bz.nodeId,
        ent.get('TAX_CBIC') ?? ent.get('MIN_MSME') ?? null, bz.name, bz.eType, bz.cat, bz.prio, bz.subj, bz.desc,
        bz.impact, JSON.stringify({ sectorFormality: 'MSME', operatingContext: 'AUTHORITY_UNIT', udyamNumber: 'UDYAM-UP-29-0011223' }),
        bz.pin, bz.po, bz.status, bz.receipt ? sha256(bz.receipt) : sha256(`internal-${bz.ref}`),
        bz.clarPrompt ?? null, bz.resNote ?? null
      ]
    );
    await db.query(
      `INSERT INTO business.case_events (case_id, from_status, to_status, note, actor_kind)
       SELECT $1, NULL, 'SUBMITTED', 'Business MSME portal filing registered', 'BUSINESS'
       WHERE NOT EXISTS (SELECT 1 FROM business.case_events WHERE case_id = $1)`,
      [cid]
    );
    if (bz.status !== 'SUBMITTED') {
      await db.query(
        `INSERT INTO business.case_events (case_id, from_status, to_status, note, actor_kind, actor_user_id)
         VALUES ($1, 'SUBMITTED', $2, $3, 'STAFF', $4)`,
        [cid, bz.status, bz.clarPrompt ?? bz.resNote ?? `Workflow stage: ${bz.status}`, oheadId]
      );
    }
  }

  // -------------------------------------------------------------------------
  // 7. BNS 2023 Crime & Suspicious Activity Reports across ALL 3 Disclosure Modes & Urgencies
  // -------------------------------------------------------------------------
  const crimeSeeds: Array<{
    ref: string; nodeId: string; dept: string; mode: 'ANONYMOUS' | 'SEMI_ANONYMOUS' | 'FULL_DETAILS';
    chapter: string; sec: string; urgency: string; status: string; subj: string; desc: string; suspect: string;
    receipt: string; unitRef?: string; alias?: string; rName?: string; contact?: string;
  }> = [
    {
      ref: 'BNS-D144-900001', nodeId: 'D144', dept: 'CYBER_CELL_1930', mode: 'ANONYMOUS',
      chapter: 'SPECIAL_ACTS_CYBER_NDPS', sec: 'IT Act 66C-66F + BNS 318', urgency: 'IMMEDIATE_THREAT', status: 'DISPATCHED_TO_DEPARTMENT',
      subj: 'Organised "Digital Arrest" & fake CBI call-centre operating near Sector 62',
      desc: 'Multiple elderly residents received threatening video calls from rented office floor #3; suspected mule UPI accounts rotated daily.',
      suspect: '4 operators rotating VoIP SIM routers nightly between 22:00-04:00', receipt: SAMPLE_RECEIPT_SECRETS.crimeAnon, unitRef: 'I4C-CYBER-1930-GBN-01'
    },
    {
      ref: 'BNS-D144-900002', nodeId: noidaAuth, dept: 'ACB_VIGILANCE', mode: 'SEMI_ANONYMOUS',
      chapter: 'CH_XII_XV_CORRUPTION_SAFETY', sec: 'BNS 198-205 / PC Act', urgency: 'HIGH', status: 'PRELIMINARY_INQUIRY',
      subj: 'Bribe demand & deliberate file withholding by inspector ahead of Fire NOC clearance',
      desc: 'Cash facilitation demanded outside gate #2 through an intermediary for releasing compliant safety report.',
      suspect: 'White hatchback car parked daily near Authority Gate #2; WhatsApp audio timestamps noted', receipt: SAMPLE_RECEIPT_SECRETS.crimeSemi,
      unitRef: 'ACB-UP-MEERUT-UNIT-14', alias: 'WhistleWitness-09', contact: '+91-98000-PROTECTED'
    },
    {
      ref: 'BNS-D144-900003', nodeId: dadriSub, dept: 'NARCOTICS_NCB', mode: 'ANONYMOUS',
      chapter: 'SPECIAL_ACTS_CYBER_NDPS', sec: 'NDPS Act 20-29', urgency: 'HIGH', status: 'ACTION_INITIATED',
      subj: 'Suspected nocturnal narcotics drop & sale near college hostel boundary wall',
      desc: 'Unregistered two-wheelers exchanging small foil packets every Tuesday/Friday night behind service lane.',
      suspect: 'Red-black motorcycle without rear plate', receipt: 'BNS_Sample_Crime_Anon_Secret_2026_000000003', unitRef: 'ANTF-GBN-RAID-2026-07'
    },
    {
      ref: 'BNS-D144-900004', nodeId: 'D144', dept: 'STATE_POLICE', mode: 'FULL_DETAILS',
      chapter: 'CH_VI_ORGANISED_TERROR', sec: 'BNS 111', urgency: 'STANDARD', status: 'TRIAGED',
      subj: 'Illegal toll extortion & parking syndicate threats against delivery vans at transport yard',
      desc: 'Group demanding weekly protection fee from logistics drivers entering market road.',
      suspect: '3 local musclemen near Weighbridge Lane', receipt: 'BNS_Sample_Crime_Full_Secret_2026_000000004',
      rName: 'Sandeep Chauhan', contact: '+919876500112'
    },
    {
      ref: 'BNS-D144-900005', nodeId: mumbaiNode, dept: 'CUSTOMS_DRI_GST_INT', mode: 'SEMI_ANONYMOUS',
      chapter: 'SPECIAL_ACTS_CYBER_NDPS', sec: 'PMLA / GST Evasion', urgency: 'STANDARD', status: 'SUBMITTED',
      subj: 'Fake GST input-tax billing shell firms issuing zero-movement scrap invoices',
      desc: 'Eight GSTINs registered on same residential room issuing circular Rs. 14 Cr invoices.',
      suspect: 'Linked transporter bilty series #904xx without FASTag toll crossings', receipt: 'BNS_Sample_Crime_Semi_Secret_2026_000000005',
      alias: 'TradeAudit-MUM', contact: 'taxtip-sealed@example.test'
    },
    {
      ref: 'BNS-D144-900006', nodeId: dadriBlk, dept: 'FOOD_SAFETY_FSSAI', mode: 'ANONYMOUS',
      chapter: 'CH_XII_XV_CORRUPTION_SAFETY', sec: 'BNS 274-278', urgency: 'HIGH', status: 'CLOSED',
      subj: 'Synthetic milk & adulterated paneer manufacturing godown seized before morning dispatch',
      desc: 'Sample lab test confirmed urea/detergent adulteration; stock sealed by Food Safety wing.',
      suspect: 'Unmarked godown near canal culvert', receipt: 'BNS_Sample_Crime_Anon_Secret_2026_000000006', unitRef: 'FSDA-GBN-SEAL-2026-11'
    }
  ];

  for (const cr of crimeSeeds) {
    const cid = randomUUID();
    await db.query(
      `INSERT INTO crime.reports
         (id, reference_code, citizen_id, node_id, target_department, disclosure_mode, bns_chapter, bns_section, urgency,
          subject, description, summary_scrubbed, suspect_description, pin_code, post_office, reporter_alias, reporter_name, reporter_contact_enc,
          witness_protection_requested, created_by_ip, receipt_hash, status, assigned_department_ref, locale)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,'201306','Surajpur SO',$13,$14,$15,$16,$17,$18,$19,$20,'en')
       ON CONFLICT (reference_code) DO NOTHING`,
      [
        cid, cr.ref, cr.mode === 'FULL_DETAILS' ? cit1 : null, cr.nodeId, cr.dept, cr.mode, cr.chapter, cr.sec, cr.urgency,
        cr.subj, cr.desc, cr.suspect, cr.mode === 'ANONYMOUS' ? null : (cr.alias ?? null),
        cr.mode === 'FULL_DETAILS' ? (cr.rName ?? null) : null,
        cr.mode !== 'ANONYMOUS' && cr.contact ? encryptField(ring, cr.contact, `crime.contact:${cid}`) : null,
        cr.mode !== 'ANONYMOUS', cr.mode === 'FULL_DETAILS' ? '127.0.0.1' : null,
        sha256(cr.receipt), cr.status, cr.unitRef ?? null
      ]
    );
    await db.query(
      `INSERT INTO crime.report_events (report_id, from_status, to_status, note, actor_kind)
       SELECT $1, NULL, 'SUBMITTED', 'Encrypted tip logged under BNS 2023 framework', 'INFORMANT'
       WHERE NOT EXISTS (SELECT 1 FROM crime.report_events WHERE report_id = $1)`,
      [cid]
    );
    if (cr.status !== 'SUBMITTED') {
      await db.query(
        `INSERT INTO crime.report_events (report_id, from_status, to_status, note, actor_kind, actor_user_id)
         VALUES ($1, 'SUBMITTED', $2, $3, 'OFFICER', $4)`,
        [cid, cr.status, `Routed to ${cr.dept} (${cr.unitRef ?? 'Task Force'})`, dmId]
      );
    }
  }

  // -------------------------------------------------------------------------
  // 8. Judiciary Extra Courts & Legal Requests across ALL 6 Types & Statuses
  // -------------------------------------------------------------------------
  for (const extraCourt of [
    ['IN', 'TRIBUNAL_RERA_NGT_CAT', 'NGT_PB_DELHI', 'National Green Tribunal (NGT Principal Bench)', 'राष्ट्रीय हरित अधिकरण (NGT)', 'Copernicus Marg, New Delhi', '011-23043501', 'https://greentribunal.gov.in', 4200, 0, 2900, 4],
    ['UP', 'TRIBUNAL_RERA_NGT_CAT', 'UP_RERA_BENCH', 'UP Real Estate Regulatory Authority (UP-RERA NCR Bench)', 'उ.प्र. रेरा (UP-RERA NCR पीठ)', 'Sector Alpha-2, Greater Noida', '0120-2326100', 'https://up-rera.in', 9800, 0, 5400, 5],
    [dadriSub, 'GRAM_NYAYALAYA', 'GN_DADRI', 'Gram Nyayalaya Dadri (Mobile & Rural Nyaya Bench)', 'ग्राम न्यायालय दादरी', 'Block & Tehsil Campus, Dadri', '15100', 'https://districts.ecourts.gov.in', 680, 910, 1120, 2]
  ] as const) {
    await db.query(
      `INSERT INTO judiciary.courts (node_id, court_tier, code, name_en, name_hi, complex_address, helpline, ecourts_url, pending_civil, pending_criminal, disposed_last_12m, oldest_pending_years, next_lok_adalat, is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'2026-12-12',true) ON CONFLICT (code) DO UPDATE SET is_demo = true`,
      [...extraCourt]
    );
  }
  const distCourtId = (await db.query<{ id: string }>(`SELECT id FROM judiciary.courts WHERE code = 'DIST_COURT_D144' LIMIT 1`)).rows[0]?.id ?? null;
  const dlsaCourtId = (await db.query<{ id: string }>(`SELECT id FROM judiciary.courts WHERE code = 'DLSA_D144' LIMIT 1`)).rows[0]?.id ?? null;

  for (const [ref, type, status, cnr, subj, note] of [
    ['JUD-D144-900001', 'FREE_LEGAL_AID_DLSA', 'PANEL_LAWYER_ASSIGNED', 'UPGB010023112026', 'Senior citizen maintenance & property protection legal aid counsel', 'Adv. Meera Saxena (DLSA Panel #14) allotted'],
    ['JUD-D144-900002', 'LOK_ADALAT_REFERRAL', 'SCHEDULED', 'UPGB020041902026', 'Pre-litigation motor accident & electricity bill Lok Adalat bench listing', 'Listed for Bench #3 on 12 Dec National Lok Adalat'],
    ['JUD-D144-900003', 'CERTIFIED_COPY_DELAY', 'DLSA_REVIEW', 'UPGB010018882025', 'Certified copy of bail/stay order delayed by 14 working days at Copying Agency', 'Copying section directed to scan & notify within 48h'],
    ['JUD-D144-900004', 'ECOURTS_FILING_HELP', 'SUBMITTED', null, 'Assistance needed with e-Filing PDF/A signature upload on e-Courts 3.0 portal', null],
    ['JUD-D144-900005', 'COURT_INFRASTRUCTURE', 'RESOLVED', null, 'Wheelchair ramp & RO water cooler repair at Surajpur Court Litigant Hall', 'PWD electrical & ramp repair completed and verified'],
    ['JUD-D144-900006', 'VICTIM_COMPENSATION_BNS', 'CLOSED', 'UPGB040009122026', 'BNSS s.396 Victim Compensation Scheme interim relief disbursal', 'DLSA Rs. 50,000 interim compensation credited']
  ] as const) {
    await db.query(
      `INSERT INTO judiciary.legal_requests (reference_code, node_id, court_id, citizen_id, request_type, case_cnr_number, subject, description, pin_code, status, note, locale)
       VALUES ($1,'D144',$2,$3,$4,$5,$6,$7,'201306',$8,$9,'en') ON CONFLICT (reference_code) DO NOTHING`,
      [ref, type === 'FREE_LEGAL_AID_DLSA' ? dlsaCourtId : distCourtId, cit1, type, cnr, subj, `Detailed citizen submission: ${subj}.`, status, note]
    );
  }

  // -------------------------------------------------------------------------
  // 9. Public Works, Contractors, Debarments, Penalties, Ground-Truthing Scores & Schemes
  // -------------------------------------------------------------------------
  const cActive2 = (await db.query<{ id: string }>(`INSERT INTO works.contractors (legal_name, grade, status, created_by, is_demo) VALUES ('Yamuna Urban Roads & Drainage LLP', 'CLASS_B', 'ACTIVE', $1, true) RETURNING id`, [deptheadId])).rows[0]!.id;
  const cSuspended = (await db.query<{ id: string }>(`INSERT INTO works.contractors (legal_name, grade, status, created_by, is_demo) VALUES ('Doab Electrical & Solar Erectors', 'CLASS_A', 'SUSPENDED', $1, true) RETURNING id`, [deptheadId])).rows[0]!.id;
  const cDebarred = (await db.query<{ id: string }>(`INSERT INTO works.contractors (legal_name, grade, status, created_by, is_demo) VALUES ('Substandard Allied Suppliers Co.', 'CLASS_C', 'DEBARRED', $1, true) RETURNING id`, [deptheadId])).rows[0]!.id;

  const wSolar = (
    await db.query<{ id: string }>(
      `INSERT INTO works.contracts (contract_number, title_en, title_hi, entity_id, node_id, contractor_id, value_inr, security_deposit, awarded_on, dlp_months, fund_source, site_lat, site_lng, source_ref, status, is_demo)
       VALUES ('SLR-D144-2026-03', 'Installation of 180 Solar High-Mast Streetlights across Dadri Gram Panchayats', 'दादरी ग्राम पंचायतों में 180 सोलर हाई-मास्ट लाइट स्थापना', $1, $2, $3, 3600000, 180000, '2026-08-10', 36, 'MPLAD & Gram Swaraj Fund', 28.5490, 77.5610, 'WO/PWR/2026/078', 'AWARDED', true)
       ON CONFLICT (contract_number) DO NOTHING RETURNING id`,
      [ent.get('D144_POWER') ?? null, dadriBlk, cSuspended]
    )
  ).rows[0]?.id;
  const wSchool = (
    await db.query<{ id: string }>(
      `INSERT INTO works.contracts (contract_number, title_en, title_hi, entity_id, node_id, contractor_id, value_inr, security_deposit, awarded_on, dlp_months, fund_source, site_lat, site_lng, source_ref, status, is_demo)
       VALUES ('EDU-D144-2026-04', 'Smart Classroom Block & Toilets — Govt Senior Secondary School Dadri', 'राजकीय विद्यालय दादरी में स्मार्ट कक्षा एवं शौचालय निर्माण', $1, 'D144', $2, 6200000, 310000, '2026-07-01', 24, 'Samagra Shiksha Abhiyan', 28.5512, 77.5498, 'WO/EDU/2026/031', 'IN_PROGRESS', true)
       ON CONFLICT (contract_number) DO NOTHING RETURNING id`,
      [ent.get('D144_EDUCATION') ?? null, cActive2]
    )
  ).rows[0]?.id;
  const wTerminated = (
    await db.query<{ id: string }>(
      `INSERT INTO works.contracts (contract_number, title_en, title_hi, entity_id, node_id, contractor_id, value_inr, security_deposit, awarded_on, dlp_months, fund_source, site_lat, site_lng, source_ref, status, is_demo)
       VALUES ('MUN-D144-2026-05', 'Desilting & RCC Slabs on Surajpur Bypass Nullah (Terminated for Substandard Concrete)', 'सूरजपुर बाईपास नाला सफाई व स्लैब (खराब गुणवत्ता के कारण निरस्त)', $1, 'D144', $2, 2100000, 105000, '2026-03-15', 12, '15th Finance Commission ULB Grant', 28.5190, 77.4920, 'WO/MUN/2026/019', 'TERMINATED', true)
       ON CONFLICT (contract_number) DO NOTHING RETURNING id`,
      [ent.get('D144_MUNICIPAL') ?? null, cDebarred]
    )
  ).rows[0]?.id;

  if (wSchool) {
    await db.query(`INSERT INTO works.milestones (contract_id, name, due_on, claimed_pct, paid_amount, source_ref) VALUES ($1, 'Lintel casting, plumbing & classroom electrical conduit', CURRENT_DATE + 10, 70, 3850000, 'MB-2026/EDU-04')`, [wSchool]);
    await db.query(`INSERT INTO works.inspections (contract_id, inspector_id, lat, lng, distance_m, progress_pct, grade, notes) VALUES ($1, $2, 28.5512, 77.5498, 12, 68, 'MINOR_DEFECT', 'Toilet ventilator grill alignment flagged for rectification before RA-3 bill release.')`, [wSchool, officerId]);
    await db.query(`INSERT INTO works.defect_links (contract_id, grievance_id, linked_by, within_dlp) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING`, [wSchool, gClosed, dmId]);
    await db.query(`INSERT INTO works.contractor_replies (contractor_id, subject_kind, subject_id, body, posted_by) VALUES ($1, 'INSPECTION', $2, 'Ventilator frames & curing compound re-applied on 01 Dec; re-inspection requested.', $3)`, [cActive2, wSchool, officerId]);
  }
  if (wTerminated) {
    await db.query(`INSERT INTO works.inspections (contract_id, inspector_id, lat, lng, distance_m, progress_pct, grade, notes) VALUES ($1, $2, 28.5190, 77.4920, 9, 35, 'STOP_WORK', 'Cube crush strength tested at M10 instead of specified M25 RCC. Work halted & termination ordered.')`, [wTerminated, oheadId]);
    await db.query(`INSERT INTO works.penalties (contract_id, clause_ref, amount_inr, proposed_by, order_ref, approved_by, status) VALUES ($1, 'GCC Clause 14.2 Quality Breach (10% LD)', 210000, $2, 'ORD/DM/D144/2026/LD-09', $3, 'APPROVED')`, [wTerminated, oheadId, dmId]);
    await db.query(`INSERT INTO works.debarments (contractor_id, order_ref, effective_from, effective_to, proposed_by, approved_by, status) VALUES ($1, 'DEBAR/PWD-D144/2026/03', CURRENT_DATE - 10, CURRENT_DATE + 720, $2, $3, 'ACTIVE')`, [cDebarred, oheadId, dmId]);
  }
  if (wSolar) {
    await db.query(`INSERT INTO works.penalties (contract_id, clause_ref, amount_inr, proposed_by, order_ref, approved_by, status) VALUES ($1, 'SLA Slippage Notice 2%', 72000, $2, 'PROP/PWR/2026/04', NULL, 'PROPOSED')`, [wSolar, officerId]);
  }

  // Ground-truthing verdicts & published reality score + scheme checks (>= 22 per scheme so k>=20 renders!)
  const existingTaskRows = await db.query<{ id: string }>('SELECT id FROM audit_ground.tasks ORDER BY opened_at LIMIT 2');
  const taskList = existingTaskRows.rows.map((r) => r.id);
  if (wSchool) {
    const t3 = (await db.query<{ id: string }>(`INSERT INTO audit_ground.tasks (subject_type, subject_id, node_id, paper_claim, site_lat, site_lng, closes_at) VALUES ('WORK', $1, 'D144', '70% classroom roof slab & separate girls toilet block constructed at Govt School Dadri.', 28.5512, 77.5498, now() + interval '40 days') RETURNING id`, [wSchool])).rows[0]!.id;
    taskList.push(t3);
  }
  const tRedFlag = wTerminated
    ? (await db.query<{ id: string }>(`INSERT INTO audit_ground.tasks (subject_type, subject_id, node_id, paper_claim, site_lat, site_lng, closes_at) VALUES ('WORK', $1, 'D144', 'Original contractor bill claimed 65% pre-cast slab completion on Surajpur Bypass drain.', 28.5190, 77.4920, now() + interval '30 days') RETURNING id`, [wTerminated])).rows[0]!.id
    : null;

  for (let tIdx = 0; tIdx < taskList.length; tIdx++) {
    const tid = taskList[tIdx]!;
    for (let i = 0; i < 22; i++) {
      const verdict = tIdx === 0 ? (i < 18 ? 'REAL' : 'INCOMPLETE') : 'SUBSTANDARD';
      await db.query(
        `INSERT INTO audit_ground.verdicts (task_id, nullifier_hash, verdict, observed_pct, lat, lng, distance_m, comment_scrubbed)
         VALUES ($1, $2, $3, $4, 28.5510, 77.5495, $5, $6) ON CONFLICT DO NOTHING`,
        [tid, sha256(`ground-${tid}-${i}`), verdict, tIdx === 0 ? 85 : 55, 25 + i, `Independent field observation #${i + 1}: site matches work order milestones.`]
      );
    }
    await db.query(
      `INSERT INTO audit_ground.scores (task_id, verdict_count, reality_score, alert_level, published)
       VALUES ($1, 22, $2, $3, true) ON CONFLICT (task_id) DO NOTHING`,
      [tid, tIdx === 0 ? 88.5 : 58.0, tIdx === 0 ? 'OK' : 'DISPUTED']
    );
  }
  if (tRedFlag) {
    for (let i = 0; i < 22; i++) {
      await db.query(
        `INSERT INTO audit_ground.verdicts (task_id, nullifier_hash, verdict, observed_pct, lat, lng, distance_m, comment_scrubbed)
         VALUES ($1, $2, $3, 20, 28.5190, 77.4920, 15, 'Crumbling mortar and incomplete drain wall; mismatched against paper bill.') ON CONFLICT DO NOTHING`,
        [tRedFlag, sha256(`ground-rf-${i}`), i < 14 ? 'GHOST' : 'SUBSTANDARD']
      );
    }
    await db.query(`INSERT INTO audit_ground.scores (task_id, verdict_count, reality_score, alert_level, published) VALUES ($1, 22, 24.5, 'RED_FLAG', true) ON CONFLICT (task_id) DO NOTHING`, [tRedFlag]);
  }

  const saId = (await db.query<{ id: string }>(`INSERT INTO audit_ground.social_audits (node_id, period, facilitator_user_id, rule_citation, hearing_at) VALUES ($1, '2026-Q4', $2, 'MGNREGA / Gram Sabha Audit Rules s.4', now() + interval '10 days') RETURNING id`, [dadriBlk, dmId])).rows[0]!.id;
  await db.query(`INSERT INTO audit_ground.social_findings (audit_id, work_id, summary) VALUES ($1, $2, 'Gram Sabha verified wall-painting disclosure boards & wage muster rolls; 2 streetlight poles pending battery fitment.')`, [saId, wSolar ?? null]);

  for (const scheme of ['PDS_RATION', 'JAL_JEEVAN', 'PENSION'] as const) {
    for (let i = 0; i < 24; i++) {
      const outcome = i < 15 ? 'RECEIVED' : i < 20 ? 'PARTIAL' : i < 22 ? 'POOR_QUALITY' : 'NOT_RECEIVED';
      await db.query(
        `INSERT INTO audit_ground.scheme_checks (scheme_code, village_node_id, beneficiary_ref, period, outcome, money_demanded)
         VALUES ($1, 'D144', $2, '2026-12', $3, $4) ON CONFLICT DO NOTHING`,
        [scheme, sha256(`scheme-${scheme}-${i}`), outcome, i % 9 === 0]
      );
    }
  }

  // -------------------------------------------------------------------------
  // 10. Forum Questions, Needs (all statuses), Moderation Appeals, Polls (k>=20), Geo/Party/Gov/MCC
  // -------------------------------------------------------------------------
  const thRow = await db.query<{ id: string }>(`SELECT id FROM forum.threads WHERE node_id = 'D144' LIMIT 1`);
  if (thRow.rows[0]) {
    const tid = thRow.rows[0].id;
    const postCit = (await db.query<{ id: string }>(`INSERT INTO forum.posts (thread_id, author_ref, author_kind, body_scrubbed, lang, is_official) VALUES ($1, 'cit:sample1', 'CITIZEN', 'Can the PWD engineer publish the exact date when stormwater grating welding near Dadri school gate finishes?', 'en', false) RETURNING id`, [tid])).rows[0]!.id;
    const postAns = (await db.query<{ id: string }>(`INSERT INTO forum.posts (thread_id, author_ref, author_kind, badge, body_scrubbed, lang, is_official) VALUES ($1, 'post:EE_PWD', 'OFFICER_POST', 'Executive Engineer PWD', 'All 14 heavy-duty CI grating frames are fabricated and installation at Dadri School Gate finishes by 08 Dec.', 'en', true) RETURNING id`, [tid])).rows[0]!.id;
    await db.query(`INSERT INTO forum.formal_questions (thread_id, post_id, node_id, office_id, due_at, answered_post_id, answered_at) VALUES ($1, $2, 'D144', $3, now() + interval '5 days', $4, now() - interval '2 hours')`, [tid, postCit, officeIds[0], postAns]);
    await db.query(`INSERT INTO forum.supports (post_id, person_ref) VALUES ($1, 'sup:1'), ($1, 'sup:2') ON CONFLICT DO NOTHING`, [postCit]);

    // Moderation case example
    const postFlag = (await db.query<{ id: string }>(`INSERT INTO forum.posts (thread_id, author_ref, author_kind, body_scrubbed, lang, status) VALUES ($1, 'cit:flagged', 'CITIZEN', 'Promotional bulk link message hidden by moderation policy.', 'en', 'HIDDEN') RETURNING id`, [tid])).rows[0]!.id;
    await db.query(`INSERT INTO forum.moderation_cases (post_id, reason_code, reported_by_ref, decision, decided_by, decided_at, order_ref) VALUES ($1, 'SPAM', 'cit:modcheck', 'HIDE', $2, now(), 'MOD/D144/2026/02')`, [postFlag, modId]);
  }
  await db.query(
    `INSERT INTO forum.needs (node_id, title, body, created_by_ref, status, linked_work_id)
     VALUES
       ('D144', 'Smart classroom boundary wall & zebra crossing at Dadri School', 'Students cross heavy truck corridor; install raised table-top crossing & flashing beacon.', 'system:seed', 'IN_WORK', $1),
       ('D144', '24x7 drinking water kiosk at Surajpur Bus Stand', 'Chilled drinking water dispenser for commuters & senior citizens.', 'system:seed', 'FULFILLED', NULL)`,
    [wSchool ?? null]
  );
  await db.query(
    `INSERT INTO forum.promises (node_id, made_by_kind, made_by_ref, made_at_kind, text, due_on, status)
     VALUES
       ('D144', 'OFFICER', 'Jal Nigam Executive Engineer', 'HEARING', 'Complete Sector 18–Dadri pipeline valve telemetry audit and publish daily pressure log.', CURRENT_DATE + 10, 'KEPT'),
       ('D144', 'COUNCIL', 'District Oversight Council D144', 'COUNCIL', 'Publish quarterly contractor defect-liability compliance scorecard across all wards.', CURRENT_DATE - 2, 'OVERDUE')`
  );

  // Open poll with 24 votes & Published poll with 26 votes (exceeding k=20 threshold!)
  const pubPollId = (
    await db.query<{ id: string }>(
      `INSERT INTO poll.polls (node_id, publisher_class, title_en, title_hi, questions, closes_at, neutrality_ok, reviewed_by, status, created_by)
       VALUES ('D144', 'GOVT', '2026 Road Safety & Traffic Signal Priority Survey (Published k>=20)', '2026 सड़क सुरक्षा एवं ट्रैफिक सिग्नल प्राथमिकता सर्वेक्षण (प्रकाशित)', $1, now() - interval '2 days', true, $2, 'PUBLISHED', $3)
       RETURNING id`,
      [JSON.stringify([{ id: 'q1', qEn: 'Top traffic bottleneck junction to upgrade first?', qHi: 'सबसे पहले किस चौराहे का ट्रैफिक सुधार हो?', optionsEn: ['Surajpur Chowk', 'Dadri Railway Crossing', 'Pari Chowk Service Lane'], optionsHi: ['सूरजपुर चौक', 'दादरी रेलवे क्रॉसिंग', 'परी चौक सर्विस लेन'] }]), gov2, dmId]
    )
  ).rows[0]!.id;
  for (let i = 0; i < 26; i++) {
    await db.query(`INSERT INTO poll.nullifiers (poll_id, nullifier_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [pubPollId, sha256(`pub-poll-vote-${i}`)]);
    await db.query(`INSERT INTO poll.responses (poll_id, answers) VALUES ($1, $2)`, [pubPollId, JSON.stringify({ q1: i % 3 })]);
  }
  const openPollRow = await db.query<{ id: string }>(`SELECT id FROM poll.polls WHERE node_id = 'D144' AND status = 'OPEN' LIMIT 1`);
  if (openPollRow.rows[0]) {
    for (let i = 0; i < 22; i++) {
      await db.query(`INSERT INTO poll.nullifiers (poll_id, nullifier_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [openPollRow.rows[0].id, sha256(`open-poll-vote-${i}`)]);
      await db.query(`INSERT INTO poll.responses (poll_id, answers) VALUES ($1, $2)`, [openPollRow.rows[0].id, JSON.stringify({ q1: i % 4 })]);
    }
  }

  // Geo Election Areas, Representatives & Party Desk
  const eaPc = 'PC-UP-13-GBNAGAR';
  const eaAc = 'AC-UP-62-DADRI';
  await db.query(
    `INSERT INTO geo.election_areas (id, kind, code, name_en, name_hi, state_node_id, source_ref)
     VALUES
       ($1, 'PC', 'PC-13', 'Gautam Buddha Nagar Parliamentary Constituency', 'गौतम बुद्ध नगर लोकसभा क्षेत्र', 'UP', 'ECI Delimitation Gazette'),
       ($2, 'AC', 'AC-62', 'Dadri Assembly Constituency', 'दादरी विधानसभा क्षेत्र', 'UP', 'ECI Delimitation Gazette')
     ON CONFLICT (id) DO NOTHING`,
    [eaPc, eaAc]
  );
  await db.query(`INSERT INTO geo.area_nodes (area_id, node_id, overlap_share) VALUES ($1, 'D144', 1.0000), ($2, $3, 1.0000) ON CONFLICT DO NOTHING`, [eaPc, eaAc, dadriSub]);
  await db.query(
    `INSERT INTO geo.representatives (area_id, name_en, name_hi, office_title, party_code, term_from, office_address, source_ref, user_id)
     VALUES
       ($1, 'Dr. Arvind Malhotra (Sample MP)', 'डॉ. अरविंद मल्होत्रा (नमूना सांसद)', 'Member of Parliament (Lok Sabha)', 'IND', '2024-06-04', 'MP Facilitation Office, Sector 19 Noida', 'ECI Form 21E', NULL),
       ($2, 'Rajeshwar Singh Nagar (Sample MLA)', 'राजेश्वर सिंह नागर (नमूना विधायक)', 'Member of Legislative Assembly (MLA)', 'IND', '2022-03-10', 'MLA Public Desk, Dadri', 'ECI Form 21E', $3)`,
    [eaPc, eaAc, repId]
  );

  const pUnitId = (
    await db.query<{ id: string }>(
      `INSERT INTO party.units (party_code, name_en, name_hi, node_id) VALUES ('CIVIC_DEM', 'Civic Democracy District Unit D144', 'नागरिक लोकतंत्र ज़िला इकाई D144', 'D144') ON CONFLICT (party_code, node_id) DO NOTHING RETURNING id`
    )
  ).rows[0]?.id;
  if (pUnitId && users.has('demo_partyworker')) {
    await db.query(`INSERT INTO party.workers (unit_id, user_id, affiliation, agent_kind, training_status, verified_by) VALUES ($1, $2, 'PARTY', 'CADRE', 'CERTIFIED', $3) ON CONFLICT (user_id) DO NOTHING`, [pUnitId, partyWorkerId, dmId]);
  }
  await db.query(
    `INSERT INTO party.contact_requests (grievance_id, requester_id, node_id, purpose, citizen_decision, decided_at)
     VALUES
       ($1, $2, 'D144', 'Requesting constituent callback to inspect waterlogging culvert spot together.', 'PENDING', NULL),
       ($3, $2, 'D144', 'Following up after repair confirmation on interlocking road work.', 'GRANTED', now())
     ON CONFLICT (grievance_id, requester_id) DO NOTHING`,
    [gNew, repId, gClosed]
  );
  await db.query(`INSERT INTO party.rep_actions (grievance_id, area_id, actor_id, action_kind, note) VALUES ($1, $2, $3, 'ESCALATE', 'Flagged recurring pressure drop in Dadri Ward 4 during District Review.')`, [gNew, eaAc, repId]);

  // Oversight Council, Seats, Members, Decision & Appointment
  const councilId = (
    await db.query<{ id: string }>(
      `INSERT INTO gov.councils (level, node_id, charter_version, status) VALUES ('DISTRICT', 'D144', 1, 'ACTIVE') RETURNING id`
    )
  ).rows[0]!.id;
  const seatCit1 = (await db.query<{ id: string }>(`INSERT INTO gov.seats (council_id, seat_group, term_months) VALUES ($1, 'CITIZEN', 12) RETURNING id`, [councilId])).rows[0]!.id;
  const seatCit2 = (await db.query<{ id: string }>(`INSERT INTO gov.seats (council_id, seat_group, term_months) VALUES ($1, 'CITIZEN', 12) RETURNING id`, [councilId])).rows[0]!.id;
  const seatGov = (await db.query<{ id: string }>(`INSERT INTO gov.seats (council_id, seat_group, term_months) VALUES ($1, 'GOVERNMENT', 12) RETURNING id`, [councilId])).rows[0]!.id;
  const seatPty = (await db.query<{ id: string }>(`INSERT INTO gov.seats (council_id, seat_group, party_code, term_months) VALUES ($1, 'PARTY', 'CIVIC_DEM', 12) RETURNING id`, [councilId])).rows[0]!.id;

  const mem1 = (await db.query<{ id: string }>(`INSERT INTO gov.members (seat_id, council_id, person_kind, selected_by, draw_seed, term_end) VALUES ($1,$2,'CITIZEN','LOT','vrf-2026-d144-01',CURRENT_DATE + 365) RETURNING id`, [seatCit1, councilId])).rows[0]!.id;
  const mem2 = (await db.query<{ id: string }>(`INSERT INTO gov.members (seat_id, council_id, person_kind, selected_by, draw_seed, term_end) VALUES ($1,$2,'CITIZEN','LOT','vrf-2026-d144-02',CURRENT_DATE + 365) RETURNING id`, [seatCit2, councilId])).rows[0]!.id;
  const memGov = (await db.query<{ id: string }>(`INSERT INTO gov.members (seat_id, council_id, person_kind, user_id, selected_by, term_end) VALUES ($1,$2,'STAFF',$3,'DM_NOMINATION',CURRENT_DATE + 365) RETURNING id`, [seatGov, councilId, dmId])).rows[0]!.id;
  const memPty = (await db.query<{ id: string }>(`INSERT INTO gov.members (seat_id, council_id, person_kind, user_id, party_code, selected_by, term_end) VALUES ($1,$2,'PARTY',$3,'CIVIC_DEM','PARTY_NOMINATION',CURRENT_DATE + 365) RETURNING id`, [seatPty, councilId, partyWorkerId])).rows[0]!.id;
  const mtgId = (await db.query<{ id: string }>(`INSERT INTO gov.meetings (council_id, held_at, agenda, minutes_text, published_at) VALUES ($1, now() - interval '2 days', 'Appoint Community Moderator & Approve Public Works Social Audit Roster', 'Unanimous CROSS_GROUP consensus adopted.', now() - interval '1 day') RETURNING id`, [councilId])).rows[0]!.id;
  const decId = (await db.query<{ id: string }>(`INSERT INTO gov.decisions (council_id, meeting_id, subject_kind, subject_ref, summary, outcome, decided_at) VALUES ($1,$2,'APPOINTMENT','MODERATOR_D144','Confirm independent civic moderator & neutrality panel appointment.','PASSED',now() - interval '1 day') RETURNING id`, [councilId, mtgId])).rows[0]!.id;
  await db.query(
    `INSERT INTO gov.votes (decision_id, member_id, seat_group, vote) VALUES
       ($1, $2, 'CITIZEN', 'APPROVE'), ($1, $3, 'CITIZEN', 'APPROVE'), ($1, $4, 'GOVERNMENT', 'APPROVE'), ($1, $5, 'PARTY', 'APPROVE')
     ON CONFLICT DO NOTHING`,
    [decId, mem1, mem2, memGov, memPty]
  );
  await db.query(`INSERT INTO gov.appointments (council_id, role, user_id, decision_id, term_end) VALUES ($1, 'MODERATOR', $2, $3, CURRENT_DATE + 365)`, [councilId, modId, decId]);

  // MCC Historical Lifted Bundle
  await db.query(`INSERT INTO mcc.signer_keys (key_id, authority_name, public_key) VALUES ('ECI-MOCK-2026-K1', 'State Election Commission Sample Key', 'ed25519:sample-public-key') ON CONFLICT DO NOTHING`);
  await db.query(
    `INSERT INTO mcc.bundles (bundle_seq, node_id, order_ref, order_set_hash, rules, valid_from, valid_to, key_id, signature, state, issued_by, approved_by)
     VALUES (1, 'D144', 'SEC/UP/MCC/2026/DEMO-01', $1, '[{"featureCode":"pub.actions","mode":"ALLOW_AUDITED"}]'::jsonb, now() - interval '60 days', now() - interval '30 days', 'ECI-MOCK-2026-K1', $2, 'LIFTED', $3, $4)
     ON CONFLICT DO NOTHING`,
    [sha256('mcc-bundle-1'), sha256('mcc-sig-1'), gov1, gov2]
  );

  // Learn course completions
  const courseRow = await db.query<{ id: string }>(`SELECT id FROM learn.courses LIMIT 1`);
  if (courseRow.rows[0]) {
    await db.query(`INSERT INTO learn.completions (user_id, course_id, score, passed) VALUES ($1, $2, 100, true) ON CONFLICT DO NOTHING`, [officerId, courseRow.rows[0].id]);
  }

  // -------------------------------------------------------------------------
  // 11. Integrity, Emergency 112, Whistleblower Dropbox, Files Tracker, Vault, Channel, Intel, Crisis, Bridge, Integ, Federation
  // -------------------------------------------------------------------------
  const clId = (
    await db.query<{ id: string }>(
      `INSERT INTO integrity.clusters (node_id, subject_kind, subject_id, detector, direction, members_count, decision, decided_by, decided_at)
       VALUES ('D144', 'GRIEVANCE', $1, 'BURST', 'NEGATIVE', 7, 'OPEN', NULL, NULL) RETURNING id`,
      [gNew]
    )
  ).rows[0]!.id;
  await db.query(`INSERT INTO integrity.quarantine (item_kind, item_id, cluster_id, reason) VALUES ('GRIEVANCE', $1, $2, 'Synchronized burst from identical subnet held for verification.')`, [gMerged, clId]);
  const lblId = (await db.query<{ id: string }>(`INSERT INTO integrity.labels (node_id, item_kind, item_id, label, labelled_by, evidence_ref) VALUES ('D144', 'GRIEVANCE', $1, 'SUBSTANTIATED', $2, 'Site inspection photos verified on record') RETURNING id`, [gClosed, integrityId])).rows[0]!.id;
  await db.query(`INSERT INTO integrity.appeals (label_id, person_ref, reason_text, outcome) VALUES ($1, 'cit:sample-reviewer', 'Requesting review of duplicate cluster tag on feeder ticket.', 'PENDING')`, [lblId]);
  await db.query(`INSERT INTO integrity.harassment_reports (node_id, officer_user_id, item_refs, officer_consented, status, reviewer, outcome) VALUES ('D144', $1, '["NP-D144-900007"]'::jsonb, true, 'REVIEWED', $2, 'Confirmed citizen distress rather than malicious harassment; counselling advised.')`, [officerId, integrityId]);
  await db.query(`INSERT INTO integrity.retaliation_reports (node_id, person_ref, related_case_id, body_enc, status, cell_assignee) VALUES ('D144', 'cit:whistle1', $1, $2, 'INVESTIGATING', $3)`, [gProg, encryptField(ring, 'Protected anti-retaliation complaint: complainant pressured at counter after submitting friction flag.', 'integrity.retaliation:sample'), integrityId]);
  await db.query(`INSERT INTO integrity.neutrality_samples (node_id, month, item_kind, item_id, panel_finding, reviewed_by) VALUES ('D144', '2026-12', 'POLL', $1, 'NEUTRAL', $2)`, [pubPollId, integrityId]);

  await db.query(
    `INSERT INTO emergency.events (grievance_id, node_id, category, dispatched_to, location_consent, lat, lng, summary_scrubbed, response_ms, status, outcome, responded_at)
     VALUES
       ($1, 'D144', 'MEDICAL', '108', true, 28.5355, 77.3910, 'Cardiac distress alert at Surajpur Collectorate parking bay — 108 ambulance dispatched.', 4200, 'RESPONDED', 'Patient stabilised & shifted to District Hospital Sec 39', now() - interval '2 hours'),
       (NULL, 'D144', 'FIRE', '101', true, 28.5420, 77.4010, 'Transformer short-circuit sparks near transformer bay — fire tender & DISCOM team dispatched.', 3100, 'DISPATCHED', NULL, NULL)`,
    [gNew]
  );

  const drop1 = randomUUID();
  const drop2 = randomUUID();
  await db.query(
    `INSERT INTO dropbox.reports (id, receipt_hash, category, scope_level, body_enc, state, assigned_cell)
     VALUES
       ($1, $2, 'CORRUPTION', 'STATE', $3, 'UNDER_REVIEW', $4),
       ($5, $6, 'RETALIATION', 'DISTRICT', $7, 'NEW', $4)
     ON CONFLICT DO NOTHING`,
    [
      drop1, sha256(SAMPLE_RECEIPT_SECRETS.dropboxCorr), encryptField(ring, 'Sealed whistleblower disclosure: kickback demand in culvert stone procurement batch #B-44.', `dropbox.report:${drop1}`), whistleId,
      drop2, sha256(SAMPLE_RECEIPT_SECRETS.dropboxRetal), encryptField(ring, 'Sealed whistleblower disclosure: verbal intimidation warning after ground audit submission.', `dropbox.report:${drop2}`)
    ]
  );
  await db.query(
    `INSERT INTO dropbox.messages (report_id, sender_kind, body_enc) VALUES
       ($1, 'REPORTER', $2),
       ($1, 'CELL', $3)`,
    [
      drop1,
      encryptField(ring, 'Work order voucher scan numbers attached under state vigilance dossier #SV-09.', `dropbox.msg:${drop1}`),
      encryptField(ring, 'Whistleblower Cell received disclosure. Independent Vigilance audit initiated; identity protected.', `dropbox.msg:${drop1}`)
    ]
  );

  // Citizen Application File Tracker (`files`)
  const app1 = (
    await db.query<{ id: string }>(
      `INSERT INTO files.applications (source_system, external_ref, node_id, office_id, service_id, applicant_ref, statutory_due_at, status)
       VALUES ('UP_EDISTRICT', 'EDIST-2026-144-88210', $1, $2, $3, 'cit:app1', now() + interval '4 days', 'IN_PROCESS')
       ON CONFLICT (source_system, external_ref) DO NOTHING RETURNING id`,
      [dadriSub, officeIds[0], svcCert]
    )
  ).rows[0]?.id;
  if (app1) {
    await db.query(
      `INSERT INTO files.desk_visits (application_id, post_id, office_id, step_name, in_at, out_at, outcome_note)
       VALUES
         ($1, $2, $3, 'Counter Scrutiny & Aadhaar KYC', now() - interval '3 days', now() - interval '2 days', 'Documents verified complete'),
         ($1, $2, $3, 'Lekhpal Field Report Verification', now() - interval '2 days', NULL, 'Field report uploaded; awaiting SDM counter-sign')`,
      [app1, post1, officeIds[0]]
    );
  }
  await db.query(
    `INSERT INTO files.applications (source_system, external_ref, node_id, office_id, service_id, applicant_ref, statutory_due_at, status)
     VALUES
       ('NIVESH_MITRA', 'NM-UP-2026-99102', $1, $2, $3, 'biz:app2', now() + interval '12 days', 'APPROVED'),
       ('e-NAGARSEVA', 'ENAG-2026-00412', 'D144', $4, $5, 'cit:app3', now() + interval '2 days', 'RETURNED')
     ON CONFLICT DO NOTHING`,
    [noidaAuth, officeIds[1], svc.get('biz_udyam_msme')?.id ?? svcWater, officeIds[4], svc.get('ulb_property_tax')?.id ?? svcRoad]
  );
  await db.query(
    `INSERT INTO files.desk_rules (office_id, step, max_days, source_ref)
     VALUES ($1, 'Lekhpal Field Verification', 3, 'UP Janhit Guarantee Rules 2026'), ($1, 'Tehsildar Digital Sign', 2, 'UP Janhit Guarantee Rules 2026')
     ON CONFLICT (office_id, step) DO NOTHING`,
    [officeIds[0]]
  );

  // Career Vault (`vault`) with authentic hash chain
  const genesis = createHash('sha256').update('np-vault-genesis-v1').digest();
  for (const [uid, cadre] of [[officerId, 'State Revenue Service'], [dmId, 'IAS (2016 Batch)'], [oheadId, 'UP Engineering Service']] as const) {
    const oid = lookupHash(hmacKey, 'vault:oid', uid).toString('hex');
    await db.query(`INSERT INTO vault.officials (oid, user_id, cadre, status, custodian) VALUES ($1, $2, $3, 'ACTIVE', 'Personnel Dept, Lucknow') ON CONFLICT (user_id) DO NOTHING`, [oid, uid, cadre]);
    const pId = (await db.query<{ id: string }>(`INSERT INTO vault.postings (oid, office_ref, node_id, from_date, charge_type, order_ref) VALUES ($1, 'District GBN Posting', 'D144', '2025-04-01', 'SUBSTANTIVE', 'POST/UP/2025/44') RETURNING id`, [oid])).rows[0]!.id;
    const ev1 = { podId: 'UP-144', ref: 'SAMPLE-COMM-01' };
    const sum1 = 'Verified rapid response & 92% citizen satisfaction score on drinking water restoration.';
    const h1 = computeVaultItemHash(genesis, oid, 1, 'COMMENDATION', ev1, sum1);
    const rId = (
      await db.query<{ id: string }>(
        `INSERT INTO vault.record_items (oid, seq, kind, posting_ref, evidence_ref, summary, status, reviewer_id, prev_hash, item_hash)
         VALUES ($1, 1, 'COMMENDATION', $2, $3, $4, 'FINAL', $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
        [oid, pId, JSON.stringify(ev1), sum1, integrityId, genesis, h1]
      )
    ).rows[0]?.id;
    if (rId && uid === officerId) {
      await db.query(`INSERT INTO vault.replies (record_item_id, oid, reply_text) VALUES ($1, $2, 'Acknowledged with thanks; credit shared with field pump mechanics team.')`, [rId, oid]);
      await db.query(`INSERT INTO vault.hr_feed_log (record_item_id, mode, target_system) VALUES ($1, 'SHADOW', 'NIC-ManavSampada-UP')`, [rId]);
    }
  }

  // Public Action Records ("You said, we did"), Snapshots, Channel, Intel, Crisis, Integ, Bridge, Hub/Agg
  await db.query(
    `INSERT INTO pub.action_records (node_id, office_id, source_type, source_id, title_en, title_hi, summary_en, summary_hi, cost_inr, created_by)
     VALUES ('D144', $1, 'GRIEVANCE_CLUSTER', $2, 'Cleaned storm culvert & installed solar lights near Dadri crossing', 'दादरी क्रॉसिंग पर नाला सफाई एवं सोलर लाइट स्थापना पूर्ण', 'Following 11 verified resident reports, blocked culvert was desilted and 8 solar poles commissioned.', '11 नागरिक शिकायतों के बाद बंद पुलिया साफ की गई और 8 सोलर लाइट चालू की गईं।', 185000, $3)`,
    [officeIds[0], gClosed, dmId]
  );
  await db.query(
    `INSERT INTO pub.snapshots (node_id, period, payload) VALUES ('D144', '2026-11', '{"totalFiled":342,"resolved":298,"slaCompliancePct":87,"kFloor":20}'::jsonb) ON CONFLICT (node_id, period) DO NOTHING`
  );

  const chSess = (await db.query<{ id: string }>(`INSERT INTO channel.sessions (channel_kind, session_ref, node_id, locale, state, grievance_id) VALUES ('WHATSAPP', 'WA-D144-SAMPLE-001', 'D144', 'hi', 'HANDED_OFF', $1) ON CONFLICT DO NOTHING RETURNING id`, [gNew])).rows[0]?.id;
  if (chSess) {
    await db.query(`INSERT INTO channel.messages (session_id, direction, body_scrubbed, intent) VALUES ($1, 'INBOUND', 'दादरी वार्ड 4 में सुबह से पानी का प्रेशर कम है।', 'FILE_WATER_GRIEVANCE'), ($1, 'OUTBOUND', 'आपकी शिकायत NP-D144-900001 दर्ज हो गई है।', 'RECEIPT_CONFIRMED')`, [chSess]);
  }

  await db.query(`INSERT INTO intel.predictions (grievance_id, model_version, suggested_category, suggested_dept_code, confidence, advisory_only, accepted_by_staff) VALUES ($1, 'np-rules-1', 'WATER_SUPPLY', 'D144_WATER', 0.942, true, true)`, [gNew]);
  const iClust = (await db.query<{ id: string }>(`INSERT INTO intel.clusters (node_id, topic_label, severity, member_count) VALUES ('D144', 'Dadri Feeder Pressure & Valve Leaks', 'HIGH', 2) RETURNING id`)).rows[0]!.id;
  await db.query(`INSERT INTO intel.cluster_members (cluster_id, grievance_id, similarity) VALUES ($1, $2, 0.91), ($1, $3, 0.88) ON CONFLICT DO NOTHING`, [iClust, gNew, gResolved]);

  const actv = (await db.query<{ id: string }>(`INSERT INTO crisis.activations (kind, node_ids, title_en, title_hi, activated_by, status, active_until) VALUES ('HEATWAVE', ARRAY['D144'], 'Summer Peak Water & ORS Shelter Readiness Drill', 'ग्रीष्मकालीन पेयजल एवं ओआरएस राहत तैयारी', $1, 'ENDED', now() - interval '15 days') RETURNING id`, [dmId])).rows[0]!.id;
  await db.query(`INSERT INTO crisis.resource_transfers (activation_id, from_node_id, to_node_id, resource_kind, quantity, status, dispatched_by) VALUES ($1, 'D144', $2, 'Drinking Water Tankers (5000L)', 12, 'DELIVERED', $3)`, [actv, dadriBlk, dmId]);

  await db.query(
    `INSERT INTO integ.sources (code, name, domain, owner_org, url, access, status, connector, provides, notes) VALUES
       ('india_post_pin', 'India Post Official PIN Code API', 'GEOGRAPHY', 'Department of Posts, Govt of India', 'https://api.postalpincode.in/pincode/110001', 'OPEN_API', 'LIVE', 'pincode', 'All Indian PIN codes, Post Offices, Blocks, Districts & States', 'Queried live via /api/v1/public/pincode/:pin'),
       ('ecourts_njdg', 'e-Courts & National Judicial Data Grid', 'JUDICIARY', 'Department of Justice', 'https://njdg.ecourts.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Case status CNR, Cause lists, District pendency', 'Linked via Judiciary Dashboard'),
       ('cpgrams_api', 'DARPG CPGRAMS Public Grievance Sync', 'GOVERNMENT_DIRECTORY', 'DARPG Govt of India', 'https://pgportal.gov.in', 'MOU_REQUIRED', 'READY_NEEDS_CREDENTIALS', 'cpgrams', 'Central Ministry grievance sync', 'Bridged cleanly via Citizen Bridge Packs')
     ON CONFLICT (code) DO NOTHING`
  );

  const brCh = (await db.query<{ id: string }>(`INSERT INTO bridge.official_channels (node_id, office_id, entity_code, channel_kind, address_or_url, source_citation) VALUES ('D144', $1, 'UP_REVENUE', 'CPGRAMS', 'https://pgportal.gov.in', 'DARPG Official Nodal Directory') RETURNING id`, [officeIds[0]])).rows[0]!.id;
  const brPack = (await db.query<{ id: string }>(`INSERT INTO bridge.packs (grievance_id, channel_id, node_id, lang, body_rendered, created_by_kind, created_by_id) VALUES ($1, $2, 'D144', 'en', 'Verified CPGRAMS Escalation Pack: 7-day SLA exceeded on EWS/Income Certificate application with audit trail hash.', 'CITIZEN', $3) RETURNING id`, [gProg, brCh, cit2])).rows[0]!.id;
  await db.query(`INSERT INTO bridge.references (pack_id, grievance_id, node_id, official_reference, submitted_on, submitted_by_kind, statutory_due_on, status) VALUES ($1, $2, 'D144', 'PMOPG/E/2026/0091421', CURRENT_DATE - 3, 'CITIZEN', CURRENT_DATE + 18, 'OPEN')`, [brPack, gProg]);

  // Federation Pod Root & Agg Batch / Hub Roster
  await db.query(`INSERT INTO platform.pod_roots (pod_id, node_id, status) VALUES ('UP-144', 'D144', 'ACTIVE') ON CONFLICT DO NOTHING`);
  const aggBatchId = (await db.query<{ id: string }>(`INSERT INTO agg.batches (period_start, period_end, period_kind, merkle_root, row_count) VALUES (CURRENT_DATE - 1, CURRENT_DATE, 'DAILY', $1, 1) ON CONFLICT DO NOTHING RETURNING id`, [sha256('agg-sample-root')])).rows[0]?.id;
  if (aggBatchId) {
    await db.query(`INSERT INTO agg.cells (batch_id, period_start, period_kind, node_id, entity_code, category, filed_raw, filed_published, resolved_published, overdue_published, escalated_published, avg_resolution_hours, suppressed, leaf_hash) VALUES ($1, CURRENT_DATE - 1, 'DAILY', 'D144', 'D144_WATER', 'STANDARD', 28, 28, 24, 2, 1, 29.4, false, $2) ON CONFLICT DO NOTHING`, [aggBatchId, sha256('agg-leaf-1')]);
  }
  await db.query(`INSERT INTO hub.pod_roster (pod_id, root_node_id, public_key, key_id, status, last_batch_at) VALUES ('UP-144', 'D144', 'ed25519:up144-local-pod-pub', 'd3aced55548738b3', 'ACTIVE', now()) ON CONFLICT DO NOTHING`);

  await db.query('COMMIT');
  console.log('seed-sample-all: comprehensive permutation dataset seeded across all schemas');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  }
  await seedUpgrade0040Samples(db, haveNodes, hmacKey, ring, u);
}

async function seedUpgrade0040Samples(
  db: pg.Client,
  haveNodes: ReadonlySet<string>,
  hmacKey: Buffer,
  ring: KeyRing,
  u: (name: string, alt?: string) => string
): Promise<void> {
  // Repair previously seeded sample dropbox messages if they used an indexed AAD (:1/:2).
  const dropSample = await db.query<{ id: string }>(
    'SELECT id FROM dropbox.reports WHERE receipt_hash = $1 LIMIT 1',
    [sha256(SAMPLE_RECEIPT_SECRETS.dropboxCorr)]
  );
  if (dropSample.rows[0]) {
    const rid = dropSample.rows[0].id;
    const msgs = await db.query<{ id: string; sender_kind: string; body_enc: string }>(
      'SELECT id, sender_kind, body_enc FROM dropbox.messages WHERE report_id = $1 ORDER BY created_at ASC',
      [rid]
    );
    for (let i = 0; i < msgs.rows.length; i++) {
      const m = msgs.rows[i]!;
      try {
        decryptField(ring, m.body_enc, `dropbox.msg:${rid}`);
      } catch {
        const plain =
          m.sender_kind === 'REPORTER'
            ? 'Work order voucher scan numbers attached under state vigilance dossier #SV-09.'
            : 'Whistleblower Cell received disclosure. Independent Vigilance audit initiated; identity protected.';
        await db.query('UPDATE dropbox.messages SET body_enc = $2 WHERE id = $1', [m.id, encryptField(ring, plain, `dropbox.msg:${rid}`)]);
      }
    }
  }

  const done = await db.query('SELECT 1 FROM vault.financial_disclosures LIMIT 1');
  if (done.rowCount) {
    console.log('seed-sample-all: 0040 lifecycle/financial/portal/sunwai samples already present');
    await seedUpgrade0041Samples(db, haveNodes, u);
    await seedUpgrade0042EnterpriseSamples(db, haveNodes, u);
    return;
  }

  const officerId = u('demo_officer', 'governor1');
  const dmId = u('demo_dm', 'governor1');
  const oheadId = u('demo_ohead', 'governor2');
  const integrityId = u('demo_integrity', 'governor2');
  const dadriSub = haveNodes.has('SUB_DADRI') ? 'SUB_DADRI' : haveNodes.has('T_DADRI') ? 'T_DADRI' : 'D144';
  const dadriBlk = haveNodes.has('BLK_DADRI') ? 'BLK_DADRI' : 'D144';

  await db.query('BEGIN');
  try {
    // 1. Enrich Officials Lifecycle, Multi-posting timeline, Declared Financials & Citizen Public Tips
    const offSpecs = [
      {
        uid: officerId, emp: 'EMP-D144-001',
        desEn: 'Tehsildar & Sub-Divisional Grievance Officer', desHi: 'तहसीलदार एवं उप-मंडल शिकायत अधिकारी',
        deptEn: 'Board of Revenue & Tehsil Dadri', deptHi: 'राजस्व बोर्ड एवं तहसील दादरी',
        ec: 'UP_REVENUE', joinDate: '2019-07-12', rating: 4.10,
        prevOffice: 'Jewar Tehsil Assessment Desk', prevFrom: '2022-03-01', prevTo: '2025-03-31',
        fy25: { imm: 4200000, mov: 1350000, liab: 1100000, inc: 1180000, prop: '1 residential flat in Greater Noida West (joint spouse ownership), inherited 0.4 ha farmland in Bulandshahr', biz: 'Spouse: Independent tuition practice (no govt contracts)', ref: 'AIPR/UP-REV/2025-26/4412', st: 'CA_VERIFIED' },
        fy24: { imm: 4000000, mov: 1120000, liab: 1400000, inc: 1090000, prop: '1 under-construction flat in Greater Noida West + inherited farmland', biz: 'None declared', ref: 'AIPR/UP-REV/2024-25/3819', st: 'DECLARED' }
      },
      {
        uid: dmId, emp: 'EMP-D144-002',
        desEn: 'District Magistrate & Collector (GBN)', desHi: 'ज़िलाधिकारी एवं कलेक्टर (गौतम बुद्ध नगर)',
        deptEn: 'District Collectorate Administration', deptHi: 'ज़िला कलेक्ट्रेट प्रशासन',
        ec: 'D144_COLLECTORATE', joinDate: '2016-09-01', rating: 4.75,
        prevOffice: 'Joint Magistrate Varanasi', prevFrom: '2021-06-15', prevTo: '2025-03-25',
        fy25: { imm: 8800000, mov: 2640000, liab: 2200000, inc: 2150000, prop: 'Gomti Nagar Lucknow 1250 sq.ft plot + ancestral home share', biz: 'Zero commercial affiliations declared under AIS Conduct Rules', ref: 'AIS-IPR/2026/UP-0144', st: 'CA_VERIFIED' },
        fy24: { imm: 8500000, mov: 2300000, liab: 2550000, inc: 1980000, prop: 'Gomti Nagar Lucknow residential plot', biz: 'None', ref: 'AIS-IPR/2025/UP-0144', st: 'CA_VERIFIED' }
      },
      {
        uid: oheadId, emp: 'EMP-D144-003',
        desEn: 'Executive Engineer — Jal Nigam & Civic Works', desHi: 'अधिशासी अभियंता — जल निगम एवं सिविल कार्य',
        deptEn: 'UP Jal Nigam & Municipal Water Division', deptHi: 'उ.प्र. जल निगम एवं पेयजल प्रभाग',
        ec: 'D144_WATER', joinDate: '2018-02-19', rating: 3.65,
        prevOffice: 'Meerut Zonal Pumping Maintenance', prevFrom: '2020-08-10', prevTo: '2025-03-20',
        fy25: { imm: 6900000, mov: 2950000, liab: 950000, inc: 1420000, prop: 'Sector Beta-1 Greater Noida duplex + 2 agricultural plots', biz: 'Under CAG property valuation reconciliation for FY 2025-26 addition', ref: 'UPES-APR/2026/891', st: 'CAG_FLAGGED' },
        fy24: { imm: 4400000, mov: 1750000, liab: 1100000, inc: 1340000, prop: 'Sector Beta-1 Greater Noida residence', biz: 'None declared', ref: 'UPES-APR/2025/742', st: 'DECLARED' }
      }
    ];

    let off1Oid = '';
    let off3Oid = '';
    for (const sp of offSpecs) {
      const oid = lookupHash(hmacKey, 'vault:oid', sp.uid).toString('hex');
      if (sp.uid === officerId) off1Oid = oid;
      if (sp.uid === oheadId) off3Oid = oid;

      await db.query(
        `UPDATE vault.officials
            SET employee_code = $2, designation_en = $3, designation_hi = $4,
                department_en = $5, department_hi = $6, entity_code = $7,
                joining_date = $8::date, kpi_citizen_rating = $9
          WHERE oid = $1`,
        [oid, sp.emp, sp.desEn, sp.desHi, sp.deptEn, sp.deptHi, sp.ec, sp.joinDate, sp.rating]
      );
      await db.query(
        `INSERT INTO vault.postings (oid, office_ref, node_id, from_date, to_date, charge_type, order_ref)
         SELECT $1, $2, 'D144', $3::date, $4::date, 'SUBSTANTIVE', 'POST/UP/2021/HIST'
         WHERE NOT EXISTS (SELECT 1 FROM vault.postings WHERE oid = $1 AND office_ref = $2)`,
        [oid, sp.prevOffice, sp.prevFrom, sp.prevTo]
      );
      for (const [fy, fd] of [['2025-26', sp.fy25], ['2024-25', sp.fy24]] as const) {
        await db.query(
          `INSERT INTO vault.financial_disclosures
             (oid, fiscal_year, immovable_assets_inr, movable_assets_inr, liabilities_inr, annual_income_inr,
              property_summary, business_interests, declaration_ref, verification_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (oid, fiscal_year) DO NOTHING`,
          [oid, fy, fd.imm, fd.mov, fd.liab, fd.inc, fd.prop, fd.biz, fd.ref, fd.st]
        );
      }
    }

    if (off1Oid && off3Oid) {
      await db.query(
        `INSERT INTO vault.public_tips (target_kind, target_ref, node_id, category, summary_scrubbed, reporter_alias, media_ids, status, reviewed_by, review_note, receipt_hash)
         VALUES
           ('OFFICIAL', $1, $2, 'UNDECLARED_ASSET', 'Citizen submission enclosing registered sale deed copy showing commercial shop acquired in 2025 omitted from FY 25-26 return.', 'CivicAuditGBN', '[]'::jsonb, 'UNDER_REVIEW', $3, 'Forwarded to CAG & Lokayukta Financial Verification Desk', $4),
           ('OFFICIAL', $5, 'D144', 'COMMENDATION', 'Resident Welfare Association commendation: zero middleman fees during special EWS camp in Dadri.', 'RWA-Sector18', '[]'::jsonb, 'VERIFIED', $3, 'Verified against camp attendance register', $6)`,
        [off3Oid, dadriSub, integrityId, sha256('sample-tip-01'), off1Oid, sha256('sample-tip-02')]
      );
    }

    // 2. Works Contractors Metadata & Govt Portal Synced Contracts (GeM / e-GramSwaraj / PMGSY)
    await db.query(
      `UPDATE works.contractors
          SET registration_no = COALESCE(registration_no, 'REG-UPPWD-' || substr(id::text, 1, 6)),
              cin_gst_masked = COALESCE(cin_gst_masked, '09AAAC****1Z5'),
              primary_node_id = COALESCE(primary_node_id, 'D144')`
    );
    await db.query(
      `UPDATE works.contracts
          SET source_portal = COALESCE(source_portal, CASE WHEN contract_number LIKE 'JAL%' THEN 'GEM_CPP' WHEN contract_number LIKE 'SLR%' THEN 'EGRAMSWARAJ' ELSE 'STATE_PWD' END),
              source_url = COALESCE(source_url, 'https://etender.up.nic.in'),
              last_synced_at = COALESCE(last_synced_at, now())`
    );
    await db.query(
      `INSERT INTO works.portal_sync_runs (portal_code, node_id, records_upserted, status, source_url, synced_by)
       VALUES ('EGRAMSWARAJ,PMGSY_OMMAS,GEM_CPP,STATE_PWD', 'D144', 5, 'COMPLETED', 'https://egramswaraj.gov.in', $1)`,
      [dmId]
    );

    // 3. Citizen-Opened Community Poll (GPS-verified) & Jan Sunwai Requests to Specific Dept/Ministry
    await db.query(
      `INSERT INTO poll.polls
         (node_id, publisher_class, title_en, title_hi, questions, closes_at, neutrality_ok, status, created_by_kind, created_by_ref, area_gps_lat, area_gps_lng, location_source)
       VALUES
         ($1, 'SYSTEM', 'Citizen Poll: Evening LED Lighting & CCTV Camera Locations in Dadri Ward', 'नागरिक सर्वेक्षण: दादरी वार्ड में शाम की एलईडी लाइट व सीसीटीवी स्थान',
          $2, now() + interval '20 days', true, 'OPEN', 'CITIZEN', 'cit:sample-aarav', 28.5506, 77.5535, 'GPS')`,
      [
        dadriSub,
        JSON.stringify([{
          id: 'q1',
          qEn: 'Which stretch urgently needs solar high-mast lights + CCTV first?',
          qHi: 'सबसे पहले किस मार्ग पर सोलर लाइट व सीसीटीवी लगना चाहिए?',
          optionsEn: ['Railway Road Approach', 'Girls School Junction', 'Main Mandi Chowk'],
          optionsHi: ['रेलवे रोड मार्ग', 'बालिका विद्यालय चौराहा', 'मुख्य मंडी चौक']
        }])
      ]
    );

    const waterEntId = (await db.query<{ id: string }>(`SELECT id FROM org.entities WHERE canonical_code = 'D144_WATER' LIMIT 1`)).rows[0]?.id ?? null;
    const pwdEntId = (await db.query<{ id: string }>(`SELECT id FROM org.entities WHERE canonical_code = 'D144_PWD' LIMIT 1`)).rows[0]?.id ?? null;
    const hr1 = (
      await db.query<{ id: string }>(
        `INSERT INTO forum.hearing_requests (node_id, entity_id, department_name, title_en, title_hi, topic, proposed_place, preferred_window, created_by_ref, status)
         VALUES
           ($1, $2, 'Jal Nigam & Municipal Water Supply', 'Ward 4 Morning Pipeline Pressure & Valve Leak Jan Sunwai', 'वार्ड 4 पेयजल प्रेशर एवं वाल्व लीकेज जन सुनवाई',
            'Residents across 6 lanes request Executive Engineer Jal Nigam to inspect low pressure and schedule valve replacement.', 'Dadri Tehsil Open Lawn', 'Next Saturday 11:00 AM', 'cit:sample-priya', 'REQUESTED'),
           ($3, $4, 'Public Works Department (PWD)', 'Village Approach Road & Storm Culvert Drainage Jan Sunwai', 'ग्राम संपर्क मार्ग व नाला जल निकासी जन सुनवाई',
            'Badalpur & Dadri Block gram sabhas request PWD Executive Engineer field hearing before monsoon drains choke.', 'Dadri Block Panchayat Bhawan', 'Wednesday 10:30 AM', 'cit:sample-aarav', 'REQUESTED')
         RETURNING id`,
        [dadriSub, waterEntId, dadriBlk, pwdEntId]
      )
    ).rows;
    if (hr1[0]) {
      for (let i = 0; i < 14; i++) {
        await db.query(`INSERT INTO forum.hearing_request_supports (request_id, person_ref) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [hr1[0].id, `cit:sup-${i}`]);
      }
    }
    if (hr1[1]) {
      for (let i = 0; i < 9; i++) {
        await db.query(`INSERT INTO forum.hearing_request_supports (request_id, person_ref) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [hr1[1].id, `cit:sup-${i}`]);
      }
    }

    await db.query('COMMIT');
    console.log('seed-sample-all: 0040 lifecycle, financial disclosures, public tips, portal works, GPS poll & Jan Sunwai requests seeded');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  }
  await seedUpgrade0041Samples(db, haveNodes, u);
  await seedUpgrade0042EnterpriseSamples(db, haveNodes, u);
}

/**
 * Seeds 0041 upgrade entities idempotently:
 *   1. `demo_superadmin` (password-only, `mfa_exempt = true`, full `SUPER_ADMIN` at `IN`)
 *   2. Multi-tier Pod Hierarchy (National `IN-NAT` -> State Pods -> District & City Pods)
 *   3. BYO Local SLM / LLM / ASR presets (Ollama, vLLM, Local Whisper) + workload bindings
 */
async function seedUpgrade0041Samples(
  db: pg.Client,
  haveNodes: ReadonlySet<string>,
  u: (name: string, alt?: string) => string
): Promise<void> {
  await db.query('BEGIN');
  try {
    // 1. Demo Super Admin account (no 2FA required)
    const saPass = await hashPassword('SuperAdmin@Nagrik2026!');
    const existingSa = await db.query<{ id: string }>('SELECT id FROM iam.users WHERE username = $1', ['demo_superadmin']);
    let saId = existingSa.rows[0]?.id;
    if (!saId) {
      const ins = await db.query<{ id: string }>(
        `INSERT INTO iam.users
           (username, display_name, preferred_locale, password_hash, must_change_password, mfa_exempt, status)
         VALUES ('demo_superadmin', 'Super Administrator (All-India)', 'en', $1, false, true, 'ACTIVE')
         RETURNING id`,
        [saPass]
      );
      saId = ins.rows[0]!.id;
    } else {
      await db.query(
        `UPDATE iam.users SET password_hash = $2, must_change_password = false, mfa_exempt = true, status = 'ACTIVE' WHERE id = $1`,
        [saId, saPass]
      );
    }
    const grantor = u('governor1', saId);
    for (const roleCode of ['SUPER_ADMIN', 'REALM_GOVERNOR', 'PLATFORM_OPERATOR'] as const) {
      const hasRole = await db.query(
        'SELECT 1 FROM iam.role_assignments WHERE user_id = $1 AND role = $2 AND node_id = $3 AND revoked_at IS NULL',
        [saId, roleCode, 'IN']
      );
      if (!hasRole.rowCount) {
        await db.query(
          `INSERT INTO iam.role_assignments (user_id, role, node_id, granted_by) VALUES ($1,$2,'IN',$3)`,
          [saId, roleCode, grantor]
        );
      }
    }

    // 2. City, District, State & National Federation Pod Hierarchy
    const podDefs: Array<{
      podId: string; nodeId: string; tier: 'NATIONAL' | 'STATE' | 'DISTRICT' | 'CITY';
      parentPod: string | null; nameEn: string; nameHi: string;
    }> = [
      { podId: 'IN-NAT', nodeId: 'IN', tier: 'NATIONAL', parentPod: null, nameEn: 'National Civic Hub (All India)', nameHi: 'राष्ट्रीय नागरिक हब (भारत)' },
      { podId: 'STATE-UP', nodeId: 'UP', tier: 'STATE', parentPod: 'IN-NAT', nameEn: 'Uttar Pradesh State Pod', nameHi: 'उत्तर प्रदेश राज्य पॉड' },
      { podId: 'STATE-MH', nodeId: haveNodes.has('ST_MH') ? 'ST_MH' : 'MH', tier: 'STATE', parentPod: 'IN-NAT', nameEn: 'Maharashtra State Pod', nameHi: 'महाराष्ट्र राज्य पॉड' },
      { podId: 'STATE-KA', nodeId: haveNodes.has('ST_KA') ? 'ST_KA' : 'KA', tier: 'STATE', parentPod: 'IN-NAT', nameEn: 'Karnataka State Pod', nameHi: 'कर्नाटक राज्य पॉड' },
      { podId: 'STATE-DL', nodeId: haveNodes.has('UT_DL') ? 'UT_DL' : 'DL', tier: 'STATE', parentPod: 'IN-NAT', nameEn: 'NCT Delhi Pod', nameHi: 'राष्ट्रीय राजधानी क्षेत्र दिल्ली पॉड' },
      { podId: 'UP-144', nodeId: 'D144', tier: 'DISTRICT', parentPod: 'STATE-UP', nameEn: 'Gautam Buddh Nagar District Pod', nameHi: 'गौतम बुद्ध नगर ज़िला पॉड' },
      { podId: 'CITY-NOIDA', nodeId: 'AUTH_NOIDA', tier: 'CITY', parentPod: 'UP-144', nameEn: 'Noida Authority City Pod', nameHi: 'नोएडा प्राधिकरण सिटी पॉड' },
      { podId: 'CITY-GNIDA', nodeId: 'AUTH_GNIDA', tier: 'CITY', parentPod: 'UP-144', nameEn: 'Greater Noida City Pod', nameHi: 'ग्रेटर नोएडा सिटी पॉड' },
      { podId: 'CITY-DADRI', nodeId: haveNodes.has('SUB_DADRI') ? 'SUB_DADRI' : 'T_DADRI', tier: 'CITY', parentPod: 'UP-144', nameEn: 'Dadri Municipal / Tehsil City Pod', nameHi: 'दादरी नगर/तहसील सिटी पॉड' },
      { podId: 'CITY-LKO', nodeId: 'D_UP_LUCKNOW', tier: 'CITY', parentPod: 'STATE-UP', nameEn: 'Lucknow Municipal City Pod', nameHi: 'लखनऊ नगर सिटी पॉड' },
      { podId: 'CITY-MUMBAI', nodeId: 'D_ST_MH_MUMBAI_CITY', tier: 'CITY', parentPod: 'STATE-MH', nameEn: 'Mumbai BMC City Pod', nameHi: 'मुंबई महानगर सिटी पॉड' },
      { podId: 'CITY-BLR', nodeId: 'D_ST_KA_BENGALURU_URBAN', tier: 'CITY', parentPod: 'STATE-KA', nameEn: 'Bengaluru BBMP City Pod', nameHi: 'बेंगलुरु सिटी पॉड' },
      { podId: 'CITY-DELHI', nodeId: 'D_UT_DL_CENTRAL_DELHI', tier: 'CITY', parentPod: 'STATE-DL', nameEn: 'Central / New Delhi City Pod', nameHi: 'नई दिल्ली सिटी पॉड' }
    ];

    const seededPods = new Set<string>();
    for (const p of podDefs) {
      if (!haveNodes.has(p.nodeId)) continue;
      const safeParent = p.parentPod && seededPods.has(p.parentPod) ? p.parentPod : null;
      await db.query(
        `INSERT INTO platform.pod_roots (pod_id, node_id, pod_tier, parent_pod_id, display_name_en, display_name_hi, public_key, status)
         VALUES ($1,$2,$3,$4,$5,$6,'ed25519:np-pod-pub','ACTIVE')
         ON CONFLICT (pod_id) DO UPDATE
           SET pod_tier = EXCLUDED.pod_tier,
               parent_pod_id = EXCLUDED.parent_pod_id,
               display_name_en = EXCLUDED.display_name_en,
               display_name_hi = EXCLUDED.display_name_hi`,
        [p.podId, p.nodeId, p.tier, safeParent, p.nameEn, p.nameHi]
      );
      await db.query(
        `INSERT INTO hub.pod_roster (pod_id, root_node_id, pod_tier, parent_pod_id, public_key, key_id, status, last_batch_at)
         VALUES ($1,$2,$3,$4,'ed25519:np-pod-pub','d3aced55548738b3','ACTIVE',now())
         ON CONFLICT (pod_id) DO UPDATE
           SET pod_tier = EXCLUDED.pod_tier,
               parent_pod_id = EXCLUDED.parent_pod_id`,
        [p.podId, p.nodeId, p.tier, safeParent]
      );
      seededPods.add(p.podId);
    }

    // 3. Seed BYO Local SLM / LLM / ASR provider presets & national workload defaults
    await db.query(
      `INSERT INTO ai.providers
         (code, name, model_class, protocol, endpoint, model, hosted_in_india, key_env, enabled, is_local, runtime_kind, workload_tags, description)
       VALUES
         ('local_slm_ollama', 'Local Ollama SLM (Qwen 2.5 3B)', 'SLM', 'OPENAI_COMPATIBLE', 'http://host.docker.internal:11434/v1', 'qwen2.5:3b', true, NULL, true, true, 'OLLAMA',
          '["intake.classify","voice.conversation","triage.route"]'::jsonb,
          'Lightweight local SLM for fast voice Q&A, department classification & triage on citizen edge/pod server'),
         ('local_llm_vllm', 'Local vLLM / Llama-3.1 8B', 'LLM', 'OPENAI_COMPATIBLE', 'http://host.docker.internal:8000/v1', 'meta-llama/Llama-3.1-8B-Instruct', true, NULL, true, true, 'VLLM',
          '["case.summarise","dashboard.narrate","work.audit_summary","legal.aid_assist"]'::jsonb,
          'Local high-accuracy 8B LLM for audit summaries, legal aid & grievance synthesis'),
         ('local_whisper_asr', 'Local Faster-Whisper ASR (HI/EN)', 'ASR', 'OPENAI_COMPATIBLE', 'http://host.docker.internal:8001/v1', 'Systran/faster-whisper-small', true, NULL, true, true, 'WHISPER_LOCAL',
          '["voice.transcribe"]'::jsonb,
          'Self-hosted speech-to-text model for Hindi, English & Hinglish citizen audio')
       ON CONFLICT (code) DO NOTHING`
    );

    for (const feat of ['intake.classify', 'case.summarise', 'dashboard.narrate', 'voice.conversation', 'triage.route', 'work.audit_summary', 'legal.aid_assist']) {
      await db.query(
        `INSERT INTO ai.bindings (node_id, feature, provider_code, fallback_code, max_output_tokens)
         VALUES ('IN', $1, 'local_rules', 'local_rules', 500)
         ON CONFLICT (node_id, feature) DO NOTHING`,
        [feat]
      );
    }

    await db.query('COMMIT');
    console.log('seed-sample-all: 0041 demo_superadmin (no 2FA), City/State/National pods & local SLM/LLM presets ready');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  }
}

/**
 * Seeds sample operational records for 0042–0043 enterprise governance,
 * HR/vacancies, policy simulation, retention holds, MDM, workflow, form builder,
 * JIT register, multi-channel notifications, and AI architecture DFDs.
 */
async function seedUpgrade0042EnterpriseSamples(
  db: pg.Client,
  haveNodes: ReadonlySet<string>,
  u: (name: string, alt?: string) => string
): Promise<void> {
  const noidaNode = haveNodes.has('CITY_NOIDA') ? 'CITY_NOIDA' : haveNodes.has('AUTH_NOIDA') ? 'AUTH_NOIDA' : 'D144';
  const superId = u('demo_superadmin', 'operator1');
  const dmId = u('demo_dm', superId);
  const dpoId = u('demo_dpo', superId);
  const offId = u('demo_officer', dmId);

  await db.query('BEGIN');
  try {
    // 1. Recruitment Vacancies (clearly distinct Sanctioned vs Actual vs Advertised)
    const vacExist = await db.query('SELECT 1 FROM registry.vacancies LIMIT 1');
    if (!vacExist.rowCount) {
      await db.query(
        `INSERT INTO registry.vacancies
           (node_id, title_en, title_hi, designation, department_name, ministry_name, category,
            sanctioned_posts, actual_vacancies, advertised_posts, announcement_no, closes_at, stage, created_by)
         VALUES
           ('D144', 'Junior Engineer (Water Supply & Sewerage)', 'कनिष्ठ अभियंता (जल आपूर्ति)', 'Junior Engineer (Civil)', 'Public Health Engineering Department', 'Urban Development', 'DIRECT', 42, 14, 10, 'GBN-REC-2026-01', CURRENT_DATE + 25, 'APPLICATION', $1),
           ('D144', 'Sanitary & Revenue Inspector Cadre', 'स्वच्छता एवं राजस्व निरीक्षक', 'Revenue & Sanitary Inspector', 'Noida Authority & Municipal Health', 'Local Bodies', 'DIRECT', 28, 8, 6, 'GBN-REC-2026-02', CURRENT_DATE + 15, 'EXAMINATION', $1),
           ('UP', 'District Social Audit Coordinator', 'जिला सामाजिक अंकेक्षण समन्वयक', 'Social Audit Officer', 'Panchayati Raj Department', 'Rural Development', 'DEPUTATION', 75, 19, 12, 'UPPSC-2026-114', CURRENT_DATE + 40, 'ANNOUNCED', $1)`,
        [superId]
      );
    }

    // 2. Governance Registry Instruments & Versions
    await db.query(
      `INSERT INTO gov.registry_items
         (node_id, item_kind, code, title_en, title_hi, summary, department_name, applicable_levels, status, review_date, created_by, approved_by)
       VALUES
         ('IN', 'POLICY', 'NP-DPDP-2026', 'Digital Personal Data Retention & Crypto-Shredding Standard', 'डिजिटल डेटा धारण एवं क्रिप्टो-श्रेडिंग मानक', 'Establishes 365-day retention schedules, legal holds, and dual-control DPO disposal approvals.', 'Electronics & Information Technology', ARRAY['NATIONAL','STATE','UNION_TERRITORY','DISTRICT','CITY']::text[], 'ACTIVE', CURRENT_DATE + 180, $1, $1),
         ('UP', 'ORDER', 'UP-SLA-ORD-14', 'Citizen Charter 15-Day Water & Sanitation SLA Directive', 'नागरिक चार्टर 15-दिवसीय जल एवं स्वच्छता समय-सीमा आदेश', 'Mandates geofenced photo verification and strict escalation ladders across all urban & rural ULBs.', 'Urban Development & Panchayati Raj', ARRAY['STATE','DISTRICT','CITY']::text[], 'ACTIVE', CURRENT_DATE + 90, $1, $1)
       ON CONFLICT (code) DO NOTHING`,
      [superId]
    );

    // 3. Policy Simulator Scenarios (comparing alternative policies + projected vs actual)
    const simExist = await db.query('SELECT 1 FROM platform.simulations LIMIT 1');
    if (!simExist.rowCount) {
      await db.query(
        `INSERT INTO platform.simulations
           (node_id, title, cr_kind, payload, objectives, stakeholders, financial_impact_inr, feasibility_score, risk_level, timeline_days, projected_outcomes, actual_outcomes, status, created_by, approved_by)
         VALUES
           ('D144', 'Enable Dedicated Business & MSME Fast-Track Desk', 'MODULE_SETTING', '{"moduleId":"business","state":"ENABLED"}'::jsonb, 'Isolate GST, factory & industrial estate NOCs under a 15-day statutory SLA.', ARRAY['MSME Traders','District Industries Centre','Taxation'], 450000, 92.5, 'LOW', 14, '{"slaComplianceTargetPct":90,"expectedMonthlyCases":250}'::jsonb, '{"observedSlaPct":88,"actualMonthlyCases":218}'::jsonb, 'IMPLEMENTED', $1, $1),
           ('D144', 'Escalate Ground Audit Window & Geotag Radius Tighten', 'FEATURE_SETTING', '{"featureCode":"audit_ground.tasks","state":"ENABLED"}'::jsonb, 'Enforce strict GPS-locked photo/video evidence within 25km geofence for all PMGSY/PWD contracts.', ARRAY['District Magistrate','Citizens','PWD Engineers'], 120000, 84.0, 'MEDIUM', 30, '{"fraudReductionPct":40}'::jsonb, NULL, 'REVIEWED', $1, NULL)`,
        [superId]
      );
    }

    // 4. Retention Items (Due item + Legal Hold item so UI & DPO workflows work immediately)
    const grIds = await db.query<{ id: string }>('SELECT id FROM intake.grievances WHERE node_id = $1 LIMIT 2', ['D144']);
    if (grIds.rows[0]) {
      await db.query(
        `INSERT INTO consent.retention_items (entity_kind, entity_id, node_id, due_at, classification, legal_basis, owner_user_id, disposal_status)
         VALUES ('GRIEVANCE', $1, 'D144', now() - interval '2 days', 'STANDARD', 'DPDP Act 2023 s.8(7)', $2, 'REVIEW_DUE')
         ON CONFLICT (entity_kind, entity_id) DO NOTHING`,
        [grIds.rows[0].id, dmId]
      );
    }
    if (grIds.rows[1]) {
      await db.query(
        `INSERT INTO consent.retention_items (entity_kind, entity_id, node_id, due_at, classification, legal_basis, owner_user_id, legal_hold, legal_hold_reason, legal_hold_by, legal_hold_at, disposal_status)
         VALUES ('GRIEVANCE', $1, 'D144', now() + interval '30 days', 'LEGAL_EVIDENCE', 'Pending Lokayukta Inquiry #44/2026', $2, true, 'Lokayukta evidence preservation order', $3, now(), 'LEGAL_HOLD')
         ON CONFLICT (entity_kind, entity_id) DO NOTHING`,
        [grIds.rows[1].id, dmId, dpoId]
      );
    }

    // 5. Master Data Management (MDM), Workflows & Configurable Form Builder samples
    await db.query(
      `INSERT INTO platform.mdm_records (domain, canonical_key, name_en, name_hi, ownership, owner_node_id, quality_score, created_by, approved_by)
       VALUES
         ('MINISTRY', 'MIN_URBAN_DEV', 'Ministry of Housing & Urban Affairs', 'आवासन एवं शहरी कार्य मंत्रालय', 'GLOBAL', 'IN', 100, $1, $1),
         ('DEPARTMENT', 'DEPT_JAL_SHAKTI_UP', 'Uttar Pradesh Jal Nigam / Water Supply', 'उत्तर प्रदेश जल निगम / पेयजल विभाग', 'GLOBAL', 'UP', 98, $1, $1),
         ('CITY', 'CITY_NOIDA', 'Noida Municipal & Industrial Area', 'नोएडा नगरीय एवं औद्योगिक क्षेत्र', 'POD_LOCAL', $2, 96, $1, $1)
       ON CONFLICT (domain, canonical_key) DO NOTHING`,
      [superId, noidaNode]
    );

    await db.query(
      `INSERT INTO platform.workflow_definitions (code, version, name_en, name_hi, module_id, node_id, trigger_event, nodes_json, edges_json, sla_hours, validation_ok, status, owner_id, approved_by, effective_at)
       VALUES
         ('GRIEVANCE_SLA_ESCALATION', 1, 'Standard 3-Tier Grievance Escalation', 'मानक त्रि-स्तरीय शिकायत एस्केलेशन', 'intake', 'IN', 'ON_SUBMIT',
          '[{"id":"start","label":"Filed","kind":"START"},{"id":"officer","label":"Desk Officer Review","kind":"APPROVAL","role":"OFFICER"},{"id":"head","label":"Department Head Escalation","kind":"ESCALATION","role":"DEPARTMENT_HEAD"},{"id":"end","label":"Resolved & Confirmed","kind":"END"}]'::jsonb,
          '[{"from":"start","to":"officer"},{"from":"officer","to":"head","condition":"sla_breached"},{"from":"officer","to":"end","condition":"resolved"},{"from":"head","to":"end"}]'::jsonb,
          120, true, 'ACTIVE', $1, $1, now())
       ON CONFLICT (code, version) DO NOTHING`,
      [superId]
    );

    await db.query(
      `INSERT INTO platform.form_definitions (code, version, name_en, name_hi, module_id, node_id, pod_tier, fields_json, retention_classification, status, owner_id, approved_by)
       VALUES
         ('CIVIC_WATER_SERVICE_FORM', 1, 'Urban Water Supply & Pipeline Fault Form', 'शहरी पेयजल एवं पाइपलाइन दोष प्रपत्र', 'intake', 'IN', 'NATIONAL',
          '[{"key":"localityName","labelEn":"Ward / Sector / Locality","labelHi":"वार्ड / सेक्टर","type":"TEXT","required":true},{"key":"faultSeverity","labelEn":"Leak Severity","labelHi":"रिसाव स्तर","type":"DROPDOWN","required":true,"options":["MINOR","BURST_MAIN","CONTAMINATION"]},{"key":"preferredDate","labelEn":"Inspection Date","labelHi":"निरीक्षण तिथि","type":"DATE","required":false}]'::jsonb,
          'STANDARD', 'ACTIVE', $1, $1)
       ON CONFLICT (code, node_id, version) DO NOTHING`,
      [superId]
    );

    // 6. Access Approval Register & In-App Notification sample
    const regExist = await db.query('SELECT 1 FROM iam.access_approval_register LIMIT 1');
    if (!regExist.rowCount) {
      await db.query(
        `INSERT INTO iam.access_approval_register
           (event_kind, requester_id, target_user_id, permissions_summary, justification, approver_id, approver_name, approver_designation, approval_status, node_id)
         VALUES
           ('ROLE_GRANT', $1, $2, 'DISTRICT_MAGISTRATE on D144', 'Designated District Magistrate assignment for Gautam Buddh Nagar governance', $1, 'Super Admin', 'Root Platform Administrator', 'APPROVED', 'D144'),
           ('ROLE_GRANT', $1, $3, 'OFFICER on D144', 'Field Water & Infrastructure Desk Officer appointment', $2, 'District Magistrate GBN', 'District Magistrate', 'APPROVED', 'D144')`,
        [superId, dmId, offId]
      );
    }

    const inAppExist = await db.query('SELECT 1 FROM notify.in_app_messages LIMIT 1');
    if (!inAppExist.rowCount) {
      await db.query(
        `INSERT INTO notify.in_app_messages (recipient_kind, recipient_id, node_id, category, title_en, title_hi, body_en, body_hi, link_hash, priority)
         VALUES
           ('STAFF', $1, 'IN', 'GOVERNANCE', 'Enterprise Governance Console Ready', 'एंटरप्राइज शासन कंसोल तैयार है', 'Multi-tier City/State/UT/National PODs, JIT Access, MDM & AI Architecture Drift Scanner are online.', 'मल्टी-टियर पॉड, JIT पहुँच, MDM और AI आर्किटेक्चर स्कैनर सक्रिय हैं।', '#/analytics', 'NORMAL')`,
        [superId]
      );
    }

    // 7. Visual DFD & Scheduled BI Report samples
    await db.query(
      `INSERT INTO ai.data_flow_diagrams (code, title_en, title_hi, module_id, nodes_json, edges_json, created_by)
       VALUES
         ('DFD-CIVIC-GRIEVANCE-FLOW', 'End-to-End Grievance -> Case -> Accountability -> Audit Data Flow', 'शिकायत से ऑडिट बही डेटा प्रवाह', 'intake',
          '[{"id":"u1","kind":"USER","label":"Citizen / Voice Assistant","x":40,"y":120},{"id":"m1","kind":"API","label":"POST /api/v1/intake/grievances","x":240,"y":120},{"id":"w1","kind":"WORKFLOW","label":"Workflow Engine & SLA","x":460,"y":60},{"id":"d1","kind":"DATABASE","label":"intake.grievances + audit_outbox","x":460,"y":200},{"id":"n1","kind":"NOTIFICATION","label":"Multi-Channel Notify","x":680,"y":60},{"id":"a1","kind":"AUDIT","label":"Immutable audit.ledger","x":680,"y":200}]'::jsonb,
          '[{"source":"u1","destination":"m1","dataExchanged":"Geo-tagged Grievance + Media","trigger":"SUBMIT","action":"VALIDATE_SCRUB","authMethod":"CITIZEN_COOKIE_POW","authorization":"PUBLIC_LEGO","classification":"PERSONAL","failureMode":"NP-VAL-0001 / Rate Limit","auditRequired":true},{"source":"m1","destination":"w1","dataExchanged":"New Case Event","trigger":"ON_CREATE","action":"ASSIGN_SLA","authMethod":"INTERNAL","authorization":"MODULE_POOL","classification":"INTERNAL","failureMode":"Fallback to default SLA","auditRequired":true},{"source":"m1","destination":"d1","dataExchanged":"Encrypted PII & Scrubbed Summary","trigger":"TX_COMMIT","action":"INSERT_OUTBOX","authMethod":"LEAST_PRIVILEGE_POOL","authorization":"np_intake_rw","classification":"RESTRICTED","failureMode":"TX Rollback","auditRequired":true},{"source":"d1","destination":"a1","dataExchanged":"SHA-256 Hash-Chained Event","trigger":"RELAY_WORKER","action":"APPEND_LEDGER","authMethod":"np_audit_relay","authorization":"APPEND_ONLY","classification":"RESTRICTED","failureMode":"Retry next tick","auditRequired":true}]'::jsonb,
          $1)
       ON CONFLICT (code) DO NOTHING`,
      [superId]
    );

    const schedExist = await db.query('SELECT 1 FROM agg.scheduled_reports LIMIT 1');
    if (!schedExist.rowCount) {
      await db.query(
        `INSERT INTO agg.scheduled_reports (node_id, title, report_kind, format, frequency, created_by)
         VALUES ('IN', 'National Weekly SLA & Vacancy Rollup', 'EXECUTIVE_SUMMARY', 'XLSX', 'WEEKLY', $1)`,
        [superId]
      );
    }

    await db.query('COMMIT');
    console.log('seed-sample-all: 0042-0043 enterprise governance, vacancies, simulations, MDM, workflows & DFDs ready');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  }
}
