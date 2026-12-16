// "Can the subscriptions run what is assigned to them?" (subscription-fallback D11) —
// non-blocking, failing only on what parks a step here: an enabled subscription an
// assigned agent runs on (as its main or a fallback) with no login on this box.

import { describe, expect, it } from 'vitest';

import type { HarnessId } from '../../../src/agent-execution/core/domain/execution-profile.js';
import { subscriptionHarnessesOf } from '../../../src/models/core/domain/subscriptions/chain.js';
import { SubscriptionsReadinessCheck } from '../../../src/platform/core/health/SubscriptionsReadinessCheck.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

const NOW = new Date('2026-10-03T12:00:00.000Z');

async function check(
  setUp: (store: FakeSubscriptionStore) => Promise<void>,
  {
    loggedIn = ['claude_code', 'codex', 'grok'],
    inUse = [],
  }: { loggedIn?: HarnessId[]; inUse?: HarnessId[] } = {},
) {
  const store = new FakeSubscriptionStore(() => NOW);
  await store.ensure(['claude_code', 'codex', 'grok']);
  await setUp(store);
  return new SubscriptionsReadinessCheck({
    store,
    hasLogin: (harness) => Promise.resolve(loggedIn.includes(harness)),
    inUse: () => Promise.resolve(new Set(inUse)),
    now: () => NOW,
  }).run();
}

describe('SubscriptionsReadinessCheck', () => {
  it('is non-blocking', () => {
    const subject = new SubscriptionsReadinessCheck({
      store: new FakeSubscriptionStore(),
      hasLogin: () => Promise.resolve(true),
      inUse: () => Promise.resolve(new Set()),
    });
    expect(subject.blocking).toBe(false);
    expect(subject.id).toBe('subscriptions');
  });

  it('passes and names each subscription when all are usable', async () => {
    const outcome = await check(() => Promise.resolve());
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toBe('claude_code: available; codex: available; grok: available');
  });

  it('fails on an assigned subscription with no login, and links to the page', async () => {
    const outcome = await check(() => Promise.resolve(), {
      loggedIn: ['claude_code'],
      inUse: ['claude_code', 'codex'],
    });
    expect(outcome.passed).toBe(false);
    expect(outcome.detail?.split('; ')[0]).toBe('codex: no login on this box');
    expect(outcome.detail).toContain('grok: no login on this box (no assigned agent runs on it)');
    expect(outcome.fix).toEqual({ label: 'Subscriptions', href: '/subscriptions' });
  });

  it('fails on an assigned subscription cooling down for its login', async () => {
    const outcome = await check(
      (store) =>
        store.setCooldown('claude_code', {
          until: new Date('2027-10-03T12:00:00.000Z'),
          reason: 'needs_login',
        }),
      { inUse: ['claude_code'] },
    );
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toMatch(/^claude_code: needs login/);
  });

  it('lists, without failing, a plan cooling down, one low on usage and one disabled', async () => {
    const outcome = await check(
      async (store) => {
        await store.setCooldown('claude_code', {
          until: new Date('2026-10-03T14:00:00.000Z'),
          reason: 'exhausted',
        });
        await store.recordUsage('codex', {
          windows: [
            { name: 'five_hour', usedPercent: 93, resetsAt: new Date('2026-10-03T13:00:00.000Z') },
          ],
          source: 'test',
          observedAt: NOW,
        });
        await store.updateSettings('grok', { enabled: false });
      },
      { inUse: ['claude_code', 'codex', 'grok'] },
    );
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toBe(
      'claude_code: exhausted until 2026-10-03T14:00:00.000Z; codex: 7 % left (stops at 10 %); grok: disabled',
    );
  });

  it('says so when there are no rows', async () => {
    const outcome = await new SubscriptionsReadinessCheck({
      store: new FakeSubscriptionStore(),
      hasLogin: () => Promise.resolve(true),
      inUse: () => Promise.resolve(new Set()),
    }).run();
    expect(outcome).toEqual({ passed: true, detail: 'no subscription rows' });
  });
});

describe('subscriptionHarnessesOf', () => {
  it('is the row’s own subscription harness and each fallback link’s, once each', () => {
    expect(
      subscriptionHarnessesOf('claude_code', [
        { profile: 'headless-codex-gpt-6-1-sol', effort: 'high' },
        { profile: 'headless-grok-4-6', effort: 'high' },
      ]),
    ).toEqual(['claude_code', 'codex', 'grok']);
  });

  it('leaves out a harness that is not a subscription, and a profile that is gone', () => {
    expect(
      subscriptionHarnessesOf('dsh', [
        { profile: 'no-such-profile', effort: 'high' },
        { profile: 'headless-codex-gpt-6-1-sol', effort: 'high' },
      ]),
    ).toEqual(['codex']);
    expect(subscriptionHarnessesOf('none', 'not a chain')).toEqual([]);
  });
});
