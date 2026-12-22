// The ask judge's read-only facts (_plans/model-step-tools/model-step-tools.md, 10.2, 10.3):
// `cr_checks` reads each local verification run against the base's own red; `ask_history` the
// earlier asks and their answers; the judge's host mounts them as one CR-scoped, data-only server —
// its runner parameters otherwise as before (no built-in tools, its own folder, the slot wait) —
// the question names them, a tool call answers on fakes, and an aborted judge refuses the call.

import type { CrViewBaseVerification, PersonAskItem } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { askHistory } from '../../../src/change-requests/core/human-loop/asks/ask-history.js';
import { askJudgePromptOf } from '../../../src/change-requests/core/human-loop/asks/judge-prompt.js';
import type { AskJudgeRequest } from '../../../src/change-requests/core/ports/AskJudge.port.js';
import type { PersonAskRow } from '../../../src/change-requests/core/ports/PersonAsks.port.js';
import type { VerificationCheck } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  type CrChecksDeps,
  crChecks,
} from '../../../src/change-requests/core/verification/cr-checks.js';
import {
  ASK_JUDGE_FACT_TOOLS,
  ASK_JUDGE_FACTS_SERVER,
  askJudgeFactsServer,
} from '../../../src/change-requests/features/agent-tools/ask-judge-facts.js';
import { SubscriptionAskJudge } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionAskJudge.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';

const CR = 'cr-1';
const BASE = 'b'.repeat(40);
const ctx = {} as SessionToolContext;

const check = (name: string, ok: boolean, outputTail = ''): VerificationCheck => ({
  name,
  command: `pnpm ${name}`,
  exitCode: ok ? 0 : 1,
  ok,
  outputTail,
});

const RED_BASE: CrViewBaseVerification = {
  baseSha: BASE,
  outcome: 'red',
  red: [{ name: 'lint', command: 'pnpm lint', exitCode: 1, output: 'lint failed on the base' }],
  reason: null,
  ran: ['lint', 'typecheck'],
  durationMs: 1000,
  at: '2026-11-14T10:00:00.000Z',
  checks: [
    { name: 'lint', state: 'failed', reason: null },
    { name: 'typecheck', state: 'passed', reason: null },
  ],
};

function verification(id: string, createdAt: string, checks: VerificationCheck[]) {
  return {
    id,
    changeRequestId: CR,
    phaseId: 'P1',
    activityType: 'local_verification',
    status: checks.every((one) => one.ok) ? 'success' : 'blocked',
    outputData: { shape: 'system_result', packageManager: 'pnpm', checks },
    completedAt: new Date(createdAt),
    createdAt: new Date(createdAt),
  };
}

function checksDeps(base?: CrViewBaseVerification): CrChecksDeps {
  const attempts = [
    verification('v1', '2026-11-14T11:00:00.000Z', [check('lint', true)]),
    verification('v2', '2026-11-14T12:00:00.000Z', [
      check('lint', false, 'src/a.ts: lint error'),
      check('typecheck', false, 'FAIL  test/a.spec.ts > adds'),
    ]),
    { ...verification('d1', '2026-11-14T09:00:00.000Z', []), activityType: 'developer' },
  ];
  return {
    store: {
      read: () => Promise.resolve({ view: { baseVerification: base } } as never),
      attempts: { list: () => Promise.resolve(attempts as never) },
    },
    changeRequests: { findById: () => Promise.resolve({ baseSha: BASE } as never) },
  };
}

const QUESTION: PersonAskItem = {
  kind: 'question',
  id: 'q1',
  question: 'Which registry should the install use?',
  why: 'registry.npmjs.org is unreachable.',
  affects: ['verification'],
  options: [{ id: 'a', label: 'The mirror', detail: '', recommended: true, reason: 'It works' }],
};

