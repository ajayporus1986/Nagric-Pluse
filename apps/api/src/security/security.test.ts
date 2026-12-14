/** Unit tests for password hashing, field encryption and TOTP. */
import { createHash, createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildKeyRing, citizenLookupKey, decryptField, encryptField, generateNumericOtp, generateOneTimePassword,
  hashPassword, lookupHash, passwordProblems, safeEqual, sha256, verifyPassword
} from './crypto.js';
import { base32Decode, base32Encode, generateTotpSecret, otpauthUri, totpAt, verifyTotp } from './totp.js';
import { K_THRESHOLD, privatizeCount, publishCell, sampleLaplace } from '../agg/privacy.js';
import { aggCellLeafHash, batchSignMessage, merkleRoot } from '../agg/merkle.js';
import { decryptEnvelopePayload, encryptEnvelope, verifyEnvelopeSignature } from '../mover/envelope.js';
import { mccBundleMessage } from '../mcc/routes.js';
import { verifyLotDraw } from '../gov/routes.js';
import { computeVaultItemHash } from '../vault/routes.js';
import { haversineMeters } from '../works/routes.js';
import { verifyWebhookHmac } from '../integ/routes.js';

const key = () => randomBytes(32).toString('base64');

describe('passwords', () => {
  it('hashes and verifies, rejects wrong passwords and malformed hashes', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h.startsWith('scrypt$32768$8$1$')).toBe(true);
    expect(await verifyPassword('correct horse battery staple', h)).toBe(true);
    expect(await verifyPassword('correct horse battery stapler', h)).toBe(false);
    expect(await verifyPassword('x', 'bcrypt$whatever')).toBe(false);
  });
  it('salts every hash', async () => {
    expect(await hashPassword('same password here')).not.toBe(await hashPassword('same password here'));
  });
  it('applies the password policy', () => {
    expect(passwordProblems('short', 'ajay')).toContain('at least 12 characters');
    expect(passwordProblems('ajay-is-my-password', 'ajay')).toContain('must not contain the username');
    expect(passwordProblems('aaaaaaaaaaaaaaa', 'x')).toContain('too few distinct characters');
    expect(passwordProblems('a long passphrase 2026', 'ajay')).toEqual([]);
  });
});

describe('field encryption', () => {
  it('round-trips Hindi text and binds to context', () => {
    const ring = buildKeyRing([`v1:${key()}`], 'v1');
    const ct = encryptField(ring, 'गौतम बुद्ध नगर', 'ctx:1');
    expect(decryptField(ring, ct, 'ctx:1')).toBe('गौतम बुद्ध नगर');
    expect(() => decryptField(ring, ct, 'ctx:2')).toThrow();
  });
  it('detects tampering', () => {
    const ring = buildKeyRing([`v1:${key()}`], 'v1');
    const parts = encryptField(ring, 'secret', 'a').split(':');
    parts[3] = Buffer.from('xxxxxx').toString('base64url');
    expect(() => decryptField(ring, parts.join(':'), 'a')).toThrow();
  });
  it('rotates keys: old values still decrypt, new values use the active key', () => {
    const k1 = key();
    const old = encryptField(buildKeyRing([`v1:${k1}`], 'v1'), 'x', 'a');
    const ring2 = buildKeyRing([`v1:${k1}`, `v2:${key()}`], 'v2');
    expect(decryptField(ring2, old, 'a')).toBe('x');
    expect(encryptField(ring2, 'x', 'a').startsWith('v2:')).toBe(true);
  });
  it('rejects bad keys', () => {
    expect(() => buildKeyRing(['v1:c2hvcnQ='], 'v1')).toThrow();
    expect(() => buildKeyRing([`v1:${key()}`], 'v9')).toThrow();
  });
});

