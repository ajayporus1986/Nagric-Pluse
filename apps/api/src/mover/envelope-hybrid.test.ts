/**
 * Integration test for the hybrid post-quantum Data Mover envelope: a
 * sender pod seals a real payload end-to-end to a receiver pod's hybrid KEM
 * public key, and the receiver recovers and authenticates it with its own
 * secret key — exercising the exact path mover/routes.ts and worker/jobs.ts
 * use for real cross-pod case transfer (contract M3) once a peer has
 * published hybrid keys.
 */
import { describe, expect, it } from 'vitest';
import { generateHybridKemKeyPair, generateHybridSigKeyPair, encodeHybridKemPublicKey } from '../security/pqc.js';
import { openEnvelopeHybrid, sealEnvelopeHybrid } from './envelope.js';

describe('hybrid PQC Data Mover envelope (district pod -> state hub, end to end)', () => {
  it('seals and opens a real case-transfer payload', () => {
    const receiverKem = generateHybridKemKeyPair();
    const senderSig = generateHybridSigKeyPair();

    const payload = {
      referenceCode: 'NP-D144-2026-004821',
      targetNodeId: 'ST_UP',
      citizenGrievance: 'Pothole on Surajpur-Dadri link road, reported twice, unresolved 40 days',
      escalationReason: 'SLA_BREACH',
    };

    const sealed = sealEnvelopeHybrid(
      'D144', 'ST_UP_HUB', 'M3', 'idem-20261214-004821',
      payload, encodeHybridKemPublicKey(receiverKem.publicKey), senderSig.secretKey
    );

    const recovered = openEnvelopeHybrid(
      'D144', 'ST_UP_HUB', 'M3', 'idem-20261214-004821',
      sealed, receiverKem.secretKey, senderSig.publicKey
    );
    expect(recovered).toEqual(payload);
  });

  it('refuses to open with the wrong receiver secret key', () => {
    const realReceiver = generateHybridKemKeyPair();
    const impostor = generateHybridKemKeyPair();
    const senderSig = generateHybridSigKeyPair();
    const sealed = sealEnvelopeHybrid(
      'D144', 'ST_UP_HUB', 'M3', 'idem-1', { x: 1 }, encodeHybridKemPublicKey(realReceiver.publicKey), senderSig.secretKey
    );
    expect(() => openEnvelopeHybrid('D144', 'ST_UP_HUB', 'M3', 'idem-1', sealed, impostor.secretKey, senderSig.publicKey)).toThrow();
  });

  it('refuses a payload whose signature does not match the claimed sender', () => {
    const receiver = generateHybridKemKeyPair();
    const realSender = generateHybridSigKeyPair();
    const impostorSender = generateHybridSigKeyPair();
    const sealed = sealEnvelopeHybrid(
      'D144', 'ST_UP_HUB', 'M3', 'idem-2', { x: 1 }, encodeHybridKemPublicKey(receiver.publicKey), realSender.secretKey
    );
    // Verifier checks against the impostor's public key (simulating a forged senderPod claim).
    expect(() => openEnvelopeHybrid('D144', 'ST_UP_HUB', 'M3', 'idem-2', sealed, receiver.secretKey, impostorSender.publicKey)).toThrow();
  });

  it('refuses a ciphertext that was tampered with in transit', () => {
    const receiver = generateHybridKemKeyPair();
    const sender = generateHybridSigKeyPair();
    const sealed = sealEnvelopeHybrid(
      'D144', 'ST_UP_HUB', 'M3', 'idem-3', { amount: 100 }, encodeHybridKemPublicKey(receiver.publicKey), sender.secretKey
    );
    const tampered = { ...sealed, payloadCiphertext: sealed.payloadCiphertext.slice(0, -4) + 'XXXX' };
    expect(() => openEnvelopeHybrid('D144', 'ST_UP_HUB', 'M3', 'idem-3', tampered, receiver.secretKey, sender.publicKey)).toThrow();
  });

  it('refuses when the idempotency key (and therefore the KEM/AAD context) does not match — replay across contexts fails', () => {
    const receiver = generateHybridKemKeyPair();
    const sender = generateHybridSigKeyPair();
    const sealed = sealEnvelopeHybrid(
      'D144', 'ST_UP_HUB', 'M3', 'idem-original', { x: 1 }, encodeHybridKemPublicKey(receiver.publicKey), sender.secretKey
    );
    expect(() => openEnvelopeHybrid('D144', 'ST_UP_HUB', 'M3', 'idem-replayed', sealed, receiver.secretKey, sender.publicKey)).toThrow();
  });
});
