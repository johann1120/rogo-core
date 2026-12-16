// pipeline-efficiency #15 — the cost rules, pure. Three facts (a number, 0
// free, null unpriced) that no sum may flatten: a session is the sum of its
// requests only when every one is priced, and a budget counts uncached input
// + output, never cache reads.

import { describe, expect, it } from 'vitest';

import {
  budgetSpendOf,
  budgetTokensOf,
  priceAtRates,
  runCostOf,
  sumOfRequestCosts,
  type TokenRates,
} from '../../../src/models/core/domain/request-cost.js';

const rates: TokenRates = {
  prompt: 0.000_000_1,
  completion: 0.000_000_4,
  cacheRead: 0.000_000_01,
  request: 0,
};

const answered = {
  uncachedInputTokens: 1000,
  cachedInputTokens: 9000,
  outputTokens: 500,
  error: null,
};

describe('priceAtRates — the estimate from the route’s rates', () => {
  it('prices cache reads at the cached rate, not the input rate', () => {
    // 1000 × 1e-7 + 9000 × 1e-8 + 500 × 4e-7 = 1e-4 + 9e-5 + 2e-4
    expect(priceAtRates(answered, rates)).toBe(0.000_39);
  });

  it('adds a flat per-request charge when the route has one', () => {
    expect(priceAtRates(answered, { ...rates, request: 0.001 })).toBe(0.001_39);
  });

  it('refuses a request that read from the cache when the route names no cached rate', () => {
    expect(priceAtRates(answered, { ...rates, cacheRead: null })).toBeNull();
  });

  it('prices a request with no cache read without a cached rate', () => {
    expect(priceAtRates({ ...answered, cachedInputTokens: 0 }, { ...rates, cacheRead: null })).toBe(
      0.0003,
    );
  });

  it('never prices a request that got no response — its zeros are "not reported"', () => {
    expect(
      priceAtRates(
        { uncachedInputTokens: 0, cachedInputTokens: 0, outputTokens: 0, error: 'no response' },
        rates,
      ),
    ).toBeNull();
  });
});

describe('sumOfRequestCosts / runCostOf — the session is its requests, or not priced', () => {
  it('sums when every request is priced, rounded to the column’s ten decimals', () => {
    expect(sumOfRequestCosts([{ costUsd: 0.1 }, { costUsd: 0.2 }])).toBe(0.3);
    expect(sumOfRequestCosts([{ costUsd: 0 }, { costUsd: 0 }])).toBe(0);
  });

  it('is null — never a partial sum — when any request is unpriced', () => {
    expect(sumOfRequestCosts([{ costUsd: 0.1 }, { costUsd: null }])).toBeNull();
    expect(sumOfRequestCosts([{ costUsd: 0.1 }, {}])).toBeNull();
  });

  it('is null for no requests at all', () => {
    expect(sumOfRequestCosts([])).toBeNull();
  });

  it('a session takes its requests’ sum over the harness’s figure', () => {
    expect(runCostOf(null, [{ costUsd: 0.25 }, { costUsd: 0.5 }])).toBe(0.75);
    expect(runCostOf(0, [{ costUsd: 0 }])).toBe(0);
  });

  it('falls back to the harness’s whole-run figure when a request is unpriced, else null', () => {
    expect(runCostOf(0.9, [{ costUsd: 0.25 }, { costUsd: null }])).toBe(0.9);
    expect(runCostOf(null, [{ costUsd: 0.25 }, { costUsd: null }])).toBeNull();
    expect(runCostOf(0, [])).toBe(0);
    expect(runCostOf(null, [])).toBeNull();
  });
});

describe('budgetSpendOf — report only: uncached input + output, and dollars', () => {
  it('never counts cache reads', () => {
    // inputTokens holds the cache's share; only 1000 of it was prefilled.
    const usage = {
      inputTokens: 10_000,
      cachedInputTokens: 9000,
      outputTokens: 500,
      totalTokens: 10_500,
    };
    expect(budgetTokensOf(usage)).toBe(1500);
  });

  it('counts all input when the harness reports no cache share', () => {
    expect(budgetTokensOf({ inputTokens: 2000, outputTokens: 100, totalTokens: 2100 })).toBe(2100);
    expect(budgetTokensOf(null)).toBe(0);
  });

  it('states each share against its cap, and null where there is no cap or no cost', () => {
    const usage = {
      inputTokens: 100_000,
      cachedInputTokens: 60_000,
      outputTokens: 40_000,
      totalTokens: 140_000,
    };
    expect(budgetSpendOf(usage, 0.5, { taskBudgetTokens: 400_000, maxBudgetUsd: 2 })).toEqual({
      tokens: 80_000,
      taskBudgetTokens: 400_000,
      tokenShare: 0.2,
      costUsd: 0.5,
      maxBudgetUsd: 2,
      costShare: 0.25,
    });
    const uncapped = budgetSpendOf(usage, null, { taskBudgetTokens: null, maxBudgetUsd: 2 });
    expect(uncapped.tokenShare).toBeNull();
    expect(uncapped.costShare).toBeNull();
  });
});
