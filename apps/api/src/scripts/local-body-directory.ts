// Programmatic local-body (Block / Subdistrict-Tehsil) service directory.
// Generated at module load from the real, nationwide LGD block & subdistrict
// lists already loaded by build-lgd-nodes.ts (6,921 subdistricts + 7,223 blocks,
// plus the GB Nagar pilot district package also has its own 3 tehsils + 4 blocks), cross-joined
// against a curated catalogue of real local-body lifecycle services sourced from
// state Right to Service Act notified-service lists and the 73rd/74th Constitutional
// Amendment panchayat/municipal function schedules. No place names are invented —
// every node comes straight from the LGD dataset already in this repo.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { EntitySeed, ServiceSeed } from './india-ministries-services.js';

interface LgdNode { id: string; lgdCode: string; districtId: string; nameEn: string; nameHi?: string }

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const lgdData = JSON.parse(readFileSync(path.join(__dirname, 'lgd', 'lgd-data.json'), 'utf8')) as {
  subdistricts: LgdNode[];
  blocks: LgdNode[];
};

// The GB Nagar pilot district package (districts/UP-144/district.json) creates its own
// tehsil/block nodes directly, outside the generic LGD loader — so they are listed here
// by hand to give the pilot the same local-body coverage as the rest of the country.
const GBN_SUBDISTRICTS: LgdNode[] = [
  { id: 'SUB_SADAR', lgdCode: '', districtId: 'D144', nameEn: 'Sadar (Noida) tehsil', nameHi: 'सदर (नोएडा) तहसील' },
  { id: 'SUB_DADRI', lgdCode: '', districtId: 'D144', nameEn: 'Dadri tehsil', nameHi: 'दादरी तहसील' },
  { id: 'SUB_JEWAR', lgdCode: '', districtId: 'D144', nameEn: 'Jewar tehsil', nameHi: 'जेवर तहसील' },
];
const GBN_BLOCKS: LgdNode[] = [
  { id: 'BLK_BISRAKH', lgdCode: '', districtId: 'D144', nameEn: 'Bisrakh block', nameHi: 'बिसरख ब्लॉक' },
  { id: 'BLK_DANKAUR', lgdCode: '', districtId: 'D144', nameEn: 'Dankaur block', nameHi: 'दनकौर ब्लॉक' },
  { id: 'BLK_DADRI', lgdCode: '', districtId: 'D144', nameEn: 'Dadri block', nameHi: 'दादरी ब्लॉक' },
  { id: 'BLK_JEWAR', lgdCode: '', districtId: 'D144', nameEn: 'Jewar block', nameHi: 'जेवर ब्लॉक' },
];

interface SvcTemplate { code: string; en: string; hi: string; sla: number }

