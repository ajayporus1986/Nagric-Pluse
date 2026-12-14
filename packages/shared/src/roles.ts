import type { ScopeLevel } from './scope.js';

export const REALMS = ['CITIZEN', 'GOVERNMENT', 'PARTY', 'OBSERVER', 'ELECTION_AUTHORITY', 'PLATFORM', 'GOVERNANCE', 'OPERATIONS'] as const;
export type Realm = (typeof REALMS)[number];

/** Realms that a Realm Governor quorum can switch off (v2 §3.5). The rest are permanent. */
export const SWITCHABLE_REALMS = ['GOVERNMENT', 'PARTY', 'OBSERVER'] as const;
export type SwitchableRealm = (typeof SWITCHABLE_REALMS)[number];

export interface RoleDefinition {
  code: string;
  realm: Realm;
  nameEn: string;
  nameHi: string;
  /** Staff roles sign in with password + second factor. Citizen roles do not use staff accounts. */
  staff: boolean;
  /**
   * Granting this role requires a Realm Governor quorum. Roles whose holders
   * check or govern others are always sensitive.
   */
  sensitive: boolean;
  /** Scope levels at which the role may be assigned. */
  levels: readonly ScopeLevel[];
}

const LOCAL: ScopeLevel[] = ['DISTRICT', 'CITY', 'MUNICIPALITY', 'SUBDISTRICT', 'BLOCK', 'GRAM_PANCHAYAT', 'URBAN_BODY', 'AUTHORITY', 'WARD', 'VILLAGE'];
const DISTRICT_UP: ScopeLevel[] = ['NATION', 'STATE', 'UNION_TERRITORY', 'DIVISION', 'DISTRICT', 'CITY', 'MUNICIPALITY'];

/**
 * Role catalogue for pods and state/national hubs (v2 §4, Blueprint §4, Database schema §3.8).
 * Codes are stable identifiers; names are display text.
 */
