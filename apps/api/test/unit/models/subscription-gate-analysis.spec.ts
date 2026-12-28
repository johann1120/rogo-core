// A model analysis on the subscription gate (_plans/cr-retro/run-analysis-service.md, 6.1, 6.7):
// it takes an `analysis` lease, outside the steps' slots; with no wait it is refused at once
// rather than queued; and an exhausted main link fails over — to a `checked` link (Codex) only in
// its throwaway look-only copy.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessId } from '../../../src/agent-execution/core/domain/execution-profile.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { SubscriptionsUnavailableError } from '../../../src/models/core/domain/subscriptions/errors.js';
import type { LookOnlyCopyAccess } from '../../../src/models/core/domain/subscriptions/look-only-copy.js';
import { FakeRepositoryQuestionCheckouts } from '../../../src/models/core/ports/__fakes__/FakeRepositoryQuestionCheckouts.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { resetSubscriptionMetrics } from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

const NOW = new Date('2026-10-04T05:00:00.000Z');
const noop = (): undefined => undefined;
const logger = { info: noop, warn: noop };

function result(model: string): RunResult {
  return {
    finalText: 'answered',
    sessionId: `s-${model}`,
    model,
    usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    totalCostUsd: 0,
    numTurns: 1,
    durationMs: 5,
    stopReason: 'end_turn',
    transcript: [],
    turns: [],
  };
}

const CODEX_LINK = {
  index: 1,
  harness: 'codex' as const,
  profile: 'headless-codex-gpt-6-1-sol',
  model: 'gpt-6.1-sol',
  effort: 'high' as const,
  maxTurns: 300,
  family: 'openai',
};

// A model analysis: read-only, on Opus, the analysis lease, Codex as its fallback.
function analysis(subscription: Partial<NonNullable<RunParams['subscription']>> = {}): RunParams {
  return {
    prompt: 'why did the review send it back?',
    cwd: '/data/worktrees/run-analysis/an-1',
    model: 'claude-opus-5-5',
    maxTurns: 100,
    effort: 'xhigh',
    authMode: 'subscription',
    permissionMode: 'bypassPermissions',
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    correlationId: 'corr-an-1',
    subscription: {
      holder: 'run-analysis:an-1',
      links: [CODEX_LINK],
      leaseKind: 'analysis',
      ...subscription,
    },
  };
}

function exhausted(): Promise<RunResult> {
  return Promise.reject(
    new HeadlessRunError(new Error("You've hit your limit"), result('claude-opus-5-5'), {
      errorClass: 'exhausted',
      resetsAt: new Date('2026-10-04T08:00:00.000Z'),
    }),
  );
}

async function rig(behaviour: Partial<Record<HarnessId, () => Promise<RunResult>>>) {
  const store = new FakeSubscriptionStore(() => NOW);
  await store.ensure(['claude_code', 'codex']);
  const calls: { harness: HarnessId; cwd: string }[] = [];
  const runnerOf = (harness: HarnessId): IHeadlessAgentRunner => ({
    run: (p) => {
      calls.push({ harness, cwd: p.cwd });
      return (
        new Map(Object.entries(behaviour)).get(harness)?.() ?? Promise.resolve(result(p.model))
      );
    },
  });
  const gate = new SubscriptionGate({
    harness: 'claude_code',
    runner: runnerOf('claude_code'),
    runners: () => new Map([['codex', runnerOf('codex')]]),
    store: () => store,
    logger,
    beat: noop,
    now: () => NOW,
    slotWaitMs: 60_000,
  });
  return { store, calls, gate };
}

beforeEach(() => {
  for (const harness of ['claude_code', 'codex'] as const) {
    registerSubscriptionLogin(harness, { hasLogin: () => Promise.resolve(true) });
  }
});
afterEach(() => {
  resetSubscriptionLogins();
  resetSubscriptionMetrics();
});

describe('a model analysis on the gate', () => {
  it("takes an analysis lease while a step holds the subscription's one slot", async () => {
    const { store, gate, calls } = await rig({});
    await store.acquireLease('claude_code', { kind: 'headless', holder: 'step', ttlMs: 90_000 });
    const ran = await gate.run(analysis());
    expect(ran.model).toBe('claude-opus-5-5');
    expect(calls).toEqual([{ harness: 'claude_code', cwd: '/data/worktrees/run-analysis/an-1' }]);
  });

  it('is refused at once with no wait when no analysis lease is free', async () => {
    const { store, gate, calls } = await rig({});
    await store.updateSettings('claude_code', { maxAnalysis: 0 });
    await store.updateSettings('codex', { maxAnalysis: 0 });
    await expect(gate.run(analysis({ slotWaitMs: 0 }))).rejects.toBeInstanceOf(
      SubscriptionsUnavailableError,
    );
    expect(calls).toEqual([]);
  });

  it('fails over from an exhausted main to Codex, in a throwaway copy only', async () => {
    // Without a copy, a checked link cannot run a look-only analysis: none usable.
    const bare = await rig({ claude_code: exhausted });
    await expect(bare.gate.run(analysis())).rejects.toThrow();
    expect(bare.calls.map((c) => c.harness)).toEqual(['claude_code']);

    // With one, Codex runs in it and the copy is removed.
    const opened: string[] = [];
    const removed: string[] = [];
    const copy: LookOnlyCopyAccess = {
      open: () => {
        opened.push('copy');
        return Promise.resolve({
          path: '/data/worktrees/run-analysis/an-1.look-only/c1',
          start: { head: '', tree: '', index: '' },
          refs: '',
        });
      },
      changes: () => Promise.resolve({ paths: [], indexMoved: false, headMoved: false }),
      remove: (c) => {
        removed.push(c.path);
        return Promise.resolve();
      },
    };
    const withCopy = await rig({ claude_code: exhausted });
    const ran = await withCopy.gate.run(analysis({ lookOnlyCopy: copy }));
    expect(ran.model).toBe('gpt-6.1-sol');
    expect(withCopy.calls).toEqual([
      { harness: 'claude_code', cwd: '/data/worktrees/run-analysis/an-1' },
      { harness: 'codex', cwd: '/data/worktrees/run-analysis/an-1.look-only/c1' },
    ]);
    expect(opened).toHaveLength(1);
    expect(removed).toEqual(['/data/worktrees/run-analysis/an-1.look-only/c1']);
  });
});

it('chooses Codex for a repository question in its own checked repository root', async () => {
  const { gate, calls } = await rig({ claude_code: exhausted });
  const port = new FakeRepositoryQuestionCheckouts();
  const checkout = await port.prepare('repository', 'a'.repeat(40));
  const params = analysis({
    leaseKind: 'question',
    holder: 'repository-question:session',
    lookOnlyCopy: checkout.lookOnlyCopy,
  });
  await gate.run({ ...params, cwd: checkout.cwd });
  expect(calls.map((c) => c.harness)).toEqual(['claude_code', 'codex']);
  expect(calls[1]?.cwd).toMatch(/^\/questions\/[^/]+\/repository$/);
  expect(calls[1]?.cwd).not.toBe(checkout.cwd);
  expect([...port.roots.keys()]).toEqual([checkout.cwd]);
  await checkout.release();
  expect(port.roots.size).toBe(0);
});
