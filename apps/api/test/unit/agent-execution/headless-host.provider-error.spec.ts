// The provider-error check from the headless host (_plans/jev/jev-pilots-implementation.md 6.3,
// 6.6), over a scripted runner and fake decide ports: a turn end asks only on `end_turn`, only
// without a submit and only with final text; a run that returns without a submit asks its last
// turn once — the turn its exhausted follow-ups never reached, or the only turn of a runner that
// never asks at a turn end — and not a turn a turn end asked already; a run with a submit, or one
// that throws, asks nothing after; without a decision context nothing is asked or read; and the
// runner is handed the context with the rest of the params; and the check changes nothing the host
// returns or sends — its submission, the follow-ups it answers each turn end with and the runner's
// params are the no-context run's, whether the model hangs or everything fails.

import { afterEach, describe, expect, it } from 'vitest';
import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
  TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  type HeadlessBaseParams,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type { ScriptedDecision } from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { FakeDecisionModel } from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { registerScopeContextResolver } from '../../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  JEV_KEY,
  RUN_CONTEXT,
  resetDecideFakes,
  wireDecideFakes,
} from '../../_helpers/decide-fakes.js';

const SERVER = 'developer';
const SUBMIT = 'submit_developer';
const RATE_LIMIT = 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}';

afterEach(() => {
  resetDecideFakes();
});

const base: HeadlessBaseParams = {
  prompt: 'go',
  cwd: '/w',
  model: 'm',
  authMode: 'none',
  correlationId: 'corr-1',
  decisionContext: RUN_CONTEXT,
};

const turn = (index: number): CapturedTurn => ({
  index,
  textBytes: 0,
  toolCalls: [],
  startedAt: '',
  endedAt: '',
});

const turns = (n: number): CapturedTurn[] => Array.from({ length: n }, (_, i) => turn(i + 1));

const at = (
  n: number,
  finalText: string,
  trigger: TurnEndSnapshot['trigger'] = 'end_turn',
): TurnEndSnapshot => ({ trigger, turns: turns(n), finalText });

interface Draft {
  submitted: unknown;
}

function input(draft: Draft): ObtainInput {
  return {
    spec: { contract: { serverName: SERVER, submitTool: SUBMIT }, activityRole: 'developer' },
    context: { activityType: 'developer' },
    gateContext: null,
    outputSchema: '## Output schema',
    session: {
      sessionTools: { serverName: SERVER, tools: [] },
      tools: ['Read'],
      allowedTools: ['Read'],
      disallowedTools: [],
      state: { submitted: () => draft.submitted, rejections: () => [] },
    },
  } as unknown as ObtainInput;
}

