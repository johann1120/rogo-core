// The subscription gate and its slots (_plans/subscription-fallback/design.md, D6, D8; Phase 2):
// with a free slot the gate is invisible — the harness runner's result or error comes back
// exactly — and the run holds one lease while it goes; with none free it waits, beating, then
// fails naming the subscription; a cancel ends the wait; a text completion takes a slot too.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ActivityCancelledError } from '../../../src/change-requests/core/domain/cancellation.js';
import { createEvidenceTools } from '../../../src/models/core/ask/evidence-tools.js';
import { SubscriptionsUnavailableError } from '../../../src/models/core/domain/subscriptions/errors.js';
import {
  LEASE_RENEW_MS,
  SLOT_POLL_MS,
  subscriptionHarnesses,
} from '../../../src/models/core/domain/subscriptions/subscription.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import {
  registerSubscriptionUsageProbe,
  resetSubscriptionUsageProbes,
} from '../../../src/models/core/ports/SubscriptionUsageProbe.port.js';
import { LeasedTextCompletion } from '../../../src/models/infrastructure/agents/subscriptions/LeasedTextCompletion.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import type { SlotClock } from '../../../src/models/infrastructure/agents/subscriptions/slots.js';
import { holdSlot } from '../../../src/models/infrastructure/agents/subscriptions/slots.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

const noop = (): undefined => undefined;
const logger = { info: noop, warn: noop };

beforeEach(() => {
  registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(true) });
});
afterEach(() => {
  resetSubscriptionLogins();
});

const PARAMS: RunParams = {
  prompt: 'review',
  cwd: '/wt',
  model: 'claude-sonnet-5-5',
  authMode: 'subscription',
  correlationId: 'corr-1',
  subscription: { holder: 'record-1' },
};

const RESULT: RunResult = {
  finalText: 'done',
  sessionId: 's-1',
  model: 'claude-sonnet-5-5',
  usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
  totalCostUsd: 0.01,
  numTurns: 1,
  durationMs: 5,
  stopReason: 'end_turn',
  transcript: [],
  turns: [],
};

// A clock that moves only when slept on.
function manualClock(): SlotClock & { slept: number[] } {
  let at = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => at,
    sleep: (ms, signal) => {
      if (signal?.aborted === true) return Promise.reject(new Error('aborted'));
      slept.push(ms);
      at += ms;
      return Promise.resolve();
    },
  };
}

async function storeWithClaude(): Promise<FakeSubscriptionStore> {
  const store = new FakeSubscriptionStore();
  await store.ensure(['claude_code']);
  await store.updateSettings('claude_code', { maxConcurrent: 1 });
  return store;
}

function gate(
  store: FakeSubscriptionStore,
  runner: IHeadlessAgentRunner,
  extra: { clock?: SlotClock; beat?: () => void } = {},
): SubscriptionGate {
  return new SubscriptionGate({
    harness: 'claude_code',
    runner,
    store: () => store,
    logger,
    beat: extra.beat ?? noop,
    ...(extra.clock !== undefined && { clock: extra.clock }),
  });
}

describe('the subscription harnesses', () => {
  it('are read off the declarations: Claude Code, Codex and Grok', () => {
    expect(subscriptionHarnesses()).toEqual(['claude_code', 'codex', 'grok']);
  });
});

describe('SubscriptionGate with a free slot', () => {
  it('returns exactly what the harness runner returns, holding one lease while it runs', async () => {
    const store = await storeWithClaude();
    let during: unknown;
    const runner: IHeadlessAgentRunner = {
      run: async (params) => {
        during = (await store.get('claude_code'))?.leases.map((l) => [l.kind, l.holder]);
        expect(params).toBe(PARAMS);
        return RESULT;
      },
    };

    const result = await gate(store, runner).run(PARAMS);

    expect(result).toBe(RESULT);
    expect(during).toEqual([['headless', 'record-1']]);
    expect((await store.get('claude_code'))?.leases).toEqual([]);
  });

  it('rethrows the harness runner error itself, and releases the slot', async () => {
    const store = await storeWithClaude();
    const error = new HeadlessRunError(new Error('Claude Code run failed: success'), RESULT);
    const runner: IHeadlessAgentRunner = { run: () => Promise.reject(error) };

    await expect(gate(store, runner).run(PARAMS)).rejects.toBe(error);
    expect((await store.get('claude_code'))?.leases).toEqual([]);
  });

  it('names the lease by the correlation id when the run names no holder', async () => {
    const store = await storeWithClaude();
    let holder: string | undefined;
    const runner: IHeadlessAgentRunner = {
      run: async () => {
        holder = (await store.get('claude_code'))?.leases[0]?.holder;
        return RESULT;
      },
    };
    const bare: RunParams = { ...PARAMS };
    delete bare.subscription;

    await gate(store, runner).run(bare);

    expect(holder).toBe('corr-1');
  });
});

