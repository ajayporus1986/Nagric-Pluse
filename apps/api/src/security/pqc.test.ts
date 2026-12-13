/**
 * Unit tests for the hybrid post-quantum cryptography module: ML-KEM-768
 * (FIPS 203) + X25519 key encapsulation, and ML-DSA-65 (FIPS 204) + Ed25519
 * signatures. Verifies real round-trips and real failure modes — no mocked
 * crypto, no shortcuts: every assertion exercises the actual algorithms.
 */
import { describe, expect, it } from 'vitest';
import {
  decodeHybridKemPublicKey, decodeHybridSigPublicKey, encodeHybridKemPublicKey, encodeHybridSigPublicKey,
  generateHybridKemKeyPair, generateHybridSigKeyPair, generatePodHybridKeyFile, hybridDecapsulate, hybridEncapsulate,
  hybridSign, hybridVerify, loadPodHybridKeys
} from './pqc.js';

describe('hybrid KEM (ML-KEM-768 + X25519)', () => {
  it('encapsulate/decapsulate recover the same 32-byte key', () => {
    const recipient = generateHybridKemKeyPair();
    const { wrapped, derivedKey } = hybridEncapsulate(recipient.publicKey, 'ctx:a');
    const recovered = hybridDecapsulate(recipient.secretKey, wrapped, 'ctx:a');
    expect(derivedKey).toHaveLength(32);
    expect(recovered.equals(derivedKey)).toBe(true);
  });

  it('two encapsulations to the same recipient produce different keys (ephemeral randomness)', () => {
    const recipient = generateHybridKemKeyPair();
    const a = hybridEncapsulate(recipient.publicKey, 'ctx');
    const b = hybridEncapsulate(recipient.publicKey, 'ctx');
    expect(a.wrapped).not.toBe(b.wrapped);
    expect(a.derivedKey.equals(b.derivedKey)).toBe(false);
  });

  it('a different context derives a different key from the same wrapped material', () => {
    const recipient = generateHybridKemKeyPair();
    const { wrapped, derivedKey } = hybridEncapsulate(recipient.publicKey, 'ctx:a');
    const wrongCtx = hybridDecapsulate(recipient.secretKey, wrapped, 'ctx:b');
    expect(wrongCtx.equals(derivedKey)).toBe(false);
  });

  it('the wrong recipient cannot recover the key (classical and PQ halves both must match)', () => {
    const recipient = generateHybridKemKeyPair();
    const attacker = generateHybridKemKeyPair();
    const { wrapped, derivedKey } = hybridEncapsulate(recipient.publicKey, 'ctx');
    expect(() => {
      const wrong = hybridDecapsulate(attacker.secretKey, wrapped, 'ctx');
      expect(wrong.equals(derivedKey)).toBe(false);
    }).not.toThrow();
  });

  it('public key encodes and decodes losslessly', () => {
    const kp = generateHybridKemKeyPair();
    const decoded = decodeHybridKemPublicKey(encodeHybridKemPublicKey(kp.publicKey));
    expect(decoded.x25519Pub.equals(kp.publicKey.x25519Pub)).toBe(true);
    expect(decoded.mlkemPub.equals(kp.publicKey.mlkemPub)).toBe(true);
  });

  it('rejects a malformed wire string', () => {
    const recipient = generateHybridKemKeyPair();
    expect(() => hybridDecapsulate(recipient.secretKey, 'not-a-real-envelope', 'ctx')).toThrow();
    expect(() => decodeHybridKemPublicKey('garbage')).toThrow();
  });

  it('ML-KEM-768 key sizes match the FIPS 203 Table 3 spec exactly', () => {
    const kp = generateHybridKemKeyPair();
    expect(kp.publicKey.mlkemPub).toHaveLength(1184);
    expect(kp.secretKey.mlkemSec).toHaveLength(2400);
  });
});