// Asks `onTurnEnd` at each snapshot (a step may first change the draft), then returns `outcome`.
function runner(
  steps: readonly { snapshot: TurnEndSnapshot; before?: () => void }[],
  outcome: RunResult | Error,
): { runner: IHeadlessAgentRunner; calls: RunParams[] } {
  const calls: RunParams[] = [];
  return {
    calls,
    runner: {
      async run(params) {
        calls.push(params);
        for (const step of steps) {
          step.before?.();
          await params.onTurnEnd?.(step.snapshot);
        }
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
  };
}

const result = (over: Partial<RunResult>): RunResult => ({
  ...noRun(),
  sessionId: 's',
  model: 'm',
  ...over,
});

const ignore = (): void => {
  // What the host returns is the 0.4 baseline's; these cases read the asks.
};

async function obtain(
  r: IHeadlessAgentRunner,
  draft: Draft,
  params: HeadlessBaseParams = base,
): Promise<void> {
  await createHeadlessHost(r, params).obtainSubmission(input(draft)).catch(ignore);
}

describe('at a turn end', () => {
  it('asks only on end_turn, only without a submit, only with final text', async () => {
    const { model, log } = wireDecideFakes();
    const draft: Draft = { submitted: undefined };
    const r = runner(
      [
        { snapshot: at(1, 'Reading the retry first.') },
        { snapshot: at(2, '   ') },
        { snapshot: at(3, RATE_LIMIT, 'deadline') },
        { snapshot: at(3, RATE_LIMIT, 'turn_budget') },
        { snapshot: at(3, RATE_LIMIT) },
        { snapshot: at(4, 'Submitted.'), before: () => (draft.submitted = { ok: true }) },
      ],
      result({ turns: turns(4), finalText: 'Submitted.' }),
    );
    await obtain(r.runner, draft);
    await expect.poll(() => log.rows.size).toBe(2);
    expect([...log.rows.values()].map((row) => row.subject.key)).toEqual(['rec-1:1', 'rec-1:3']);
    expect(model.requests.map((req) => req.state['final_text'])).toEqual([
      'Reading the retry first.',
      RATE_LIMIT,
    ]);
    // The runner is handed the context with the rest of the params.
    expect(r.calls[0]?.decisionContext).toEqual(RUN_CONTEXT);
  });
});

describe('after the run', () => {
  it('asks the last turn its exhausted follow-ups never reached', async () => {
    const { log, model } = wireDecideFakes();
    const r = runner(
      [{ snapshot: at(1, 'One.') }, { snapshot: at(2, 'Two.') }, { snapshot: at(3, 'Three.') }],
      result({ turns: turns(4), finalText: RATE_LIMIT, stopReason: 'end_turn' }),
    );
    await obtain(r.runner, { submitted: undefined });
    await expect.poll(() => log.rows.size).toBe(4);
    expect([...log.rows.values()].map((row) => row.subject.key)).toEqual([
      'rec-1:1',
      'rec-1:2',
      'rec-1:3',
      'rec-1:4',
    ]);
    expect(model.requests[3]?.state['ended']).toBe(
      'the run stopped without delivering, stop reason end_turn (turn 4, 0 tool calls in the turn)',
    );
  });

  it('asks once for a runner that never asks at a turn end (Claude Code’s)', async () => {
    const { log } = wireDecideFakes();
    const r = runner(
      [],
      result({ turns: turns(7), finalText: RATE_LIMIT, stopReason: 'max_turns' }),
    );
    await obtain(r.runner, { submitted: undefined });
    await expect.poll(() => log.rows.size).toBe(1);
    expect([...log.rows.values()][0]?.subject.key).toBe('rec-1:7');
  });

  it('does not ask again a turn its turn end asked', async () => {
    const { model } = wireDecideFakes();
    const r = runner(
      [{ snapshot: at(2, RATE_LIMIT) }],
      result({ turns: turns(2), finalText: RATE_LIMIT }),
    );
    await obtain(r.runner, { submitted: undefined });
    await expect.poll(() => model.requests.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(model.requests).toHaveLength(1);
  });

  it('asks nothing after a run with a submit, or one that throws', async () => {
    const { model } = wireDecideFakes();
    await obtain(runner([], result({ turns: turns(1), finalText: 'Done.' })).runner, {
      submitted: { ok: true },
    });
    await obtain(runner([], new Error('the harness died')).runner, { submitted: undefined });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(model.requests).toHaveLength(0);
  });
});

describe('without a decision context', () => {
  it('asks nothing and reads nothing', async () => {
    const { model, useReads } = wireDecideFakes();
    const noContext: HeadlessBaseParams = { ...base };
    delete noContext.decisionContext;
    const r = runner(
      [{ snapshot: at(1, RATE_LIMIT) }],
      result({ turns: turns(2), finalText: RATE_LIMIT }),
    );
    await obtain(r.runner, { submitted: undefined }, noContext);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useReads()).toBe(0);
    expect(model.requests).toHaveLength(0);
    expect(r.calls[0]?.decisionContext).toBeUndefined();
  });
});

// What one run of the host comes to: its submission (or the error it threw), the follow-up it
// answered each turn end with, and the params its runner was handed — the context and the
// callbacks taken off, the rest as sent.
interface Outcome {
  submission: unknown;
  replies: (string | null)[];
  params: Record<string, unknown>[];
}

interface Scenario {
  steps: { snapshot: TurnEndSnapshot; submits?: true }[];
  outcome: RunResult | Error;
}

const SCENARIOS: Record<string, Scenario> = {
  'no submit: follow-ups to the bound, then a last turn': {
    steps: [
      { snapshot: at(1, 'Reading the retry first.') },
      { snapshot: at(2, RATE_LIMIT) },
      { snapshot: at(3, RATE_LIMIT, 'deadline') },
      { snapshot: at(4, '   ') },
      { snapshot: at(5, 'Still reading.') },
    ],
    outcome: result({ turns: turns(6), finalText: RATE_LIMIT, stopReason: 'end_turn' }),
  },
  'a submit after a turn end': {
    steps: [{ snapshot: at(1, RATE_LIMIT) }, { snapshot: at(2, 'Submitted.'), submits: true }],
    outcome: result({ turns: turns(2), finalText: 'Submitted.' }),
  },
  'the run dies': {
    steps: [{ snapshot: at(1, RATE_LIMIT) }],
    outcome: new Error('the harness died'),
  },
  'Claude Code’s runner, asked nothing at a turn end': {
    steps: [],
    outcome: result({ turns: turns(7), finalText: RATE_LIMIT, stopReason: 'max_turns' }),
  },
};

async function outcomes(params: HeadlessBaseParams): Promise<[string, Outcome][]> {
  const all: [string, Outcome][] = [];
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    const draft: Draft = { submitted: undefined };
    const replies: (string | null)[] = [];
    const sent: Record<string, unknown>[] = [];
    const recording: IHeadlessAgentRunner = {
      async run(run) {
        sent.push(
          Object.fromEntries(
            Object.entries(run).filter(
              ([key, value]) => key !== 'decisionContext' && typeof value !== 'function',
            ),
          ),
        );
        for (const step of scenario.steps) {
          if (step.submits) draft.submitted = { ok: true };
          replies.push((await run.onTurnEnd?.(step.snapshot)) ?? null);
        }
        if (scenario.outcome instanceof Error) throw scenario.outcome;
        return scenario.outcome;
      },
    };
    const submission = await createHeadlessHost(recording, params)
      .obtainSubmission(input(draft))
      .catch((error: unknown) => ({ threw: (error as Error).message }));
    all.push([name, { submission, replies, params: sent }]);
  }
  return all;
}

function noContext(): HeadlessBaseParams {
  const params: HeadlessBaseParams = { ...base };
  delete params.decisionContext;
  return params;
}

// A reply that waits until the spec opens it.
function held(): { reply: ScriptedDecision; open: () => void } {
  const opened: (() => void)[] = [];
  const gate = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    reply: async (request) => {
      await gate;
      return await new FakeDecisionModel().decide(request);
    },
    open: () => {
      for (const open of opened) open();
    },
  };
}

