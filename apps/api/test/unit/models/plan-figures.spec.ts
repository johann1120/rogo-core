// tokens-and-cost-everywhere 6.3–6.4: a month of plan rows turned into each plan's value against
// its price and each model's $ per 1M tokens, cache-hit rate and cache savings at current rates.

import { describe, expect, it } from 'vitest';

import { frozenRates } from '../../../src/models/core/domain/model-rates.js';
import {
  monthOf,
  planFiguresOf,
  savingsOf,
} from '../../../src/models/core/domain/subscriptions/plan-figures.js';
import type { ModelRatesAnswer } from '../../../src/models/core/ports/ModelRates.port.js';
import type { PlanMonthRow } from '../../../src/models/core/ports/PlanMonths.port.js';

function row(over: Partial<PlanMonthRow>): PlanMonthRow {
  return {
    month: '2026-11',
    subscriptionId: 'claude_code',
    model: 'claude-opus-5-5',
    planPriceUsdMonthly: 200,
    sessions: 1,
    runningSessions: 0,
    unpricedSessions: 0,
    estimatedUsd: 0,
    unpricedKnownUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    tokensCached: 0,
    cacheKnownTokensIn: 0,
    cacheUnknownSessions: 0,
    pricedTokensIn: 0,
    pricedTokensOut: 0,
    ...over,
  };
}

const RATES: ModelRatesAnswer = {
  ok: true,
  byModel: frozenRates([
    ['claude-opus-5-5', { prompt: 2e-6, completion: 1e-5, cacheRead: 1e-7, request: 0 }],
    ['gpt-6.1-sol', { prompt: 1e-6, completion: 8e-6, cacheRead: null, request: 0 }],
  ]),
};

const PLANS = [
  { subscription: 'claude_code' as const, planPriceUsdMonthly: 200 },
  { subscription: 'codex' as const, planPriceUsdMonthly: null },
  { subscription: 'grok' as const, planPriceUsdMonthly: 0 },
];

