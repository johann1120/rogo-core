// The one usage shape (tokens-and-cost-everywhere 5.0): it parses what the api serves, combines
// disjoint sets without inventing a 0, and folds a record's sessions into one record.

import { describe, expect, it } from 'vitest';

import {
  asOneRecord,
  combineUsage,
  NO_USAGE,
  type UsageSummary,
  usageOfTick,
  usageSummarySchema,
} from './usage-summary.js';

const priced: UsageSummary = {
  chargedUsd: 0.5,
  estimatedUsd: 0.25,
  records: 2,
  unpricedRecords: 0,
  lowerBound: null,
  running: false,
  tokens: { in: 1000, cached: 400, out: 100 },
  unknownCachedSessions: 0,
};

const unpriced: UsageSummary = {
  chargedUsd: 0,
  estimatedUsd: 0,
  records: 1,
  unpricedRecords: 1,
  lowerBound: { usd: 0.1, estimatedUsd: 0.1 },
  running: true,
  tokens: { in: 200, cached: null, out: 20 },
  unknownCachedSessions: 1,
};

describe('usageSummarySchema', () => {
  it('parses a summary and refuses a negative amount', () => {
    expect(usageSummarySchema.parse(priced)).toEqual(priced);
    expect(usageSummarySchema.safeParse({ ...priced, chargedUsd: -1 }).success).toBe(false);
  });
});

describe('combineUsage', () => {
  it('is nothing counted for no parts', () => {
    expect(combineUsage([])).toEqual(NO_USAGE);
  });

  it('adds counts, amounts and tokens; running and an unknown cache carry over', () => {
    expect(combineUsage([priced, unpriced])).toEqual({
      chargedUsd: 0.5,
      estimatedUsd: 0.25,
      records: 3,
      unpricedRecords: 1,
      lowerBound: { usd: 0.1, estimatedUsd: 0.1 },
      running: true,
      // A known share plus an unknown one is the known share; the unknown session is counted.
      tokens: { in: 1200, cached: 400, out: 120 },
      unknownCachedSessions: 1,
    });
  });

  it('keeps a cache unknown on every part unknown, never 0', () => {
    expect(combineUsage([unpriced, unpriced]).tokens).toEqual({ in: 400, cached: null, out: 40 });
  });

  it('does not drift on many small amounts', () => {
    const tiny = { ...priced, chargedUsd: 0.1, estimatedUsd: 0.2 };
    const sum = combineUsage([tiny, tiny, tiny]);
    expect(sum.chargedUsd).toBe(0.3);
    expect(sum.estimatedUsd).toBe(0.6);
  });
});

describe('asOneRecord', () => {
  it('counts a priced record once and keeps its split', () => {
    expect(asOneRecord(priced)).toEqual({ ...priced, records: 1 });
  });

  it('makes everything known of a partly unpriced record its lower bound', () => {
    expect(asOneRecord(combineUsage([priced, unpriced]))).toEqual({
      chargedUsd: 0,
      estimatedUsd: 0,
      records: 1,
      unpricedRecords: 1,
      lowerBound: { usd: 0.85, estimatedUsd: 0.35 },
      running: true,
      tokens: { in: 1200, cached: 400, out: 120 },
      unknownCachedSessions: 1,
    });
  });

  it('leaves nothing counted as it is', () => {
    expect(asOneRecord(NO_USAGE)).toEqual(NO_USAGE);
  });
});

describe('usageOfTick', () => {
  it('says nothing for a tick with no cost', () => {
    expect(usageOfTick({ inputTokens: 10, outputTokens: 1 }, true)).toBeUndefined();
  });

  it('reads a priced tick from before the estimate as not recorded', () => {
    expect(usageOfTick({ inputTokens: 10, outputTokens: 1, costUsd: 0.5 }, true)).toBeUndefined();
  });

  it('splits by the estimated share the emitter computed; an unknown cache stays unknown', () => {
    expect(
      usageOfTick(
        { inputTokens: 1000, outputTokens: 100, costUsd: 0.8, costEstimatedUsd: 0.8 },
        true,
      ),
    ).toEqual({
      chargedUsd: 0,
      estimatedUsd: 0.8,
      records: 1,
      unpricedRecords: 0,
      lowerBound: null,
      running: true,
      tokens: { in: 1000, cached: null, out: 100 },
      unknownCachedSessions: 1,
    });
  });

  it('a key tick is charged; a measured 0 cache stays 0', () => {
    expect(
      usageOfTick(
        {
          inputTokens: 1000,
          outputTokens: 100,
          cachedInputTokens: 0,
          costUsd: 0.3,
          costEstimatedUsd: 0,
        },
        false,
      ),
    ).toMatchObject({ chargedUsd: 0.3, estimatedUsd: 0, tokens: { cached: 0 } });
  });

  it('a null cost is not priced, its tokens kept', () => {
    expect(usageOfTick({ inputTokens: 5, outputTokens: 1, costUsd: null }, false)).toMatchObject({
      unpricedRecords: 1,
      tokens: { in: 5, out: 1 },
    });
  });
});
