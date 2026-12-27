// The subscription chain at run time (_plans/subscription-fallback/design.md, D5, D6; Phase 6):
// a run moves to its next link on a class another plan could answer, before any submit was
// accepted, with the subscription cooled down, the attempt filed and — for a writing run only —
// the workspace put back; it starts on a later link when the main may not run; and it fails as it
// would on a bad request, a delivered submit, or with too little of the attempt left.
//
// Each link's turn cap (_plans/agent-run-caps-as-settings.md 2.2): `resolveLinks` reads it from
// the run's caps in the unit the link's harness counts and names the key; a profile with no cap of
// its own is no longer `unknown_profile`. The gate scales the soft cap to the link's cap and hands
// the link's key on.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HarnessId } from '../../../src/agent-execution/core/domain/execution-profile.js';
import {
  type ChosenRunLink,
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  type SubscriptionAttempt,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import {
  SubscriptionFailoverTooLateError,
  SubscriptionsUnavailableError,
} from '../../../src/models/core/domain/subscriptions/errors.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import {
  renderSubscriptionMetrics,
  resetSubscriptionMetrics,
} from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import { resolveLinks } from '../../../src/models/infrastructure/agents/subscriptions/links.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { createFakeAcpAgent } from '../../_helpers/acp/FakeAcpAgent.js';

const NOW = new Date('2026-10-03T05:00:00.000Z');
const RESET = new Date('2026-10-03T07:40:00.000Z');
const noop = (): undefined => undefined;
const logger = { info: noop, warn: noop };

