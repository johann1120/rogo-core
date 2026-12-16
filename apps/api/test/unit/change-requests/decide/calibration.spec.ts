// Calibration (_plans/jev/jev-pilots-implementation.md 1.5, 1.7), on fixtures computed by hand.

import { describe, expect, it } from 'vitest';

import {
  argmaxAccuracy,
  auroc,
  heldOut,
  type Point,
  reliabilityBins,
  type TimedPoint,
  thresholdAtPrecision,
  wilsonLowerBound,
} from '../../../../src/change-requests/core/decide/calibration.js';

const pt = (p: number, yes: boolean): Point => ({ p, yes });
const many = (n: number, p: number, yes: boolean): Point[] =>
  Array.from({ length: n }, () => pt(p, yes));

describe('reliabilityBins', () => {
  it('ten bins over [0, 1], the last closed, empty bins null', () => {
    const bins = reliabilityBins([pt(0.05, true), pt(0.15, false), pt(0.95, true), pt(1, false)]);
    expect(bins).toHaveLength(10);
    expect(bins[0]).toEqual({ lo: 0, hi: 0.1, n: 1, meanP: 0.05, observed: 1 });
    expect(bins[1]).toEqual({ lo: 0.1, hi: 0.2, n: 1, meanP: 0.15, observed: 0 });
    expect(bins[9]).toMatchObject({ n: 2, observed: 0.5 });
    expect(bins[9]?.meanP).toBeCloseTo(0.975, 10);
    expect(bins[9]?.hi).toBe(1);
    expect(
      bins.slice(2, 9).every((b) => b.n === 0 && b.meanP === null && b.observed === null),
    ).toBe(true);
  });
});

describe('auroc', () => {
  it('counts the pairs a yes outranks a no', () => {
    // Pairs (yes, no): 0.9>0.8, 0.9>0.3, 0.7<0.8, 0.7>0.3 → 3 of 4.
    expect(auroc([pt(0.9, true), pt(0.8, false), pt(0.7, true), pt(0.3, false)])).toBe(0.75);
    expect(auroc([pt(0.9, true), pt(0.1, false)])).toBe(1);
    expect(auroc([pt(0.1, true), pt(0.9, false)])).toBe(0);
  });

  it('counts a tie as half', () => {
    expect(auroc([pt(0.5, true), pt(0.5, false)])).toBe(0.5);
    // Pairs: 0.6 vs 0.6 tie (0.5), 0.6 > 0.2 (1), 0.2 vs 0.2 tie (0.5), 0.2 < 0.6 (0) → 2 of 4.
    expect(auroc([pt(0.6, true), pt(0.2, true), pt(0.6, false), pt(0.2, false)])).toBe(0.5);
  });

  it('is undefined on one class', () => {
    expect(auroc([pt(0.9, true), pt(0.4, true)])).toBeUndefined();
    expect(auroc([pt(0.9, false)])).toBeUndefined();
    expect(auroc([])).toBeUndefined();
  });
});

describe('argmaxAccuracy', () => {
  it('is the share of rows whose top option was the label', () => {
    expect(
      argmaxAccuracy([
        { predicted: 'resume', actual: 'resume' },
        { predicted: 'redo', actual: 'resume' },
        { predicted: 'cancel', actual: 'cancel' },
      ]),
    ).toEqual({ n: 3, correct: 2, accuracy: 2 / 3 });
    expect(argmaxAccuracy([])).toEqual({ n: 0, correct: 0, accuracy: undefined });
  });
});

describe('wilsonLowerBound', () => {
  it('matches the 95% Wilson interval', () => {
    expect(wilsonLowerBound(9, 10)).toBeCloseTo(0.596, 3);
    expect(wilsonLowerBound(10, 10)).toBeCloseTo(0.722, 3);
    expect(wilsonLowerBound(12, 15)).toBeCloseTo(0.548, 3);
    expect(wilsonLowerBound(0, 0)).toBe(0);
  });
});

describe('thresholdAtPrecision', () => {
  // Ten at 0.9, all yes; five at 0.4, two yes.
  const points = [...many(10, 0.9, true), ...many(2, 0.4, true), ...many(3, 0.4, false)];

  it('is the lowest threshold whose Wilson bound clears the target', () => {
    // At 0.4: 12 of 15, bound 0.548 — clears 0.5, not 0.6.
    expect(thresholdAtPrecision(points, 0.5)).toMatchObject({
      threshold: 0.4,
      covered: 15,
      correct: 12,
      precision: 0.8,
      coverage: 1,
    });
    // At 0.9: 10 of 10, bound 0.722.
    expect(thresholdAtPrecision(points, 0.6)).toMatchObject({
      threshold: 0.9,
      covered: 10,
      correct: 10,
      precision: 1,
      coverage: 10 / 15,
    });
  });

  it('is undefined when no threshold clears it', () => {
    expect(thresholdAtPrecision(points, 0.8)).toBeUndefined();
    expect(thresholdAtPrecision([], 0.5)).toBeUndefined();
  });
});

const at = (day: number): Date => new Date(Date.UTC(2026, 9, day));
const timed = (day: number, p: number, yes: boolean): TimedPoint => ({ at: at(day), p, yes });

describe('heldOut', () => {
  it('fits on the older 70% and reports precision and coverage on the newer', () => {
    const points = [
      // Newer three, given first: the split is by time, not by order.
      timed(10, 0.2, true),
      timed(9, 0.9, false),
      timed(8, 0.9, true),
      // Older seven: five at 0.9 all yes, two at 0.3 no.
      ...[1, 2, 3, 4, 5].map((day) => timed(day, 0.9, true)),
      timed(6, 0.3, false),
      timed(7, 0.3, false),
    ];
    const check = heldOut(points, 0.5);
    expect(check).toMatchObject({
      older: 7,
      newer: 3,
      // At 0.3: 5 of 7, bound 0.359; at 0.9: 5 of 5, bound 0.566.
      fitted: { threshold: 0.9, covered: 5, correct: 5 },
      validated: { covered: 2, correct: 1, precision: 0.5, coverage: 2 / 3 },
    });
  });

  it('says so when nothing older clears the target, or nothing newer reaches the threshold', () => {
    expect(heldOut([timed(1, 0.9, false), timed(2, 0.9, true)], 0.5)).toMatchObject({
      fitted: undefined,
      validated: undefined,
    });
    const points = [
      ...[1, 2, 3, 4, 5, 6, 7].map((day) => timed(day, 0.9, true)),
      timed(8, 0.1, true),
      timed(9, 0.1, false),
      timed(10, 0.1, true),
    ];
    expect(heldOut(points, 0.5).validated).toEqual({
      covered: 0,
      correct: 0,
      precision: undefined,
      coverage: 0,
    });
  });
});
