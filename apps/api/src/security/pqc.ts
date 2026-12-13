/**
 * Hybrid post-quantum cryptography primitives.
 *
 * FIPS-certified algorithms only (per explicit instruction): ML-KEM (FIPS 203)
 * for key encapsulation and ML-DSA (FIPS 204) for signatures, from the audited
 * @noble/post-quantum implementation. Falcon and SLH-DSA are available in that
 * library but are NOT used here — Falcon is not yet FIPS-standardized, and
 * SLH-DSA is not needed for this design.
 *
 * Every operation here is a HYBRID: the post-quantum half is combined with a
 * classical primitive (X25519 for key agreement, Ed25519 for signatures), and
 * BOTH halves must hold for the combined operation to succeed. This is the
 * standard hybrid construction recommended by NIST/IETF during the PQC
 * transition: if ML-KEM/ML-DSA turn out to have an unknown weakness, the
 * classical half still protects the data; if a quantum computer later breaks
 * the classical half (Shor's algorithm breaks X25519/Ed25519), the ML-KEM/
 * ML-DSA half still protects it. Neither half alone is trusted.
 *
 * KEM combiner: this library's own bundled hybrid.js documents itself as
 * "flawed and likely redundant" and recommends composing hybrids at the
 * application layer instead — this module is that application-layer
 * composition, using the same simple-concatenation-plus-domain-separated-HKDF
 * combiner pattern the library's own doc comment recommends (the "GPG"
 * pattern: combiner = HKDF(pqShare || classicalShare || context)).
 */
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

// ---------------------------------------------------------------------------
// Hybrid KEM: ML-KEM-768 (FIPS 203) + X25519
// ---------------------------------------------------------------------------

export interface HybridKemPublicKey {
  /** Raw X25519 public key bytes (32 bytes). */
  x25519Pub: Buffer;
  /** Raw ML-KEM-768 public key bytes (1184 bytes). */
  mlkemPub: Buffer;
}

export interface HybridKemSecretKey {
  x25519Priv: KeyObject;
  mlkemSec: Buffer;
}

export interface HybridKemKeyPair {
  publicKey: HybridKemPublicKey;
  secretKey: HybridKemSecretKey;
}

/** Generates a fresh hybrid KEM keypair. Each pod generates exactly one of these as its long-term "data-at-rest" / "inter-pod" key encapsulation identity. */
export function generateHybridKemKeyPair(): HybridKemKeyPair {
  const { publicKey: x25519Pub, privateKey: x25519Priv } = generateKeyPairSync('x25519');
  const seed = randomBytes(ml_kem768.lengths.seed!);
  const { secretKey: mlkemSec, publicKey: mlkemPub } = ml_kem768.keygen(seed);
  return {
    publicKey: { x25519Pub: x25519Pub.export({ type: 'spki', format: 'der' }), mlkemPub: Buffer.from(mlkemPub) },
    secretKey: { x25519Priv, mlkemSec: Buffer.from(mlkemSec) },
  };
}

/** Serializes a hybrid public key to a single base64url string for storage/transmission (e.g. in hub.pod_roster). */
export function encodeHybridKemPublicKey(pk: HybridKemPublicKey): string {
  return `hkem-v1:${pk.x25519Pub.toString('base64url')}:${pk.mlkemPub.toString('base64url')}`;
}

export function decodeHybridKemPublicKey(encoded: string): HybridKemPublicKey {
  const [tag, x25519B64, mlkemB64] = encoded.split(':');
  if (tag !== 'hkem-v1' || !x25519B64 || !mlkemB64) throw new Error('malformed hybrid KEM public key');
  return { x25519Pub: Buffer.from(x25519B64, 'base64url'), mlkemPub: Buffer.from(mlkemB64, 'base64url') };
}

export interface HybridEncapsulation {
  /** Wire format carrying both ciphertexts, to be stored/sent alongside the encrypted payload. */
  wrapped: string;
  /** 32-byte symmetric key derived from both shared secrets, for AES-256-GCM. */
  derivedKey: Buffer;
}

/**
 * Encapsulates a fresh 32-byte symmetric key to the given recipient's hybrid
 * public key. The caller uses `derivedKey` to AES-256-GCM-encrypt the actual
 * payload; `wrapped` travels with the ciphertext so the recipient can recover
 * the same key via `hybridDecapsulate`.
 */