describe('planFiguresOf — each plan against its price', () => {
  it('a plan’s value is its month’s API-equivalent $ over its current price', () => {
    const figures = planFiguresOf(
      '2026-11',
      PLANS,
      [
        row({ estimatedUsd: 300, tokensIn: 1_000_000, tokensOut: 50_000, sessions: 3 }),
        row({ model: 'claude-sonnet-5-5', estimatedUsd: 100, sessions: 2 }),
      ],
      RATES,
    );
    const claude = figures.plans.find((p) => p.subscription === 'claude_code');
    expect(claude).toMatchObject({
      sessions: 5,
      usage: { chargedUsd: 0, estimatedUsd: 400, records: 5, unpricedRecords: 0, running: false },
      planValue: 2,
      planValueLowerBound: false,
    });
    expect(claude?.models.map((m) => m.model)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
  });

  it('lists every plan, one with no sessions with no tokens; no price and a zero price read no price set', () => {
    const figures = planFiguresOf(
      '2026-11',
      PLANS,
      [row({ subscriptionId: 'grok', model: 'grok-4.6', estimatedUsd: 5 })],
      RATES,
    );
    expect(figures.plans.map((p) => [p.subscription, p.sessions, p.planValue])).toEqual([
      ['claude_code', 0, 0],
      ['codex', 0, null],
      ['grok', 1, null],
    ]);
  });

  it('an unpriced or running session makes the value a lower bound, its known part counted', () => {
    const figures = planFiguresOf(
      '2026-11',
      PLANS,
      [row({ estimatedUsd: 100, unpricedSessions: 1, unpricedKnownUsd: 20, sessions: 2 })],
      RATES,
    );
    expect(figures.plans[0]).toMatchObject({
      planValue: 0.6,
      planValueLowerBound: true,
      // The unpriced session's known part is the usage's lower bound, an estimate too.
      usage: { unpricedRecords: 1, lowerBound: { usd: 20, estimatedUsd: 20 } },
    });
    const running = planFiguresOf(
      '2026-11',
      PLANS,
      [row({ estimatedUsd: 10, runningSessions: 1 })],
      RATES,
    );
    expect(running.plans[0]?.planValueLowerBound).toBe(true);
  });

  it('a subscription with usage but no row is still listed, with no price', () => {
    const figures = planFiguresOf(
      '2026-11',
      [],
      [row({ subscriptionId: 'codex', estimatedUsd: 1 })],
      RATES,
    );
    expect(figures.plans.map((p) => [p.subscription, p.planPriceUsdMonthly, p.planValue])).toEqual([
      ['codex', null, null],
    ]);
  });
});

describe('planFiguresOf — each model', () => {
  it('$ per 1M tokens over the priced sessions’ input and output, and the cache-hit rate', () => {
    const figures = planFiguresOf(
      '2026-11',
      PLANS,
      [
        row({
          estimatedUsd: 3,
          tokensIn: 1_500_000,
          tokensOut: 500_000,
          // One unpriced session's 500k tokens are in no denominator.
          pricedTokensIn: 1_000_000,
          pricedTokensOut: 500_000,
          tokensCached: 600_000,
          cacheKnownTokensIn: 1_000_000,
          cacheUnknownSessions: 1,
          sessions: 3,
          unpricedSessions: 1,
        }),
      ],
      RATES,
    );
    const [opus] = figures.models;
    expect(opus?.usdPerMillionTokens).toBe(2);
    expect(opus?.cacheHitRate).toBe(0.6);
    expect(opus?.usage.tokens).toEqual({ in: 1_500_000, cached: 600_000, out: 500_000 });
    expect(opus?.usage.unknownCachedSessions).toBe(1);
  });

  it('adds a model across plans; an unknown model sorts last', () => {
    const figures = planFiguresOf(
      '2026-11',
      PLANS,
      [
        row({ model: null, estimatedUsd: 50 }),
        row({ subscriptionId: 'codex', model: 'claude-opus-5-5', estimatedUsd: 2 }),
        row({ estimatedUsd: 3 }),
      ],
      RATES,
    );
    expect(figures.models.map((m) => [m.model, m.usage.estimatedUsd, m.sessions])).toEqual([
      ['claude-opus-5-5', 5, 2],
      [null, 50, 1],
    ]);
  });

  it('no priced tokens and no known cache read null, never 0', () => {
    const figures = planFiguresOf(
      '2026-11',
      PLANS,
      [row({ unpricedSessions: 1, cacheUnknownSessions: 1, tokensIn: 10 })],
      RATES,
    );
    expect(figures.models[0]).toMatchObject({
      usdPerMillionTokens: null,
      cacheHitRate: null,
      usage: { tokens: { in: 10, cached: null, out: 0 } },
      savings: { status: 'not_known', usd: null },
    });
  });
});

describe('savingsOf — at current rates', () => {
  const cached = { tokensCached: 1_000_000, cacheKnownTokensIn: 2_000_000 };

  it('cached tokens × (prompt − cache-read rate): 1M at 2e-6 and 1e-7 saves $1.90', () => {
    expect(savingsOf('claude-opus-5-5', cached, RATES)).toEqual({ status: 'known', usd: 1.9 });
  });

  it('a measured zero cache saves 0, known', () => {
    expect(savingsOf('claude-opus-5-5', { tokensCached: 0, cacheKnownTokensIn: 5 }, RATES)).toEqual(
      { status: 'known', usd: 0 },
    );
  });

  it('no rate, no cache-read rate, no model or no cache reported is not known', () => {
    expect(savingsOf('mystery-1', cached, RATES).status).toBe('not_known');
    expect(savingsOf('gpt-6.1-sol', cached, RATES).status).toBe('not_known');
    expect(savingsOf(null, cached, RATES).status).toBe('not_known');
    expect(
      savingsOf('claude-opus-5-5', { tokensCached: 0, cacheKnownTokensIn: 0 }, RATES).status,
    ).toBe('not_known');
  });

  it('a failed rates read is rates unavailable', () => {
    expect(savingsOf('claude-opus-5-5', cached, { ok: false, reason: 'timeout' })).toEqual({
      status: 'rates_unavailable',
      usd: null,
    });
  });
});

describe('monthOf', () => {
  it('is the UTC month', () => {
    expect(monthOf(new Date('2026-11-30T23:59:59.000Z'))).toBe('2026-11');
    expect(monthOf(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12');
  });
});