function askRow(over: Partial<PersonAskRow>): PersonAskRow {
  return {
    id: 'ask-1',
    changeRequestId: CR,
    phaseId: null,
    activityType: 'developer',
    stepKey: 'P1/developer/cycle-1',
    activityRecordId: 'r1',
    state: 'asked',
    ticketId: 't1',
    sessionId: null,
    sessionKey: null,
    items: [{ item: QUESTION, mark: 'ask' }],
    judge: {
      status: 'judged',
      tries: 1,
      verdicts: [{ itemId: 'q1', verdict: 'ask', reason: 'r' }],
    },
    answers: [{ itemId: 'q1', answer: { optionId: 'a' } }] as PersonAskRow['answers'],
    claimedAt: null,
    answeredBy: 'auth0|ada',
    answeredAt: new Date('2026-11-14T08:00:00.000Z'),
    deliveredAt: null,
    createdAt: new Date('2026-11-14T07:00:00.000Z'),
    ...over,
  };
}

const asks = {
  listForChangeRequest: () =>
    Promise.resolve([
      askRow({}),
      askRow({
        id: 'ask-2',
        activityType: 'detailed_design',
        state: 'asked',
        answers: null,
        answeredAt: null,
        createdAt: new Date('2026-11-14T09:00:00.000Z'),
      }),
    ]),
};

describe('cr_checks (10.2)', () => {
  it('lists the local verification runs newest first, each failure against the red base', async () => {
    const answer = await crChecks(CR, checksDeps(RED_BASE));
    expect(answer.base).toMatchObject({ baseSha: BASE, state: 'red' });
    expect(answer.runs.map((run) => [run.recordId, run.outcome])).toEqual([
      ['v2', 'failed'],
      ['v1', 'passed'],
    ]);
    const latest = answer.runs[0];
    expect(latest?.notPassed.map((command) => [command.name, command.failingTests])).toEqual([
      ['lint', undefined],
      ['typecheck', ['test/a.spec.ts > adds']],
    ]);
    expect(latest?.onBase).toEqual([
      { name: 'lint', onBase: 'red' },
      { name: 'typecheck', onBase: 'passed' },
    ]);
    expect(answer.says).toBe(
      'The latest verification did not pass lint, typecheck. The base fails lint on its own.',
    );
  });

  it('reads a failure’s attribution and what the base said from the run’s own evidence', async () => {
    const deps = checksDeps();
    const typecheck = check('typecheck', false, 'FAIL  test/a.spec.ts > adds');
    const attributed = {
      ...typecheck,
      failingTests: ['test/a.spec.ts > adds'],
      evidence: {
        repeat: { ...typecheck, failingTests: ['test/a.spec.ts > adds'] },
        base: { state: 'passed' as const, baseSha: BASE, source: 'run' as const },
      },
    };
    const answer = await crChecks(CR, {
      ...deps,
      store: {
        ...deps.store,
        attempts: {
          list: () =>
            Promise.resolve([
              verification('v3', '2026-11-14T13:00:00.000Z', [attributed]),
            ] as never),
        },
      },
    });
    expect(answer.runs[0]?.notPassed).toMatchObject([
      { name: 'typecheck', attribution: 'candidate', onBase: 'passed' },
    ]);
    expect(answer.runs[0]?.onBase).toEqual([{ name: 'typecheck', onBase: 'passed' }]);
    expect(answer.says).toBe(
      "The latest verification did not pass typecheck, each attributed to this change. The base's checks are not run.",
    );
  });

  it('says "each red on the base too" only when every failure was compared and is red there', async () => {
    const deps = checksDeps(RED_BASE);
    const withRuns = (checks: VerificationCheck[]): CrChecksDeps => ({
      ...deps,
      store: {
        ...deps.store,
        attempts: {
          list: () =>
            Promise.resolve([verification('v4', '2026-11-14T14:00:00.000Z', checks)] as never),
        },
      },
    });
    expect((await crChecks(CR, withRuns([check('lint', false, 'x')]))).says).toBe(
      'The latest verification did not pass lint, each red on the base too. The base fails lint on its own.',
    );
    const timedOut = { ...check('e2e', false, ''), timedOut: true };
    const notRun = { ...check('smoke', false, ''), notRun: 'no script', exitCode: -1 };
    expect((await crChecks(CR, withRuns([notRun]))).says).toBe(
      'The latest verification did not pass smoke. The base fails lint on its own.',
    );
    expect((await crChecks(CR, withRuns([check('lint', false, 'x'), timedOut]))).says).toBe(
      'The latest verification did not pass lint, e2e. The base fails lint on its own.',
    );
  });

  it('says no verification ran, and a base not checked, when neither is recorded', async () => {
    const deps = checksDeps();
    const none = await crChecks(CR, {
      ...deps,
      store: { ...deps.store, attempts: { list: () => Promise.resolve([]) } },
    });
    expect(none.runs).toEqual([]);
    expect(none.says).toBe("No local verification has run yet. The base's checks are not run.");
  });
});

