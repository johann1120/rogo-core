// Calibration, computed in code and never asked of a model (_plans/jev/jev-pilots-implementation.md
// 1.5): how well a question's statistic (`statisticOf`) matched its labels, and the lowest
// threshold that would have acted with a precision a target can trust. Pure: `pnpm decide:report`
// (Phase 3) reads the rows and their labels and hands them here.
//
// A point is one answered question and its label: a Noul's P(yes) and whether the label said yes,
// or a Choice's top probability and whether its top option was the label. Abstentions have no
// statistic and are never points.

export interface Point {
  readonly p: number;
  readonly yes: boolean;
}

export interface TimedPoint extends Point {
  readonly at: Date;
}

export interface Bin {
  // [lo, hi), the last bin [0.9, 1].
  readonly lo: number;
  readonly hi: number;
  readonly n: number;
  // Null in an empty bin.
  readonly meanP: number | null;
  readonly observed: number | null;
}

// Ten equal-width bins (or `bins`) over [0, 1]: what was predicted against what was observed.
export function reliabilityBins(points: readonly Point[], bins = 10): Bin[] {
  return Array.from({ length: bins }, (_, i) => {
    const lo = i / bins;
    const hi = (i + 1) / bins;
    const last = i === bins - 1;
    const inBin = points.filter((pt) => pt.p >= lo && (last ? pt.p <= hi : pt.p < hi));
    const n = inBin.length;
    return {
      lo,
      hi,
      n,
      meanP: n === 0 ? null : inBin.reduce((sum, pt) => sum + pt.p, 0) / n,
      observed: n === 0 ? null : inBin.filter((pt) => pt.yes).length / n,
    };
  });
}

// The probability that a random yes scores above a random no (ties count half): Mann–Whitney on
// average ranks. Undefined when the points hold one class only: there is nothing to rank against.
export function auroc(points: readonly Point[]): number | undefined {
  const positives = points.filter((pt) => pt.yes).length;
  const negatives = points.length - positives;
  if (positives === 0 || negatives === 0) return undefined;
  const sorted = points.toSorted((a, b) => a.p - b.p);
  let rankSum = 0;
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted.at(j + 1)?.p === sorted.at(i)?.p) j += 1;
    // Ranks i+1 … j+1, averaged over the tie.
    const rank = (i + j + 2) / 2;
    rankSum += rank * sorted.slice(i, j + 1).filter((pt) => pt.yes).length;
    i = j + 1;
  }
  return (rankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

// A Choice's accuracy at its top option; undefined on no rows.
export function argmaxAccuracy(rows: readonly { predicted: string; actual: string }[]): {
  n: number;
  correct: number;
  accuracy: number | undefined;
} {
  const correct = rows.filter((r) => r.predicted === r.actual).length;
  return {
    n: rows.length,
    correct,
    accuracy: rows.length === 0 ? undefined : correct / rows.length,
  };
}

// The lower end of the Wilson score interval on a proportion: what precision `successes` out of
// `n` can be trusted to clear, at `z` (1.96: 95%, two-sided). 0 on no trials.
export function wilsonLowerBound(successes: number, n: number, z = 1.96): number {
  if (n === 0) return 0;
  const phat = successes / n;
  const z2 = z * z;
  const centre = phat + z2 / (2 * n);
  const spread = z * Math.sqrt((phat * (1 - phat)) / n + z2 / (4 * n * n));
  return (centre - spread) / (1 + z2 / n);
}

export interface ThresholdFit {
  readonly threshold: number;
  // Points at or above the threshold, and how many of them were yes.
  readonly covered: number;
  readonly correct: number;
  readonly precision: number;
  readonly wilsonLower: number;
  // `covered` over every point.
  readonly coverage: number;
}

// The lowest threshold, among the points' own statistics, whose Wilson lower bound on the
// precision of acting at or above it clears `target`. Undefined when none does.
export function thresholdAtPrecision(
  points: readonly Point[],
  target: number,
  z = 1.96,
): ThresholdFit | undefined {
  const candidates = [...new Set(points.map((pt) => pt.p))].toSorted((a, b) => a - b);
  for (const threshold of candidates) {
    const above = points.filter((pt) => pt.p >= threshold);
    const correct = above.filter((pt) => pt.yes).length;
    const wilsonLower = wilsonLowerBound(correct, above.length, z);
    if (wilsonLower >= target) {
      return {
        threshold,
        covered: above.length,
        correct,
        precision: correct / above.length,
        wilsonLower,
        coverage: above.length / points.length,
      };
    }
  }
  return undefined;
}

export interface HeldOutCheck {
  // The older points the threshold is fitted on, and the newer it is checked against.
  readonly older: number;
  readonly newer: number;
  // Undefined when no threshold clears the target on the older points.
  readonly fitted: ThresholdFit | undefined;
  // On the newer points at the fitted threshold; undefined without a fit.
  readonly validated:
    | {
        readonly covered: number;
        readonly correct: number;
        // Undefined when nothing newer reaches the threshold.
        readonly precision: number | undefined;
        readonly coverage: number;
      }
    | undefined;
}

// Split by time — the older `fitShare` to fit on, the newer rest to check — fit the threshold on
// the older part and report precision and coverage on the newer, so a threshold is never judged
// on the points it was chosen from.
export function heldOut(
  points: readonly TimedPoint[],
  target: number,
  options: { fitShare?: number; z?: number } = {},
): HeldOutCheck {
  const sorted = points.toSorted((a, b) => a.at.getTime() - b.at.getTime());
  const cutAt = Math.floor(sorted.length * (options.fitShare ?? 0.7));
  const older = sorted.slice(0, cutAt);
  const newer = sorted.slice(cutAt);
  const fitted = thresholdAtPrecision(older, target, options.z);
  if (fitted === undefined) {
    return { older: older.length, newer: newer.length, fitted, validated: undefined };
  }
  const covered = newer.filter((pt) => pt.p >= fitted.threshold);
  const correct = covered.filter((pt) => pt.yes).length;
  return {
    older: older.length,
    newer: newer.length,
    fitted,
    validated: {
      covered: covered.length,
      correct,
      precision: covered.length === 0 ? undefined : correct / covered.length,
      coverage: newer.length === 0 ? 0 : covered.length / newer.length,
    },
  };
}
