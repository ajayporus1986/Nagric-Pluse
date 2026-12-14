/**
 * Bharatiya Nyaya Sanhita (BNS 2023) & Special Acts Crime / Suspicious Activity
 * Intelligence & Multi-Department Reporting (`crime` schema).
 *
 * Supports three informant privacy tiers:
 *   - ANONYMOUS: zero identity, zero IP stored (`created_by_ip = NULL`), secret tracking receipt
 *   - SEMI_ANONYMOUS: alias + AEAD-encrypted sealed contact (hidden from beat units, zero IP)
 *   - FULL_DETAILS: named informant + encrypted contact + optional witness protection request
 *
 *   GET  /api/v1/crime/meta                  BNS 2023 chapters/sections + target law/regulatory departments
 *   GET  /api/v1/crime/dashboard/public      anonymised crime intelligence & action-rate summary
 *   POST /api/v1/crime/reports               submit crime / suspicious activity report (`BNS-...`)
 *   GET  /api/v1/crime/reports/lookup        public tracking by referenceCode
 *   POST /api/v1/crime/receipts/lookup       informant tracking by 256-bit secret receipt
 *   POST /api/v1/crime/reports/:id/follow-up informant adds follow-up tip via secret receipt
 *   GET  /api/v1/crime/console/reports       staff triage inbox (masked contact unless nodal/integrity)
 *   PATCH /api/v1/crime/console/reports/:id/status  triage & dispatch to department
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../core/errors.js';
import { query, withTx } from '../db/pools.js';
import { writeAudit } from '../audit/outbox.js';
import { moduleRateLimit } from '../db/module-rate-limit.js';
import type { App, AppDeps } from '../http/app.js';
import { authOf, rolesOf } from '../http/app.js';
import { citizenCookieName, csrfValid, loadCitizenSession, type CitizenAuthContext } from '../citizen/sessions.js';
import { scrubPersonalData } from '../intake/scrub.js';
import { verifyPow } from '../intake/limits.js';
import { encryptField, randomToken, safeEqual, sha256 } from '../security/crypto.js';
import { ipBucket, ipPseudonymKey } from '../security/pseudonym.js';
import { coarseCoord, belowK, floorCount, floorRows } from '../agg/privacy.js';

const nodeIdField = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const uuidParam = z.object({ id: z.string().uuid() }).strict();
const refCodeField = z.string().regex(/^BNS-[A-Za-z0-9_]{1,64}-\d{6,}$/);
const secretField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const CRIME_DEPARTMENTS = [
  'STATE_POLICE', 'CYBER_CELL_1930', 'ACB_VIGILANCE', 'NARCOTICS_NCB',
  'ECONOMIC_OFFENCES_ED', 'CUSTOMS_DRI_GST_INT', 'FOREST_WILDLIFE',
  'RAILWAY_RPF', 'WOMEN_CHILD_181', 'FOOD_SAFETY_FSSAI',
  'MUNICIPAL_ENFORCEMENT', 'NATIONAL_SECURITY_NIA'
] as const;

export const DISCLOSURE_MODES = ['ANONYMOUS', 'SEMI_ANONYMOUS', 'FULL_DETAILS'] as const;
export const CRIME_URGENCIES = ['LOW', 'STANDARD', 'HIGH', 'IMMEDIATE_THREAT'] as const;
export const CRIME_STATUSES = [
  'SUBMITTED', 'TRIAGED', 'DISPATCHED_TO_DEPARTMENT',
  'PRELIMINARY_INQUIRY', 'ACTION_INITIATED', 'CLOSED', 'UNSUBSTANTIATED'
] as const;

const BNS_CHAPTERS = [
  {
    code: 'CH_VI_ORGANISED_TERROR',
    en: 'Chapter VI (BNS §§111–113) — Organised Crime, Syndicates & Terrorist Acts',
    hi: 'अध्याय VI (BNS धारा 111–113) — संगठित अपराध, सिंडिकेट एवं आतंकी कृत्य',
    sections: [
      { code: 'BNS 111', en: 'BNS §111 — Organised Crime Syndicate / Racketeering / Extortion Ring', hi: 'BNS §111 — संगठित अपराध सिंडिकेट व वसूली गिरोह' },
      { code: 'BNS 112', en: 'BNS §112 — Petty Organised Crime (Chain Snatching, Card Cloning, Pickpocketing)', hi: 'BNS §112 — लघु संगठित अपराध (चेन स्नैचिंग/गिरोह)' },
      { code: 'BNS 113', en: 'BNS §113 — Terrorist Act / Critical Infrastructure Sabotage', hi: 'BNS §113 — आतंकी कृत्य व महत्वपूर्ण ढाँचे को क्षति' }
    ]
  },
  {
    code: 'CH_V_WOMAN_CHILD',
    en: 'Chapter V (BNS §§63–99) — Offences Against Woman & Child',
    hi: 'अध्याय V (BNS धारा 63–99) — महिला एवं बाल संरक्षण अपराध',
    sections: [
      { code: 'BNS 63-70', en: 'BNS §§63–70 — Sexual Assault / Outraging Modesty (§74) / Stalking (§78)', hi: 'BNS §§63–78 — यौन उत्पीड़न, छेड़छाड़ व पीछा करना' },
      { code: 'BNS 85-86', en: 'BNS §§85–86 — Domestic Cruelty & Dowry Harassment', hi: 'BNS §§85–86 — घरेलू हिंसा एवं दहेज उत्पीड़न' },
      { code: 'BNS 95-99', en: 'BNS §§95–99 / POCSO — Child Exploitation, Trafficking & Bonded Labour', hi: 'BNS §§95–99 / पॉक्सो — बाल शोषण व मानव तस्करी' }
    ]
  },
  {
    code: 'CH_VI_HUMAN_BODY',
    en: 'Chapter VI (BNS §§100–146) — Offences Affecting Human Body, Trafficking & Abduction',
    hi: 'अध्याय VI (BNS धारा 100–146) — मानव शरीर, अपहरण व हिंसा संबंधी अपराध',
    sections: [
      { code: 'BNS 100-103', en: 'BNS §§100–103 — Culpable Homicide, Murder & Mob Lynching (§103(2))', hi: 'BNS §§100–103 — हत्या, मानव वध एवं मॉब लिंचिंग' },
      { code: 'BNS 115-124', en: 'BNS §§115–124 — Assault, Grievous Hurt & Acid Attack (§124)', hi: 'BNS §§115–124 — गंभीर मारपीट व एसिड हमला' },
      { code: 'BNS 137-146', en: 'BNS §§137–146 — Kidnapping, Abduction, Forced Begging & Human Trafficking (§143)', hi: 'BNS §§137–146 — अपहरण एवं मानव तस्करी' }
    ]
  },
  {
    code: 'CH_VII_STATE_PUBLIC',
    en: 'Chapters VII & XI (BNS §§147–197) — Public Tranquillity, Unlawful Assembly & Anti-State Activity',
    hi: 'अध्याय VII व XI (BNS धारा 147–197) — सार्वजनिक शांति भंग व अवैध जमावड़ा',
    sections: [
      { code: 'BNS 152', en: 'BNS §152 — Acts Endangering Sovereignty, Unity & Integrity of India', hi: 'BNS §152 — भारत की संप्रभुता व एकता को खतरा' },
      { code: 'BNS 189-197', en: 'BNS §§189–197 — Unlawful Assembly, Rioting, Armed Gathering & Hate Speech (§196)', hi: 'BNS §§189–197 — अवैध जमावड़ा, दंगा व घृणा भाषण' }
    ]
  },
  {
    code: 'CH_X_CURRENCY_XVII_PROPERTY',
    en: 'Chapters X, XVII & XVIII (BNS §§178–188, §§303–350) — Theft, Robbery, Cheating, Cyber Fraud & Forgery',
    hi: 'अध्याय X, XVII व XVIII (BNS §178–188, §303–350) — चोरी, डकैती, ठगी व जाली मुद्रा',
    sections: [
      { code: 'BNS 178-182', en: 'BNS §§178–182 — Counterfeit Currency, Coins & Government Stamps', hi: 'BNS §§178–182 — नकली नोट एवं सरकारी स्टाम्प' },
      { code: 'BNS 303-313', en: 'BNS §§303–313 — Theft, Snatching (§304), Extortion (§308), Robbery/Dacoity', hi: 'BNS §§303–313 — चोरी, झपटमारी, रंगदारी व डकैती' },
      { code: 'BNS 318-323', en: 'BNS §§318–323 — Financial Cheating, Ponzi/Scam, Impersonation (§319) & Property Grab', hi: 'BNS §§318–323 — वित्तीय धोखाधड़ी, चिटफंड व संपत्ति हड़पना' },
      { code: 'BNS 335-344', en: 'BNS §§335–344 — Forged Property Deeds, Fake IDs & Tampered Electronic Records', hi: 'BNS §§335–344 — जाली दस्तावेज़ एवं फर्जी इलेक्ट्रॉनिक अभिलेख' }
    ]
  },
  {
    code: 'CH_XII_XV_CORRUPTION_SAFETY',
    en: 'Chapters XII & XV (BNS §§198–205, §§270–297) — Public Servant Misconduct, Adulteration & Public Hazard',
    hi: 'अध्याय XII व XV (BNS §§198–205, §§270–297) — लोक सेवक कदाचार, मिलावट व जन-संकट',
    sections: [
      { code: 'BNS 198-205 / PC Act', en: 'BNS §§198–205 / PC Act §7 — Bribery, Illegal Trade by Official & Extortion', hi: 'BNS §§198–205 / भ्रष्टाचार निवारण — रिश्वत व पद दुरुपयोग' },
      { code: 'BNS 274-278', en: 'BNS §§274–278 — Adulterated Food, Spurious Drugs & Unsafe Water Fouling', hi: 'BNS §§274–278 — खाद्य/दवा मिलावट व जल प्रदूषण' },
      { code: 'BNS 287-292', en: 'BNS §§287–292 — Hazardous Chemicals, Explosives & Illegal Arms Storage', hi: 'BNS §§287–292 — विस्फोटक, रसायन एवं अवैध हथियार भंडारण' }
    ]
  },
  {
    code: 'SPECIAL_ACTS_CYBER_NDPS',
    en: 'Special Enforcement Laws — Cyber Crime (IT Act), Narcotics (NDPS), Tax/Hawala & Wildlife',
    hi: 'विशेष अधिनियम — साइबर अपराध, नशीले पदार्थ (NDPS), हवाला व वन्यजीव',
    sections: [
      { code: 'IT Act 66C-66F + BNS 318', en: 'IT Act §§66C–66F — Digital Arrest Scam, Phishing, Crypto Fraud & Ransomware', hi: 'IT Act §§66C–66F — डिजिटल अरेस्ट, साइबर ठगी व हैकिंग' },
      { code: 'NDPS Act 20-29', en: 'NDPS Act §§20–29 — Narcotics / Drug Peddling Near Schools & Trafficking Routes', hi: 'NDPS Act §§20–29 — नशीले पदार्थों की तस्करी व बिक्री' },
      { code: 'PMLA / GST Evasion', en: 'Hawala, Shell Companies, Fake GST Billing & Benami Suspicious Activity', hi: 'हवाला, शेल कंपनियाँ, फर्जी GST बिलिंग व बेनामी संपत्ति' },
      { code: 'Wildlife Act / Env', en: 'Wildlife Protection Act & Forest — Poaching, Illegal Timber & Sand Mining', hi: 'वन्यजीव व खनन — शिकार, अवैध कटाई व रेत खनन' }
    ]
  }
] as const;

const DEPARTMENT_META = [
  { code: 'STATE_POLICE', helpline: '112 / 100', en: 'State Police / Local SHO / SP Crime Branch', hi: 'राज्य पुलिस / स्थानीय थाना / अपराध शाखा' },
  { code: 'CYBER_CELL_1930', helpline: '1930', en: 'National Cyber Crime & Financial Fraud Cell (I4C / 1930)', hi: 'साइबर अपराध एवं वित्तीय धोखाधड़ी प्रकोष्ठ (1930)' },
  { code: 'ACB_VIGILANCE', helpline: '1064', en: 'Anti-Corruption Bureau / State Vigilance / Lokayukta', hi: 'भ्रष्टाचार निरोधक ब्यूरो (ACB) / सतर्कता / लोकायुक्त' },
  { code: 'NARCOTICS_NCB', helpline: '1933', en: 'Narcotics Control Bureau (NCB) / Anti-Narcotics Task Force', hi: 'नारकोटिक्स कंट्रोल ब्यूरो (NCB - MANAS 1933)' },
  { code: 'ECONOMIC_OFFENCES_ED', helpline: 'EOW', en: 'Economic Offences Wing (EOW) / SFIO / Enforcement', hi: 'आर्थिक अपराध शाखा (EOW) / प्रवर्तन' },
  { code: 'CUSTOMS_DRI_GST_INT', helpline: 'DGGI', en: 'DGGI / Customs / DRI (Smuggling & Fake GST Billing)', hi: 'सीमा शुल्क / DRI / DGGI कर आसूचना' },
  { code: 'FOREST_WILDLIFE', helpline: '1926', en: 'Forest & Wildlife Crime Control Bureau / Mining Flying Squad', hi: 'वन एवं वन्यजीव अपराध नियंत्रण / अवैध खनन दस्ता' },
  { code: 'RAILWAY_RPF', helpline: '139', en: 'Railway Protection Force (RPF) / GRP', hi: 'रेलवे सुरक्षा बल (RPF 139) / जीआरपी' },
  { code: 'WOMEN_CHILD_181', helpline: '181 / 1098', en: 'Women Powerline (181) & Childline / Anti-Human Trafficking Unit', hi: 'महिला हेल्पलाइन (181) एवं चाइल्डलाइन (1098)' },
  { code: 'FOOD_SAFETY_FSSAI', helpline: '1800-11-2100', en: 'Food Safety & Drug Administration (Adulteration / Spurious Drugs)', hi: 'खाद्य सुरक्षा एवं औषधि प्रशासन (मिलावट रोधी)' },
  { code: 'MUNICIPAL_ENFORCEMENT', helpline: 'ULB Squad', en: 'Municipal Enforcement / Encroachment & Illegal Construction Squad', hi: 'नगर निगम प्रवर्तन एवं अवैध निर्माण दस्ता' },
  { code: 'NATIONAL_SECURITY_NIA', helpline: 'NIA Tip Line', en: 'Special Task Force (STF) / Counter-Terror & Organised Crime Desk', hi: 'विशेष कार्य बल (STF) / संगठित अपराध एवं राष्ट्रीय सुरक्षा' }
] as const;

const reportCreateBody = z
  .object({
    nodeId: nodeIdField,
    targetDepartment: z.enum(CRIME_DEPARTMENTS),
    disclosureMode: z.enum(DISCLOSURE_MODES),
    bnsChapter: z.string().trim().min(2).max(80),
    bnsSection: z.string().trim().min(2).max(120),
    urgency: z.enum(CRIME_URGENCIES).default('STANDARD'),
    subject: z.string().trim().min(3).max(300),
    description: z.string().trim().min(10).max(5000),
    suspectDescription: z.string().trim().max(2000).optional(),
    incidentAt: z.string().datetime().optional(),
    pinCode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
    postOffice: z.string().trim().max(120).optional(),
    addressLine: z.string().trim().max(500).optional(),
    location: z.object({ lat: z.number().min(6).max(38), lng: z.number().min(68).max(98) }).strict().optional(),
    reporterAlias: z.string().trim().max(100).optional(),
    reporterName: z.string().trim().max(150).optional(),
    reporterContact: z.string().trim().max(160).optional(),
    witnessProtectionRequested: z.boolean().default(false),
    locale: z.enum(['hi', 'en']).default('hi')
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.disclosureMode === 'SEMI_ANONYMOUS' && !v.reporterContact && !v.reporterAlias) {
      ctx.addIssue({ code: 'custom', path: ['reporterContact'], message: 'semi-anonymous mode needs an alias or protected contact' });
    }
    if (v.disclosureMode === 'FULL_DETAILS' && (!v.reporterName || !v.reporterContact)) {
      ctx.addIssue({ code: 'custom', path: ['reporterName'], message: 'full-details mode requires name and contact details' });
    }
  });

export function registerCrimeRoutes(app: App, deps: AppDeps): void {
  const { pools, policy, cfg, ring } = deps;
  // Rate-limit buckets live in crime.rate_limits, the same schema as the
  // reports, each row carrying a window_start. An unkeyed sha256 of an IPv4
  // address is reversible by enumerating all 2^32 of them, so those buckets
  // used to be a join away from "which address filed this anonymous report".
  const ipKey = ipPseudonymKey(ring);
  const cookieName = citizenCookieName(cfg.COOKIE_SECURE);
  const times = { idleMinutes: cfg.CITIZEN_SESSION_IDLE_MINUTES, absoluteHours: cfg.CITIZEN_SESSION_ABSOLUTE_HOURS };

  async function optionalCitizen(req: FastifyRequest): Promise<CitizenAuthContext | null> {
    const token = req.cookies[cookieName];
    if (!token) return null;
    try {
      return await loadCitizenSession(pools.citizen, token, times);
    } catch {
      return null;
    }
  }

  function areaOf(nodeId: string) {
    const n = policy.node(nodeId);
    return { id: n.id, nameEn: n.nameEn, nameHi: n.nameHi, level: n.level };
  }

  app.get('/api/v1/crime/meta', { config: { access: { kind: 'public' } } }, async () => ({
    chapters: BNS_CHAPTERS,
    departments: DEPARTMENT_META,
    disclosureModes: DISCLOSURE_MODES,
    urgencies: CRIME_URGENCIES,
    statuses: CRIME_STATUSES
  }));

  app.get(
    '/api/v1/crime/dashboard/public',
    { config: { access: { kind: 'public' } }, schema: { querystring: z.object({ nodeId: nodeIdField }).strict() } },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const { rows } = await query<{
        total: string; actioned: string; urgent: string; anonymous_pct: string | null;
      }>(
        pools.crime,
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE status IN ('PRELIMINARY_INQUIRY','ACTION_INITIATED','CLOSED'))::text AS actioned,
                COUNT(*) FILTER (WHERE urgency IN ('HIGH','IMMEDIATE_THREAT'))::text AS urgent,
                ROUND(100.0 * COUNT(*) FILTER (WHERE disclosure_mode <> 'FULL_DETAILS') / NULLIF(COUNT(*), 0), 0)::text AS anonymous_pct
           FROM crime.reports WHERE node_id = ANY($1::text[])`,
        [subtree]
      );
      const byDept = await query<{ target_department: string; count: string }>(
        pools.crime,
        `SELECT target_department, COUNT(*)::text AS count
           FROM crime.reports WHERE node_id = ANY($1::text[])
          GROUP BY target_department ORDER BY COUNT(*) DESC LIMIT 12`,
        [subtree]
      );
      const s = rows[0]!;
      const total = Number(s.total);
      // This route is unauthenticated and nodeId may be a village. Raw counts
      // here were a disclosure in both directions: "1 urgent alert in this
      // ward" points at an incident and the person who reported it, and
      // protectedIdentityPct over a handful of reports resolves to exactly
      // which of them were anonymous. The whole cell is suppressed together.
      const suppressed = belowK(total);
      return {
        node: areaOf(req.query.nodeId),
        suppressed,
        kpis: {
          totalReports: floorCount(total, total),
          actionedReports: floorCount(total, Number(s.actioned)),
          urgentAlerts: floorCount(total, Number(s.urgent)),
          protectedIdentityPct: floorCount(total, s.anonymous_pct ? Number(s.anonymous_pct) : 0)
        },
        // The split is filtered, so each department cell needs its own floor:
        // a safe total of 40 can still contain a department with one report.
        byDepartment: floorRows(byDept.rows, (r) => Number(r.count)).map((r) => ({
          department: r.target_department,
          count: Number(r.count)
        }))
      };
    }
  );

  app.post(
    '/api/v1/crime/reports',
    { config: { access: { kind: 'public' } }, schema: { body: reportCreateBody } },
    async (req, reply) => {
      const b = req.body;
      policy.node(b.nodeId);
      const cit = await optionalCitizen(req);
      // The CSRF check used to be conditional on `disclosureMode ===
      // 'FULL_DETAILS'`, a field of the request body — so the attacker chose
      // whether it ran. Identity is attached for SEMI_ANONYMOUS too
      // (`storeCitizenId` below stores citizen_id for every mode but
      // ANONYMOUS), so a cross-site POST could file a named-but-sealed report
      // against a signed-in citizen. Whenever a citizen session is presented,
      // the token that only a same-origin response can reveal is required.
      if (cit && !csrfValid(cit.token, typeof req.headers['x-csrf-token'] === 'string' ? req.headers['x-csrf-token'] : undefined)) {
        throw new AppError('NP-CSRF-0001', {});
      }
      if (b.disclosureMode !== 'FULL_DETAILS' || !cit) {
        await verifyPow(deps, req.headers['x-pow']);
      }
      await moduleRateLimit(pools.crime, 'crime', ipBucket(ipKey, 'crime-in', req.ip), 20, 3600);

      const receiptSecret = randomToken();
      const scrub = scrubPersonalData(b.description);
      const storeIp = b.disclosureMode === 'FULL_DETAILS' ? req.ip : null;
      const storeCitizenId = b.disclosureMode === 'ANONYMOUS' ? null : (cit?.citizenId ?? null);
      // A reporter who chose ANONYMOUS is telling us they fear being identified.
      // Keep the postal area, which holds thousands of people, and coarsen the
      // coordinate to ~1.1 km; the exact place stays in `description`, which the
      // investigating officer reads and which is never published.
      const anon = b.disclosureMode === 'ANONYMOUS';
      const storeLat = anon ? coarseCoord(b.location?.lat) : (b.location?.lat ?? null);
      const storeLng = anon ? coarseCoord(b.location?.lng) : (b.location?.lng ?? null);
      const storeAddress = anon ? null : (b.addressLine ?? null);

      const created = await withTx(pools.crime, async (c) => {
        const pre = await c.query<{ id: string }>('SELECT gen_random_uuid() AS id');
        const newId = pre.rows[0]!.id;
        const seq = await c.query<{ nextval: string }>('SELECT nextval($1)', ['crime.report_seq']);
        const referenceCode = `BNS-${b.nodeId}-${seq.rows[0]!.nextval.padStart(6, '0')}`;
        const encryptedContact =
          b.disclosureMode !== 'ANONYMOUS' && b.reporterContact
            ? encryptField(ring, b.reporterContact, `crime.contact:${newId}`)
            : null;
        await c.query(
          `INSERT INTO crime.reports
             (id, reference_code, citizen_id, node_id, target_department, disclosure_mode,
              bns_chapter, bns_section, urgency, subject, description, summary_scrubbed,
              suspect_description, incident_at, pin_code, post_office, address_line,
              location_lat, location_lng, reporter_alias, reporter_name, reporter_contact_enc,
              witness_protection_requested, created_by_ip, receipt_hash, locale)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
          [
            newId, referenceCode, storeCitizenId, b.nodeId, b.targetDepartment, b.disclosureMode,
            b.bnsChapter, b.bnsSection, b.urgency, b.subject, b.description, scrub.scrubbed,
            b.suspectDescription ?? null, b.incidentAt ?? null, b.pinCode ?? null, b.postOffice ?? null, storeAddress,
            storeLat, storeLng,
            b.disclosureMode === 'ANONYMOUS' ? null : (b.reporterAlias ?? null),
            b.disclosureMode === 'FULL_DETAILS' ? (b.reporterName ?? null) : null,
            encryptedContact,
            b.disclosureMode === 'ANONYMOUS' ? false : b.witnessProtectionRequested,
            storeIp,
            sha256(receiptSecret),
            b.locale
          ]
        );
        await c.query(
          `INSERT INTO crime.report_events (report_id, from_status, to_status, note, actor_kind, actor_user_id)
           VALUES ($1, NULL, 'SUBMITTED', NULL, 'INFORMANT', $2)`,
          [newId, storeCitizenId]
        );
        await writeAudit(c, 'crime', {
          action: 'crime.report.submitted', actorId: storeCitizenId, featureCode: 'crime.reports',
          scopePath: policy.pathOf(b.nodeId).join('.'), targetType: 'crime_report', targetId: newId, ip: storeIp,
          detail: { disclosureMode: b.disclosureMode, targetDepartment: b.targetDepartment, bnsSection: b.bnsSection, urgency: b.urgency }
        });
        return { id: newId, referenceCode };
      });

      void reply.status(201);
      return { id: created.id, referenceCode: created.referenceCode, receiptSecret, disclosureMode: b.disclosureMode };
    }
  );

  interface CrimePublicRow {
    id: string; reference_code: string; node_id: string; target_department: string; disclosure_mode: string;
    bns_chapter: string; bns_section: string; urgency: string; subject: string; summary_scrubbed: string;
    status: string; assigned_department_ref: string | null; pin_code: string | null; post_office: string | null; created_at: string;
  }

  async function formatCrimePublic(row: CrimePublicRow) {
    const evs = await query<{ to_status: string; note: string | null; actor_kind: string; created_at: string }>(
      pools.crime,
      'SELECT to_status, note, actor_kind, created_at FROM crime.report_events WHERE report_id = $1 ORDER BY created_at ASC',
      [row.id]
    );
    return {
      id: row.id,
      referenceCode: row.reference_code,
      area: areaOf(row.node_id),
      targetDepartment: row.target_department,
      disclosureMode: row.disclosure_mode,
      bnsChapter: row.bns_chapter,
      bnsSection: row.bns_section,
      urgency: row.urgency,
      subject: row.subject,
      summary: row.summary_scrubbed,
      status: row.status,
      assignedDepartmentRef: row.assigned_department_ref,
      pinCode: row.pin_code,
      postOffice: row.post_office,
      createdAt: row.created_at,
      timeline: evs.rows.map((e) => ({ status: e.to_status, note: e.note, actorKind: e.actor_kind, at: e.created_at }))
    };
  }

  /**
   * Tracking by reference code, with the 256-bit receipt the reporter was given.
   *
   * The code alone used to be enough, and `crime.report_seq` is one global
   * zero-padded sequence (`BNS-D144-000001`, `000002`, …), so the whole corpus
   * could be walked by counting — and what came back was the subject, the
   * scrubbed summary, the BNS section, the PIN code and the full event
   * timeline, whose `note` field holds the informant's own follow-up tips. An
   * official who had been reported anonymously could read the report against
   * them by guessing a number.
   *
   * The receipt is what proves this is the reporter's own report, exactly as the
   * whistleblower dropbox already requires. The reference code is still checked,
   * so a receipt cannot be used to read a different report.
   */
  app.get(
    '/api/v1/crime/reports/lookup',
    {
      config: { access: { kind: 'public' } },
      schema: { querystring: z.object({ referenceCode: refCodeField, secret: secretField }).strict() }
    },
    async (req) => {
      await moduleRateLimit(pools.crime, 'crime', ipBucket(ipKey, 'crime-lu', req.ip), 60, 600);
      const r = await query<CrimePublicRow & { receipt_hash: Buffer | null }>(
        pools.crime,
        `SELECT id, reference_code, node_id, target_department, disclosure_mode, bns_chapter, bns_section,
                urgency, subject, summary_scrubbed, status, assigned_department_ref, pin_code, post_office, created_at, receipt_hash
           FROM crime.reports WHERE reference_code = $1`,
        [req.query.referenceCode]
      );
      const row = r.rows[0];
      // One error for "no such code" and "wrong receipt": a distinguishable
      // answer would turn this back into an enumeration oracle.
      if (!row || !row.receipt_hash || !safeEqual(row.receipt_hash, sha256(req.query.secret))) {
        throw new AppError('NP-SEC-0002', {});
      }
      return formatCrimePublic(row);
    }
  );

  app.post(
    '/api/v1/crime/receipts/lookup',
    { config: { access: { kind: 'public' } }, schema: { body: z.object({ secret: secretField }).strict() } },
    async (req) => {
      await moduleRateLimit(pools.crime, 'crime', ipBucket(ipKey, 'crime-rec', req.ip), 30, 600);
      const r = await query<CrimePublicRow>(
        pools.crime,
        `SELECT id, reference_code, node_id, target_department, disclosure_mode, bns_chapter, bns_section,
                urgency, subject, summary_scrubbed, status, assigned_department_ref, pin_code, post_office, created_at
           FROM crime.reports WHERE receipt_hash = $1`,
        [sha256(req.body.secret)]
      );
      if (!r.rows[0]) throw new AppError('NP-CRIME-0001', {});
      return formatCrimePublic(r.rows[0]);
    }
  );

  app.post(
    '/api/v1/crime/reports/:id/follow-up',
    {
      config: { access: { kind: 'public' } },
      schema: { params: uuidParam, body: z.object({ secret: secretField, tip: z.string().trim().min(5).max(2000) }).strict() }
    },
    async (req) => {
      const r = await query<{ id: string; receipt_hash: Buffer | null; status: string; node_id: string }>(
        pools.crime,
        'SELECT id, receipt_hash, status, node_id FROM crime.reports WHERE id = $1',
        [req.params.id]
      );
      const row = r.rows[0];
      if (!row || !row.receipt_hash || !row.receipt_hash.equals(sha256(req.body.secret))) {
        throw new AppError('NP-CRIME-0001', {});
      }
      await withTx(pools.crime, async (c) => {
        await c.query(
          `INSERT INTO crime.report_events (report_id, from_status, to_status, note, actor_kind)
           VALUES ($1, $2, $2, $3, 'INFORMANT')`,
          [row.id, row.status, req.body.tip]
        );
        await writeAudit(c, 'crime', {
          action: 'crime.report.followup', actorId: null, featureCode: 'crime.reports',
          scopePath: policy.pathOf(row.node_id).join('.'), targetType: 'crime_report', targetId: row.id, ip: null
        });
      });
      return { ok: true };
    }
  );

  // ===== Staff Console Crime Dispatch & Triage ==============================
  app.get(
    '/api/v1/crime/console/reports',
    {
      config: { access: { kind: 'feature', feature: 'crime.reports', action: 'view', node: (req) => (req.query as { nodeId: string }).nodeId } },
      schema: {
        querystring: z.object({
          nodeId: nodeIdField,
          targetDepartment: z.enum(CRIME_DEPARTMENTS).optional(),
          status: z.enum(CRIME_STATUSES).optional()
        }).strict()
      }
    },
    async (req) => {
      const subtree = policy.subtree(req.query.nodeId, 5000);
      const params: unknown[] = [subtree];
      let where = 'WHERE node_id = ANY($1::text[])';
      if (req.query.targetDepartment) {
        params.push(req.query.targetDepartment);
        where += ` AND target_department = $${params.length}`;
      }
      if (req.query.status) {
        params.push(req.query.status);
        where += ` AND status = $${params.length}`;
      }
      const { rows } = await query<{
        id: string; reference_code: string; node_id: string; target_department: string; disclosure_mode: string;
        bns_section: string; urgency: string; subject: string; description: string; suspect_description: string | null;
        reporter_alias: string | null; reporter_name: string | null; witness_protection_requested: boolean;
        status: string; assigned_department_ref: string | null; pin_code: string | null; created_at: string;
      }>(
        pools.crime,
        `SELECT id, reference_code, node_id, target_department, disclosure_mode, bns_section, urgency,
                subject, description, suspect_description, reporter_alias, reporter_name,
                witness_protection_requested, status, assigned_department_ref, pin_code, created_at
           FROM crime.reports ${where}
          ORDER BY CASE urgency WHEN 'IMMEDIATE_THREAT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'STANDARD' THEN 2 ELSE 3 END, created_at DESC
          LIMIT 200`,
        params
      );
      return {
        reports: rows.map((r) => ({
          id: r.id,
          referenceCode: r.reference_code,
          area: areaOf(r.node_id),
          targetDepartment: r.target_department,
          disclosureMode: r.disclosure_mode,
          bnsSection: r.bns_section,
          urgency: r.urgency,
          subject: r.subject,
          description: r.description,
          suspectDescription: r.suspect_description,
          informantLabel:
            r.disclosure_mode === 'ANONYMOUS'
              ? 'Anonymous (Zero Identity)'
              : r.disclosure_mode === 'SEMI_ANONYMOUS'
                ? `Sealed Informant (${r.reporter_alias ?? 'Alias'})`
                : `${r.reporter_name ?? 'Named'}${r.witness_protection_requested ? ' [Witness Protection]' : ''}`,
          status: r.status,
          assignedDepartmentRef: r.assigned_department_ref,
          pinCode: r.pin_code,
          createdAt: r.created_at
        }))
      };
    }
  );

  app.patch(
    '/api/v1/crime/console/reports/:id/status',
    {
      config: {
        access: {
          kind: 'feature',
          feature: 'crime.reports',
          action: 'update',
          node: async (req) => {
            const r = await query<{ node_id: string }>(pools.crime, 'SELECT node_id FROM crime.reports WHERE id = $1', [(req.params as { id: string }).id]);
            if (!r.rows[0]) throw new AppError('NP-CRIME-0001', {});
            return r.rows[0].node_id;
          }
        }
      },
      schema: {
        params: uuidParam,
        body: z.object({
          toStatus: z.enum(CRIME_STATUSES),
          assignedDepartmentRef: z.string().trim().max(120).optional(),
          note: z.string().trim().max(2000).optional()
        }).strict()
      }
    },
    async (req) => {
      const a = authOf(req);
      const cur = await query<{ status: string; node_id: string }>(pools.crime, 'SELECT status, node_id FROM crime.reports WHERE id = $1', [req.params.id]);
      const row = cur.rows[0];
      if (!row) throw new AppError('NP-CRIME-0001', {});
      await withTx(pools.crime, async (c) => {
        await c.query(
          `UPDATE crime.reports
              SET status = $2,
                  assigned_department_ref = COALESCE($3, assigned_department_ref),
                  updated_at = now()
            WHERE id = $1`,
          [req.params.id, req.body.toStatus, req.body.assignedDepartmentRef ?? null]
        );
        await c.query(
          `INSERT INTO crime.report_events (report_id, from_status, to_status, note, actor_kind, actor_user_id)
           VALUES ($1, $2, $3, $4, 'OFFICER', $5)`,
          [req.params.id, row.status, req.body.toStatus, req.body.note ?? null, a.userId]
        );
        await writeAudit(c, 'crime', {
          action: 'crime.report.status_updated', actorId: a.userId, actorRoles: rolesOf(req),
          featureCode: 'crime.reports', scopePath: policy.pathOf(row.node_id).join('.'),
          targetType: 'crime_report', targetId: req.params.id,
          detail: { from: row.status, to: req.body.toStatus }
        });
      });
      return { ok: true, status: req.body.toStatus };
    }
  );
}
