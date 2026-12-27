// The subscription gate in front of a RESUMED drive (_plans/mvp-rework/01-session-resume.md,
// step 7, Decision 5):
//
//   - `resume`, `sessionId` and `forkSession` reach the anchor's link only: stripped from every
//     fallback, and from a `checked` look-only copy
//   - the anchor's link is tried first, so an anchored fallback runs before a recovered main
//   - `onSessionStarted` is told the link that runs (its harness and requested model)
//   - a hard death on a fallback leaves an anchor naming the fallback
//   - the anchor's link cooling down: the next usable link runs fresh, `link_unavailable` logged;
//     an anchor naming no link of the agent runs fresh too

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessId } from '../../../src/agent-execution/core/domain/execution-profile.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  ResumeRefusedError,
  type RunParams,
  type RunResult,
  type RunSessionStarted,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { HeadlessSessionDriver } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import type {
  LookOnlyCopy,
  LookOnlyCopyAccess,
} from '../../../src/models/core/domain/subscriptions/look-only-copy.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { resetSubscriptionMetrics } from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

const NOW = new Date('2026-10-18T05:00:00.000Z');
const RESET = new Date('2026-10-18T07:40:00.000Z');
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

function exhausted(model: string): HeadlessRunError {
  return new HeadlessRunError(new Error("You've hit your limit"), result(model), {
    errorClass: 'exhausted',
    resetsAt: RESET,
  });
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
  maxTurns: 300,
  family: 'xai',
};

const RESUME = { resume: 'prov-1', forkSession: true, sessionId: 'fork-1' } as const;

function params(
  over: Partial<RunParams> = {},
  subscription: Partial<NonNullable<RunParams['subscription']>> = {},
): RunParams {
  return {
    prompt: 'carry on',
    cwd: '/wt',
    model: 'claude-sonnet-5-5',
    maxTurns: 100,
    authMode: 'subscription',
    permissionMode: 'bypassPermissions',
    tools: DEVELOPER_TOOLS,
    disallowedTools: [],
    submitTool: 'submit_file_changes',
    correlationId: 'corr-1',
    subscription: { holder: 'record-1', links: [CODEX_LINK, GROK_LINK], ...subscription },
    ...over,
  };
}

type Behaviour = Partial<Record<HarnessId, (p: RunParams) => Promise<RunResult>>>;