describe('TOTP', () => {
  // RFC 6238 Appendix B test secret ("12345678901234567890"), SHA-1.
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC 6238 test vectors (last 6 digits)', () => {
    expect(totpAt(secret, 59_000)).toBe('287082');
    expect(totpAt(secret, 1_111_111_109_000)).toBe('081804');
    expect(totpAt(secret, 1_234_567_890_000)).toBe('005924');
  });
  it('base32 round-trips', () => {
    const b = randomBytes(20);
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });
  it('accepts one step of drift, rejects replays and malformed codes', () => {
    const now = 1_800_000_000_000;
    const code = totpAt(secret, now - 30_000);
    const step = verifyTotp(secret, code, now, null);
    expect(step).not.toBeNull();
    expect(verifyTotp(secret, code, now, step)).toBeNull();
    expect(verifyTotp(secret, totpAt(secret, now - 90_000), now, null)).toBeNull();
    expect(verifyTotp(secret, '12345', now, null)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now, null)).toBeNull();
  });
});

describe('citizen lookup hashes', () => {
  const ring = buildKeyRing([`v1:${randomBytes(32).toString('base64')}`], 'v1');

  it('are keyed: not a plain SHA-256, and different under a different key', () => {
    const k1 = citizenLookupKey(undefined, ring);
    const k2 = citizenLookupKey(randomBytes(32).toString('base64'), ring);
    const h1 = lookupHash(k1, 'mobile', '9876543210');
    expect(h1.equals(sha256('9876543210'))).toBe(false);
    expect(h1.equals(lookupHash(k2, 'mobile', '9876543210'))).toBe(false);
    expect(h1.equals(lookupHash(k1, 'mobile', '9876543210'))).toBe(true);
  });

  it('separate purposes so a mobile hash never equals an OTP hash of the same text', () => {
    const k = citizenLookupKey(undefined, ring);
    expect(lookupHash(k, 'mobile', '123456').equals(lookupHash(k, 'otp', '123456'))).toBe(false);
  });

  it('derives a stable key from the field key, and rejects an explicit key of the wrong size', () => {
    expect(citizenLookupKey(undefined, ring).equals(citizenLookupKey(undefined, ring))).toBe(true);
    expect(() => citizenLookupKey(randomBytes(16).toString('base64'), ring)).toThrow();
  });

  it('safeEqual, OTP/password generators & otpauth URI satisfy security invariants', () => {
    expect(safeEqual(Buffer.from('abc'), Buffer.from('ab'))).toBe(false);
    expect(safeEqual(Buffer.from('abc'), Buffer.from('abc'))).toBe(true);
    const otp = generateOneTimePassword();
    expect(otp).toHaveLength(20);
    expect(generateNumericOtp(6)).toMatch(/^\d{6}$/);
    const sec = generateTotpSecret();
    expect(base32Decode(sec).length).toBe(20);
    expect(otpauthUri(sec, 'officer@np')).toContain('otpauth://totp/');
  });
});

