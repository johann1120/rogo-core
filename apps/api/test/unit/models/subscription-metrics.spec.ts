// The subscriptions on the worker's `/metrics` (subscription-fallback D11): failovers as
// a counter kept in the process, percent left and live leases as gauges read from the
// tables at scrape time.

import { afterEach, describe, expect, it } from 'vitest';

import {
  observeSubscriptionFailover,
  renderSubscriptionMetrics,
  resetSubscriptionMetrics,
} from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import type { SubscriptionStateView } from '../../../src/models/core/ports/SubscriptionStore.port.js';

const NOW = new Date('2026-10-03T12:00:00.000Z');

function row(overrides: Partial<SubscriptionStateView>): SubscriptionStateView {
  return {
    harness: 'claude_code',
    enabled: true,
    maxConcurrent: 1,
    minPercentLeft: 10,
    maxAnalysis: 1,
    maxQuestions: 4,
    planPriceUsdMonthly: null,
    cooldown: null,
    usage: null,
    leases: [],
    ...overrides,
  };
}

describe('subscription metrics', () => {
  afterEach(() => {
    resetSubscriptionMetrics();
  });

  it('counts failovers by from, to and reason', () => {
    observeSubscriptionFailover({ from: 'claude_code', to: 'codex', reason: 'exhausted' });
    observeSubscriptionFailover({ from: 'claude_code', to: 'codex', reason: 'exhausted' });
    observeSubscriptionFailover({ from: 'codex', to: 'grok', reason: 'rate_limited' });
    const text = renderSubscriptionMetrics([], NOW);
    expect(text).toContain('# TYPE rogo_subscription_failover_total counter');
    expect(text).toContain(
      'rogo_subscription_failover_total{from="claude_code",to="codex",reason="exhausted"} 2',
    );
    expect(text).toContain(
      'rogo_subscription_failover_total{from="codex",to="grok",reason="rate_limited"} 1',
    );
  });

  it('renders percent left per window, a passed reset as full', () => {
    const text = renderSubscriptionMetrics(
      [
        row({
          usage: {
            windows: [
              {
                name: 'five_hour',
                usedPercent: 93,
                resetsAt: new Date('2026-10-03T13:00:00.000Z'),
              },
              {
                name: 'seven_day',
                usedPercent: 40,
                resetsAt: new Date('2026-10-01T00:00:00.000Z'),
              },
            ],
            source: 'test',
            observedAt: NOW,
          },
        }),
      ],
      NOW,
    );
    expect(text).toContain('# TYPE rogo_subscription_percent_left gauge');
    expect(text).toContain(
      'rogo_subscription_percent_left{harness="claude_code",window="five_hour"} 7',
    );
    expect(text).toContain(
      'rogo_subscription_percent_left{harness="claude_code",window="seven_day"} 100',
    );
  });

  it('renders live leases by kind, zero for a kind none holds', () => {
    const lease = (kind: 'headless' | 'text', id: string) => ({
      id,
      harness: 'codex' as const,
      kind,
      holder: id,
      acquiredAt: NOW,
      expiresAt: new Date(NOW.getTime() + 90_000),
    });
    const text = renderSubscriptionMetrics(
      [row({ harness: 'codex', leases: [lease('headless', 'a'), lease('headless', 'b')] })],
      NOW,
    );
    expect(text).toContain('# TYPE rogo_subscription_leases gauge');
    expect(text).toContain('rogo_subscription_leases{harness="codex",kind="headless"} 2');
    expect(text).toContain('rogo_subscription_leases{harness="codex",kind="text"} 0');
    expect(text).toContain('rogo_subscription_leases{harness="codex",kind="usage_probe"} 0');
  });

  it('is empty with nothing to say', () => {
    expect(renderSubscriptionMetrics([], NOW)).toBe('');
  });
});
