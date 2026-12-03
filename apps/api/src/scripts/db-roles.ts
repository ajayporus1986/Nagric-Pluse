/**
 * Creates (or updates the password of) one database LOGIN role per service,
 * each a member of exactly one group role created by the migrations:
 *
 *   np_platform   → np_platform_rw     (API platform module + worker expiry)
 *   np_iam        → np_iam_rw          (API identity module + worker cleanup)
 *   np_audit      → np_audit_reader    (API audit viewer)
 *   np_relay      → np_audit_relay     (worker audit relay + checkpoints)
 *   np_registry   → np_registry_rw     (API registry module: offices/posts/services)
 *   np_citizen    → np_citizen_rw      (API citizen module: mobile OTP identity/sessions)
 *   np_org        → np_org_rw          (API org directory module: departments/authorities/SPVs)
 *   np_intake     → np_intake_rw       (API grievance intake module)
 *   np_case       → np_case_rw         (API case engine module + worker escalation/closure sweep)
 *   np_accountability → np_accountability_rw  (API accountability module + worker rollup/alert/push jobs)
 *   np_media, np_notify, np_consent, np_appeal → np_<module>_rw  (Phase 5 modules)
 *
 * Passwords come from NP_DB_PASSWORD_PLATFORM / _IAM / _AUDIT / _RELAY / _REGISTRY / _CITIZEN / _ORG / _INTAKE / _CASE / _ACCOUNTABILITY / _MEDIA / _NOTIFY / _CONSENT / _APPEAL.
 * Run with MIGRATION_DATABASE_URL (schema owner) after migrations.
 */
import pg from 'pg';

const ROLES = [
  { login: 'np_platform', group: 'np_platform_rw', env: 'NP_DB_PASSWORD_PLATFORM' },
  { login: 'np_iam', group: 'np_iam_rw', env: 'NP_DB_PASSWORD_IAM' },
  { login: 'np_audit', group: 'np_audit_reader', env: 'NP_DB_PASSWORD_AUDIT' },
  { login: 'np_relay', group: 'np_audit_relay', env: 'NP_DB_PASSWORD_RELAY' },
  { login: 'np_registry', group: 'np_registry_rw', env: 'NP_DB_PASSWORD_REGISTRY' },
  { login: 'np_citizen', group: 'np_citizen_rw', env: 'NP_DB_PASSWORD_CITIZEN' },
  { login: 'np_org', group: 'np_org_rw', env: 'NP_DB_PASSWORD_ORG' },
  { login: 'np_intake', group: 'np_intake_rw', env: 'NP_DB_PASSWORD_INTAKE' },
  { login: 'np_case', group: 'np_case_rw', env: 'NP_DB_PASSWORD_CASE' },
  { login: 'np_accountability', group: 'np_accountability_rw', env: 'NP_DB_PASSWORD_ACCOUNTABILITY' },
  { login: 'np_media', group: 'np_media_rw', env: 'NP_DB_PASSWORD_MEDIA' },
  { login: 'np_notify', group: 'np_notify_rw', env: 'NP_DB_PASSWORD_NOTIFY' },
  { login: 'np_consent', group: 'np_consent_rw', env: 'NP_DB_PASSWORD_CONSENT' },
  { login: 'np_appeal', group: 'np_appeal_rw', env: 'NP_DB_PASSWORD_APPEAL' },
  { login: 'np_ai', group: 'np_ai_rw', env: 'NP_DB_PASSWORD_AI' },
  { login: 'np_integ', group: 'np_integ_rw', env: 'NP_DB_PASSWORD_INTEG' },
  { login: 'np_agg', group: 'np_agg_rw', env: 'NP_DB_PASSWORD_AGG' },
  { login: 'np_mover', group: 'np_mover_rw', env: 'NP_DB_PASSWORD_MOVER' },
  { login: 'np_hub', group: 'np_hub_rw', env: 'NP_DB_PASSWORD_HUB' },
  { login: 'np_bridge', group: 'np_bridge_rw', env: 'NP_DB_PASSWORD_BRIDGE' },
  { login: 'np_geo', group: 'np_geo_rw', env: 'NP_DB_PASSWORD_GEO' },
  { login: 'np_party', group: 'np_party_rw', env: 'NP_DB_PASSWORD_PARTY' },
  { login: 'np_mcc', group: 'np_mcc_rw', env: 'NP_DB_PASSWORD_MCC' },
  { login: 'np_gov', group: 'np_gov_rw', env: 'NP_DB_PASSWORD_GOV' },
  { login: 'np_forum', group: 'np_forum_rw', env: 'NP_DB_PASSWORD_FORUM' },
  { login: 'np_learn', group: 'np_learn_rw', env: 'NP_DB_PASSWORD_LEARN' },
  { login: 'np_works', group: 'np_works_rw', env: 'NP_DB_PASSWORD_WORKS' },
  { login: 'np_audit_ground', group: 'np_audit_ground_rw', env: 'NP_DB_PASSWORD_AUDIT_GROUND' },
  { login: 'np_integrity', group: 'np_integrity_rw', env: 'NP_DB_PASSWORD_INTEGRITY' },
  { login: 'np_emergency', group: 'np_emergency_rw', env: 'NP_DB_PASSWORD_EMERGENCY' },
  { login: 'np_dropbox', group: 'np_dropbox_rw', env: 'NP_DB_PASSWORD_DROPBOX' },
  { login: 'np_files', group: 'np_files_rw', env: 'NP_DB_PASSWORD_FILES' },
  { login: 'np_vault', group: 'np_vault_rw', env: 'NP_DB_PASSWORD_VAULT' },
  { login: 'np_poll', group: 'np_poll_rw', env: 'NP_DB_PASSWORD_POLL' },
  { login: 'np_pub', group: 'np_pub_rw', env: 'NP_DB_PASSWORD_PUB' },
  { login: 'np_channel', group: 'np_channel_rw', env: 'NP_DB_PASSWORD_CHANNEL' },
  { login: 'np_intel', group: 'np_intel_rw', env: 'NP_DB_PASSWORD_INTEL' },
  { login: 'np_crisis', group: 'np_crisis_rw', env: 'NP_DB_PASSWORD_CRISIS' },
  { login: 'np_business', group: 'np_business_rw', env: 'NP_DB_PASSWORD_BUSINESS' },
  { login: 'np_crime', group: 'np_crime_rw', env: 'NP_DB_PASSWORD_CRIME' },
  { login: 'np_judiciary', group: 'np_judiciary_rw', env: 'NP_DB_PASSWORD_JUDICIARY' }
] as const;

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new pg.Client({ connectionString: url, application_name: 'np-db-roles' });
  await client.connect();
  try {
    for (const r of ROLES) {
      const pw = process.env[r.env];
      if (!pw || pw.length < 16) throw new Error(`${r.env} must be set (at least 16 characters)`);
      const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [r.login]);
      // Role names are constants above; the password is escaped as a literal by the driver.
      const lit = client.escapeLiteral(pw);
      if (exists.rowCount) await client.query(`ALTER ROLE ${r.login} WITH LOGIN PASSWORD ${lit}`);
      else await client.query(`CREATE ROLE ${r.login} WITH LOGIN PASSWORD ${lit}`);
      await client.query(`GRANT ${r.group} TO ${r.login}`);
      // Defensive: these service roles must never own objects or create schemas.
      await client.query(`ALTER ROLE ${r.login} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`);
      console.warn(`role ${r.login} ready (member of ${r.group})`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`NP-CFG-0001 db-roles failed: ${(err as Error).message}`);
  process.exit(1);
});
