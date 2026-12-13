/**
 * Privacy protection primitives for the aggregator (spec F80, C10):
 *   1. k-anonymity gate: cells with fewer than K_THRESHOLD (20) cases are
 *      suppressed (`suppressed = true`, published counts = null).
 *   2. Differential privacy: uncensored integer counts receive zero-mean
 *      Laplace(scale = sensitivity / epsilon) noise sampled from a CSPRNG and
 *      clamped to non-negative integers.
 */
import { randomBytes } from 'node:crypto';

export const K_THRESHOLD = 20;
export const DEFAULT_EPSILON = 1.0;

/** Samples Uniform(-0.5, 0.5) using 48 CSPRNG bits, strictly away from -0.5/0.5 boundaries. */
function uniformSigned(): number {
  const b = randomBytes(6);
  const int48 = b.readUIntBE(0, 6);
  const u = (int48 + 1) / (0x1_0000_0000_0000 + 2); // strictly in (0, 1)
  return u - 0.5;
}

/**
 * Samples Laplace(0, scale) via inverse CDF: -scale * sgn(u) * ln(1 - 2|u|),
 * where u ~ Uniform(-0.5, 0.5).
 */
export function sampleLaplace(scale: number): number {
  if (scale <= 0) return 0;
  const u = uniformSigned();
  const sgn = u < 0 ? -1 : 1;
  return -scale * sgn * Math.log(1 - 2 * Math.abs(u));
}

/** Applies differential privacy noise and clamps at zero for count metrics. */
export function privatizeCount(rawCount: number, epsilon = DEFAULT_EPSILON, sensitivity = 1): number {
  const noisy = rawCount + sampleLaplace(sensitivity / epsilon);
  return Math.max(0, Math.round(noisy));
}

/**
 * Decimal places kept on a coordinate attached to an anonymous report. Two
 * places is about 1.1 km, so the cell is a village or a ward; six places, which
 * is what a phone's GPS hands over, is a doorstep — and in a village of a few
 * hundred households a doorstep is a person.
 *
 * Enforced in the database too, by `0062_npsec_anonymous_location_retention`.
 */
export const ANON_COORD_DP = 2;

/** Rounds a coordinate to the anonymous-report grid. Null stays null. */
export function coarseCoord(v: number | null | undefined): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** ANON_COORD_DP;
  return Math.round(v * f) / f;
}

/**
 * True when a cell's population is too small to publish. Zero publishes: "no
 * complaints here" identifies nobody, while "one complaint here" identifies the
 * person who filed it.
 *
 * Use this everywhere a count leaves the pod to an unauthenticated reader, not
 * only in the aggregator: a ward-level "2 bribery reports" is the same
 * disclosure whichever route serves it.
 */
export function belowK(population: number, k = K_THRESHOLD): boolean {
  return population > 0 && population < k;
}

/**
 * Publishes `value` only when the cell it came from is large enough. The whole
 * cell has to be suppressed together — a published "overdue = 1" beside a
 * suppressed total still names the person.
 */
export function floorCount(population: number, value: number | null, k = K_THRESHOLD): number | null {
  return belowK(population, k) ? null : value;
}

/**
 * Keeps only the rows of a breakdown whose own count clears the floor. Apply it
 * AFTER any filtering: a split that was safe in total can leave a cell of one.
 */
export function floorRows<T>(rows: readonly T[], countOf: (row: T) => number, k = K_THRESHOLD): T[] {
  return rows.filter((r) => !belowK(countOf(r), k));
}

export interface RawCellCounts {
  filed: number;
  resolved: number;
  overdue: number;
  escalated: number;
  avgResolutionHours: number | null;
}

export interface PublishedCellCounts {
  suppressed: boolean;
  filedPublished: number | null;
  resolvedPublished: number | null;
  overduePublished: number | null;
  escalatedPublished: number | null;
  avgResolutionHours: number | null;
}

/** Enforces k=20 small-cell suppression + Laplace DP noise when above threshold. */
export function publishCell(raw: RawCellCounts, epsilon = DEFAULT_EPSILON): PublishedCellCounts {
  if (raw.filed < K_THRESHOLD) {
    return {
      suppressed: true,
      filedPublished: null,
      resolvedPublished: null,
      overduePublished: null,
      escalatedPublished: null,
      avgResolutionHours: null
    };
  }
  return {
    suppressed: false,
    filedPublished: privatizeCount(raw.filed, epsilon),
    resolvedPublished: privatizeCount(raw.resolved, epsilon),
    overduePublished: privatizeCount(raw.overdue, epsilon),
    escalatedPublished: privatizeCount(raw.escalated, epsilon),
    avgResolutionHours:
      raw.avgResolutionHours === null || raw.resolved < K_THRESHOLD
        ? null
        : Math.max(0, Math.round((raw.avgResolutionHours + sampleLaplace(2.0 / epsilon)) * 100) / 100)
  };
}
