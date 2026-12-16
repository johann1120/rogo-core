// A look-only run on a link whose harness cannot hold one (`readOnly: 'checked'`, Codex) works in
// its own copy of the worktree (_plans/subscription-fallback/codex-look-only-steps.md): the copy is
// opened before the launch, the run is told where it is and given `lookOnly`, and however the run
// ends — a return, a throw, a cancel, a cap, an accepted submit then a failure — what changed is
// read and the copy removed before the attempt is filed, the lease released or the next link
// started. A copy that cannot be opened fails the step before anything launches; one that cannot
// be read fails it closed, with the run's own error as the cause. A write rides on the run record,
// on link 0 too. A held link, and a run with no copy, run in place as before.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessId } from '../../../src/agent-execution/core/domain/execution-profile.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  runFailureOf,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ActivityCancelledError } from '../../../src/change-requests/core/domain/cancellation.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import { LookOnlyCopyError } from '../../../src/models/core/domain/subscriptions/errors.js';
import {
  LOOK_ONLY_INSTRUCTION,
  type LookOnlyChanges,
  type LookOnlyCopy,
  type LookOnlyCopyAccess,
} from '../../../src/models/core/domain/subscriptions/look-only-copy.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { resetSubscriptionMetrics } from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import {
  SubscriptionGate,
  type SubscriptionGateConfig,
} from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

const NOW = new Date('2026-10-03T05:00:00.000Z');
const noop = (): undefined => undefined;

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

const submitted: RunResult['turns'] = [
  {
    index: 1,
    textBytes: 0,
    toolCalls: [
      { toolUseId: 't', name: 'mcp__reviewer__submit_review', input: {}, isError: false },
    ],
    startedAt: '',
    endedAt: '',
  },
];