export const ROLES: readonly RoleDefinition[] = [
  { code: 'CITIZEN_ANONYMOUS', realm: 'CITIZEN', nameEn: 'Anonymous citizen', nameHi: 'अनाम नागरिक', staff: false, sensitive: false, levels: LOCAL },
  { code: 'CITIZEN_VERIFIED', realm: 'CITIZEN', nameEn: 'Verified citizen', nameHi: 'सत्यापित नागरिक', staff: false, sensitive: false, levels: LOCAL },
  { code: 'ASSISTED_AGENT', realm: 'CITIZEN', nameEn: 'Assisted-submission agent', nameHi: 'सहायक प्रविष्टि एजेंट', staff: true, sensitive: false, levels: LOCAL },
  { code: 'NAGRIK_MITRA', realm: 'CITIZEN', nameEn: 'Nagrik Mitra (civic aide)', nameHi: 'नागरिक मित्र', staff: true, sensitive: false, levels: LOCAL },
  { code: 'OFFICER', realm: 'GOVERNMENT', nameEn: 'Office clerk / officer', nameHi: 'कार्यालय लिपिक / अधिकारी', staff: true, sensitive: false, levels: LOCAL },
  { code: 'OFFICE_HEAD', realm: 'GOVERNMENT', nameEn: 'Office head', nameHi: 'कार्यालय प्रमुख', staff: true, sensitive: false, levels: LOCAL },
  { code: 'ELECTED_REPRESENTATIVE', realm: 'GOVERNMENT', nameEn: 'Elected representative', nameHi: 'निर्वाचित जनप्रतिनिधि', staff: true, sensitive: true, levels: LOCAL },
  { code: 'PANCHAYAT_SECRETARY', realm: 'GOVERNMENT', nameEn: 'Gram panchayat secretary', nameHi: 'ग्राम पंचायत सचिव', staff: true, sensitive: false, levels: ['GRAM_PANCHAYAT', 'BLOCK', 'VILLAGE'] },
  { code: 'ULB_COMMISSIONER', realm: 'GOVERNMENT', nameEn: 'ULB commissioner / executive officer', nameHi: 'नगर निकाय आयुक्त / अधिशासी अधिकारी', staff: true, sensitive: true, levels: ['URBAN_BODY'] },
  { code: 'DEPARTMENT_HEAD', realm: 'GOVERNMENT', nameEn: 'Department head (district)', nameHi: 'विभागाध्यक्ष (जनपद)', staff: true, sensitive: false, levels: ['DISTRICT'] },
  { code: 'DISTRICT_MAGISTRATE', realm: 'GOVERNMENT', nameEn: 'District Magistrate', nameHi: 'जिलाधिकारी', staff: true, sensitive: true, levels: ['DISTRICT'] },
  { code: 'AUTHORITY_CEO', realm: 'GOVERNMENT', nameEn: 'Development authority CEO', nameHi: 'विकास प्राधिकरण मुख्य कार्यपालक अधिकारी', staff: true, sensitive: true, levels: ['AUTHORITY'] },
  { code: 'STATE_DEPARTMENT_HEAD', realm: 'GOVERNMENT', nameEn: 'State department head / Secretary', nameHi: 'राज्य विभागाध्यक्ष / सचिव', staff: true, sensitive: true, levels: ['STATE'] },
  { code: 'STATE_GRIEVANCE_CELL', realm: 'GOVERNMENT', nameEn: 'State grievance cell officer', nameHi: 'राज्य शिकायत प्रकोष्ठ अधिकारी', staff: true, sensitive: true, levels: ['STATE'] },
  { code: 'STATE_LEADERSHIP', realm: 'GOVERNMENT', nameEn: 'State leadership', nameHi: 'राज्य नेतृत्व', staff: true, sensitive: true, levels: ['STATE'] },
  { code: 'MINISTRY_NODAL_OFFICER', realm: 'GOVERNMENT', nameEn: 'Central ministry nodal officer', nameHi: 'केंद्रीय मंत्रालय नोडल अधिकारी', staff: true, sensitive: true, levels: ['NATION'] },
  { code: 'NATIONAL_LEADERSHIP', realm: 'GOVERNMENT', nameEn: 'National leadership', nameHi: 'राष्ट्रीय नेतृत्व', staff: true, sensitive: true, levels: ['NATION'] },
  { code: 'EMERGENCY_OPERATOR', realm: 'GOVERNMENT', nameEn: 'Emergency control-room operator', nameHi: 'आपात नियंत्रण कक्ष संचालक', staff: true, sensitive: false, levels: ['DISTRICT'] },
  { code: 'CONTRACTOR', realm: 'GOVERNMENT', nameEn: 'Contractor', nameHi: 'ठेकेदार', staff: true, sensitive: false, levels: LOCAL },
  { code: 'PARTY_WORKER', realm: 'PARTY', nameEn: 'Party worker', nameHi: 'दल कार्यकर्ता', staff: true, sensitive: false, levels: LOCAL },
  { code: 'PARTY_UNIT_ADMIN', realm: 'PARTY', nameEn: 'Party unit administrator', nameHi: 'दल इकाई प्रशासक', staff: true, sensitive: true, levels: ['DISTRICT', 'STATE'] },
  { code: 'ELECTION_OFFICER', realm: 'ELECTION_AUTHORITY', nameEn: 'District Election Officer / Returning Officer', nameHi: 'जिला निर्वाचन अधिकारी / निर्वाचन अधिकारी', staff: true, sensitive: true, levels: ['DISTRICT', 'SUBDISTRICT'] },
  { code: 'ELECTION_APPROVER', realm: 'ELECTION_AUTHORITY', nameEn: 'Election order approver (CEO / SEC / ECI)', nameHi: 'निर्वाचन आदेश अनुमोदक', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'INTEGRITY_REVIEWER', realm: 'PLATFORM', nameEn: 'Integrity reviewer', nameHi: 'सत्यनिष्ठा समीक्षक', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'MODERATOR', realm: 'PLATFORM', nameEn: 'Forum moderator', nameHi: 'मंच मध्यस्थ (मॉडरेटर)', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'POLL_REVIEWER', realm: 'PLATFORM', nameEn: 'Poll standards reviewer', nameHi: 'मतसर्वेक्षण मानक समीक्षक', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'WHISTLE_REVIEWER', realm: 'PLATFORM', nameEn: 'Whistleblower review cell', nameHi: 'व्हिसलब्लोअर समीक्षा प्रकोष्ठ', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'REALM_GOVERNOR', realm: 'GOVERNANCE', nameEn: 'Realm Governor (quorum member)', nameHi: 'क्षेत्र शासक (कोरम सदस्य)', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'COUNCIL_MEMBER', realm: 'GOVERNANCE', nameEn: 'Civic Oversight Council member', nameHi: 'नागरिक निगरानी परिषद सदस्य', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'DATA_PROTECTION_OFFICER', realm: 'GOVERNANCE', nameEn: 'Data Protection Officer', nameHi: 'डेटा संरक्षण अधिकारी', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'OBSERVER', realm: 'OBSERVER', nameEn: 'Observer / auditor', nameHi: 'पर्यवेक्षक / लेखा परीक्षक', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'CAG_AUDITOR', realm: 'OBSERVER', nameEn: 'CAG / Constitutional Auditor', nameHi: 'कैग / संवैधानिक लेखा परीक्षक', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'LOKAYUKTA_OFFICER', realm: 'OBSERVER', nameEn: 'Lokayukta / Anti-Corruption Ombuds', nameHi: 'लोकायुक्त / भ्रष्टाचार निवारण लोकपाल', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'PLATFORM_OPERATOR', realm: 'OPERATIONS', nameEn: 'Platform operator (SRE / SecOps)', nameHi: 'प्लेटफ़ॉर्म संचालक', staff: true, sensitive: true, levels: DISTRICT_UP },
  { code: 'SUPER_ADMIN', realm: 'GOVERNANCE', nameEn: 'Super Administrator (Full Platform Control)', nameHi: 'सुपर प्रशासक (पूर्ण प्लेटफ़ॉर्म नियंत्रण)', staff: true, sensitive: true, levels: DISTRICT_UP }
] as const;

const BY_CODE = new Map(ROLES.map((r) => [r.code, r]));

export function getRole(code: string): RoleDefinition | undefined {
  return BY_CODE.get(code);
}

export const ROLE_CODES = ROLES.map((r) => r.code);
