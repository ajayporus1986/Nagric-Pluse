/**
 * Signed, encrypted Data Mover envelope helpers (spec F79, M2–M10):
 *   - AES-256-GCM payload encryption with KeyRing + AAD bound to (contractId, idempotencyKey)
 *   - SHA-256 canonical payload hash
 *   - Ed25519 envelope signature & verification
 */
import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { decryptField, encryptField, type KeyRing } from '../security/crypto.js';
import {
  decodeHybridKemPublicKey, hybridDecapsulate, hybridEncapsulate, hybridSign, hybridVerify,
  type HybridKemSecretKey, type HybridSigPublicKey, type HybridSigSecretKey
} from '../security/pqc.js';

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

// ---------------------------------------------------------------------------
// Hybrid post-quantum sealing: application-layer end-to-end encryption to a
// SPECIFIC receiving pod's hybrid KEM public key, plus a hybrid (ML-DSA-65 +
// Ed25519) signature. This does not replace the AES-256-GCM/Ed25519 path
// above — it is the stronger path used once a receiver has published a
// pqc_kem_public_key, protecting the payload independently of transport TLS
// (a classical-TLS "harvest now, decrypt later" quantum attack cannot read a
// payload that was never sent as TLS-protected plaintext in the first place).
// ---------------------------------------------------------------------------

export interface HybridSealedEnvelope {
  /** AES-256-GCM ciphertext of the JSON payload, keyed by the per-message key the KEM wrapped — NOT the shared KeyRing. */
  payloadCiphertext: string;
  payloadHash: Buffer;
  /** hkemenc-v1 wrapped one-time key, addressed to the receiver's hybrid KEM public key. */
  kemWrapped: string;
  /** hsigv-v1 hybrid signature (Ed25519 + ML-DSA-65) over the same signing bytes as the classical path. */
  signaturePqc: Buffer;
}

const kemContext = (senderPod: string, receiverPod: string, contractId: string, idempotencyKey: string) =>
  `np-mover-kem|v1|${senderPod}|${receiverPod}|${contractId}|${idempotencyKey}`;

/**
 * Seals a payload end-to-end to `receiverKemPublicKeyEncoded` (the receiving
 * pod's own registered hybrid KEM public key, hkem-v1 wire format), and
 * hybrid-signs it with this pod's signing key. The receiver recovers the
 * payload with `openEnvelopeHybrid` using its own secret key — no shared
 * secret or symmetric KeyRing is involved in the cross-pod leg at all.
 */
export function sealEnvelopeHybrid(
  senderPod: string,
  receiverPod: string,
  contractId: string,
  idempotencyKey: string,
  payload: unknown,
  receiverKemPublicKeyEncoded: string,
  signingKey: HybridSigSecretKey
): HybridSealedEnvelope {
  const json = JSON.stringify(payload);
  const payloadHash = createHash('sha256').update(json, 'utf8').digest();
  const receiverKem = decodeHybridKemPublicKey(receiverKemPublicKeyEncoded);
  const context = kemContext(senderPod, receiverPod, contractId, idempotencyKey);
  const { wrapped, derivedKey } = hybridEncapsulate(receiverKem, context);

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derivedKey, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const ct = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payloadCiphertext = ['hkemaes-v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join(':');

  const signaturePqc = Buffer.from(hybridSign(envelopeSigningBytes(contractId, idempotencyKey, payloadHash), signingKey), 'utf8');
  return { payloadCiphertext, payloadHash, kemWrapped: wrapped, signaturePqc };
}

/**
 * Reverses `sealEnvelopeHybrid` using this pod's own hybrid KEM secret key,
 * then verifies the hybrid signature against the sender's registered hybrid
 * signature public key. Throws if decryption or verification fails — a
 * caller must not use a payload whose signature did not check out.
 */
export function openEnvelopeHybrid(
  senderPod: string,
  receiverPod: string,
  contractId: string,
  idempotencyKey: string,
  sealed: Pick<HybridSealedEnvelope, 'payloadCiphertext' | 'kemWrapped' | 'signaturePqc'> & { payloadHash: Buffer },
  recipientKemSecretKey: HybridKemSecretKey,
  senderSigPublicKey: HybridSigPublicKey
): unknown {
  const context = kemContext(senderPod, receiverPod, contractId, idempotencyKey);
  const derivedKey = hybridDecapsulate(recipientKemSecretKey, sealed.kemWrapped, context);

  const [tag, ivB64, tagB64, ctB64] = sealed.payloadCiphertext.split(':');
  if (tag !== 'hkemaes-v1' || !ivB64 || !tagB64 || ctB64 === undefined) throw new Error('malformed hybrid envelope ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', derivedKey, Buffer.from(ivB64, 'base64url'));
  decipher.setAAD(Buffer.from(context, 'utf8'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const json = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]).toString('utf8');

  const sigOk = hybridVerify(
    envelopeSigningBytes(contractId, idempotencyKey, sealed.payloadHash),
    sealed.signaturePqc.toString('utf8'),
    senderSigPublicKey
  );
  if (!sigOk) throw new Error('hybrid signature did not verify');
  return JSON.parse(json);
}