function result(model: string): RunResult {
  return {
    finalText: 'done',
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

function exhausted(model: string, turns: RunResult['turns'] = []): HeadlessRunError {
  return new HeadlessRunError(
    new Error("You've hit your limit"),
    { ...result(model), turns },
    { errorClass: 'exhausted', resetsAt: RESET },
  );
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
const GROK_LINK = {
  index: 2,
  harness: 'grok' as const,
  profile: 'headless-grok-4-6',
  model: 'grok-4.6',
  effort: 'xhigh' as const,
  maxTurns: 300,
  family: 'xai',
};

function params(
  over: Partial<RunParams> = {},
  subscription: Partial<NonNullable<RunParams['subscription']>> = {},
): RunParams {
  return {
    prompt: 'implement',
    cwd: '/wt',
    model: 'claude-sonnet-5-5',
    maxTurns: 100,
    softMaxTurns: 90,
    effort: 'high',
    authMode: 'subscription',
    permissionMode: 'bypassPermissions',
    tools: DEVELOPER_TOOLS,
    disallowedTools: [],
    submitTool: 'submit_file_changes',
    fallbackEntryIds: ['e-1'],
    correlationId: 'corr-1',
    subscription: { holder: 'record-1', links: [CODEX_LINK, GROK_LINK], ...subscription },
    ...over,
  };
}

interface Rig {
  readonly store: FakeSubscriptionStore;
  readonly calls: { harness: HarnessId; params: RunParams }[];
  readonly gate: SubscriptionGate;
}

async function rig(
  behaviour: Partial<Record<HarnessId, (p: RunParams) => Promise<RunResult>>>,
): Promise<Rig> {
  const store = new FakeSubscriptionStore();
  await store.ensure(['claude_code', 'codex', 'grok']);
  for (const harness of ['claude_code', 'codex', 'grok'] as const)
    await store.updateSettings(harness, { maxConcurrent: 1 });
  const calls: Rig['calls'] = [];
  const runnerOf = (harness: HarnessId): IHeadlessAgentRunner => ({
    run: (p) => {
      calls.push({ harness, params: p });
      const behave = new Map(Object.entries(behaviour)).get(harness);
      return behave?.(p) ?? Promise.resolve(result(p.model));
    },
  });
  const runners = new Map<HarnessId, IHeadlessAgentRunner>([
    ['codex', runnerOf('codex')],
    ['grok', runnerOf('grok')],
  ]);
  const gate = new SubscriptionGate({
    harness: 'claude_code',
    runner: runnerOf('claude_code'),
    runners: () => runners,
    store: () => store,
    logger,
    beat: noop,
    now: () => NOW,
    slotWaitMs: 0,
  });
  return { store, calls, gate };
}

beforeEach(() => {
  for (const harness of ['claude_code', 'codex', 'grok'] as const) {
    registerSubscriptionLogin(harness, { hasLogin: () => Promise.resolve(true) });
  }
});
afterEach(() => {
  resetSubscriptionLogins();
  resetSubscriptionMetrics();
});

describe('a chained run that fails over', () => {
  it('moves to the next link on its own profile, cools the main down, files the attempt and puts the workspace back', async () => {
    const restore = vi.fn(() => Promise.resolve());
    const attempts: SubscriptionAttempt[] = [];
    const { store, calls, gate } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
    });

    const ran = await gate.run(
      params(
        {},
        {
          restoreWorkspace: restore,
          onAttemptEnded: (a) => {
            attempts.push(a);
            return Promise.resolve();
          },
        },
      ),
    );

    expect(calls.map((c) => c.harness)).toEqual(['claude_code', 'codex']);
    const codex = calls[1]?.params;
    expect(codex).toMatchObject({
      model: 'gpt-6.1-sol',
      maxTurns: 300,
      effort: 'high',
      softMaxTurns: 270,
    });
    expect(codex).not.toHaveProperty('fallbackEntryIds');
    expect(ran.subscription).toEqual({
      link: 1,
      harness: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'high',
      family: 'openai',
      skipped: [],
      failedOverFrom: {
        link: 0,
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        errorClass: 'exhausted',
      },
    });
    expect((await store.get('claude_code'))?.cooldown).toEqual({
      until: RESET,
      reason: 'exhausted',
      model: null,
    });
    expect(attempts.map((a) => [a.link, a.harness, a.errorClass, a.partial !== null])).toEqual([
      [0, 'claude_code', 'exhausted', true],
    ]);
    expect(restore).toHaveBeenCalledTimes(1);
    // Counted on the worker's /metrics (D11).
    expect(renderSubscriptionMetrics([], new Date())).toContain(
      'rogo_subscription_failover_total{from="claude_code",to="codex",reason="exhausted"} 1',
    );
    // One lease at a time, and none left.
    expect((await store.get('claude_code'))?.leases).toEqual([]);
    expect((await store.get('codex'))?.leases).toEqual([]);
  });

  it('carries the agent’s fast setting onto the link it falls over to', async () => {
    const behaviour = {
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
      codex: () => Promise.resolve(result('gpt-6.1-sol')),
    };
    const fast = await rig(behaviour);
    await fast.gate.run(params({ fast: true }));
    expect(fast.calls.map((c) => [c.harness, c.params.fast])).toEqual([
      ['claude_code', true],
      ['codex', true],
    ]);
    const standard = await rig(behaviour);
    await standard.gate.run(params());
    expect(standard.calls[1]?.params).not.toHaveProperty('fast');
  });

  it('moves along the whole chain, and a read-only run never touches the workspace', async () => {
    const restore = vi.fn(() => Promise.resolve());
    const { calls, gate } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
      grok: () => Promise.resolve(result('grok-4.6')),
    });

    const ran = await gate.run(
      params(
        { tools: ['Read', 'Grep', 'Glob'], disallowedTools: READ_ONLY_DISALLOWED_TOOLS },
        { restoreWorkspace: restore },
      ),
    );

    // Codex cannot hold a read-only run, and this one carries no copy of the worktree for it
    // (codex-look-only-steps.md): passed over by name.
    expect(calls.map((c) => c.harness)).toEqual(['claude_code', 'grok']);
    expect(ran.subscription?.skipped).toEqual([
      {
        harness: 'codex',
        model: 'gpt-6.1-sol',
        reason: 'not_read_only',
        detail: 'cannot hold a read-only run in the container',
      },
    ]);
    expect(restore).not.toHaveBeenCalled();
  });

  it('does not fail over on a bad request, nor after a submit was accepted', async () => {
    const badRequest = new HeadlessRunError(new Error('400'), result('m'), {
      errorClass: 'bad_request',
    });
    const first = await rig({ claude_code: () => Promise.reject(badRequest) });
    await expect(first.gate.run(params())).rejects.toBe(badRequest);
    expect(first.calls.map((c) => c.harness)).toEqual(['claude_code']);

    const delivered = exhausted('claude-sonnet-5-5', [
      {
        index: 1,
        textBytes: 0,
        toolCalls: [
          {
            toolUseId: 't',
            name: 'mcp__developer__submit_file_changes',
            input: {},
            isError: false,
          },
        ],
        startedAt: '',
        endedAt: '',
      },
    ]);
    const second = await rig({ claude_code: () => Promise.reject(delivered) });
    await expect(second.gate.run(params())).rejects.toBe(delivered);
    expect(second.calls.map((c) => c.harness)).toEqual(['claude_code']);
  });

  it('parks instead of restarting with too little of the attempt left, naming the next link', async () => {
    const { calls, gate } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
    });
    const failure = await gate
      .run(params({}, { deadlineAt: NOW.getTime() + 5 * 60_000 }))
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SubscriptionFailoverTooLateError);
    expect((failure as Error).message).toContain('not restarted on codex/gpt-6.1-sol: 5 min left');
    expect(calls).toHaveLength(1);
  });

  it('parks when the workspace cannot go back (its HEAD moved)', async () => {
    const moved = new Error('The worktree HEAD moved');
    const { calls, gate } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
    });
    await expect(
      gate.run(params({}, { restoreWorkspace: () => Promise.reject(moved) })),
    ).rejects.toBe(moved);
    expect(calls).toHaveLength(1);
  });
});

