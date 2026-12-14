/**
 * Keyed pseudonyms for client IP addresses.
 *
 * `security/crypto.ts` already says it, and `iam/rate-limit.ts` repeats it: an
 * unkeyed hash of a low-entropy value is not a pseudonym, it is the value in a
 * thin disguise. The whole IPv4 space is 2^32 SHA-256 computations — minutes on
 * one machine. A row `dropbox.rate_limits(bucket = sha256(ip), window_start)`
 * sitting in the same schema as `dropbox.reports(created_at)` therefore tells
 * anyone with database access which address filed which protected disclosure.
 *
 * Everything derived here goes through HMAC with a key that lives only in the
 * process, so the stored value is useless without it. The `purpose` prefix keeps
 * the pseudonyms of different uses unlinkable, so a forum author ref cannot be
 * matched against a dropbox rate-limit bucket.
 */
import { hkdfSync } from 'node:crypto';
import { lookupHash, type KeyRing } from './crypto.js';

/** Derives the IP-pseudonym key from the active field key. Rotating it simply retires old buckets. */
export function ipPseudonymKey(ring: KeyRing): Buffer {
  return Buffer.from(hkdfSync('sha256', ring.keys.get(ring.active)!, Buffer.alloc(0), 'np.ip.pseudonym.v1', 32));
}

/**
 * Rate-limit bucket key for an IP address: `"<kind>:<32 hex>"`. The visible
 * prefix is what NP-RATE-0001 reports, so limiter diagnostics still work.
 */
export function ipBucket(key: Buffer, kind: string, ip: string): string {
  return `${kind}:${lookupHash(key, `ratelimit:${kind}`, ip).subarray(0, 16).toString('hex')}`;
}

/**
 * Stored author reference for someone acting without any session: an anonymous
 * forum supporter, an unauthenticated hearing requester. Used only to stop one
 * person supporting the same request twice, so 12 bytes is ample.
 */
export function anonRef(key: Buffer, purpose: string, ip: string): string {
  return `anon:${lookupHash(key, `anonref:${purpose}`, ip).subarray(0, 12).toString('hex')}`;
}
