/**
 * Fixed-window rate limiting for the Phase 5 modules, each against its own
 * <schema>.rate_limits table (same pattern as intake/rate-limit.ts). The
 * schema name comes from a closed union, never from input, so interpolating
 * it into SQL cannot be injected.
 */
import type pg from 'pg';
import { AppError } from '../core/errors.js';

export type RateLimitedSchema = 'media' | 'notify' | 'consent' | 'appeal' | 'ai' | 'integ' | 'mover' | 'hub' | 'bridge' | 'geo' | 'party' | 'mcc' | 'gov' | 'forum' | 'learn' | 'works' | 'audit_ground' | 'integrity' | 'emergency' | 'dropbox' | 'files' | 'vault' | 'poll' | 'pub' | 'channel' | 'intel' | 'crisis' | 'business' | 'crime' | 'judiciary';

export async function moduleRateLimit(db: pg.Pool | pg.PoolClient, schema: RateLimitedSchema, bucket: string, limit: number, windowSeconds: number): Promise<void> {
  const t = `${schema}.rate_limits`;
  const { rows } = await db.query<{ hits: number }>(
    `INSERT INTO ${t} (bucket, window_start, hits) VALUES ($1, now(), 1)
     ON CONFLICT (bucket) DO UPDATE SET
       hits = CASE WHEN ${t}.window_start < now() - make_interval(secs => $2) THEN 1 ELSE ${t}.hits + 1 END,
       window_start = CASE WHEN ${t}.window_start < now() - make_interval(secs => $2) THEN now() ELSE ${t}.window_start END
     RETURNING hits`,
    [bucket, windowSeconds]
  );
  const hits = rows[0]?.hits ?? 0;
  if (hits > limit) throw new AppError('NP-RATE-0001', { bucket: bucket.split(':')[0], hits, limit, windowSeconds });
}