// tokens-and-cost-everywhere 6.1: the gate tells the agent each link it takes a lease on, before
// the link runs — the first, and the one each failover moves to — so the session row names the
// subscription the spend counts against. A failing hook never stops the run.
describe('the link the gate chose, told before it runs', () => {
  it('names the main link, then the link a failover moves to, each before its run', async () => {
    const order: string[] = [];
    const chosen: ChosenRunLink[] = [];
    const { gate } = await rig({
      claude_code: () => {
        order.push('run claude_code');
        return Promise.reject(exhausted('claude-sonnet-5-5'));
      },
      codex: (p) => {
        order.push('run codex');
        return Promise.resolve(result(p.model));
      },
    });
    await gate.run(
      params(
        {},
        {
          onAttemptEnded: () => Promise.resolve(),
          onLinkChosen: (link) => {
            chosen.push(link);
            order.push(`chosen ${link.harness}`);
            return Promise.resolve();
          },
        },
      ),
    );
    expect(chosen).toEqual([
      { index: 0, harness: 'claude_code', model: 'claude-sonnet-5-5', authMode: 'subscription' },
      { index: 1, harness: 'codex', model: 'gpt-6.1-sol', authMode: 'subscription' },
    ]);
    expect(order).toEqual(['chosen claude_code', 'run claude_code', 'chosen codex', 'run codex']);
  });

  it('a hook that throws is logged and the link still runs', async () => {
    const { calls, gate } = await rig({});
    const ran = await gate.run(
      params({}, { onLinkChosen: () => Promise.reject(new Error('database gone')) }),
    );
    expect(calls.map((c) => c.harness)).toEqual(['claude_code']);
    expect(ran.model).toBe('claude-sonnet-5-5');
  });

  it('a link passed over (cooling down) is never told', async () => {
    const chosen: string[] = [];
    const { store, gate } = await rig({});
    await store.setCooldown('claude_code', { until: RESET, reason: 'exhausted' });
    await gate.run(
      params(
        {},
        {
          onLinkChosen: (link) => {
            chosen.push(link.harness);
            return Promise.resolve();
          },
        },
      ),
    );
    expect(chosen).toEqual(['codex']);
  });
});

describe('a chained run that starts on a later link', () => {
  it('passes over a main cooling down, busy, or of the producer family, and says why', async () => {
    const cooling = await rig({});
    await cooling.store.setCooldown('claude_code', { until: RESET, reason: 'exhausted' });
    const ran = await cooling.gate.run(params());
    expect(cooling.calls.map((c) => c.harness)).toEqual(['codex']);
    expect(ran.subscription).toMatchObject({
      link: 1,
      skipped: [{ harness: 'claude_code', reason: 'cooldown' }],
    });
    expect(ran.subscription).not.toHaveProperty('failedOverFrom');

    const busy = await rig({});
    await busy.store.acquireLease('claude_code', {
      kind: 'headless',
      holder: 'other',
      ttlMs: 90_000,
    });
    const ranBusy = await busy.gate.run(params());
    expect(ranBusy.subscription).toMatchObject({
      link: 1,
      skipped: [{ harness: 'claude_code', reason: 'busy' }],
    });

    const family = await rig({});
    const ranFamily = await family.gate.run(params({}, { excludeFamilies: ['anthropic'] }));
    expect(ranFamily.subscription).toMatchObject({
      link: 1,
      skipped: [{ harness: 'claude_code', reason: 'same_family_as_producer' }],
    });
  });

  it('fails naming every link when none can run', async () => {
    const { store, calls, gate } = await rig({});
    for (const harness of ['claude_code', 'codex', 'grok'] as const) {
      await store.setCooldown(harness, { until: RESET, reason: 'exhausted' });
    }
    const failure = await gate.run(params()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SubscriptionsUnavailableError);
    expect((failure as SubscriptionsUnavailableError).skipped.map((s) => s.harness)).toEqual([
      'claude_code',
      'codex',
      'grok',
    ]);
    expect(calls).toEqual([]);
  });

  it('names a fallback whose profile is gone, and runs without it', async () => {
    const { gate } = await rig({});
    const ran = await gate.run(
      params(
        {},
        {
          links: [],
          unresolved: [
            {
              harness: 'unknown',
              model: 'gone',
              reason: 'unknown_profile',
              detail: "no profile 'gone' in the catalog",
            },
          ],
        },
      ),
    );
    expect(ran.subscription).toMatchObject({ link: 0, skipped: [{ reason: 'unknown_profile' }] });
  });
});

