// CR-17 D1/D10 — one session's split by its route, and its tokens. The rule every reader of a
// session's charged and estimated dollars calls; pinned here per route, for discrepant request
// sums, conflicting route evidence and every cached-token source.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  type CostedRequest,
  type CostedSession,
  routeOfSession,
  sessionCostOf,
} from '../../../src/models/core/domain/session-cost.js';

const session = (over: Partial<CostedSession> = {}): CostedSession => ({
  authMode: null,
  hasSubscriptionLink: false,
  provider: null,
  model: null,
  apiCostUsd: null,
  tokensInput: 1000,
  tokensOutput: 100,
  tokensCachedInput: null,
  ...over,
});

const request = (over: Partial<CostedRequest> = {}): CostedRequest => ({
  costUsd: null,
  costSource: null,
  tokensCachedInput: null,
  ...over,
});

describe('routeOfSession', () => {
  it('takes the recorded auth mode for every route', () => {
    for (const authMode of ['subscription', 'api_key', 'none'] as const) {
      expect(routeOfSession(session({ authMode }))).toBe(authMode);
    }
  });

  it('a recorded auth mode wins over contradictory legacy metadata', () => {
    expect(
      routeOfSession(
        session({ authMode: 'api_key', hasSubscriptionLink: true, model: 'claude-opus-5-5' }),
      ),
    ).toBe('api_key');
    expect(routeOfSession(session({ authMode: 'subscription', provider: 'openrouter' }))).toBe(
      'subscription',
    );
  });

  it('falls back to the legacy inference: link, then provider, then model, else none', () => {
    expect(routeOfSession(session({ hasSubscriptionLink: true, provider: 'openrouter' }))).toBe(
      'subscription',
    );
    expect(routeOfSession(session({ provider: 'openrouter', model: 'x' }))).toBe('api_key');
    expect(routeOfSession(session({ model: 'claude-opus-5-5' }))).toBe('subscription');
    expect(routeOfSession(session())).toBe('none');
  });

  it('an unknown recorded value is no route: the inference decides', () => {
    expect(routeOfSession(session({ authMode: 'oauth', provider: 'p' }))).toBe('api_key');
  });
});

