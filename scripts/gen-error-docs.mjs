// Generates docs/error-codes.md from the error catalogue in @np/shared.
// Run after `pnpm build`: node scripts/gen-error-docs.mjs
// CI fails if the committed file is out of date.
import { writeFileSync } from 'node:fs';
import { ERRORS } from '../packages/shared/dist/errors.js';

const area = (code) => code.split('-')[1];
const names = {
  CFG: 'Configuration and startup', DB: 'Database', HTTP: 'HTTP', VAL: 'Validation', AUTH: 'Sign-in', MFA: 'Second factor',
  SESS: 'Sessions', CSRF: 'Request forgery protection', RATE: 'Rate limits', POL: 'Access policy (Lego controls)', SCOPE: 'Jurisdiction tree',
  CR: 'Change requests and quorum', KILL: 'Emergency stop', USER: 'Staff accounts', AUDIT: 'Audit ledger', WORK: 'Background worker',
  CLIENT: 'Web console (client side)', INT: 'Unexpected', REG: 'Office & service registry', CIT: 'Citizen identity',
  CLASS: 'Jurisdiction classification', ORG: 'Organization directory', INTAKE: 'Grievance intake', CASE: 'Case engine',
  ACC: 'Official accountability & leadership reporting', MEDIA: 'Evidence and media', NOTIFY: 'Notifications',
  CONSENT: 'Consent and data rights', APPEAL: 'Statutory appeals', AI: 'AI gateway', INTEG: 'Data sources and integrations',
  AGG: 'Privacy-preserving aggregation', MOVER: 'Data Mover and federation', HUB: 'State and national hub', BRIDGE: 'Civic bridge and unanswered ledger',
  GEO: 'Constituency and geography overlay', PARTY: 'Party realm and representative desk', MCC: 'Election Model Code of Conduct overlay',
  GOV: 'Civic Oversight Councils', FORUM: 'Public forum, Jan Sunwai and moderation', LEARN: 'Bilingual training and certification',
  WORKS: 'Public works and contractors', GROUND: 'Ground-truthing and social audits', INTG: 'Integrity, quarantine and anti-retaliation',
  EMERG: 'Emergency fast lane', DROP: 'Whistleblower encrypted dropbox', FILES: 'Citizen application file tracker',
  VAULT: 'Official Vault and HRMS feed', POLL: 'Civic polls and surveys', PUB: 'Public action records and snapshots',
  CHAN: 'Omnichannel messaging and IVR', CRISIS: 'Crisis mode and relief resources',
  FLOW: 'Workflow end states', DEMO: 'Demo and sample data', SEC: 'Security hardening'
};
let out = '# Error codes\n\n_Generated from `packages/shared/src/errors.ts` by `scripts/gen-error-docs.mjs`. Do not edit by hand._\n\n';
out += 'Every failure carries one of these codes in the API response (`error.code`), in the server log (`errCode`) and in the console, together with a request reference (`requestId` / `reqId`). To investigate a report, search the logs for the reference.\n\n';
let current = '';
for (const [code, spec] of Object.entries(ERRORS)) {
  if (area(code) !== current) {
    current = area(code);
    out += `\n## ${names[current] ?? current}\n\n| Code | HTTP | Log level | English | Hindi |\n| --- | --- | --- | --- | --- |\n`;
  }
  out += `| \`${code}\` | ${spec.http || '—'} | ${spec.level} | ${spec.en} | ${spec.hi} |\n`;
}
writeFileSync(new URL('../docs/error-codes.md', import.meta.url), out);
console.warn(`wrote ${Object.keys(ERRORS).length} codes`);
