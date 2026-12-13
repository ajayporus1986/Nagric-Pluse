/**
 * Deterministic SHA-256 binary Merkle tree for aggregate batches (spec D8, M2)
 * and vault/evidence commitments. Leaf and internal nodes use distinct domain-
 * separation prefixes (0x00 and 0x01) so second-preimage attacks cannot
 * confuse a leaf with an internal node.
 */
import { createHash } from 'node:crypto';

/** Canonical hash of one aggregate cell payload. */
export function aggCellLeafHash(cell: {
  periodStart: string;
  periodKind: string;
  nodeId: string;
  entityCode: string;
  category: string;
  filedPublished: number | null;
  resolvedPublished: number | null;
  overduePublished: number | null;
  escalatedPublished: number | null;
  suppressed: boolean;
}): Buffer {
  const canonical = JSON.stringify([
    cell.periodStart,
    cell.periodKind,
    cell.nodeId,
    cell.entityCode,
    cell.category,
    cell.filedPublished,
    cell.resolvedPublished,
    cell.overduePublished,
    cell.escalatedPublished,
    cell.suppressed
  ]);
  return createHash('sha256').update(Buffer.from([0x00])).update(canonical, 'utf8').digest();
}

/** Empty-batch sentinel digest. */
const EMPTY_ROOT = createHash('sha256').update('np-empty-merkle-v1').digest();

/** Computes the SHA-256 Merkle root over an ordered list of leaf digests. */
export function merkleRoot(leaves: readonly Buffer[]): Buffer {
  if (leaves.length === 0) return EMPTY_ROOT;
  let layer: Buffer[] = leaves.map((l) => Buffer.from(l));
  while (layer.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      const left = layer[i]!;
      const right = layer[i + 1] ?? left;
      next.push(createHash('sha256').update(Buffer.from([0x01])).update(left).update(right).digest());
    }
    layer = next;
  }
  return layer[0]!;
}

/** Signing message tying an aggregate batch to its period and Merkle root. */
export function batchSignMessage(podId: string, periodStart: string, periodKind: string, root: Buffer): Buffer {
  return Buffer.from(`np-agg-batch|v1|${podId}|${periodStart}|${periodKind}|${root.toString('hex')}`, 'utf8');
}