describe('Phase 6–10 cryptography, differential privacy, and canonical hashing', () => {
  it('enforces k=20 threshold on counts and avgResolutionHours in publishCell', () => {
    expect(K_THRESHOLD).toBe(20);
    expect(publishCell({ filed: 19, resolved: 10, overdue: 2, escalated: 1, avgResolutionHours: 12.5 })).toEqual({
      suppressed: true, filedPublished: null, resolvedPublished: null, overduePublished: null, escalatedPublished: null, avgResolutionHours: null
    });
    const belowResolved = publishCell({ filed: 25, resolved: 1, overdue: 0, escalated: 0, avgResolutionHours: 1.25 });
    expect(belowResolved.suppressed).toBe(false);
    expect(belowResolved.avgResolutionHours).toBeNull();
    const above = publishCell({ filed: 30, resolved: 25, overdue: 2, escalated: 1, avgResolutionHours: 14.5 });
    expect(above.suppressed).toBe(false);
    expect(above.filedPublished).toBeGreaterThanOrEqual(0);
    expect(above.avgResolutionHours).not.toBeNull();
    expect(sampleLaplace(0)).toBe(0);
    expect(privatizeCount(0, 1.0)).toBeGreaterThanOrEqual(0);
  });

  it('commits Merkle leaves with domain separation and verifies Ed25519 Mover envelopes with AAD', () => {
    const empty = merkleRoot([]);
    expect(empty.equals(createHash('sha256').update('np-empty-merkle-v1').digest())).toBe(true);
    const leafA = aggCellLeafHash({
      periodStart: '2026-11-01T00:00:00.000Z', periodKind: 'DAILY', nodeId: 'D144', entityCode: 'PWD',
      category: 'STANDARD', filedPublished: 25, resolvedPublished: 20, overduePublished: 1, escalatedPublished: 0, suppressed: false
    });
    const leafB = aggCellLeafHash({
      periodStart: '2026-11-01T00:00:00.000Z', periodKind: 'DAILY', nodeId: 'D144', entityCode: 'PHED',
      category: 'STANDARD', filedPublished: 22, resolvedPublished: 18, overduePublished: 0, escalatedPublished: 0, suppressed: false
    });
    const r1 = merkleRoot([leafA, leafB]);
    const r2 = merkleRoot([leafB, leafA]);
    expect(r1.equals(r2)).toBe(false);
    expect(batchSignMessage('pod-1', '2026-11-01T00:00:00.000Z', 'DAILY', r1).toString()).toContain('np-agg-batch|v1|pod-1|');

    const ring = buildKeyRing([`v1:${key()}`], 'v1');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const sealed = encryptEnvelope(ring, 'M4', 'k-001', { secret: 'transfer' }, privateKey);
    expect(decryptEnvelopePayload(ring, 'M4', 'k-001', sealed.payloadEnc)).toEqual({ secret: 'transfer' });
    expect(() => decryptEnvelopePayload(ring, 'M3', 'k-001', sealed.payloadEnc)).toThrow();
    expect(verifyEnvelopeSignature(pubPem, 'M4', 'k-001', sealed.payloadHash, sealed.signature!)).toBe(true);
    expect(verifyEnvelopeSignature(pubPem, 'M4', 'k-002', sealed.payloadHash, sealed.signature!)).toBe(false);
  });

  it('validates canonical vault hashes, VRF lot draws, MCC bundles, Haversine & HMAC webhooks', () => {
    const genesis = sha256('np-vault-genesis-v1');
    const oid = 'a'.repeat(32);
    const h1 = computeVaultItemHash(genesis, oid, 1, 'POSTING', { b: 2, a: { z: 9, c: 3 } }, 'summary');
    const h2 = computeVaultItemHash(genesis, oid, 1, 'POSTING', { a: { c: 3, z: 9 }, b: 2 }, 'summary');
    expect(h1.equals(h2)).toBe(true);
    expect(h1.equals(computeVaultItemHash(genesis, oid, 2, 'POSTING', { a: { c: 3, z: 9 }, b: 2 }, 'summary'))).toBe(false);

    expect(mccBundleMessage(1, 'D144', 'ORD-1', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', '00'.repeat(32)).toString()).toContain('np-mcc-bundle|v1|1|D144|');
    expect(verifyLotDraw('seed-123', ['a', 'b', 'c'], 'z')).toBe(false);
    expect(haversineMeters(28.5355, 77.3910, 28.5355, 77.3910)).toBe(0);

    const payload = JSON.stringify({ externalId: 'CPG-1', eventType: 'SYNC', payload: { ok: true } });
    const sig = createHmac('sha256', 'wh-secret').update(payload, 'utf8').digest('hex');
    expect(verifyWebhookHmac('wh-secret', payload, sig)).toBe(true);
    expect(verifyWebhookHmac('wh-secret', payload, `sha256=${sig.toUpperCase()}`)).toBe(true);
    expect(verifyWebhookHmac('wh-secret', payload, 'bad')).toBe(false);
    expect(verifyWebhookHmac('wrong-secret', payload, sig)).toBe(false);
  });
});
