// The ask judge on the agent `ask_judge` resolves to (_plans/mvp-rework/05-asking-the-person.md,
// "The judges"): the agent's own chain, headless, no tools, a folder of its own, a bounded slot
// wait, one deadline, three tries — and never a throw.

import type { PersonAskItem } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type { AskJudgeRequest } from '../../../src/change-requests/core/ports/AskJudge.port.js';
import { SubscriptionsUnavailableError } from '../../../src/models/core/domain/subscriptions/errors.js';
import { SubscriptionAskJudge } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionAskJudge.js';
import {
  ACP_MAX_UPSTREAM_RETRIES,
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';

const ITEMS: PersonAskItem[] = [
  {
    kind: 'question',
    id: 'q1',
    question: 'Which retry policy?',
    why: 'None given.',
    affects: ['design.retries'],
    context: 'The brief names none.',
    options: [
      { id: 'a', label: 'Exponential', detail: '', recommended: true, reason: 'Safer' },
      { id: 'b', label: 'Fixed', detail: '' },
    ],
  },
];

const REQUEST: AskJudgeRequest = {
  changeRequestId: 'cr-1',
  repositoryId: 'repo-1',
  activityType: 'solution_architect',
  stepKey: 'design--solution_architect/cycle-1',
  items: ITEMS,
  deadlineMs: 5000,
};

const ANSWER = JSON.stringify({
  verdicts: [{ itemId: 'q1', reason: 'A real choice.', verdict: 'ask' }],
});

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-sol',
    name: 'Sol',
    description: null,
    type: 'model',
    family: 'openai',
    harness: 'codex',
    model: 'gpt-6.1-sol',
    subscriptionFallbacks: [
      { profile: 'headless-claude-opus-5-5', effort: 'high' },
      { profile: 'headless-claude-sonnet-5-5', effort: 'high' },
      { profile: 'headless-claude-sonnet-5-5-review', effort: 'high' },
    ],
    mode: 'headless',
    effort: 'medium',
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  };
}

// A runner that answers each call from a list (a text, or an error to throw), keeping the params.
// `HANG`: the run never answers; it rejects when its signal aborts.
const HANG = Symbol('hang');

function runner(answers: (string | Error | typeof HANG)[]): {
  runner: IHeadlessAgentRunner;
  calls: RunParams[];
} {
  const calls: RunParams[] = [];
  return {
    calls,
    runner: {
      run: (params): Promise<RunResult> => {
        calls.push(params);
        const next = answers.shift() ?? 'nothing';
        if (next === HANG) {
          return new Promise((_, reject) => {
            params.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          });
        }
        if (next instanceof Error) return Promise.reject(next);
        return Promise.resolve({ ...noRun(), finalText: next });
      },
    },
  };
}

const LOGGER = {
  info: (): void => {
    // quiet
  },
  warn: (): void => {
    // quiet
  },
};

function judgeWith(found: Agent | null | Error, run: IHeadlessAgentRunner) {
  return new SubscriptionAskJudge({
    agentOf: () => (found instanceof Error ? Promise.reject(found) : Promise.resolve(found)),
    runner: () => run,
    logger: LOGGER,
    slotWaitMs: 0,
  });
}