describe('hybrid signatures (ML-DSA-65 + Ed25519)', () => {
  it('a valid hybrid signature verifies', () => {
    const signer = generateHybridSigKeyPair();
    const msg = Buffer.from('np-agg-batch|v1|D144|2026-12-14|DAILY|' + 'ab'.repeat(32));
    const sig = hybridSign(msg, signer.secretKey);
    expect(hybridVerify(msg, sig, signer.publicKey)).toBe(true);
  });

  it('rejects a tampered message', () => {
    const signer = generateHybridSigKeyPair();
    const msg = Buffer.from('original message');
    const sig = hybridSign(msg, signer.secretKey);
    expect(hybridVerify(Buffer.from('tampered message'), sig, signer.publicKey)).toBe(false);
  });

  it('rejects verification against the wrong public key', () => {
    const signer = generateHybridSigKeyPair();
    const impostor = generateHybridSigKeyPair();
    const msg = Buffer.from('message');
    const sig = hybridSign(msg, signer.secretKey);
    expect(hybridVerify(msg, sig, impostor.publicKey)).toBe(false);
  });

  it('rejects a signature with the Ed25519 half tampered but ML-DSA half intact', () => {
    const signer = generateHybridSigKeyPair();
    const msg = Buffer.from('message');
    const sig = hybridSign(msg, signer.secretKey);
    const [tag, edPart, mldsaPart] = sig.split(':');
    const flipped = Buffer.from(edPart!, 'base64url');
    flipped[0] = (flipped[0]! ^ 0xff) & 0xff;
    const corrupted = [tag, flipped.toString('base64url'), mldsaPart].join(':');
    expect(hybridVerify(msg, corrupted, signer.publicKey)).toBe(false);
  });

  it('rejects a signature with the ML-DSA half tampered but Ed25519 half intact', () => {
    const signer = generateHybridSigKeyPair();
    const msg = Buffer.from('message');
    const sig = hybridSign(msg, signer.secretKey);
    const [tag, edPart, mldsaPart] = sig.split(':');
    const flipped = Buffer.from(mldsaPart!, 'base64url');
    flipped[0] = (flipped[0]! ^ 0xff) & 0xff;
    const corrupted = [tag, edPart, flipped.toString('base64url')].join(':');
    expect(hybridVerify(msg, corrupted, signer.publicKey)).toBe(false);
  });

  it('rejects a malformed wire string', () => {
    const signer = generateHybridSigKeyPair();
    expect(hybridVerify(Buffer.from('m'), 'not-a-real-signature', signer.publicKey)).toBe(false);
  });

  it('public key encodes and decodes losslessly', () => {
    const kp = generateHybridSigKeyPair();
    const decoded = decodeHybridSigPublicKey(encodeHybridSigPublicKey(kp.publicKey));
    expect(decoded.ed25519Pub.equals(kp.publicKey.ed25519Pub)).toBe(true);
    expect(decoded.mldsaPub.equals(kp.publicKey.mldsaPub)).toBe(true);
  });

  it('ML-DSA-65 key/signature sizes match the FIPS 204 spec exactly', () => {
    const kp = generateHybridSigKeyPair();
    const sig = hybridSign(Buffer.from('x'), kp.secretKey);
    const [, , mldsaSigB64] = sig.split(':');
    expect(kp.publicKey.mldsaPub).toHaveLength(1952);
    expect(Buffer.from(mldsaSigB64!, 'base64url')).toHaveLength(3309);
  });
});

describe('pod hybrid key-file bundle (disk/secrets round trip)', () => {
  it('a generated bundle survives a JSON.stringify/parse round trip (simulating a file write+read) and both KEM and signing still work', () => {
    const bundle = generatePodHybridKeyFile();
    const reloaded = JSON.parse(JSON.stringify(bundle));
    const { kem, sig } = loadPodHybridKeys(reloaded);

    const { wrapped, derivedKey } = hybridEncapsulate(kem.publicKey, 'ctx');
    const recovered = hybridDecapsulate(kem.secretKey, wrapped, 'ctx');
    expect(recovered.equals(derivedKey)).toBe(true);

    const msg = Buffer.from('federation batch');
    const s = hybridSign(msg, sig.secretKey);
    expect(hybridVerify(msg, s, sig.publicKey)).toBe(true);
  });
});