describe('ask_history (10.3)', () => {
  it('lists the earlier asks newest first, with how each was judged and answered', async () => {
    const answer = await askHistory(asks, CR);
    expect(answer.asks.map((ask) => [ask.askId, ask.answeredAt])).toEqual([
      ['ask-2', null],
      ['ask-1', '2026-11-14T08:00:00.000Z'],
    ]);
    expect(answer.asks[1]?.items).toEqual([
      { id: 'q1', kind: 'question', text: QUESTION.question, verdict: 'ask' },
    ]);
    expect(answer.asks[1]?.answers).toContain('chose "The mirror"');
    expect(answer.says).toBe('2 earlier asks, 1 answered (newest first).');
    const developer = await askHistory(asks, CR, { activityType: 'developer' });
    expect(developer.asks.map((ask) => ask.askId)).toEqual(['ask-1']);
  });
});

describe('the ask judge’s facts server (10.3)', () => {
  const settingsAsked: unknown[] = [];
  const deps = {
    checks: checksDeps(RED_BASE),
    asks,
    systemStatus: () => Promise.resolve({ status: 'ready', checks: [] }),
    settings: (query: unknown) => {
      settingsAsked.push(query);
      return Promise.resolve({ settings: [] });
    },
  };

  it('is one CR-scoped, data-only server of the four reads', () => {
    const server = askJudgeFactsServer(
      deps,
      { changeRequestId: CR, activityType: 'developer' },
      new AbortController().signal,
    );
    expect(server.serverName).toBe(ASK_JUDGE_FACTS_SERVER);
    expect(server.dataOnly).toBe(true);
    expect(server.tools.map((tool) => tool.name)).toEqual([...ASK_JUDGE_FACT_TOOLS]);
  });

  it('answers each read for the ask’s change request; `this` is the asking step', async () => {
    const server = askJudgeFactsServer(
      deps,
      { changeRequestId: CR, activityType: 'detailed_design' },
      new AbortController().signal,
    );
    const tool = (name: string) => {
      const found = server.tools.find((one) => one.name === name);
      if (found === undefined) throw new Error(`no ${name}`);
      return found;
    };
    expect(await tool('base_checks').handler({}, ctx)).toMatchObject({ state: 'red' });
    expect(await tool('cr_checks').handler({}, ctx)).toMatchObject({
      runs: [{ recordId: 'v2' }, { recordId: 'v1' }],
    });
    expect(await tool('ask_history').handler({ activityType: 'this' }, ctx)).toMatchObject({
      asks: [{ askId: 'ask-2' }],
    });
    expect(await tool('system_status').handler({}, ctx)).toEqual({ status: 'ready', checks: [] });
    expect(await tool('settings_read').handler({ query: 'lint timeout' }, ctx)).toEqual({
      settings: [],
    });
    expect(settingsAsked).toEqual([{ key: undefined, query: 'lint timeout', changeRequestId: CR }]);
    await expect(tool('settings_read').handler({}, ctx)).rejects.toThrow(/Name a setting/);
  });

  it('refuses a call once the judge is aborted', async () => {
    const stop = new AbortController();
    const server = askJudgeFactsServer(
      deps,
      { changeRequestId: CR, activityType: 'developer' },
      stop.signal,
    );
    stop.abort(new Error('ask judge deadline'));
    await expect(server.tools[0]?.handler({}, ctx)).rejects.toThrow('ask judge deadline');
  });

  it('the question names the tools it has, and keeps today’s words without them', () => {
    const withTools = askJudgePromptOf({
      activityType: 'developer',
      items: [QUESTION],
      tools: [...ASK_JUDGE_FACT_TOOLS],
    });
    expect(withTools).toContain(
      'You have read-only tools on this change request: `cr_checks`, `base_checks`, `ask_history`, `system_status`, `settings_read`.',
    );
    expect(withTools).not.toContain('Answer from what is written here alone');
    expect(askJudgePromptOf({ activityType: 'developer', items: [QUESTION] })).toContain(
      'Answer from what is written here alone: run no command and read no file.',
    );
  });
});

