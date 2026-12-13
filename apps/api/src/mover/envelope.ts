/**
 * Signed, encrypted Data Mover envelope helpers (spec F79, M2–M10):
 *   - AES-256-GCM payload encryption with KeyRing + AAD bound to (contractId, idempotencyKey)
 *   - SHA-256 canonical payload hash
 *   - Ed25519 envelope signature & verification
 */
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { decryptField, encryptField, type KeyRing } from '../security/crypto.js';

export interface SealedEnvelope {
  payloadEnc: string;
  payloadHash: Buffer;
  signature: Buffer | null;
}

const envelopeAad = (contractId: string, idempotencyKey: string) => `mover:${contractId}:${idempotencyKey}`;

export function envelopeSigningBytes(contractId: string, idempotencyKey: string, payloadHash: Buffer): Buffer {
  return Buffer.from(`np-mover|v1|${contractId}|${idempotencyKey}|${payloadHash.toString('hex')}`, 'utf8');
}

export function encryptEnvelope(
  ring: KeyRing,
  contractId: string,
  idempotencyKey: string,
  payload: unknown,
  privateKey: KeyObject | null
): SealedEnvelope {
  const json = JSON.stringify(payload);
  const payloadHash = createHash('sha256').update(json, 'utf8').digest();
  const payloadEnc = encryptField(ring, json, envelopeAad(contractId, idempotencyKey));
  const signature = privateKey ? sign(null, envelopeSigningBytes(contractId, idempotencyKey, payloadHash), privateKey) : null;
  return { payloadEnc, payloadHash, signature };
}

export function decryptEnvelopePayload(ring: KeyRing, contractId: string, idempotencyKey: string, payloadEnc: string): unknown {
  const raw = decryptField(ring, payloadEnc, envelopeAad(contractId, idempotencyKey));
  return JSON.parse(raw);
}

export function verifyEnvelopeSignature(
  publicKeyPem: string,
  contractId: string,
  idempotencyKey: string,
  payloadHash: Buffer,
  signature: Buffer
): boolean {
  try {
    return verify(null, envelopeSigningBytes(contractId, idempotencyKey, payloadHash), createPublicKey(publicKeyPem), signature);
  } catch {
    return false;
  }
}
