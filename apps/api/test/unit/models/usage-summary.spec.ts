// tokens-and-cost-everywhere 5.0 — the usage of a set of sessions, from `sessionCostOf`'s answers
// only: the split is the sessions' own, an unpriced session's known part is the lower bound, and
// an unknown cache stays unknown.

import { describe, expect, it } from 'vitest';

import {
  type CostedRequest,
  type CostedSession,
  sessionCostOf,
} from '../../../src/models/core/domain/session-cost.js';
import {
  liveEstimatedUsdOf,
  usageSummaryOf,
} from '../../../src/models/core/domain/usage-summary.js';

const session = (over: Partial<CostedSession> = {}): CostedSession => ({
  authMode: 'api_key',
  hasSubscriptionLink: false,
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  apiCostUsd: 0.5,
  tokensInput: 1000,
  tokensOutput: 100,
  tokensCachedInput: 400,
  ...over,
});

const request = (over: Partial<CostedRequest> = {}): CostedRequest => ({
  costUsd: null,
  costSource: null,
  tokensCachedInput: null,
  ...over,
});

describe('usageSummaryOf', () => {
  it('is nothing counted for no sessions, running kept', () => {
    expect(usageSummaryOf([], true)).toEqual({
      chargedUsd: 0,
      estimatedUsd: 0,
      records: 0,
      unpricedRecords: 0,
      lowerBound: null,
      running: true,
      tokens: null,
      unknownCachedSessions: 0,
    });
  });

  it('splits a key session charged and a plan session estimated', () => {
    const key = sessionCostOf(session(), []);
    const plan = sessionCostOf(session({ authMode: 'subscription', apiCostUsd: 0.8 }), []);
    expect(usageSummaryOf([key, plan], false)).toEqual({
      chargedUsd: 0.5,
      estimatedUsd: 0.8,
      records: 2,
      unpricedRecords: 0,
      lowerBound: null,
      running: false,
      tokens: { in: 2000, cached: 800, out: 200 },
      unknownCachedSessions: 0,
    });
  });

  it('counts an unpriced session and makes its priced requests the lower bound, by route', () => {
    const cost = sessionCostOf(session({ apiCostUsd: null, tokensCachedInput: null }), [
      request({ costUsd: 0.2, costSource: 'estimated' }),
      request({ costUsd: 0.1, costSource: 'charged' }),
      request(),
    ]);
    expect(usageSummaryOf([cost], true)).toEqual({
      chargedUsd: 0,
      estimatedUsd: 0,
      records: 1,
      unpricedRecords: 1,
      lowerBound: { usd: 0.3, estimatedUsd: 0.2 },
      running: true,
      // Nothing reported a cache: unknown, never 0.
      tokens: { in: 1000, cached: null, out: 100 },
      unknownCachedSessions: 1,
    });
  });

  it('keeps the known cache share and counts the sessions that reported none', () => {
    const known = sessionCostOf(session(), []);
    const silent = sessionCostOf(session({ tokensCachedInput: null }), []);
    const usage = usageSummaryOf([known, silent], false);
    expect(usage.tokens).toEqual({ in: 2000, cached: 400, out: 200 });
    expect(usage.unknownCachedSessions).toBe(1);
  });

  it('a free session is priced at 0, not unpriced', () => {
    const free = sessionCostOf(session({ authMode: 'none', apiCostUsd: 0 }), []);
    expect(usageSummaryOf([free], false)).toMatchObject({
      chargedUsd: 0,
      estimatedUsd: 0,
      unpricedRecords: 0,
      lowerBound: null,
    });
  });
});

// tokens-and-cost-everywhere 5.2: the live tick's estimated share, by the session's route.
describe('liveEstimatedUsdOf', () => {
  it('is the whole amount on a plan, none on a key route', () => {
    expect(liveEstimatedUsdOf('subscription', 0.8)).toBe(0.8);
    expect(liveEstimatedUsdOf('api_key', 0.8)).toBe(0);
  });

  it('a positive amount on no route is never claimed as charged', () => {
    expect(liveEstimatedUsdOf('none', 0.2)).toBe(0.2);
    expect(liveEstimatedUsdOf('none', 0)).toBe(0);
  });
});