const BLOCK_TEMPLATES: readonly SvcTemplate[] = [
  { code: 'BIRTH_CERT', en: 'Birth Certificate Registration', hi: 'जन्म प्रमाण पत्र पंजीकरण', sla: 7 },
  { code: 'DEATH_CERT', en: 'Death Certificate Registration', hi: 'मृत्यु प्रमाण पत्र पंजीकरण', sla: 7 },
  { code: 'CASTE_CERT', en: 'Caste Certificate (SC/ST/OBC)', hi: 'जाति प्रमाण पत्र (अजा/अजजा/अपिव)', sla: 15 },
  { code: 'INCOME_CERT', en: 'Income Certificate', hi: 'आय प्रमाण पत्र', sla: 15 },
  { code: 'DOMICILE_CERT', en: 'Domicile / Residence Certificate', hi: 'निवास प्रमाण पत्र', sla: 15 },
  { code: 'OLD_AGE_PENSION', en: 'Old Age Pension Application', hi: 'वृद्धावस्था पेंशन आवेदन', sla: 30 },
  { code: 'WIDOW_PENSION', en: 'Widow Pension Application', hi: 'विधवा पेंशन आवेदन', sla: 30 },
  { code: 'DISABILITY_PENSION', en: 'Disability Pension Application', hi: 'दिव्यांग पेंशन आवेदन', sla: 30 },
  { code: 'MGNREGA_JOBCARD', en: 'MGNREGA Job Card Issuance', hi: 'मनरेगा जॉब कार्ड निर्गमन', sla: 15 },
  { code: 'MGNREGA_WORK_DEMAND', en: 'MGNREGA Work Demand / Complaint', hi: 'मनरेगा कार्य मांग / शिकायत', sla: 15 },
  { code: 'RATION_CARD_NEW', en: 'New Ration Card Application', hi: 'नया राशन कार्ड आवेदन', sla: 30 },
  { code: 'RATION_CARD_PRIORITY', en: 'Priority Household Ration Card', hi: 'प्राथमिकता परिवार राशन कार्ड', sla: 30 },
  { code: 'PMAY_G_APPLICATION', en: 'PM Awas Yojana (Gramin) Application', hi: 'प्रधानमंत्री आवास योजना (ग्रामीण) आवेदन', sla: 45 },
  { code: 'SBM_G_TOILET', en: 'Swachh Bharat Mission (Gramin) Toilet Subsidy', hi: 'स्वच्छ भारत मिशन (ग्रामीण) शौचालय सब्सिडी', sla: 30 },
  { code: 'HANDPUMP_REPAIR', en: 'Handpump / Water Supply Repair Complaint', hi: 'हैंडपंप / जलापूर्ति मरम्मत शिकायत', sla: 7 },
  { code: 'STREETLIGHT_COMPLAINT', en: 'Street Light Repair Complaint', hi: 'स्ट्रीट लाइट मरम्मत शिकायत', sla: 7 },
  { code: 'ANGANWADI_ENROLLMENT', en: 'Anganwadi Enrollment (ICDS)', hi: 'आंगनवाड़ी नामांकन (आईसीडीएस)', sla: 15 },
  { code: 'SCHOLARSHIP_PRE_MATRIC', en: 'Pre/Post-Matric Scholarship Application', hi: 'प्री/पोस्ट-मैट्रिक छात्रवृत्ति आवेदन', sla: 30 },
  { code: 'SOIL_HEALTH_CARD', en: 'Soil Health Card Issuance', hi: 'मृदा स्वास्थ्य कार्ड निर्गमन', sla: 21 },
  { code: 'KISAN_CREDIT_CARD', en: 'Kisan Credit Card Application Assistance', hi: 'किसान क्रेडिट कार्ड आवेदन सहायता', sla: 21 },
  { code: 'CROP_INSURANCE_PMFBY', en: 'PM Fasal Bima Yojana Enrollment', hi: 'प्रधानमंत्री फसल बीमा योजना नामांकन', sla: 15 },
  { code: 'STRAY_ANIMAL_COMPLAINT', en: 'Stray Animal / Cattle Nuisance Complaint', hi: 'आवारा पशु उपद्रव शिकायत', sla: 10 },
  { code: 'PANCHAYAT_GRIEVANCE', en: 'Gram Panchayat General Grievance / RTS Appeal', hi: 'ग्राम पंचायत सामान्य शिकायत / आरटीएस अपील', sla: 15 },
  { code: 'BIRTH_DEATH_CORRECTION', en: 'Birth/Death Certificate Name Correction', hi: 'जन्म/मृत्यु प्रमाण पत्र नाम सुधार', sla: 15 },
  { code: 'UDID_DISABILITY_CERT', en: 'UDID Disability Certificate Application', hi: 'यूडीआईडी दिव्यांगता प्रमाण पत्र आवेदन', sla: 30 },
];

const SUBDISTRICT_TEMPLATES: readonly SvcTemplate[] = [
  { code: 'LAND_RECORD_COPY', en: 'Land Record (Khatauni/RoR) Certified Copy', hi: 'भूमि अभिलेख (खतौनी) प्रमाणित प्रति', sla: 7 },
  { code: 'LAND_MUTATION', en: 'Mutation of Land Records (Dakhil-Kharij)', hi: 'भूमि अभिलेख नामांतरण (दाखिल-खारिज)', sla: 30 },
  { code: 'LAND_PARTITION', en: 'Land Partition (Batwara) Application', hi: 'भूमि बंटवारा आवेदन', sla: 90 },
  { code: 'LAND_DIVERSION', en: 'Agricultural Land Diversion (Conversion) Permission', hi: 'कृषि भूमि रूपांतरण अनुमति', sla: 60 },
  { code: 'ENCROACHMENT_COMPLAINT', en: 'Public/Government Land Encroachment Complaint', hi: 'सार्वजनिक/सरकारी भूमि अतिक्रमण शिकायत', sla: 30 },
  { code: 'MARRIAGE_REGISTRATION', en: 'Marriage Registration Certificate', hi: 'विवाह पंजीकरण प्रमाण पत्र', sla: 15 },
  { code: 'SOLVENCY_CERT', en: 'Solvency Certificate', hi: 'शोधन क्षमता प्रमाण पत्र', sla: 21 },
  { code: 'NATIVITY_CERT', en: 'Nativity Certificate', hi: 'मूल निवास (जन्मस्थान) प्रमाण पत्र', sla: 15 },
  { code: 'RTI_APPLICATION', en: 'Right to Information (RTI) Application', hi: 'सूचना का अधिकार (आरटीआई) आवेदन', sla: 30 },
  { code: 'CONSUMER_GRIEVANCE_TEHSIL', en: 'Consumer Grievance Forwarding (Tehsil Level)', hi: 'उपभोक्ता शिकायत अग्रेषण (तहसील स्तर)', sla: 21 },
];

