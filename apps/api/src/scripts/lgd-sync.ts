/**
 * Loads a Local Government Directory export into platform.lgd_units (F81).
 *
 *   lgd-sync <file.json>     replace the snapshot with the file's units
 *
 * The file is a JSON array of { lgdCode, level, parentCode, nameEn, nameHi? }
 * (levels: STATE, DISTRICT, SUBDISTRICT, BLOCK, URBAN_BODY, WARD, VILLAGE),
 * produced from the LGD downloads by the operator. Nothing is added to the
 * area tree here: GET /platform/coverage lists what is missing, and governors
 * add it through SCOPE_NODE_ADD change requests. Run nightly from cron.
 */
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { z } from 'zod';

const unit = z.object({
  lgdCode: z.string().regex(/^[0-9]{1,12}$/),
  level: z.enum(['STATE', 'DISTRICT', 'SUBDISTRICT', 'BLOCK', 'URBAN_BODY', 'WARD', 'VILLAGE']),
  parentCode: z.string().regex(/^[0-9]{1,12}$/).nullable(),
  nameEn: z.string().min(1).max(200),
  nameHi: z.string().min(1).max(200).optional()
}).strict();

async function main(): Promise<void> {
  const file = process.argv[2];
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!file || !url) {
    console.error('usage: lgd-sync <file.json>  (needs MIGRATION_DATABASE_URL or DATABASE_URL)');
    process.exit(2);
  }
  const units = z.array(unit).max(1_000_000).parse(JSON.parse(await readFile(file, 'utf8')));
  const client = new pg.Client({ connectionString: url, application_name: 'np-lgd-sync' });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM platform.lgd_units');
    for (let i = 0; i < units.length; i += 1000) {
      const chunk = units.slice(i, i + 1000);
      await client.query(
        `INSERT INTO platform.lgd_units (lgd_code, level, parent_code, name_en, name_hi)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])`,
        [chunk.map((u) => u.lgdCode), chunk.map((u) => u.level), chunk.map((u) => u.parentCode), chunk.map((u) => u.nameEn), chunk.map((u) => u.nameHi ?? null)]
      );
    }
    await client.query('COMMIT');
    console.log(`${units.length} LGD units loaded`);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