describe('sessionCostOf — the dollar split', () => {
  it('R1-AC1: a subscription session of $0.80 with no requests is estimated $0.80, charged 0', () => {
    const cost = sessionCostOf(session({ authMode: 'subscription', apiCostUsd: 0.8 }), []);
    expect(cost).toMatchObject({
      route: 'subscription',
      usd: 0.8,
      chargedUsd: 0,
      estimatedUsd: 0.8,
      knownUsd: 0.8,
      knownEstimatedUsd: 0.8,
    });
  });

  it('a subscription session counts estimated even when a request inside says charged', () => {
    const cost = sessionCostOf(session({ authMode: 'subscription', apiCostUsd: 0.5 }), [
      request({ costUsd: 0.5, costSource: 'charged' }),
    ]);
    expect(cost.chargedUsd).toBe(0);
    expect(cost.estimatedUsd).toBe(0.5);
  });

  it('an api_key session: estimated requests are the estimate, the rest charged', () => {
    const cost = sessionCostOf(session({ authMode: 'api_key', apiCostUsd: 1 }), [
      request({ costUsd: 0.3, costSource: 'estimated' }),
      request({ costUsd: 0.7, costSource: 'charged' }),
    ]);
    expect(cost.chargedUsd).toBe(0.7);
    expect(cost.estimatedUsd).toBe(0.3);
  });

  it('an api_key session caps estimated requests at its total and never adds requests on top', () => {
    const cost = sessionCostOf(session({ authMode: 'api_key', apiCostUsd: 0.2 }), [
      request({ costUsd: 0.5, costSource: 'estimated' }),
    ]);
    expect(cost).toMatchObject({ usd: 0.2, chargedUsd: 0, estimatedUsd: 0.2, knownUsd: 0.2 });
  });

  it('an api_key session whose requests sum short of the total charges the residual', () => {
    const cost = sessionCostOf(session({ authMode: 'api_key', apiCostUsd: 1 }), [
      request({ costUsd: 0.1, costSource: 'estimated' }),
    ]);
    expect(cost.chargedUsd).toBe(0.9);
    expect(cost.estimatedUsd).toBe(0.1);
  });

  it('route none: 0 is free; a positive total is estimated, never claimed as charged', () => {
    expect(sessionCostOf(session({ authMode: 'none', apiCostUsd: 0 }), [])).toMatchObject({
      usd: 0,
      chargedUsd: 0,
      estimatedUsd: 0,
    });
    expect(sessionCostOf(session({ authMode: 'none', apiCostUsd: 0.4 }), [])).toMatchObject({
      chargedUsd: 0,
      estimatedUsd: 0.4,
    });
  });

  it('a null total is unpriced: no split, its priced requests a lower bound by their source', () => {
    const cost = sessionCostOf(session({ authMode: 'api_key', apiCostUsd: null }), [
      request({ costUsd: 0.2, costSource: 'estimated' }),
      request({ costUsd: 0.3, costSource: 'charged' }),
      request({ costUsd: null }),
    ]);
    expect(cost).toMatchObject({
      usd: null,
      chargedUsd: 0,
      estimatedUsd: 0,
      knownUsd: 0.5,
      knownEstimatedUsd: 0.2,
    });
  });

  it('an unpriced subscription session counts every known request as estimated', () => {
    const cost = sessionCostOf(session({ authMode: 'subscription', apiCostUsd: null }), [
      request({ costUsd: 0.3, costSource: 'charged' }),
    ]);
    expect(cost.knownUsd).toBe(0.3);
    expect(cost.knownEstimatedUsd).toBe(0.3);
  });

  it('charged + estimated equals every priced session total, on every route', () => {
    const totals = [0, 0.000_001_2, 0.33, 1, 12.345_678_9];
    const routes = ['subscription', 'api_key', 'none', null] as const;
    const requestSets: CostedRequest[][] = [
      [],
      [request({ costUsd: 0.1, costSource: 'estimated' })],
      [
        request({ costUsd: 50, costSource: 'estimated' }),
        request({ costUsd: 1, costSource: 'charged' }),
      ],
    ];
    for (const apiCostUsd of totals) {
      for (const authMode of routes) {
        for (const requests of requestSets) {
          const cost = sessionCostOf(session({ authMode, apiCostUsd, model: 'm' }), requests);
          expect(cost.chargedUsd + cost.estimatedUsd).toBeCloseTo(apiCostUsd, 10);
          expect(cost.chargedUsd).toBeGreaterThanOrEqual(0);
          expect(cost.estimatedUsd).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});

describe('sessionCostOf — tokens and the cache', () => {
  it('in and out are the session’s, never the requests’', () => {
    const cost = sessionCostOf(session({ tokensInput: 500, tokensOutput: 40 }), [
      request({ tokensCachedInput: 10 }),
    ]);
    expect(cost.tokens.in).toBe(500);
    expect(cost.tokens.out).toBe(40);
  });

  it('an explicit cached 0 stays a measured 0', () => {
    const cost = sessionCostOf(session({ tokensCachedInput: 0 }), []);
    expect(cost.tokens.cached).toBe(0);
    expect(cost.cacheUnknown).toBe(false);
  });

  it('the session’s own count wins; requests are never added to it', () => {
    const cost = sessionCostOf(session({ tokensCachedInput: 300 }), [
      request({ tokensCachedInput: 200 }),
    ]);
    expect(cost.tokens.cached).toBe(300);
  });

  it('with no session count, the requests’ reported sum is the cached count', () => {
    const cost = sessionCostOf(session(), [
      request({ tokensCachedInput: 200 }),
      request({ tokensCachedInput: null }),
      request({ tokensCachedInput: 50 }),
    ]);
    expect(cost.tokens.cached).toBe(250);
  });

  it('with no report anywhere, the cache is unknown — never 0', () => {
    const none = sessionCostOf(session(), []);
    expect(none.tokens.cached).toBeNull();
    expect(none.cacheUnknown).toBe(true);
    const silent = sessionCostOf(session(), [request()]);
    expect(silent.cacheUnknown).toBe(true);
  });

  it('a count outside 0..in is unknown, not clamped', () => {
    for (const tokensCachedInput of [-1, 1001, 1.5]) {
      expect(sessionCostOf(session({ tokensCachedInput }), []).tokens.cached).toBeNull();
    }
    expect(
      sessionCostOf(session({ tokensInput: 100 }), [request({ tokensCachedInput: 101 })]).tokens
        .cached,
    ).toBeNull();
  });
});

describe('session-cost.ts — purity', () => {
  it('imports only roundUsd and reads no clock, environment, I/O or harness id', () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the module under test, beside this spec
    const source = readFileSync(
      fileURLToPath(new URL('../../../src/models/core/domain/session-cost.ts', import.meta.url)),
      'utf8',
    );
    const imports = [...source.matchAll(/^import .*$/gm)].map((m) => m[0]);
    expect(imports).toEqual([`import { roundUsd } from './request-cost.js';`]);
    for (const banned of [
      'Date',
      'process.',
      'Math.random',
      'harness',
      'claude',
      'codex',
      'grok',
    ]) {
      // The code without its comments, which may name what the code must not branch on.
      const code = source
        .split('\n')
        .map((line) => line.split('//')[0])
        .join('\n');
      expect(code.includes(banned), banned).toBe(false);
    }
  });
});