function blockEntity(b: LgdNode): EntitySeed {
  return {
    nodeId: b.id,
    kind: 'PANCHAYAT_BODY',
    entityLevel: 'LOCAL',
    canonicalCode: 'LOCAL_ENT_BLK_' + b.id,
    nameEn: `Block Development Office, ${b.nameEn}`,
    nameHi: `खंड विकास कार्यालय, ${b.nameHi ?? b.nameEn}`,
    contactEn: `Block Development Office (BDO) — ${b.nameEn} block, serves all gram panchayats under this block.`,
    contactHi: `खंड विकास कार्यालय (बीडीओ) — ${b.nameHi ?? b.nameEn} ब्लॉक के अंतर्गत सभी ग्राम पंचायतों की सेवा करता है।`,
  };
}

function subdistrictEntity(sd: LgdNode): EntitySeed {
  return {
    nodeId: sd.id,
    kind: 'DEPARTMENT',
    entityLevel: 'LOCAL',
    canonicalCode: 'LOCAL_ENT_SUB_' + sd.id,
    nameEn: `Tehsil / Taluka Office, ${sd.nameEn}`,
    nameHi: `तहसील कार्यालय, ${sd.nameHi ?? sd.nameEn}`,
    contactEn: `Tehsil/Taluka revenue administration office — ${sd.nameEn} subdistrict.`,
    contactHi: `तहसील/तालुका राजस्व प्रशासन कार्यालय — ${sd.nameHi ?? sd.nameEn} उपजिला।`,
  };
}

export function buildLocalBodyEntities(): readonly EntitySeed[] {
  const blocks = [...lgdData.blocks, ...GBN_BLOCKS];
  const subdistricts = [...lgdData.subdistricts, ...GBN_SUBDISTRICTS];
  return [...blocks.map(blockEntity), ...subdistricts.map(subdistrictEntity)];
}

export function buildLocalBodyServices(): readonly ServiceSeed[] {
  const blocks = [...lgdData.blocks, ...GBN_BLOCKS];
  const subdistricts = [...lgdData.subdistricts, ...GBN_SUBDISTRICTS];
  const out: ServiceSeed[] = [];
  for (const b of blocks) {
    const canonicalCode = 'LOCAL_ENT_BLK_' + b.id;
    const deptEn = `Block Development Office, ${b.nameEn}`;
    const deptHi = `खंड विकास कार्यालय, ${b.nameHi ?? b.nameEn}`;
    for (const t of BLOCK_TEMPLATES) {
      out.push({
        nodeId: b.id,
        code: `LOCAL_SVC_${t.code}_${b.id}`,
        canonicalCode,
        nameEn: t.en,
        nameHi: t.hi,
        departmentEn: deptEn,
        departmentHi: deptHi,
        slaDays: t.sla,
      });
    }
  }
  for (const sd of subdistricts) {
    const canonicalCode = 'LOCAL_ENT_SUB_' + sd.id;
    const deptEn = `Tehsil / Taluka Office, ${sd.nameEn}`;
    const deptHi = `तहसील कार्यालय, ${sd.nameHi ?? sd.nameEn}`;
    for (const t of SUBDISTRICT_TEMPLATES) {
      out.push({
        nodeId: sd.id,
        code: `LOCAL_SVC_${t.code}_${sd.id}`,
        canonicalCode,
        nameEn: t.en,
        nameHi: t.hi,
        departmentEn: deptEn,
        departmentHi: deptHi,
        slaDays: t.sla,
      });
    }
  }
  return out;
}