async function rig(behaviour: Behaviour = {}, gone: ReadonlySet<string> = new Set()) {
  const store = new FakeSubscriptionStore();
  await store.ensure(['claude_code', 'codex', 'grok']);
  const calls: { harness: HarnessId; params: RunParams }[] = [];
  const logged: { obj: Record<string, unknown>; msg: string }[] = [];
  // Each runner names its session as a real one does: its own harness, the model it was handed.
  const runnerOf = (harness: HarnessId): IHeadlessAgentRunner => ({
    run: async (p) => {
      calls.push({ harness, params: p });
      if (p.resume !== undefined && gone.has(p.resume)) throw new ResumeRefusedError(p.resume);
      await p.onSessionStarted?.({
        providerSessionId: p.sessionId ?? p.resume ?? `new-${harness}`,
        link: { harness, model: p.model, cwd: p.cwd, lookOnly: p.lookOnly === 'checked' },
      });
      const behave = new Map(Object.entries(behaviour)).get(harness);
      return behave === undefined ? result(p.model) : behave(p);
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
    logger: {
      info: (obj: unknown, msg?: string) => {
        logged.push({ obj: obj as Record<string, unknown>, msg: msg ?? '' });
      },
      warn: noop,
    },
    beat: noop,
    now: () => NOW,
    slotWaitMs: 0,
  });
  return { store, calls, gate, logged };
}

const resumeFields = (p: RunParams | undefined) => ({
  resume: p?.resume,
  forkSession: p?.forkSession,
  sessionId: p?.sessionId,
});
const NONE = { resume: undefined, forkSession: undefined, sessionId: undefined };

beforeEach(() => {
  for (const harness of ['claude_code', 'codex', 'grok'] as const) {
    registerSubscriptionLogin(harness, { hasLogin: () => Promise.resolve(true) });
  }
});
afterEach(() => {
  resetSubscriptionLogins();
  resetSubscriptionMetrics();
});

describe('the gate in front of a resumed drive', () => {
  it('keeps resume, sessionId and forkSession on the anchor’s link; a fallback starts fresh', async () => {
    const r = await rig({ claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')) });
    await r.gate.run(
      params({ ...RESUME, resumeLink: { harness: 'claude_code', model: 'claude-sonnet-5-5' } }),
    );
    expect(r.calls.map((c) => c.harness)).toEqual(['claude_code', 'codex']);
    expect(resumeFields(r.calls[0]?.params)).toEqual(RESUME);
    expect(resumeFields(r.calls[1]?.params)).toEqual(NONE);
  });

  it('a resume naming no link takes the main as its anchor', async () => {
    const r = await rig();
    await r.gate.run(params({ resume: 'prov-1' }));
    expect(r.calls.map((c) => c.harness)).toEqual(['claude_code']);
    expect(r.calls[0]?.params.resume).toBe('prov-1');
  });

  it('tries an anchored fallback before a recovered main', async () => {
    const r = await rig();
    await r.gate.run(params({ ...RESUME, resumeLink: { harness: 'codex', model: 'gpt-6.1-sol' } }));
    expect(r.calls.map((c) => c.harness)).toEqual(['codex']);
    expect(resumeFields(r.calls[0]?.params)).toEqual(RESUME);
  });

  it('after an anchored fallback fails over, the other links run fresh, the main first', async () => {
    const r = await rig({ codex: () => Promise.reject(exhausted('gpt-6.1-sol')) });
    await r.gate.run(params({ ...RESUME, resumeLink: { harness: 'codex', model: 'gpt-6.1-sol' } }));
    expect(r.calls.map((c) => c.harness)).toEqual(['codex', 'claude_code']);
    expect(resumeFields(r.calls[1]?.params)).toEqual(NONE);
  });

  it('never resumes in a checked look-only copy', async () => {
    const copy: LookOnlyCopy = {
      path: '/wt.look-only/copy-1',
      start: { head: 'h', tree: 't', index: 'i' },
      refs: 'r',
    };
    const access: LookOnlyCopyAccess = {
      open: () => Promise.resolve(copy),
      changes: () => Promise.resolve({ paths: [], indexMoved: false, headMoved: false }),
      remove: () => Promise.resolve(),
    };
    const r = await rig();
    await r.gate.run(
      params(
        {
          ...RESUME,
          resumeLink: { harness: 'codex', model: 'gpt-6.1-sol' },
          tools: ['Read', 'Grep', 'Glob'],
          disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
        },
        { lookOnlyCopy: access },
      ),
    );
    expect(r.calls.map((c) => [c.harness, c.params.lookOnly])).toEqual([['codex', 'checked']]);
    expect(resumeFields(r.calls[0]?.params)).toEqual(NONE);
  });

  it('resumes in a look-only copy that is kept at one path', async () => {
    const copy: LookOnlyCopy = {
      path: '/wt.look-only/kept',
      start: { head: 'h', tree: 't', index: 'i' },
      refs: 'r',
    };
    const access: LookOnlyCopyAccess = {
      open: () => Promise.resolve(copy),
      changes: () => Promise.resolve({ paths: [], indexMoved: false, headMoved: false }),
      remove: () => Promise.resolve(),
      kept: true,
    };
    const r = await rig();
    await r.gate.run(
      params(
        {
          resume: 'prov-1',
          resumeLink: { harness: 'codex', model: 'gpt-6.1-sol' },
          prompt: 'next round',
          freshPrompt: 'the whole brief',
          tools: ['Read', 'Grep', 'Glob'],
          disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
        },
        { lookOnlyCopy: access },
      ),
    );
    expect(r.calls.map((c) => [c.harness, c.params.lookOnly, c.params.cwd])).toEqual([
      ['codex', 'checked', '/wt.look-only/kept'],
    ]);
    expect(r.calls[0]?.params).toMatchObject({ resume: 'prov-1', prompt: 'next round' });
  });

  it('a link that starts fresh gets the fresh brief, never the resumed session’s prompt', async () => {
    const r = await rig({ claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')) });
    await r.gate.run(
      params({
        resume: 'prov-1',
        resumeLink: { harness: 'claude_code', model: 'claude-sonnet-5-5' },
        prompt: 'next round',
        freshPrompt: 'the whole brief',
      }),
    );
    expect(r.calls.map((c) => [c.harness, c.params.prompt, c.params.resume])).toEqual([
      ['claude_code', 'next round', 'prov-1'],
      ['codex', 'the whole brief', undefined],
    ]);
    expect(r.calls[1]?.params.freshPrompt).toBeUndefined();
  });

  it('a copy that is not kept starts fresh on the fresh brief', async () => {
    const access: LookOnlyCopyAccess = {
      open: () =>
        Promise.resolve({
          path: '/wt.look-only/copy-2',
          start: { head: 'h', tree: 't', index: 'i' },
          refs: 'r',
        }),
      changes: () => Promise.resolve({ paths: [], indexMoved: false, headMoved: false }),
      remove: () => Promise.resolve(),
    };
    const r = await rig();
    await r.gate.run(
      params(
        {
          resume: 'prov-1',
          resumeLink: { harness: 'codex', model: 'gpt-6.1-sol' },
          prompt: 'next round',
          freshPrompt: 'the whole brief',
          tools: ['Read', 'Grep', 'Glob'],
          disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
        },
        { lookOnlyCopy: access },
      ),
    );
    expect(r.calls[0]?.params).toMatchObject({ prompt: 'the whole brief', lookOnly: 'checked' });
    expect(resumeFields(r.calls[0]?.params)).toEqual(NONE);
  });

  it('a refused resume leaves the gate as it is: no failover and no cooldown', async () => {
    const r = await rig({
      claude_code: (p) =>
        p.resume === undefined
          ? Promise.resolve(result(p.model))
          : Promise.reject(new ResumeRefusedError(p.resume)),
    });
    await expect(
      r.gate.run(
        params({
          resume: 'prov-1',
          resumeLink: { harness: 'claude_code', model: 'claude-sonnet-5-5' },
        }),
      ),
    ).rejects.toBeInstanceOf(ResumeRefusedError);
    expect(r.calls.map((c) => c.harness)).toEqual(['claude_code']);
    expect(r.store.rows.get('claude_code')?.cooldown ?? null).toBeNull();
  });

  it('under the session driver: a refused next-round resume runs once more, fresh, through the gate', async () => {
    const r = await rig({}, new Set(['new-claude_code']));
    const leases = new InMemorySessionLeaseStore();
    const anchors = new InMemoryHostedSessionStore(() => leases);
    const driver = new HeadlessSessionDriver({
      anchors: () => anchors,
      leases: () => leases,
      logger: { info: noop, warn: noop, debug: noop } as never,
    });
    const seat = {
      changeRequestId: 'cr',
      stepId: 'phases--P1--developer',
      phaseId: 'P1',
      activityType: 'developer',
      member: null,
    };
    const drive = (cycle: number, record: string) =>
      driver.drive(
        r.gate,
        {
          seat: { ...seat, cycle },
          agentId: 'agent',
          harness: 'claude_code',
          activityRecordId: record,
          rounds: {
            earlier: cycle === 1 ? [] : [{ ...seat, cycle: 1 }],
            accepted: () => Promise.resolve(true),
          },
        },
        params({ prompt: 'the whole brief' }),
      );
    await drive(1, 'rec-1');
    const second = await drive(2, 'rec-2');
    expect(
      r.calls.map((c) => [c.harness, c.params.resume, c.params.prompt === 'the whole brief']),
    ).toEqual([
      ['claude_code', undefined, true],
      ['claude_code', 'new-claude_code', false],
      ['claude_code', undefined, true],
    ]);
    expect(second.stopReason).toBe('end_turn');
    expect(r.store.rows.get('claude_code')?.cooldown ?? null).toBeNull();
  });

  it('tells onSessionStarted the link that runs; a hard death on a fallback leaves it naming the fallback', async () => {
    const started: RunSessionStarted[] = [];
    const r = await rig({
      claude_code: () => Promise.reject(exhausted('claude-sonnet-5-5')),
      // The fallback dies hard after its session started: no failover class, no result.
      codex: () => Promise.reject(new Error('process exited')),
    });
    await expect(
      r.gate.run(
        params({
          onSessionStarted: (s) => {
            started.push(s);
            return Promise.resolve();
          },
        }),
      ),
    ).rejects.toThrow('process exited');
    expect(started.map((s) => [s.link.harness, s.link.model])).toEqual([
      ['claude_code', 'claude-sonnet-5-5'],
      ['codex', 'gpt-6.1-sol'],
    ]);
    // The last anchor written names the fallback that ran.
    expect(started.at(-1)?.providerSessionId).toBe('new-codex');
  });

  it('the anchor’s link cooling down: the next usable link runs fresh, logged link_unavailable', async () => {
    const r = await rig();
    await r.store.setCooldown('codex', { until: RESET, reason: 'exhausted' });
    await r.gate.run(params({ ...RESUME, resumeLink: { harness: 'codex', model: 'gpt-6.1-sol' } }));
    expect(r.calls.map((c) => c.harness)).toEqual(['claude_code']);
    expect(resumeFields(r.calls[0]?.params)).toEqual(NONE);
    expect(r.logged).toContainEqual({
      obj: expect.objectContaining({ reason: 'link_unavailable', anchored: 'codex/gpt-6.1-sol' }),
      msg: 'session.resume_skipped',
    });
  });

  it.each([
    ['its link is cooling down', { harness: 'codex', model: 'gpt-6.1-sol' }],
    ['its link is not one of the agent’s', { harness: 'grok', model: 'grok-3' }],
  ] as const)('a writing run that cannot resume because %s starts from the restored worktree', async (_why, resumeLink) => {
    const order: string[] = [];
    const r = await rig({
      claude_code: (p) => {
        order.push('run');
        return Promise.resolve(result(p.model));
      },
    });
    await r.store.setCooldown('codex', { until: RESET, reason: 'exhausted' });
    const restoreWorkspace = () => {
      order.push('restored');
      return Promise.resolve();
    };
    await r.gate.run(params({ ...RESUME, resumeLink }, { restoreWorkspace }));
    expect(order).toEqual(['restored', 'run']);
  });

  it('a resumed writing run keeps the worktree as it is', async () => {
    const r = await rig();
    let restored = 0;
    const restoreWorkspace = () => {
      restored += 1;
      return Promise.resolve();
    };
    await r.gate.run(params(RESUME, { restoreWorkspace }));
    expect(r.calls[0]?.params.resume).toBe(RESUME.resume);
    expect(restored).toBe(0);
  });

  it('an anchor naming no link of the agent runs fresh', async () => {
    const r = await rig();
    await r.gate.run(params({ ...RESUME, resumeLink: { harness: 'grok', model: 'grok-3' } }));
    expect(resumeFields(r.calls[0]?.params)).toEqual(NONE);
    expect(r.logged.some((l) => l.msg === 'session.resume_skipped')).toBe(true);
  });
});