export function hybridEncapsulate(recipient: HybridKemPublicKey, context: string): HybridEncapsulation {
  // Classical half: ephemeral X25519 ECDH.
  const ephemeral = generateKeyPairSync('x25519');
  const recipientX25519 = recipient.x25519Pub.length > 0
    ? importX25519PublicKeyDer(recipient.x25519Pub)
    : (() => { throw new Error('recipient x25519 public key missing'); })();
  const classicalShare = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientX25519 });

  // Post-quantum half: ML-KEM-768 encapsulation (FIPS 203).
  const msg = randomBytes(ml_kem768.lengths.msgRand!);
  const { cipherText, sharedSecret: pqShare } = ml_kem768.encapsulate(recipient.mlkemPub, msg);

  const derivedKey = combine(Buffer.from(pqShare), Buffer.from(classicalShare), context);
  const ephemeralPubDer = ephemeral.publicKey.export({ type: 'spki', format: 'der' });
  const wrapped = [
    'hkemenc-v1',
    ephemeralPubDer.toString('base64url'),
    Buffer.from(cipherText).toString('base64url'),
  ].join(':');
  return { wrapped, derivedKey };
}

/** Recovers the symmetric key a sender produced with `hybridEncapsulate`, using this pod's own hybrid secret key. */
export function hybridDecapsulate(secretKey: HybridKemSecretKey, wrapped: string, context: string): Buffer {
  const [tag, ephemeralPubB64, cipherTextB64] = wrapped.split(':');
  if (tag !== 'hkemenc-v1' || !ephemeralPubB64 || !cipherTextB64) throw new Error('malformed hybrid KEM ciphertext');
  const ephemeralPub = importX25519PublicKeyDer(Buffer.from(ephemeralPubB64, 'base64url'));
  const classicalShare = diffieHellman({ privateKey: secretKey.x25519Priv, publicKey: ephemeralPub });
  const cipherText = Buffer.from(cipherTextB64, 'base64url');
  const pqShare = ml_kem768.decapsulate(cipherText, secretKey.mlkemSec);
  return combine(Buffer.from(pqShare), Buffer.from(classicalShare), context);
}

/** Domain-separated HKDF combiner over both shared secrets. Deterministic, order-fixed, context-bound. */
function combine(pqShare: Buffer, classicalShare: Buffer, context: string): Buffer {
  const ikm = Buffer.concat([pqShare, classicalShare]);
  const salt = Buffer.from('np-hybrid-kem-combiner-v1', 'utf8');
  const info = Buffer.from(context, 'utf8');
  return Buffer.from(hkdfSync('sha384', ikm, salt, info, 32));
}