describe('SubscriptionGate with no slot free', () => {
  it('waits, beating on every ask, then fails naming the subscription', async () => {
    const store = await storeWithClaude();
    await store.acquireLease('claude_code', {
      kind: 'headless',
      holder: 'other',
      ttlMs: 3_600_000,
    });
    const clock = manualClock();
    const beat = vi.fn();
    const runner: IHeadlessAgentRunner = { run: () => Promise.resolve(RESULT) };

    const failure = await gate(store, runner, { clock, beat })
      .run(PARAMS)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SubscriptionsUnavailableError);
    expect((failure as SubscriptionsUnavailableError).why).toBe('all_busy');
    expect((failure as Error).message).toContain('claude_code/claude-sonnet-5-5');
    // Five minutes at 15 s a poll.
    expect(clock.slept.every((ms) => ms <= SLOT_POLL_MS)).toBe(true);
    expect(clock.slept.reduce((a, b) => a + b, 0)).toBe(5 * 60_000);
    expect(beat).toHaveBeenCalledTimes(clock.slept.length);
  });

  it('runs once the slot comes free during the wait', async () => {
    const store = await storeWithClaude();
    const held = await store.acquireLease('claude_code', {
      kind: 'headless',
      holder: 'other',
      ttlMs: 3_600_000,
    });
    const clock = manualClock();
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms, signal) => {
      if (held !== null) await store.releaseLease(held.id);
      return sleep(ms, signal);
    };
    const runner: IHeadlessAgentRunner = { run: () => Promise.resolve(RESULT) };

    expect(await gate(store, runner, { clock }).run(PARAMS)).toBe(RESULT);
    expect(clock.slept).toHaveLength(1);
  });

  it('stops waiting on cancel', async () => {
    const store = await storeWithClaude();
    await store.acquireLease('claude_code', {
      kind: 'headless',
      holder: 'other',
      ttlMs: 3_600_000,
    });
    const ac = new AbortController();
    const clock = manualClock();
    const sleep = clock.sleep.bind(clock);
    clock.sleep = (ms, signal) => {
      ac.abort();
      return sleep(ms, signal);
    };
    const runner: IHeadlessAgentRunner = { run: () => Promise.resolve(RESULT) };

    await expect(
      gate(store, runner, { clock }).run({ ...PARAMS, signal: ac.signal }),
    ).rejects.toBeInstanceOf(ActivityCancelledError);
  });
});

describe('a held slot', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is renewed while held and logs once when the lease is lost, without stopping', async () => {
    vi.useFakeTimers();
    const store = await storeWithClaude();
    const lease = await store.acquireLease('claude_code', {
      kind: 'headless',
      holder: 'r',
      ttlMs: 90_000,
    });
    if (lease === null) throw new Error('expected a lease');
    const warn = vi.fn();
    const renew = vi.spyOn(store, 'renewLease');
    const release = holdSlot(store, lease, { warn });

    await vi.advanceTimersByTimeAsync(LEASE_RENEW_MS);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    await store.clearLeases('claude_code');
    await vi.advanceTimersByTimeAsync(LEASE_RENEW_MS * 2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toBe('subscription.lease_lost');
    await release();
    await vi.advanceTimersByTimeAsync(LEASE_RENEW_MS);
    expect(renew).toHaveBeenCalledTimes(3);
  });
});