describe('what the host does under the check', () => {
  it('a model that hangs, or everything failing, changes nothing the host returns or sends', async () => {
    wireDecideFakes();
    const unchecked = await outcomes(noContext());
    resetDecideFakes();

    const hanging = wireDecideFakes({ timeoutMs: 60_000 });
    const gate = held();
    hanging.model.script(JEV_KEY, ...Array.from({ length: 20 }, () => gate.reply));
    const started = Date.now();
    expect(await outcomes(base)).toEqual(unchecked);
    expect(Date.now() - started).toBeLessThan(5000);
    // The check did ask; the model answers once the host is checked, so no ask outlives the spec.
    await expect.poll(() => hanging.log.rows.size).toBeGreaterThan(0);
    gate.open();
    await expect
      .poll(() => [...hanging.log.rows.values()].every((r) => r.outcome !== 'pending'))
      .toBe(true);
    resetDecideFakes();

    const failing = wireDecideFakes();
    failing.model.script(
      JEV_KEY,
      ...Array.from({ length: 20 }, () => new Error('the decision model is down')),
    );
    failing.log.beforeComplete = () => Promise.reject(new Error('the log is down'));
    registerScopeContextResolver({
      resolve: () => Promise.reject(new Error('the scope is down')),
    });
    expect(await outcomes(base)).toEqual(unchecked);
    await expect.poll(() => failing.model.requests.length).toBeGreaterThan(0);
  });
});