describe('two reviewers on one worktree', () => {
  it('one failing over never restores the worktree the other is reading', async () => {
    const restore = vi.fn(() => Promise.resolve());
    const reviewer = (over: Partial<NonNullable<RunParams['subscription']>>) =>
      params(
        { tools: ['Read', 'Grep', 'Glob'], disallowedTools: READ_ONLY_DISALLOWED_TOOLS },
        {
          links: [GROK_LINK],
          restoreWorkspace: restore,
          ...over,
        },
      );
    const failing = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
    });
    const steady = await rig({});
    const [a, b] = await Promise.all([
      failing.gate.run(reviewer({ holder: 'review-a' })),
      steady.gate.run(reviewer({ holder: 'review-b' })),
    ]);
    expect(a.subscription?.failedOverFrom?.harness).toBe('claude_code');
    expect(b.subscription?.link).toBe(0);
    expect(restore).not.toHaveBeenCalled();
  });
});

it('durable accepted draft blocks failover even when no successful submit tool result was captured', async () => {
  const failure = exhausted('claude-sonnet-5-5');
  const restore = vi.fn(() => Promise.resolve());
  const { gate, calls } = await rig({ claude_code: () => Promise.reject(failure) });
  await expect(
    gate.run(params({}, { acceptedSubmission: () => true, restoreWorkspace: restore })),
  ).rejects.toBe(failure);
  expect(calls.map((call) => call.harness)).toEqual(['claude_code']);
  expect(restore).not.toHaveBeenCalled();
});
it('rechecks durable acceptance after filing the failed attempt and before restoring files', async () => {
  const failure = exhausted('claude-sonnet-5-5');
  let accepted = false;
  const restore = vi.fn(() => Promise.resolve());
  const { gate, calls } = await rig({ claude_code: () => Promise.reject(failure) });
  await expect(
    gate.run(
      params(
        {},
        {
          acceptedSubmission: () => accepted,
          restoreWorkspace: restore,
          onAttemptEnded: () => {
            accepted = true;
            return Promise.resolve();
          },
        },
      ),
    ),
  ).rejects.toBe(failure);
  expect(calls.map((call) => call.harness)).toEqual(['claude_code']);
  expect(restore).not.toHaveBeenCalled();
});

