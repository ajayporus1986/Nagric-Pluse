/**
 * Volume limits and proof of personhood (Phase 5, spec F97).
 *
 * Limits come from platform.volume_limits (policy data, changed by the
 * VOLUME_LIMIT_SET quorum change request), never from code. Counters are kept
 * per person per day under an HMAC of the person and the limit, so the count
 * is enforceable without recording who did what.
 *
 * Proof of work for anonymous filing: the client fetches a signed challenge
 * and finds a nonce whose SHA-256 has the required number of leading zero
 * bits (default 12: about 4,000 hashes, under a second on a basic phone). It
 * slows bulk anonymous submissions without CAPTCHAs, which exclude people.
 * A person's own named complaint, emergency and whistleblower reports are
 * never blocked by any of this.
 *
 *   GET /public/pow     a fresh challenge and its difficulty
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { AppError } from '../core/errors.js';
import { query } from '../db/pools.js';
import type { App, AppDeps } from '../http/app.js';
import { citizenLookupKey, lookupHash, safeEqual } from '../security/crypto.js';

export async function limitValue(pool: pg.Pool, code: string): Promise<number> {
  const r = await query<{ value: number }>(pool, 'SELECT value FROM platform.volume_limits WHERE code = $1', [code]);
  return r.rows[0]?.value ?? 0;
}

/** Counts one use against today's limit. Returns false (and counts nothing) when the limit is reached. */
export async function takeDaily(pool: pg.Pool, key: Buffer, personRef: string, code: string): Promise<boolean> {
  const limit = await limitValue(pool, code);
  const bucket = lookupHash(key, 'volume', `${code}|${personRef}`);
  const r = await query<{ hits: number }>(
    pool,
    `INSERT INTO intake.volume_counters (bucket, day, hits) VALUES ($1, (now() AT TIME ZONE 'Asia/Kolkata')::date, 1)
     ON CONFLICT (bucket, day) DO UPDATE SET hits = intake.volume_counters.hits + 1 WHERE intake.volume_counters.hits < $2
     RETURNING hits`,
    [bucket, limit]
  );
  return Boolean(r.rowCount) && limit > 0;
}

const leadingZeroBits = (h: Buffer): number => {
  let n = 0;
  for (const byte of h) {
    if (byte === 0) { n += 8; continue; }
    n += Math.clz32(byte) - 24;
    break;
  }
  return n;
};

export function powKey(deps: AppDeps): Buffer {
  return lookupHash(citizenLookupKey(deps.cfg.CITIZEN_LOOKUP_KEY, deps.ring), 'pow-key', 'v1');
}

/** Checks the x-pow header ("<challenge>:<nonce>") for an anonymous filing; each challenge is usable once. */
export async function verifyPow(deps: AppDeps, header: unknown): Promise<void> {
  const bits = await limitValue(deps.pools.intake, 'ANON_POW');
  if (bits === 0) return;
  if (typeof header !== 'string' || header.length > 300) throw new AppError('NP-INTAKE-0017', { reason: 'missing' });
  const cut = header.lastIndexOf(':');
  const challenge = header.slice(0, cut);
  const nonce = header.slice(cut + 1);
  const [exp, rand, sig] = challenge.split('.');
  if (!exp || !rand || !sig || !/^[0-9]{1,16}$/.test(nonce) || Number(exp) < Date.now() / 1000) throw new AppError('NP-INTAKE-0017', { reason: 'malformed or expired' });
  const want = createHmac('sha256', powKey(deps)).update(`${exp}.${rand}`).digest('base64url');
  if (!safeEqual(Buffer.from(sig), Buffer.from(want))) throw new AppError('NP-INTAKE-0017', { reason: 'bad signature' });
  if (leadingZeroBits(createHash('sha256').update(`${challenge}:${nonce}`).digest()) < bits) throw new AppError('NP-INTAKE-0017', { reason: 'too easy' });
  await query(deps.pools.intake, 'DELETE FROM intake.pow_used WHERE expires_at < now()');
  const used = await query(deps.pools.intake, 'INSERT INTO intake.pow_used (challenge_hash, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING', [createHash('sha256').update(challenge).digest(), Number(exp)]);
  if (!used.rowCount) throw new AppError('NP-INTAKE-0017', { reason: 'reused' });
}

/** Solves a challenge (used by tests and server-side tools; the web app does the same in the browser). */
export function solvePow(challenge: string, bits: number): string {
  for (let n = 0; ; n++) {
    if (leadingZeroBits(createHash('sha256').update(`${challenge}:${n}`).digest()) >= bits) return String(n);
  }
}

export function registerLimitRoutes(app: App, deps: AppDeps): void {
  app.get('/api/v1/public/pow', { config: { access: { kind: 'public' } } }, async () => {
    const bits = await limitValue(deps.pools.intake, 'ANON_POW');
    const exp = Math.floor(Date.now() / 1000) + 600;
    const rand = randomBytes(12).toString('base64url');
    const sig = createHmac('sha256', powKey(deps)).update(`${exp}.${rand}`).digest('base64url');
    return { challenge: `${exp}.${rand}.${sig}`, bits, expiresAt: new Date(exp * 1000).toISOString() };
  });

  app.get('/api/v1/public/data-trust-charter', { config: { access: { kind: 'public' } } }, async () => {
    const r = await query<{ version: number; text_en: string; text_hi: string; published_at: string }>(
      deps.pools.intake, 'SELECT version, text_en, text_hi, published_at FROM platform.charter_versions ORDER BY version DESC'
    );
    const [current, ...older] = r.rows;
    return {
      current: current ? { version: current.version, textEn: current.text_en, textHi: current.text_hi, publishedAt: current.published_at } : null,
      history: older.map((v) => ({ version: v.version, publishedAt: v.published_at }))
    };
  });
}