function exhausted(model: string, turns: RunResult['turns'] = []): HeadlessRunError {
  return new HeadlessRunError(
    new Error("You've hit your usage limit"),
    { ...result(model), turns },
    { errorClass: 'exhausted', resetsAt: new Date(NOW.getTime() + 3_600_000) },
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

const NOTHING: LookOnlyChanges = { paths: [], indexMoved: false, headMoved: false };

// The copies a run opened, read and removed, in one ordered log with the
// runs, the filed attempts and the lease releases.
function copies(
  log: string[],
  behave: {
    open?: () => Promise<void>;
    changes?: (copy: LookOnlyCopy) => Promise<LookOnlyChanges>;
  } = {},
): LookOnlyCopyAccess & { opened: LookOnlyCopy[]; removed: string[] } {
  const opened: LookOnlyCopy[] = [];
  const removed: string[] = [];
  return {
    opened,
    removed,
    async open() {
      await behave.open?.();
      const copy: LookOnlyCopy = {
        path: `/wt.look-only/copy-${String(opened.length + 1)}`,
        start: { head: 'h', tree: 't', index: 'i' },
        refs: 'r',
      };
      opened.push(copy);
      log.push(`open ${copy.path}`);
      return copy;
    },
    async changes(copy) {
      log.push(`changes ${copy.path}`);
      return (await behave.changes?.(copy)) ?? NOTHING;
    },
    remove(copy) {
      log.push(`remove ${copy.path}`);
      removed.push(copy.path);
      return Promise.resolve();
    },
  };
}

function lookOnly(
  over: Partial<RunParams> = {},
  subscription: Partial<NonNullable<RunParams['subscription']>> = {},
): RunParams {
  return {
    prompt: 'review the design',
    cwd: '/wt',
    systemPromptAppend: 'You review the design.',
    additionalDirectories: ['/wt/_rogo/change-requests/cr-1', '/elsewhere'],
    model: 'claude-sonnet-5-5',
    maxTurns: 100,
    authMode: 'subscription',
    permissionMode: 'bypassPermissions',
    tools: ['Read', 'Grep', 'Glob'],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    submitTool: 'submit_review',
    correlationId: 'corr-1',
    subscription: { holder: 'record-1', links: [CODEX_LINK, GROK_LINK], ...subscription },
    ...over,
  };
}

type Logged = { msg: string; fields: Record<string, unknown> }[];

// A logger that keeps every line, at either level.
function capturing(logged: Logged): SubscriptionGateConfig['logger'] {
  const keep = (fields: Record<string, unknown>, msg: string): void => {
    logged.push({ msg, fields });
  };
  return { info: keep, warn: keep } as unknown as SubscriptionGateConfig['logger'];
}

interface Rig {
  readonly store: FakeSubscriptionStore;
  readonly calls: { harness: HarnessId; params: RunParams }[];
  readonly gate: SubscriptionGate;
  readonly log: string[];
  readonly logged: Logged;
}

async function rig(
  behaviour: Partial<Record<HarnessId, (p: RunParams) => Promise<RunResult>>>,
  main: HarnessId = 'claude_code',
): Promise<Rig> {
  const store = new FakeSubscriptionStore();
  await store.ensure(['claude_code', 'codex', 'grok']);
  const log: string[] = [];
  const release = store.releaseLease.bind(store);
  store.releaseLease = (id) => {
    log.push('lease released');
    return release(id);
  };
  const calls: Rig['calls'] = [];
  const runnerOf = (harness: HarnessId): IHeadlessAgentRunner => ({
    run: (p) => {
      calls.push({ harness, params: p });
      log.push(`run ${harness} in ${p.cwd}`);
      const behave = new Map(Object.entries(behaviour)).get(harness);
      return behave?.(p) ?? Promise.resolve(result(p.model));
    },
  });
  const runners = new Map<HarnessId, IHeadlessAgentRunner>(
    (['claude_code', 'codex', 'grok'] as const).map((h) => [h, runnerOf(h)]),
  );
  const logged: Logged = [];
  const gate = new SubscriptionGate({
    harness: main,
    runner: runnerOf(main),
    runners: () => runners,
    store: () => store,
    logger: capturing(logged),
    beat: noop,
    now: () => NOW,
    slotWaitMs: 0,
  });
  return { store, calls, gate, log, logged };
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

describe('a checked link on a look-only run that carries a copy', () => {
  it('runs in its own copy — told so, with lookOnly — and removes it; a held link runs in place', async () => {
    const r = await rig({ claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')) });
    const access = copies(r.log);

    const ran = await r.gate.run(lookOnly({}, { lookOnlyCopy: access }));

    expect(r.calls.map((c) => [c.harness, c.params.cwd, c.params.lookOnly])).toEqual([
      ['claude_code', '/wt', undefined],
      ['codex', '/wt.look-only/copy-1', 'checked'],
    ]);
    const codex = r.calls[1]?.params;
    expect(codex?.systemPromptAppend).toBe(`You review the design.\n\n${LOOK_ONLY_INSTRUCTION}`);
    expect(codex?.additionalDirectories).toEqual([
      '/wt.look-only/copy-1/_rogo/change-requests/cr-1',
      '/elsewhere',
    ]);
    expect(access.removed).toEqual(['/wt.look-only/copy-1']);
    expect(ran.subscription).toMatchObject({ link: 1, harness: 'codex', skipped: [] });
    expect(ran.subscription?.lookOnlyWrite).toBeUndefined();
  });

  it('opens the copy before the launch and reads and removes it before the lease goes and the next link starts', async () => {
    const r = await rig({ codex: () => Promise.reject(exhausted('gpt-6.1-sol')) }, 'codex');
    const access = copies(r.log);

    const ran = await r.gate.run(
      lookOnly(
        { model: 'gpt-6.1-sol' },
        {
          links: [GROK_LINK],
          lookOnlyCopy: access,
          onAttemptEnded: () => {
            r.log.push('attempt filed');
            return Promise.resolve();
          },
        },
      ),
    );

    expect(r.log).toEqual([
      'open /wt.look-only/copy-1',
      'run codex in /wt.look-only/copy-1',
      'changes /wt.look-only/copy-1',
      'remove /wt.look-only/copy-1',
      'attempt filed',
      'lease released',
      'run grok in /wt',
      'lease released',
    ]);
    expect(ran.subscription).toMatchObject({
      link: 2,
      harness: 'grok',
      failedOverFrom: { link: 0, harness: 'codex', errorClass: 'exhausted' },
    });
  });

  it('cleans up on a cancel, a cap and an accepted submit followed by a failure', async () => {
    const cancelled = await rig(
      { codex: () => Promise.reject(new ActivityCancelledError()) },
      'codex',
    );
    const a = copies(cancelled.log);
    await expect(
      cancelled.gate.run(lookOnly({ model: 'gpt-6.1-sol' }, { links: [], lookOnlyCopy: a })),
    ).rejects.toBeInstanceOf(ActivityCancelledError);
    expect(a.removed).toHaveLength(1);
    expect(cancelled.log.indexOf('remove /wt.look-only/copy-1')).toBeLessThan(
      cancelled.log.indexOf('lease released'),
    );

    const capped = await rig(
      { codex: (p) => Promise.resolve({ ...result(p.model), stopReason: 'max_turns' }) },
      'codex',
    );
    const b = copies(capped.log);
    const ran = await capped.gate.run(
      lookOnly({ model: 'gpt-6.1-sol' }, { links: [], lookOnlyCopy: b }),
    );
    expect(ran.stopReason).toBe('max_turns');
    expect(b.removed).toHaveLength(1);

    const delivered = exhausted('gpt-6.1-sol', submitted);
    const afterSubmit = await rig({ codex: () => Promise.reject(delivered) }, 'codex');
    const c = copies(afterSubmit.log);
    await expect(
      afterSubmit.gate.run(
        lookOnly({ model: 'gpt-6.1-sol' }, { links: [GROK_LINK], lookOnlyCopy: c }),
      ),
    ).rejects.toBe(delivered);
    expect(afterSubmit.calls.map((call) => call.harness)).toEqual(['codex']);
    expect(c.removed).toHaveLength(1);
  });

  it('carries a write on the run record and logs it — on link 0 too', async () => {
    const r = await rig({}, 'codex');
    const write: LookOnlyChanges = { paths: ['src/a.ts'], indexMoved: true, headMoved: false };
    const access = copies(r.log, { changes: () => Promise.resolve(write) });

    const ran = await r.gate.run(
      lookOnly({ model: 'gpt-6.1-sol' }, { links: [], lookOnlyCopy: access }),
    );

    expect(ran.subscription).toEqual({
      link: 0,
      harness: 'codex',
      model: 'gpt-6.1-sol',
      family: 'openai',
      skipped: [],
      lookOnlyWrite: write,
    });
    expect(r.logged.find((l) => l.msg === 'subscription.look_only_write')?.fields).toMatchObject({
      harness: 'codex',
      paths: ['src/a.ts'],
      indexMoved: true,
      headMoved: false,
    });
  });

  it('fails the step before anything launches when the copy cannot be opened — no failover', async () => {
    const r = await rig({}, 'codex');
    const access = copies(r.log, { open: () => Promise.reject(new Error('disk full')) });

    const failure = await r.gate
      .run(lookOnly({ model: 'gpt-6.1-sol' }, { links: [GROK_LINK], lookOnlyCopy: access }))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LookOnlyCopyError);
    expect((failure as LookOnlyCopyError).stage).toBe('open');
    expect(r.calls).toEqual([]);
    expect(r.log).toEqual(['lease released']);
  });

  it('fails the step closed when the copy cannot be read: the run’s error as cause, no failover, copy removed', async () => {
    const thrown = exhausted('gpt-6.1-sol');
    const r = await rig({ codex: () => Promise.reject(thrown) }, 'codex');
    const access = copies(r.log, { changes: () => Promise.reject(new Error('index corrupt')) });

    const failure = await r.gate
      .run(lookOnly({ model: 'gpt-6.1-sol' }, { links: [GROK_LINK], lookOnlyCopy: access }))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LookOnlyCopyError);
    expect((failure as Error).message).toContain('index corrupt');
    expect((failure as Error).cause).toBe(thrown);
    expect(r.calls.map((c) => c.harness)).toEqual(['codex']);
    expect(access.removed).toEqual(['/wt.look-only/copy-1']);

    // A run that returned: no verdict kept, and what it did is the partial.
    const ok = await rig({}, 'codex');
    const unread = copies(ok.log, { changes: () => Promise.reject(new Error('gone')) });
    const lost = await ok.gate
      .run(lookOnly({ model: 'gpt-6.1-sol' }, { links: [], lookOnlyCopy: unread }))
      .catch((error: unknown) => error);
    expect(lost).toBeInstanceOf(LookOnlyCopyError);
    expect(runFailureOf(lost).partial?.sessionId).toBe('s-gpt-6.1-sol');
    expect(runFailureOf(lost).errorClass).toBe('unknown');
  });
});

describe('a run with no copy, or a writing run', () => {
  it('passes a checked link over on a look-only run with no copy, and opens none on a writing run', async () => {
    const r = await rig({ claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')) });
    const ran = await r.gate.run(lookOnly());
    expect(r.calls.map((c) => c.harness)).toEqual(['claude_code', 'grok']);
    expect(ran.subscription?.skipped.map((s) => s.reason)).toEqual(['not_read_only']);

    const writing = await rig({}, 'codex');
    const access = copies(writing.log);
    const wrote = await writing.gate.run(
      lookOnly(
        { model: 'gpt-6.1-sol', tools: DEVELOPER_TOOLS, disallowedTools: [] },
        { links: [], lookOnlyCopy: access },
      ),
    );
    expect(access.opened).toEqual([]);
    expect(writing.calls[0]?.params.cwd).toBe('/wt');
    expect(writing.calls[0]?.params.lookOnly).toBeUndefined();
    expect(wrote.subscription).toBeUndefined();
  });

  it('runs a checked link in place on a run with no tool at all, the obligation judge', async () => {
    const r = await rig({}, 'codex');
    const ran = await r.gate.run(
      lookOnly(
        { model: 'gpt-6-luna', tools: [], disallowedTools: [], cwd: '/judge' },
        { links: [] },
      ),
    );
    expect(r.calls.map((c) => [c.harness, c.params.cwd, c.params.lookOnly])).toEqual([
      ['codex', '/judge', undefined],
    ]);
    expect(ran.subscription).toBeUndefined();

    // With a session tool it is a look-only run again: the checked link is passed over.
    const held = await rig({}, 'codex');
    const session = { tools: [] } as unknown as NonNullable<RunParams['sessionTools']>;
    const refused = await held.gate
      .run(lookOnly({ model: 'gpt-6-luna', tools: [], sessionTools: session }, { links: [] }))
      .catch((error: unknown) => error);
    expect((refused as Error).message).toContain('cannot hold a read-only run');
    expect(held.calls).toEqual([]);
  });
});
