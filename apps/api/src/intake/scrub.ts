/**
 * Personal-data scrubber for grievance text (spec F01 step 4).
 *
 * Replaces Indian mobile numbers, Aadhaar numbers, PAN and e-mail addresses
 * with a bracketed tag. The original description is kept for the office that
 * must act on it; the scrubbed copy (intake.grievances.summary_scrubbed) is
 * what any aggregate, party or public view may use. It never blocks filing:
 * it reports what it found so the filer can be warned.
 *
 * Patterns are deliberately conservative: a false "[PHONE]" in a summary is
 * harmless, a missed number is not.
 */
export type ScrubKind = 'AADHAAR' | 'PHONE' | 'PAN' | 'EMAIL';

const RULES: ReadonlyArray<{ kind: ScrubKind; re: RegExp }> = [
  // Mobile with explicit country/trunk prefix first so +91 / 9198... never triggers the 12-digit Aadhaar rule.
  { kind: 'PHONE', re: /(?<![\d])(?:\+?91[\s-]?|0)[6-9](?:[\s-]?\d){9}(?![\d])/g },
  // Aadhaar: 12 digits, first 2–9, optionally grouped 4-4-4. Before bare 10-digit PHONE so a
  // 12-digit run is never half-matched as a mobile number.
  { kind: 'AADHAAR', re: /(?<![\d])[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?![\d])/g },
  // Bare 10-digit Indian mobile number, allowing optional single space or dash groupings.
  { kind: 'PHONE', re: /(?<![\d])[6-9](?:[\s-]?\d){9}(?![\d])/g },
  { kind: 'PAN', re: /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/g },
  { kind: 'EMAIL', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g }
];

export function scrubPersonalData(text: string): { scrubbed: string; found: ScrubKind[] } {
  const found = new Set<ScrubKind>();
  let out = text;
  for (const { kind, re } of RULES) {
    out = out.replace(re, () => {
      found.add(kind);
      return `[${kind}]`;
    });
  }
  return { scrubbed: out, found: [...found] };
}
