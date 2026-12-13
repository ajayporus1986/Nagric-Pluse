/**
 * Cached loader for a pod's own hybrid PQC key-file bundle (security/pqc.ts),
 * written by scripts/generate-pod-pqc-keys.ts to the path named by
 * FEDERATION_PQC_KEY_FILE. Shared by mover/routes.ts, agg/routes.ts,
 * hub/routes.ts and worker/jobs.ts so the private key material (an X25519 PEM,
 * an Ed25519 PEM, and the ML-KEM/ML-DSA secret keys) is parsed and
 * reconstructed into KeyObjects/typed arrays once per process, not once per
 * request.
 *
 * A pod with no FEDERATION_PQC_KEY_FILE configured, or whose file fails to
 * read or parse, gets `null` here and falls back to the pre-existing
 * Ed25519-only federation path everywhere this is consulted -- never a thrown
 * error that would take down envelope delivery.
 */
import { readFile } from 'node:fs/promises';
import { loadPodHybridKeys, type HybridKemKeyPair, type HybridPodKeyFile, type HybridSigKeyPair } from './pqc.js';

export interface LoadedPodHybridKeys {
  kem: HybridKemKeyPair;
  sig: HybridSigKeyPair;
}

let cachedPath: string | undefined;
let cachedKeys: LoadedPodHybridKeys | null = null;
let cachedPromise: Promise<LoadedPodHybridKeys | null> | undefined;

export async function loadPodHybridKeyFile(path: string | undefined): Promise<LoadedPodHybridKeys | null> {
  if (!path) return null;
  if (cachedPath === path) return cachedKeys;
  if (!cachedPromise || cachedPath !== path) {
    cachedPromise = (async () => {
      try {
        const bundle = JSON.parse(await readFile(path, 'utf8')) as HybridPodKeyFile;
        return loadPodHybridKeys(bundle);
      } catch {
        return null;
      }
    })();
  }
  const result = await cachedPromise;
  cachedPath = path;
  cachedKeys = result;
  return result;
}

/** Test-only: clears the memoized key file so a fresh path is re-read. */
export function _resetPodHybridKeyFileCacheForTests(): void {
  cachedPath = undefined;
  cachedKeys = null;
  cachedPromise = undefined;
}