describe('LeasedTextCompletion', () => {
  it('holds a text slot for the call and frees it after', async () => {
    const store = await storeWithClaude();
    let during: unknown;
    const completion = new LeasedTextCompletion({
      harness: 'claude_code',
      inner: {
        complete: async () => {
          during = (await store.get('claude_code'))?.leases.map((l) => l.kind);
          return 'verdict';
        },
      },
      store: () => store,
      logger,
    });

    expect(
      await completion.complete('judge', { model: 'claude-haiku-4-5', authMode: 'subscription' }),
    ).toBe('verdict');
    expect(during).toEqual(['text']);
    expect((await store.get('claude_code'))?.leases).toEqual([]);
  });

  it('counts against the same limit as headless runs: busy, it fails after its wait', async () => {
    const store = await storeWithClaude();
    await store.acquireLease('claude_code', { kind: 'headless', holder: 'run', ttlMs: 3_600_000 });
    const inner = { complete: vi.fn(() => Promise.resolve('never')) };
    const completion = new LeasedTextCompletion({
      harness: 'claude_code',
      inner,
      store: () => store,
      logger,
      clock: manualClock(),
    });

    await expect(
      completion.complete('judge', { model: 'claude-haiku-4-5', authMode: 'subscription' }),
    ).rejects.toBeInstanceOf(SubscriptionsUnavailableError);
    expect(inner.complete).not.toHaveBeenCalled();
  });
});

const NOW = new Date('2026-10-03T05:00:00.000Z');
const RESET = new Date('2026-10-03T07:40:00.000Z');

function gateAt(store: FakeSubscriptionStore, runner: IHeadlessAgentRunner): SubscriptionGate {
  return new SubscriptionGate({
    harness: 'claude_code',
    runner,
    store: () => store,
    logger,
    beat: noop,
    now: () => NOW,
  });
}

describe('SubscriptionGate around the run (Phase 3)', () => {
  const USAGE = {
    windows: [{ name: 'five_hour', usedPercent: 12, resetsAt: RESET }],
    source: 'rate_limit_event',
    observedAt: NOW,
    overage: false,
  };

  it('records the usage the run reported', async () => {
    const store = await storeWithClaude();
    await gateAt(store, { run: () => Promise.resolve({ ...RESULT, planUsage: USAGE }) }).run(
      PARAMS,
    );
    expect((await store.get('claude_code'))?.usage).toEqual(USAGE);
    expect((await store.get('claude_code'))?.cooldown).toBeNull();
  });

  it('a run that went into overage finishes, and the subscription cools down until the reset (Q12)', async () => {
    const store = await storeWithClaude();
    const overage = {
      ...USAGE,
      windows: [{ name: 'five_hour', usedPercent: 100, resetsAt: RESET }],
      overage: true,
    };
    const result = await gateAt(store, {
      run: () => Promise.resolve({ ...RESULT, planUsage: overage }),
    }).run(PARAMS);
    expect(result.finalText).toBe('done');
    expect((await store.get('claude_code'))?.cooldown).toEqual({
      until: RESET,
      reason: 'exhausted',
      model: null,
    });
  });

  it('an exhausted run cools the subscription down until its reset and rethrows itself', async () => {
    const store = await storeWithClaude();
    const error = new HeadlessRunError(new Error('Claude Code run failed: success'), RESULT, {
      errorClass: 'exhausted',
      resetsAt: RESET,
    });
    await expect(gateAt(store, { run: () => Promise.reject(error) }).run(PARAMS)).rejects.toBe(
      error,
    );
    expect((await store.get('claude_code'))?.cooldown).toEqual({
      until: RESET,
      reason: 'exhausted',
      model: null,
    });
  });

  it('a bad request cools nothing down', async () => {
    const store = await storeWithClaude();
    const error = new HeadlessRunError(new Error('400'), RESULT, { errorClass: 'bad_request' });
    await expect(gateAt(store, { run: () => Promise.reject(error) }).run(PARAMS)).rejects.toBe(
      error,
    );
    expect((await store.get('claude_code'))?.cooldown).toBeNull();
  });

  it('a subscription cooling down, at its threshold, disabled or not logged in fails the step before any run', async () => {
    const run = vi.fn(() => Promise.resolve(RESULT));
    const cases: [string, (store: FakeSubscriptionStore) => Promise<void>][] = [
      [
        'cooldown',
        (store) => store.setCooldown('claude_code', { until: RESET, reason: 'exhausted' }),
      ],
      [
        'low_usage',
        (store) =>
          store.recordUsage('claude_code', {
            ...USAGE,
            windows: [{ name: 'five_hour', usedPercent: 92, resetsAt: RESET }],
          }),
      ],
      [
        'disabled',
        async (store) => {
          await store.updateSettings('claude_code', { enabled: false });
        },
      ],
      [
        'needs_login',
        () => {
          registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(false) });
          return Promise.resolve();
        },
      ],
    ];
    for (const [reason, arrange] of cases) {
      const store = await storeWithClaude();
      await arrange(store);
      const failure = await gateAt(store, { run })
        .run(PARAMS)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(SubscriptionsUnavailableError);
      expect((failure as SubscriptionsUnavailableError).why).toBe('none_usable');
      expect((failure as SubscriptionsUnavailableError).skipped[0]?.reason).toBe(reason);
    }
    expect(run).not.toHaveBeenCalled();
  });
});

