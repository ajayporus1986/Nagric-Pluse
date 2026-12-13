/**
 * Development-only fixed-OTP demo identities.
 *
 * Why this exists
 * ---------------
 * With SMS_PROVIDER=console the OTP is only written to the API log
 * (citizen/otp-sender.ts), so exercising the verified-citizen journey means
 * grepping container logs. That blocks dynamic testing of every citizen flow.
 * This module supplies a small, fixed set of demo mobile numbers whose OTP is
 * deterministic and documented, so a tester can sign in as a citizen in a
 * known state without reading a log.
 *
 * Why these numbers are safe
 * --------------------------
 * India publishes **no** reserved fictional or test number range. TRAI's
 * numbering-plan review (Recommendations 29.05.2020, paras 2.18/2.24/2.25;
 * Recommendations 06.02.2025) allocates mobile service on levels 6, 7, 8 and 9
 * only — the spare sub-levels of 7 and 8 are recorded as exhausted — while
 * level 5 carries fixed-line sub-levels appended to SDCA codes and content
 * short codes, never a bare ten-digit mobile subscriber number. So a number of
 * the form +91 5 5 5 0 0 0 0 0 0 X:
 *
 *   1. cannot be dialled to a real Indian subscriber, because no ten-digit
 *      national number begins with 5;
 *   2. is already rejected by the production validator — `normalizeIndianMobile`
 *      in citizen/routes.ts requires /^[6-9]\d{9}$/ — so even if this facility
 *      were somehow reachable in production, the demo numbers would still be
 *      refused with NP-CIT-0002. That is the second half of the gate;
 *   3. reads as obviously fake to a human, echoing the "555" convention that
 *      North American regulators reserve for fiction.
 *
 * Real numbers are never touched. The only thing this module changes for a
 * demo number is which six digits are stored as the challenge: the challenge
 * row, its TTL, the attempt cap, the single-use consumption and both
 * rate-limit buckets are the ordinary code path, unchanged. There is therefore
 * no demo-only shortcut an attacker could use to probe or weaken the real one.
 *
 * Gate: config DEMO_OTP (env NP_DEMO_OTP). core/config.ts refuses to boot a
 * production process with it enabled, the same way it refuses console SMS.
 */

/** The state a demo citizen is seeded into, so each sign-in lands somewhere different. */
export type DemoCitizenState =
  | 'NEW'
  | 'OPEN_GRIEVANCES'
  | 'CLOSED_CONFIRMED'
  | 'APPEAL_IN_PROGRESS'
  | 'CONSENT_WITHDRAWN';

/** One documented demo identity. */
export interface DemoCitizen {
  /** Normalised number, always "+915550000NNN". */
  readonly mobile: string;
  /** The fixed six-digit code this number's OTP challenge always carries. */
  readonly otp: string;
  readonly state: DemoCitizenState;
  readonly displayName: string;
  readonly locale: 'hi' | 'en';
  /** What a tester should expect to see after signing in, in both languages. */
  readonly expectEn: string;
  readonly expectHi: string;
}

/**
 * The demo identities. Numbers and codes are deliberately fixed and documented
 * (docs/operations.md); changing one invalidates a tester's notes, so add new
 * entries rather than renumbering existing ones.
 */
export const DEMO_CITIZENS: readonly DemoCitizen[] = [
  {
    mobile: '+915550000001',
    otp: '100001',
    state: 'NEW',
    displayName: 'Demo Citizen — New',
    locale: 'en',
    expectEn: 'A citizen who has never signed in: the account is created on first verification and has no grievances.',
    expectHi: 'वह नागरिक जिसने कभी साइन इन नहीं किया: पहली पुष्टि पर खाता बनता है और कोई शिकायत नहीं होती।'
  },
  {
    mobile: '+915550000002',
    otp: '100002',
    state: 'OPEN_GRIEVANCES',
    displayName: 'Demo Citizen — Open Grievances',
    locale: 'hi',
    expectEn: 'Two grievances in flight: one newly submitted, one assigned to an officer and in progress.',
    expectHi: 'दो चालू शिकायतें: एक नई दर्ज, एक अधिकारी को सौंपी और प्रगति पर।'
  },
  {
    mobile: '+915550000003',
    otp: '100003',
    state: 'CLOSED_CONFIRMED',
    displayName: 'Demo Citizen — Closed & Confirmed',
    locale: 'en',
    expectEn: 'One grievance carried through to CLOSED with the citizen closure confirmation recorded.',
    expectHi: 'एक शिकायत बंद (CLOSED) तक पहुँची और नागरिक द्वारा समाधान की पुष्टि दर्ज है।'
  },
  {
    mobile: '+915550000004',
    otp: '100004',
    state: 'APPEAL_IN_PROGRESS',
    displayName: 'Demo Citizen — Appeal In Progress',
    locale: 'hi',
    expectEn: 'A rejected grievance with a first-level statutory appeal filed and listed for hearing.',
    expectHi: 'अस्वीकृत शिकायत पर प्रथम अपील दायर है और सुनवाई हेतु सूचीबद्ध है।'
  },
  {
    mobile: '+915550000005',
    otp: '100005',
    state: 'CONSENT_WITHDRAWN',
    displayName: 'Demo Citizen — Consent Withdrawn',
    locale: 'en',
    expectEn: 'Every DPDP consent purpose withdrawn, plus an open erasure request, so consent-gated paths refuse.',
    expectHi: 'सभी डीपीडीपी सहमति वापस ली गई और एक खुला मिटाने का अनुरोध, जिससे सहमति-आधारित पथ अस्वीकार करते हैं।'
  }
];

const BY_MOBILE = new Map(DEMO_CITIZENS.map((d) => [d.mobile, d]));

/**
 * Normalises one of the demo numbers to "+915550000NNN", accepting the bare
 * ten digits or a "91"/"+91"/"0" prefix exactly as the real validator does.
 * Returns null for anything that is not a listed demo number — including every
 * real Indian mobile number, which `normalizeIndianMobile` handles instead.
 */
export function normalizeDemoMobile(raw: string): string | null {
  let digits = raw.replace(/[\s()-]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2);
  else if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
  const candidate = `+91${digits}`;
  return BY_MOBILE.has(candidate) ? candidate : null;
}

/** The fixed code for a normalised demo number, or null if it is not one. */
export function demoOtpFor(mobile: string): string | null {
  return BY_MOBILE.get(mobile)?.otp ?? null;
}

/** The demo identity for a normalised demo number, or undefined. */
export function demoCitizenFor(mobile: string): DemoCitizen | undefined {
  return BY_MOBILE.get(mobile);
}

/**
 * One-line-per-identity listing for startup logs and the local scripts, so
 * nobody has to open this file to find the codes.
 */
export function demoIdentityLines(): string[] {
  return DEMO_CITIZENS.map((d) => `  ${d.mobile}  code ${d.otp}  ${d.state} — ${d.expectEn}`);
}