const REQUEST: AskJudgeRequest = {
  changeRequestId: CR,
  repositoryId: 'repo-1',
  activityType: 'developer',
  stepKey: 'P1/developer/cycle-1',
  items: [QUESTION],
  deadlineMs: 5000,
};

const JUDGE: Agent = {
  id: 'agent-sol',
  name: 'Sol',
  description: null,
  type: 'model',
  family: 'openai',
  harness: 'codex',
  model: 'gpt-6.1-sol',
  subscriptionFallbacks: [],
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
};

const LOGGER = {
  info: (): void => {
    // quiet
  },
  warn: (): void => {
    // quiet
  },
};

describe('SubscriptionAskJudge with its facts (10.3)', () => {
  beforeEach(() => {
    registerFrozenSettings(new FakeFrozenSettings());
  });
  afterEach(() => {
    resetFrozenSettings();
  });

  it('mounts the facts server on the run, keeps its folder, no built-ins and the slot wait, and a tool call answers', async () => {
    const calls: RunParams[] = [];
    const read: unknown[] = [];
    const factsFor: { request: AskJudgeRequest; signal: AbortSignal }[] = [];
    const runner: IHeadlessAgentRunner = {
      run: async (params): Promise<RunResult> => {
        calls.push(params);
        const baseChecks = params.sessionTools?.tools.find((tool) => tool.name === 'base_checks');
        read.push(await baseChecks?.handler({}, ctx));
        return {
          ...noRun(),
          finalText: JSON.stringify({
            verdicts: [{ itemId: 'q1', reason: 'The base fails lint on its own.', verdict: 'ask' }],
          }),
        };
      },
    };
    const judge = new SubscriptionAskJudge({
      agentOf: () => Promise.resolve(JUDGE),
      runner: () => runner,
      logger: LOGGER,
      slotWaitMs: 1234,
      facts: (request, signal) => {
        factsFor.push({ request, signal });
        return askJudgeFactsServer(
          {
            checks: checksDeps(RED_BASE),
            asks,
            systemStatus: () => Promise.resolve({}),
            settings: () => Promise.resolve({}),
          },
          { changeRequestId: request.changeRequestId, activityType: request.activityType },
          signal,
        );
      },
    });
    const result = await judge.judge(REQUEST);
    expect(result).toMatchObject({
      status: 'judged',
      verdicts: [{ itemId: 'q1', verdict: 'ask' }],
    });
    const params = calls[0];
    expect(params?.tools).toEqual([]);
    expect(params?.settingSources).toEqual([]);
    expect(params?.cwd).toMatch(/rogo-ask-judge-/);
    expect(params?.subscription?.slotWaitMs).toBe(1234);
    expect(params?.sessionTools?.serverName).toBe(ASK_JUDGE_FACTS_SERVER);
    expect(params?.sessionTools?.dataOnly).toBe(true);
    expect(params?.prompt).toContain('`base_checks`');
    expect(read[0]).toMatchObject({ state: 'red', red: [{ name: 'lint' }] });
    // The server shares the run's cancellation: the signal the run is held to.
    expect(factsFor).toHaveLength(1);
    expect(factsFor[0]?.request.changeRequestId).toBe(CR);
    expect(factsFor[0]?.signal.aborted).toBe(false);
  });

  it('without facts it runs as before: no session tools, the question from what is written', async () => {
    const calls: RunParams[] = [];
    const judge = new SubscriptionAskJudge({
      agentOf: () => Promise.resolve(JUDGE),
      runner: () => ({
        run: (params) => {
          calls.push(params);
          return Promise.resolve({
            ...noRun(),
            finalText: JSON.stringify({
              verdicts: [{ itemId: 'q1', reason: 'r', verdict: 'decide' }],
            }),
          });
        },
      }),
      logger: LOGGER,
      slotWaitMs: 0,
    });
    await judge.judge(REQUEST);
    expect(calls[0]?.sessionTools).toBeUndefined();
    expect(calls[0]?.prompt).toContain('Answer from what is written here alone');
  });
});