describe('SubscriptionAskJudge', () => {
  let frozen: FakeFrozenSettings;
  beforeEach(() => {
    frozen = new FakeFrozenSettings();
    registerFrozenSettings(frozen);
  });
  afterEach(() => {
    resetFrozenSettings();
  });

  it('forwards the owning CR’s frozen upstream-retry allowance', async () => {
    await frozen.record(REQUEST.changeRequestId, { [ACP_MAX_UPSTREAM_RETRIES.key]: 7 });
    const r = runner([ANSWER]);
    await judgeWith(agent(), r.runner).judge(REQUEST);
    expect(r.calls[0]?.maxUpstreamRetries).toBe(7);
  });

  // _plans/claude-api-key-per-use.md 3.4: a judge's run is on ANTHROPIC_API_KEY only when
  // `apiKeyFor` lists the judges.
  it('declares its run a judge’s, for the API key switch', async () => {
    const r = runner([ANSWER]);
    await judgeWith(agent(), r.runner).judge(REQUEST);
    expect(r.calls[0]?.apiKeyUse).toBe('judges');
  });

  it('uses an already captured allowance without reading settings again', async () => {
    const read = vi.spyOn(frozen, 'read').mockRejectedValue(new Error('db down'));
    const r = runner([ANSWER]);
    await expect(
      judgeWith(agent(), r.runner).judge({
        ...REQUEST,
        maxUpstreamRetries: 0,
        turnCaps: { maxToolCalls: 9 },
      }),
    ).resolves.toMatchObject({ status: 'judged' });
    expect(r.calls[0]?.maxUpstreamRetries).toBe(0);
    expect(r.calls[0]?.maxTurns).toBe(9);
    expect(read).not.toHaveBeenCalled();
  });

  // _plans/agent-run-caps-as-settings.md 2.3: the judge's cap is the CR's frozen setting in its
  // harness's unit — tool calls on Codex — and 1000 for a snapshot taken before the keys existed.
  it('runs with the CR’s frozen tool-call cap', async () => {
    await frozen.record(REQUEST.changeRequestId, {
      [HEADLESS_MAX_TOOL_CALLS.key]: 33,
      [HEADLESS_MAX_TURNS.key]: 44,
    });
    const r = runner([ANSWER]);
    await judgeWith(agent(), r.runner).judge(REQUEST);
    expect(r.calls[0]?.maxTurns).toBe(33);
    await frozen.record('cr-old', { 'planning.step.maxDoesEntries': 12 });
    const before = runner([ANSWER]);
    await judgeWith(agent(), before.runner).judge({
      ...REQUEST,
      changeRequestId: 'cr-old',
    });
    expect(before.calls[0]?.maxTurns).toBe(1000);
  });

  it('never throws when it cannot read the frozen allowance', async () => {
    vi.spyOn(frozen, 'read').mockRejectedValue(new Error('settings db down'));
    const r = runner([ANSWER]);
    await expect(judgeWith(agent(), r.runner).judge(REQUEST)).resolves.toMatchObject({
      status: 'not_checked',
      reason: 'failed',
      tries: 0,
      detail: 'settings db down',
    });
    expect(r.calls).toHaveLength(0);
  });

  it('runs the agent’s chain — its main and two links — with no tools, in a folder of its own', async () => {
    const r = runner([ANSWER]);
    const result = await judgeWith(agent(), r.runner).judge(REQUEST);
    expect(result).toEqual({
      status: 'judged',
      model: 'codex/gpt-6.1-sol',
      tries: 1,
      verdicts: [{ itemId: 'q1', verdict: 'ask', reason: 'A real choice.' }],
    });
    const [params] = r.calls;
    expect(params?.model).toBe('gpt-6.1-sol');
    expect(params?.maxUpstreamRetries).toBe(2);
    expect(params?.effort).toBe('medium');
    expect(params?.tools).toEqual([]);
    expect(params?.settingSources).toEqual([]);
    expect(params?.cwd).toMatch(/rogo-ask-judge-/);
    expect(params?.subscription?.slotWaitMs).toBe(0);
    expect(params?.subscription?.links?.map((link) => link.profile)).toEqual([
      'headless-claude-opus-5-5',
      'headless-claude-sonnet-5-5',
    ]);
    expect(params?.prompt).toContain('Which retry policy?');
  });

  it('is no judge for the Null agent, a person, a system, or none at all', async () => {
    for (const found of [
      agent({ type: 'null', harness: 'none', model: null, mode: null }),
      agent({ type: 'human', harness: 'none', model: null, mode: null }),
      agent({ type: 'system', harness: 'none', model: null, mode: null }),
      null,
    ]) {
      const r = runner([ANSWER]);
      expect(await judgeWith(found, r.runner).judge(REQUEST)).toEqual({
        status: 'not_checked',
        reason: 'no_judge',
        tries: 0,
      });
      expect(r.calls).toHaveLength(0);
    }
  });

  it('every link busy: unavailable at once, asked once', async () => {
    const r = runner([new SubscriptionsUnavailableError('all_busy', []), ANSWER]);
    const result = await judgeWith(agent(), r.runner).judge(REQUEST);
    expect(result).toMatchObject({ status: 'not_checked', reason: 'unavailable', tries: 1 });
    expect(r.calls).toHaveLength(1);
  });

  it('past its deadline: failed', async () => {
    const r = runner([HANG]);
    const started = Date.now();
    const result = await judgeWith(agent(), r.runner).judge({ ...REQUEST, deadlineMs: 50 });
    expect(result).toMatchObject({ status: 'not_checked', reason: 'failed', tries: 1 });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('a failed run or an answer out of shape is tried again, three times, then failed', async () => {
    const r = runner([new Error('provider 500'), 'not json', '{"verdicts": "no"}', ANSWER]);
    const result = await judgeWith(agent(), r.runner).judge(REQUEST);
    expect(result).toMatchObject({ status: 'not_checked', reason: 'failed', tries: 3 });
    expect(r.calls).toHaveLength(3);

    const second = runner(['not json', ANSWER]);
    expect(await judgeWith(agent(), second.runner).judge(REQUEST)).toMatchObject({
      status: 'judged',
      tries: 2,
    });
  });

  // run-logging 2.5: every try's failure is logged, a reply out of shape keeps its evidence, and
  // the not-checked line carries the error.
  it('logs every failed try, keeps a prose reply as evidence, and the last error under `err`', async () => {
    const lines: { fields: Record<string, unknown>; msg: string }[] = [];
    const logger = {
      info: (fields: Record<string, unknown>, msg: string): void => {
        lines.push({ fields, msg });
      },
      warn: (fields: Record<string, unknown>, msg: string): void => {
        lines.push({ fields, msg });
      },
    };
    const boom = new Error('provider 500');
    const r = runner([boom, 'I would ask both.', '{"verdicts": "no"}']);
    const judge = new SubscriptionAskJudge({
      agentOf: () => Promise.resolve(agent()),
      runner: () => r.runner,
      logger: logger as never,
      slotWaitMs: 0,
    });
    const result = await judge.judge(REQUEST);
    expect(result).toMatchObject({
      status: 'not_checked',
      reason: 'failed',
      detail: expect.stringContaining('(schema)') as unknown,
      evidence: '{"verdicts": "no"}',
    });
    const named = (msg: string) => lines.filter((line) => line.msg === msg).map((l) => l.fields);
    expect(named('ask_judge.try_failed').map((f) => f['tries'])).toStrictEqual([1, 2, 3]);
    expect(named('ask_judge.try_failed')[0]).toMatchObject({ err: boom });
    expect(named('ask_judge.reply.invalid')[0]).toMatchObject({
      kind: 'no_json',
      detail: 'the reply holds no JSON object',
      evidence: 'I would ask both.',
      stopReason: 'end_turn',
    });
    expect(named('ask_judge.not_checked')[0]).toMatchObject({
      err: expect.any(Error) as unknown,
      evidence: '{"verdicts": "no"}',
    });
    expect(r.calls[0]?.identity).toStrictEqual({
      purpose: 'ask_judge',
      changeRequestId: REQUEST.changeRequestId,
      stepActivityType: REQUEST.activityType,
    });
  });

  it('never throws: an assignment it cannot read is not checked', async () => {
    const r = runner([ANSWER]);
    await expect(judgeWith(new Error('db down'), r.runner).judge(REQUEST)).resolves.toMatchObject({
      status: 'not_checked',
      reason: 'failed',
    });
  });
  it('uses each request’s retry, fallback and slot-wait bounds', async () => {
    const r = runner(['not json', 'not json', ANSWER]);
    const result = await judgeWith(agent(), r.runner).judge({
      ...REQUEST,
      maxAttempts: 2,
      maxFallbacks: 1,
      slotWaitMs: 17,
    });
    expect(result).toMatchObject({ status: 'not_checked', reason: 'failed', tries: 2 });
    expect(r.calls).toHaveLength(2);
    for (const call of r.calls) {
      expect(call.subscription?.slotWaitMs).toBe(17);
      expect(call.subscription?.links?.map((link) => link.profile)).toEqual([
        'headless-claude-opus-5-5',
      ]);
    }
  });

  it('does not send fallback links when the frozen allowance is zero', async () => {
    const r = runner([ANSWER]);
    await judgeWith(agent(), r.runner).judge({ ...REQUEST, maxFallbacks: 0 });
    expect(r.calls[0]?.subscription?.links).toBeUndefined();
  });
});
