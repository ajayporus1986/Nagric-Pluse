/**
 * Hybrid PQC pod key generation (server CLI).
 *
 *   generate-pod-pqc-keys generate <out.json> [pod-id]   create an X25519+ML-KEM-768 KEM
 *                                                         key pair and an Ed25519+ML-DSA-65
 *                                                         signing key pair, write the bundle
 *                                                         (private material included) to
 *                                                         <out.json>, and register the two
 *                                                         public keys for [pod-id] (or
 *                                                         FEDERATION_POD_ID) in the pod
 *                                                         registries.
 *   generate-pod-pqc-keys register <bundle.json> [pod-id]  register the public keys of an
 *                                                           existing bundle without creating
 *                                                           new key material.
 *
 * The bundle file holds private key material (an X25519 PEM, an Ed25519 PEM, and
 * base64 ML-KEM/ML-DSA secret keys) and is written with mode 0600. It must live only
 * on the pod's own API/worker host (or a KMS); only the two encoded public-key strings
 * are ever written to the database. This mirrors audit-key.ts's generate/register
 * pattern, extended to hybrid classical+PQC key material (see security/pqc.ts).
 */
import { writeFile, readFile } from 'node:fs/promises';
import pg from 'pg';
import {
  generatePodHybridKeyFile,
  loadPodHybridKeys,
  encodeHybridKemPublicKey,
  encodeHybridSigPublicKey,
  type HybridPodKeyFile
} from '../security/pqc.js';

async function registerPublicKeys(client: pg.Client, podId: string, bundle: HybridPodKeyFile): Promise<void> {
  const kemPub = bundle.kem.publicKey;
  const sigPub = bundle.sig.publicKey;
  // Validate the bundle actually round-trips through the encode/decode + load path
  // before writing anything to the database, so a corrupt or hand-edited bundle
  // file is rejected instead of silently registering unusable public keys.
  const loaded = loadPodHybridKeys(bundle);
  if (encodeHybridKemPublicKey(loaded.kem.publicKey) !== kemPub) {
    throw new Error('bundle KEM public key does not match its own private material');
  }
  if (encodeHybridSigPublicKey(loaded.sig.publicKey) !== sigPub) {
    throw new Error('bundle signature public key does not match its own private material');
  }

  const rootUpdate = await client.query(
    `UPDATE platform.pod_roots SET pqc_kem_public_key = $2, pqc_sig_public_key = $3 WHERE pod_id = $1`,
    [podId, kemPub, sigPub]
  );
  const rosterUpdate = await client.query(
    `UPDATE hub.pod_roster SET pqc_sig_public_key = $2 WHERE pod_id = $1`,
    [podId, sigPub]
  );
  console.warn(
    `registered hybrid public keys for pod ${podId}: platform.pod_roots rows=${rootUpdate.rowCount ?? 0}, hub.pod_roster rows=${rosterUpdate.rowCount ?? 0}`
  );
  if ((rootUpdate.rowCount ?? 0) === 0) {
    console.warn(
      `warning: no row in platform.pod_roots for pod_id=${podId} -- the pod must already be registered there (see mover/routes.ts) before its PQC keys can attach`
    );
  }
}

async function main(): Promise<void> {
  const [cmd, arg, podIdArg] = process.argv.slice(2);
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  const podId = podIdArg ?? process.env.FEDERATION_POD_ID ?? 'UP-144';
  if (!cmd || !arg) {
    console.error(
      'usage: generate-pod-pqc-keys generate <out.json> [pod-id] | register <bundle.json> [pod-id]   (needs MIGRATION_DATABASE_URL to register; pod-id defaults to FEDERATION_POD_ID)'
    );
    process.exit(2);
  }
  if (cmd === 'generate') {
    const bundle = generatePodHybridKeyFile();
    // 'wx' fails if the file exists, so an existing key bundle is never overwritten.
    await writeFile(arg, `${JSON.stringify(bundle, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    console.warn(`generated hybrid key bundle for pod ${podId} -> ${arg}`);
    console.warn(`  kem public key: ${bundle.kem.publicKey}`);
    console.warn(`  sig public key: ${bundle.sig.publicKey}`);
    if (!url) {
      console.warn('no MIGRATION_DATABASE_URL/DATABASE_URL set: skipping registration. Run "register" once a database is reachable.');
      return;
    }
    const client = new pg.Client({ connectionString: url, application_name: 'np-generate-pod-pqc-keys' });
    await client.connect();
    try {
      await registerPublicKeys(client, podId, bundle);
    } finally {
      await client.end();
    }
  } else if (cmd === 'register') {
    if (!url) {
      console.error('register requires MIGRATION_DATABASE_URL or DATABASE_URL');
      process.exit(2);
    }
    const bundle = JSON.parse(await readFile(arg, 'utf8')) as HybridPodKeyFile;
    const client = new pg.Client({ connectionString: url, application_name: 'np-generate-pod-pqc-keys' });
    await client.connect();
    try {
      await registerPublicKeys(client, podId, bundle);
    } finally {
      await client.end();
    }
  } else {
    throw new Error(`unknown command ${cmd}`);
  }
}

main().catch((err) => {
  console.error(`NP-CFG-0003 generate-pod-pqc-keys failed: ${(err as Error).message}`);
  process.exit(1);
});