describe('each link’s turn cap, from the run’s caps', () => {
  const CODEX = 'headless-codex-gpt-6-1-sol';
  const GROK = 'headless-grok-4-6';
  const CLAUDE = 'headless-claude-opus-5-6';
  const caps = { ...defaultHeadlessRunCaps(), maxTurns: 7, maxToolCalls: 50 };

  it('a link with no cap of its own reads the setting in its own harness’s unit, and names it', () => {
    const { links, unresolved } = resolveLinks(
      [
        { profile: CODEX, effort: 'medium' },
        { profile: GROK, effort: 'medium' },
        { profile: CLAUDE, effort: 'medium' },
      ],
      caps,
    );

    // A null cap is no longer an unknown profile.
    expect(unresolved).toEqual([]);
    expect(links.map((l) => [l.harness, l.maxTurns, l.maxTurnsSetting])).toEqual([
      ['codex', 50, 'harnesses.headless.maxToolCalls'],
      ['grok', 50, 'harnesses.headless.maxToolCalls'],
      ['claude_code', 7, 'harnesses.headless.maxTurns'],
    ]);
  });

  it('a run with no caps (a legacy context): each uncapped link runs with 1000', () => {
    const { links, unresolved } = resolveLinks([{ profile: CODEX, effort: 'medium' }]);

    expect(unresolved).toEqual([]);
    expect(links[0]).toMatchObject({
      maxTurns: 1000,
      maxTurnsSetting: 'harnesses.headless.maxToolCalls',
    });
  });

  it('a profile’s own fixed cap wins over the caps, and names no setting', () => {
    // The golden eval's 20 tool calls: a fixed-purpose cap Phase 3.1 keeps.
    const { links } = resolveLinks(
      [{ profile: 'headless-dsh-qwen3-8-golden-eval', effort: 'medium' }],
      caps,
    );

    expect(links[0]).toMatchObject({ harness: 'dsh', maxTurns: 20, maxTurnsSetting: null });
  });

  it('a missing profile is still unknown_profile', () => {
    const { links, unresolved } = resolveLinks(
      [{ profile: 'headless-gone', effort: 'medium' }],
      caps,
    );

    expect(links).toEqual([]);
    expect(unresolved).toMatchObject([{ reason: 'unknown_profile', model: 'headless-gone' }]);
  });

  it('hands explicit resolved fallback soft limits and context through without rescaling', async () => {
    const { calls, gate } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
    });
    await gate.run(
      params(
        { maxTurns: 1000, softMaxTurns: 900, contextWindow: 999_999 },
        {
          links: [
            {
              ...CODEX_LINK,
              maxTurns: 50,
              softMaxTurns: 7,
              contextWindow: 262_144,
              prompt: 'resolved fallback budget prompt',
            },
          ],
        },
      ),
    );
    expect(calls[1]?.params).toMatchObject({
      maxTurns: 50,
      softMaxTurns: 7,
      contextWindow: 262_144,
      prompt: 'resolved fallback budget prompt',
    });
  });

  it('calls the restart hook only after a failed attempt that will fail over', async () => {
    const restart = vi.fn(() => Promise.resolve());
    const failed = await rig({ claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')) });
    await failed.gate.run(params({}, { links: [CODEX_LINK], onAttemptEnded: restart }));
    expect(restart).toHaveBeenCalledTimes(1);
    const succeeded = await rig({});
    await succeeded.gate.run(params({}, { links: [CODEX_LINK], onAttemptEnded: restart }));
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('keeps legacy fallback context absent when no explicit context was resolved', async () => {
    const { calls, gate } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
    });
    await gate.run(params({ contextWindow: 999_999 }, { links: [CODEX_LINK] }));
    expect(calls[1]?.params).not.toHaveProperty('contextWindow');
    expect(calls[1]?.params.softMaxTurns).toBe(270);
  });

  it('the gate scales the soft cap to a link’s cap from the caps, and hands its key on', async () => {
    const { calls, gate } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
    });

    await gate.run(
      params(
        { maxTurns: 1000, softMaxTurns: 900, maxTurnsSetting: 'harnesses.headless.maxTurns' },
        {
          links: [
            { ...CODEX_LINK, maxTurns: 50, maxTurnsSetting: 'harnesses.headless.maxToolCalls' },
          ],
        },
      ),
    );

    expect(calls.map((c) => c.harness)).toEqual(['claude_code', 'codex']);
    expect(calls[0]?.params).toMatchObject({
      maxTurns: 1000,
      softMaxTurns: 900,
      maxTurnsSetting: 'harnesses.headless.maxTurns',
    });
    expect(calls[1]?.params).toMatchObject({
      maxTurns: 50,
      softMaxTurns: 45,
      maxTurnsSetting: 'harnesses.headless.maxToolCalls',
    });
  });
});

it('enforces the actual Codex input boundary when the subscription chain selects it as fallback', async () => {
  const quiet = { info: noop, warn: noop, error: noop, debug: noop } as unknown as Logger;
  const host = new SessionToolHttpHost(quiet);
  await host.start();
  try {
    const codex = createCodexLaunchProfile({ dataDir: '/data', codexPath: () => '/fake-codex' });
    const fake = createFakeAcpAgent({ script: [[{ kind: 'end', stopReason: 'end_turn' }]] });
    const runner = new AcpHeadlessRunner(
      {
        profile: {
          ...codex,
          command: () => 'fake-codex',
          recordedSession: () => Promise.resolve(null),
          planUsage: () => Promise.resolve(null),
        },
        ownsModelAccess: true,
        routes: {
          route: () => Promise.reject(new Error('subscription must not resolve a route')),
          entryById: () => Promise.resolve(null),
        },
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      quiet,
    );
    const { gate, calls, store } = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
      codex: (input) => runner.run(input),
    });
    await expect(gate.run(params({ prompt: 'x'.repeat(1_048_577) }))).rejects.toMatchObject({
      errorClass: 'bad_request',
      cause: { harness: 'codex', actualCharacters: 1_048_577, maxCharacters: 1_048_576 },
    });
    expect(calls.map((call) => call.harness)).toEqual(['claude_code', 'codex']);
    expect(fake.prompts).toEqual([]);
    expect((await store.get('codex'))?.cooldown).toBeNull();
    expect((await store.get('codex'))?.leases).toEqual([]);
  } finally {
    await host.close();
  }
});
