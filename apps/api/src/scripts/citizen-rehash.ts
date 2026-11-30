/**
 * Rewrites citizen.citizens.mobile_hash as a keyed HMAC (migration 0016).
 *
 *   citizen-rehash            rewrite every row whose hash is not yet the keyed form
 *   citizen-rehash --dry-run  report what would change, write nothing
 *
 * Needs MIGRATION_DATABASE_URL (or DATABASE_URL), FIELD_ENCRYPTION_KEYS,
 * FIELD_ENCRYPTION_ACTIVE_KEY and, in production, CITIZEN_LOOKUP_KEY: the same
 * values the API runs with, or citizens will not be found at sign-in.
 * Idempotent: a row already holding the keyed hash is left alone.
 */
import pg from 'pg';
import { mobileAad } from '../citizen/routes.js';
import { buildKeyRing, citizenLookupKey, decryptField, lookupHash } from '../security/crypto.js';

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  const keys = process.env.FIELD_ENCRYPTION_KEYS;
  const active = process.env.FIELD_ENCRYPTION_ACTIVE_KEY;
  if (!url || !keys || !active) {
    console.error('needs MIGRATION_DATABASE_URL, FIELD_ENCRYPTION_KEYS and FIELD_ENCRYPTION_ACTIVE_KEY (and CITIZEN_LOOKUP_KEY in production)');
    process.exit(2);
  }
  if (process.env.NODE_ENV === 'production' && !process.env.CITIZEN_LOOKUP_KEY) {
    console.error('CITIZEN_LOOKUP_KEY is required in production');
    process.exit(2);
  }
  const ring = buildKeyRing(keys.split(','), active);
  const key = citizenLookupKey(process.env.CITIZEN_LOOKUP_KEY, ring);
  const client = new pg.Client({ connectionString: url, application_name: 'np-citizen-rehash' });
  await client.connect();
  let changed = 0;
  let total = 0;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string; mobile_hash: Buffer; mobile_number_enc: string }>(
      'SELECT id, mobile_hash, mobile_number_enc FROM citizen.citizens FOR UPDATE'
    );
    for (const r of rows) {
      total++;
      const next = lookupHash(key, 'mobile', decryptField(ring, r.mobile_number_enc, mobileAad(r.id)));
      if (next.equals(r.mobile_hash)) continue;
      changed++;
      if (!dryRun) await client.query('UPDATE citizen.citizens SET mobile_hash = $2 WHERE id = $1', [r.id, next]);
    }
    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
  console.log(`${dryRun ? '[dry run] ' : ''}${changed} of ${total} citizen lookup hashes ${dryRun ? 'would be ' : ''}rewritten`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