describe('SubscriptionGate reading stale usage (Phase 4)', () => {
  afterEach(() => {
    resetSubscriptionUsageProbes();
  });

  it('reads a stale snapshot under the run lease, and a low one skips the run', async () => {
    const store = await storeWithClaude();
    const seen: unknown[] = [];
    registerSubscriptionUsageProbe('claude_code', {
      read: async () => {
        seen.push((await store.get('claude_code'))?.leases.map((l) => l.kind));
        return {
          windows: [{ name: 'five_hour', usedPercent: 95, resetsAt: RESET }],
          source: 'probe',
          observedAt: NOW,
        };
      },
    });
    const run = vi.fn(() => Promise.resolve(RESULT));

    const failure = await gateAt(store, { run })
      .run(PARAMS)
      .catch((error: unknown) => error);

    expect(seen).toEqual([['headless']]);
    expect((failure as SubscriptionsUnavailableError).skipped[0]?.reason).toBe('low_usage');
    expect(run).not.toHaveBeenCalled();
    expect((await store.get('claude_code'))?.leases).toEqual([]);
  });

  it('leaves a fresh snapshot alone, and runs on when a probe fails', async () => {
    const store = await storeWithClaude();
    await store.recordUsage('claude_code', {
      windows: [{ name: 'five_hour', usedPercent: 20, resetsAt: RESET }],
      source: 'rate_limit_event',
      observedAt: new Date(NOW.getTime() - 60_000),
    });
    const read = vi.fn(() => Promise.reject(new Error('no answer')));
    registerSubscriptionUsageProbe('claude_code', { read });
    expect(await gateAt(store, { run: () => Promise.resolve(RESULT) }).run(PARAMS)).toBe(RESULT);
    expect(read).not.toHaveBeenCalled();

    await store.recordUsage('claude_code', {
      windows: [],
      source: 'rate_limit_event',
      observedAt: new Date(NOW.getTime() - 3_600_000),
    });
    expect(await gateAt(store, { run: () => Promise.resolve(RESULT) }).run(PARAMS)).toBe(RESULT);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

async function codexGate() {
  registerSubscriptionLogin('codex', { hasLogin: () => Promise.resolve(true) });
  const store = new FakeSubscriptionStore();
  await store.ensure(['codex']);
  await store.updateSettings('codex', { maxConcurrent: 1 });
  const run = vi.fn(() => Promise.resolve({ ...RESULT, model: 'gpt-6.1-sol' }));
  return {
    run,
    gate: new SubscriptionGate({
      harness: 'codex',
      runner: { run },
      store: () => store,
      logger,
      beat: noop,
    }),
  };
}

describe('data-only evidence on a subscription harness', () => {
  it('runs the real evidence server without requiring a filesystem copy', async () => {
    const { run, gate } = await codexGate();
    const sessionTools = createEvidenceTools([{ name: 'design', content: 'evidence' }]).server;
    expect(
      await gate.run({ ...PARAMS, model: 'gpt-6.1-sol', tools: [], sessionTools }),
    ).toMatchObject({ stopReason: 'end_turn' });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ tools: [], sessionTools }));
  });
  it('still refuses unmarked hosted tools and built-in readers without a checked copy', async () => {
    const { run, gate } = await codexGate();
    for (const params of [
      { tools: [], sessionTools: { serverName: 'unmarked', tools: [] } },
      { tools: ['Read'], sessionTools: createEvidenceTools([]).server },
    ]) {
      await expect(gate.run({ ...PARAMS, model: 'gpt-6.1-sol', ...params })).rejects.toMatchObject({
        why: 'none_usable',
      });
    }
    expect(run).not.toHaveBeenCalled();
  });
});