function importX25519PublicKeyDer(der: Buffer): KeyObject {
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

// ---------------------------------------------------------------------------
// Key-file serialization (a pod's long-term hybrid identity, one JSON bundle
// per key type, analogous to the existing Ed25519 PEM file for batch signing)
// ---------------------------------------------------------------------------

export interface HybridPodKeyFile {
  kem: { publicKey: string; x25519PrivPem: string; mlkemSecB64: string };
  sig: { publicKey: string; ed25519PrivPem: string; mldsaSecB64: string };
}

/** Generates a fresh KEM+signature hybrid identity for a pod, in the JSON shape written to disk/secrets. */
export function generatePodHybridKeyFile(): HybridPodKeyFile {
  const kem = generateHybridKemKeyPair();
  const sig = generateHybridSigKeyPair();
  return {
    kem: {
      publicKey: encodeHybridKemPublicKey(kem.publicKey),
      x25519PrivPem: kem.secretKey.x25519Priv.export({ type: 'pkcs8', format: 'pem' }).toString(),
      mlkemSecB64: kem.secretKey.mlkemSec.toString('base64'),
    },
    sig: {
      publicKey: encodeHybridSigPublicKey(sig.publicKey),
      ed25519PrivPem: sig.secretKey.ed25519Priv.export({ type: 'pkcs8', format: 'pem' }).toString(),
      mldsaSecB64: sig.secretKey.mldsaSec.toString('base64'),
    },
  };
}

/** Reconstructs the usable key objects from a key-file bundle (loaded with JSON.parse). */
export function loadPodHybridKeys(file: HybridPodKeyFile): { kem: HybridKemKeyPair; sig: HybridSigKeyPair } {
  const kemPub = decodeHybridKemPublicKey(file.kem.publicKey);
  const kem: HybridKemKeyPair = {
    publicKey: kemPub,
    secretKey: {
      x25519Priv: createPrivateKey({ key: file.kem.x25519PrivPem, format: 'pem' }),
      mlkemSec: Buffer.from(file.kem.mlkemSecB64, 'base64'),
    },
  };
  const sigPub = decodeHybridSigPublicKey(file.sig.publicKey);
  const sig: HybridSigKeyPair = {
    publicKey: sigPub,
    secretKey: {
      ed25519Priv: createPrivateKey({ key: file.sig.ed25519PrivPem, format: 'pem' }),
      mldsaSec: Buffer.from(file.sig.mldsaSecB64, 'base64'),
    },
  };
  return { kem, sig };
}

// ---------------------------------------------------------------------------
// Hybrid signatures: ML-DSA-65 (FIPS 204) + Ed25519
// ---------------------------------------------------------------------------

export interface HybridSigSecretKey {
  ed25519Priv: KeyObject;
  mldsaSec: Buffer;
}

export interface HybridSigPublicKey {
  ed25519Pub: Buffer;
  mldsaPub: Buffer;
}

export interface HybridSigKeyPair {
  publicKey: HybridSigPublicKey;
  secretKey: HybridSigSecretKey;
}

export function generateHybridSigKeyPair(): HybridSigKeyPair {
  const { publicKey: ed25519Pub, privateKey: ed25519Priv } = generateKeyPairSync('ed25519');
  const seed = randomBytes(ml_dsa65.lengths.seed!);
  const { secretKey: mldsaSec, publicKey: mldsaPub } = ml_dsa65.keygen(seed);
  return {
    publicKey: { ed25519Pub: ed25519Pub.export({ type: 'spki', format: 'der' }), mldsaPub: Buffer.from(mldsaPub) },
    secretKey: { ed25519Priv, mldsaSec: Buffer.from(mldsaSec) },
  };
}

export function encodeHybridSigPublicKey(pk: HybridSigPublicKey): string {
  return `hsig-v1:${pk.ed25519Pub.toString('base64url')}:${pk.mldsaPub.toString('base64url')}`;
}

export function decodeHybridSigPublicKey(encoded: string): HybridSigPublicKey {
  const [tag, edB64, mldsaB64] = encoded.split(':');
  if (tag !== 'hsig-v1' || !edB64 || !mldsaB64) throw new Error('malformed hybrid signature public key');
  return { ed25519Pub: Buffer.from(edB64, 'base64url'), mldsaPub: Buffer.from(mldsaB64, 'base64url') };
}

/** Produces a hybrid signature: an Ed25519 signature AND an ML-DSA-65 signature over the same message, wire-encoded together. */
export function hybridSign(message: Buffer, secretKey: HybridSigSecretKey): string {
  const edSig = edSign(null, message, secretKey.ed25519Priv);
  const mldsaSig = ml_dsa65.sign(message, secretKey.mldsaSec);
  return ['hsigv-v1', edSig.toString('base64url'), Buffer.from(mldsaSig).toString('base64url')].join(':');
}

/**
 * Verifies a hybrid signature. Returns true only if BOTH the Ed25519 and the
 * ML-DSA-65 signatures verify — a forgery must break both primitives at once.
 */
export function hybridVerify(message: Buffer, encoded: string, publicKey: HybridSigPublicKey): boolean {
  const [tag, edSigB64, mldsaSigB64] = encoded.split(':');
  if (tag !== 'hsigv-v1' || !edSigB64 || !mldsaSigB64) return false;
  try {
    const edPub = createPublicKey({ key: publicKey.ed25519Pub, format: 'der', type: 'spki' });
    const edOk = edVerify(null, message, edPub, Buffer.from(edSigB64, 'base64url'));
    const mldsaOk = ml_dsa65.verify(Buffer.from(mldsaSigB64, 'base64url'), message, publicKey.mldsaPub);
    return edOk && mldsaOk;
  } catch {
    return false;
  }
}
