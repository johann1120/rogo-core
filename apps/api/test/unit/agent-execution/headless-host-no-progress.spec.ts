// The no-progress stop in the headless host's follow-up loop
// (_plans/one-citation-reader-and-shared-helpers.md 1.4, specs 1.6 b, d, e). A turn end whose
// accepted payload, check and finding are the last one's is a repeat: the second in a row is sent
// with the identical-resubmit note in front of the finding, once; the third stops the run
// `no_progress`, ahead of delivering the payload, with the finding as its evidence. A changed
// payload, finding or check starts the count again. A run that never gets a submit accepted is
// never fingerprinted: its nudges keep their way to `no_submit`.
//
// CR-12 (prod): the release planner resubmitted one plan 275 times in an attempt and 400 more in
// the next, each accepted and each drawing the same finding.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  CapturedToolCall,
  CapturedTurn,
} from '../../../src/agent-execution/core/domain/agent.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunResult,
  type TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  createHeadlessHost,
  type HeadlessHostObserver,
  IDENTICAL_RESUBMIT_NOTE,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  buildSubmitTool,
  type CompletionCheck,
  createEngine,
  DraftState,
  type EngineRunContext,
  type ObtainInput,
  type StructuredContract,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const SERVER = 'release_plan';
const SUBMIT = 'submit_release_plan';
const WIRE = `mcp__${SERVER}__${SUBMIT}`;
const ACTIVITY = 'release_planner';
const REFUSAL = 'phases: expected array, received string';
const FIXED = 'plan.cited-section';
const FINDING =
  'The independent check could not read the evidence you cited: `plan.yaml#P1.S5`. Cite a place ' +
  'that exists, then call the submit tool once more with the whole payload.';
const PAYLOAD = { phases: [{ id: 'P1', steps: [{ id: 'S5' }] }], summary: 'one phase' };

// The four base nudges a run without an accepted submit gets, word for word.
const SUBMIT_CALLED =
  `You ended your turn without calling \`${WIRE}\`. The tool call is the deliverable; ` +
  `prose is not. Call \`${WIRE}\` now with the result you reached. Do not re-read files.`;
const LAST_REJECTED =
  `Your last \`${WIRE}\` was rejected: ${REFUSAL}\n\n` +
  `Fix exactly that and call \`${WIRE}\` again.`;

const repeated = (message: string): string => `${IDENTICAL_RESUBMIT_NOTE}\n\n${message}`;

const base = {
  prompt: 'go',
  cwd: '/w',
  model: 'm',
  authMode: 'none' as const,
  correlationId: 'corr-1',
};

function call(outcome: { isError: boolean; resultSummary?: string }): CapturedToolCall {
  return { toolUseId: 't-submit', name: WIRE, input: {}, ...outcome };
}
const ACCEPTED = call({ isError: false, resultSummary: 'accepted' });
const REFUSED = call({ isError: true, resultSummary: REFUSAL });

function turnOf(toolCalls: CapturedToolCall[]): CapturedTurn {
  return {
    index: 1,
    textBytes: 0,
    toolCalls,
    startedAt: '2026-10-29T00:00:00.000Z',
    endedAt: '2026-10-29T00:00:00.000Z',
  };
}

function endTurn(toolCalls: CapturedToolCall[] = [], finalText = 'Done.'): TurnEndSnapshot {
  return { trigger: 'end_turn', turns: [turnOf(toolCalls)], finalText };
}

// What the run's tools wrote: `submitted()` is read live, so a step can change it.
interface Draft {
  submitted: unknown;
}

function input(draft: Draft, checks: CompletionCheck[] = []): ObtainInput {
  return {
    spec: {
      contract: { serverName: SERVER, submitTool: SUBMIT, completionChecks: checks },
      activityRole: 'planner',
    },
    context: { activityType: ACTIVITY },
    gateContext: {},
    outputSchema: '## Output schema',
    session: {
      sessionTools: { serverName: SERVER, tools: [] },
      tools: [],
      allowedTools: [WIRE],
      disallowedTools: [],
      state: { submitted: () => draft.submitted, rejections: () => [] },
    },
  } as unknown as ObtainInput;
}

// A pure check that, on an accepted payload, says what `say` gives it (null: nothing).
function checkOf(id: string, say: (submitted: unknown) => string | null): CompletionCheck {
  return {
    id,
    check: (ctx) => {
      if (ctx.submitted === undefined) return null;
      const message = say(ctx.submitted);
      return message === null ? null : { checkId: id, message };
    },
  };
}

interface Step {
  readonly before?: () => void;
  readonly snapshot: TurnEndSnapshot;
}

// A runner that asks `onTurnEnd` at each scripted turn end and ends its run on a null, as both
// runners do; it then returns (or throws) what it is told to, with every turn's calls.
function scriptedRunner(
  steps: readonly Step[],
  end: { throws?: (partial: RunResult) => Error } = {},
): { runner: IHeadlessAgentRunner; answers: (string | null)[] } {
  const answers: (string | null)[] = [];
  return {
    answers,
    runner: {
      async run(params): Promise<RunResult> {
        const turns: CapturedTurn[] = [];
        for (const step of steps) {
          step.before?.();
          turns.push(...step.snapshot.turns);
          const answer = (await params.onTurnEnd?.(step.snapshot)) ?? null;
          answers.push(answer);
          if (answer === null) break;
        }
        const result: RunResult = {
          ...noRun(),
          sessionId: 'sess-1',
          model: 'm',
          turns,
          finalText: 'Done.',
          followUps: answers.filter((answer) => answer !== null).length,
        };
        if (end.throws !== undefined) throw end.throws(result);
        return result;
      },
    },
  };
}

const noop = (): undefined => undefined;

function recordingObserver(captureContent = false): {
  observer: HeadlessHostObserver;
  said: (msg: string) => unknown[];
} {
  const lines: { msg: string | undefined; obj: unknown }[] = [];
  const write = (obj: unknown, msg?: string) => lines.push({ msg, obj });
  const logger = { debug: noop, info: write, warn: write, error: write } as unknown as Logger;
  return {
    observer: { logger, captureContent },
    said: (msg) => lines.filter((line) => line.msg === msg).map((line) => line.obj),
  };
}

// The same payload, resubmitted and accepted at every turn end: equal content, a fresh object.
function resubmitting(draft: Draft, payload: unknown = PAYLOAD): Step {
  return {
    before: () => {
      draft.submitted = structuredClone(payload);
    },
    snapshot: endTurn([ACCEPTED], 'Submitted.'),
  };
}

describe('the no-progress stop', () => {
  it('(b) one payload resubmitted against a fixed finding: told, told it is a repeat, stopped `no_progress` on the third turn with the finding as evidence', async () => {
    const draft: Draft = { submitted: undefined };
    const step = resubmitting(draft);
    const fake = scriptedRunner([step, step, step, step]);
    const log = recordingObserver();
    const host = createHeadlessHost(fake.runner, base, log.observer);

    const submission = await host.obtainSubmission(input(draft, [checkOf(FIXED, () => FINDING)]));

    expect(fake.answers).toStrictEqual([FINDING, repeated(FINDING), null]);
    // The note is sent exactly once.
    expect(fake.answers.filter((answer) => answer?.includes(IDENTICAL_RESUBMIT_NOTE))).toHaveLength(
      1,
    );
    expect(submission).toStrictEqual({
      payload: undefined,
      degraded: false,
      reason: 'no_progress',
      diagnostics: FINDING,
      submits: { attempts: 3, rejected: 0 },
      followUps: 2,
    });
    expect(host.lastRun().followUpChecks).toStrictEqual([FIXED, FIXED]);
    // This fake runner never reads `hostStop`: the host's own record of the run says it anyway,
    // so the step's session row reads `no_progress` whatever the runner.
    expect(host.lastRun().stopReason).toBe('no_progress');
    const followUp = (n: number) => ({
      correlationId: 'corr-1',
      activityType: ACTIVITY,
      checkId: FIXED,
      trigger: 'end_turn',
      followUp: n,
    });
    expect(log.said('completion.follow_up')).toStrictEqual([
      followUp(1),
      { ...followUp(2), identicalResubmit: true },
    ]);
    // The stop's line carries its evidence whatever content capture says.
    expect(log.said('completion.follow_up.no_progress')).toStrictEqual([
      {
        correlationId: 'corr-1',
        activityType: ACTIVITY,
        checkId: FIXED,
        trigger: 'end_turn',
        repeats: 3,
        evidence: FINDING,
      },
    ]);
  });

  it('(b) the evidence is the finding through `failureEvidence`: bounded, the middle cut and marked', async () => {
    const long = `${'a'.repeat(3000)}${'b'.repeat(3000)}`;
    const draft: Draft = { submitted: undefined };
    const step = resubmitting(draft);
    const fake = scriptedRunner([step, step, step]);

    const submission = await createHeadlessHost(fake.runner, base).obtainSubmission(
      input(draft, [checkOf(FIXED, () => long)]),
    );

    expect(submission.reason).toBe('no_progress');
    const evidence = submission.diagnostics ?? '';
    expect(evidence.length).toBeLessThanOrEqual(4096);
    expect(evidence).toMatch(/^a+\n… \[\d+ characters cut\] …\nb+$/);
  });

  it('with content capture the second follow-up logs what was sent, note included', async () => {
    const draft: Draft = { submitted: undefined };
    const step = resubmitting(draft);
    const log = recordingObserver(true);
    await createHeadlessHost(
      scriptedRunner([step, step, step]).runner,
      base,
      log.observer,
    ).obtainSubmission(input(draft, [checkOf(FIXED, () => FINDING)]));

    expect(
      log.said('completion.follow_up').map((line) => (line as { message: string }).message),
    ).toStrictEqual([FINDING, repeated(FINDING)]);
  });

  it('a changed payload starts the count again', async () => {
    const draft: Draft = { submitted: undefined };
    const first = resubmitting(draft, { ...PAYLOAD, summary: 'first' });
    const second = resubmitting(draft, { ...PAYLOAD, summary: 'second' });
    const fixed = resubmitting(draft, { ...PAYLOAD, summary: 'fixed' });
    const fake = scriptedRunner([first, first, second, second, fixed]);

    const submission = await createHeadlessHost(fake.runner, base, undefined, undefined, {
      maxRejectedSubmits: 14,
      maxFollowUps: 10,
    }).obtainSubmission(
      input(draft, [
        checkOf(FIXED, (submitted) =>
          (submitted as { summary: string }).summary === 'fixed' ? null : FINDING,
        ),
      ]),
    );

    expect(fake.answers).toStrictEqual([
      FINDING,
      repeated(FINDING),
      FINDING,
      repeated(FINDING),
      null,
    ]);
    expect(submission).toStrictEqual({
      payload: { ...PAYLOAD, summary: 'fixed' },
      degraded: false,
      submits: { attempts: 5, rejected: 0 },
      followUps: 4,
    });
  });

  it('a changed finding starts the count again', async () => {
    const draft: Draft = { submitted: undefined };
    const step = resubmitting(draft);
    const said = ['first finding', 'first finding', 'second finding', 'second finding', null];
    let turn = 0;
    const counted: Step = {
      ...step,
      before: () => {
        step.before?.();
        turn += 1;
      },
    };
    const fake = scriptedRunner([counted, counted, counted, counted, counted]);

    const submission = await createHeadlessHost(fake.runner, base, undefined, undefined, {
      maxRejectedSubmits: 14,
      maxFollowUps: 10,
    }).obtainSubmission(input(draft, [checkOf(FIXED, () => said[turn - 1] ?? null)]));

    expect(fake.answers).toStrictEqual([
      'first finding',
      repeated('first finding'),
      'second finding',
      repeated('second finding'),
      null,
    ]);
    expect(submission.payload).toStrictEqual(PAYLOAD);
    expect(submission.reason).toBeUndefined();
  });

  it('the same words from another check start the count again', async () => {
    const draft: Draft = { submitted: undefined };
    const step = resubmitting(draft);
    let turn = 0;
    const counted: Step = {
      ...step,
      before: () => {
        step.before?.();
        turn += 1;
      },
    };
    const fake = scriptedRunner([counted, counted, counted, counted, counted]);

    const submission = await createHeadlessHost(fake.runner, base).obtainSubmission(
      input(draft, [
        checkOf('alpha', () => (turn <= 2 ? FINDING : null)),
        checkOf('beta', () => (turn > 2 && turn <= 4 ? FINDING : null)),
      ]),
    );

    expect(fake.answers).toStrictEqual([
      FINDING,
      repeated(FINDING),
      FINDING,
      repeated(FINDING),
      null,
    ]);
    expect(submission.payload).toStrictEqual(PAYLOAD);
  });

  it('(d) a payload already accepted, its finding repeating at every turn end: stopped `no_progress`, nothing delivered', async () => {
    const draft: Draft = { submitted: PAYLOAD };
    const idle: Step = { snapshot: endTurn([], 'The plan is submitted.') };
    const fake = scriptedRunner([idle, idle, idle, idle]);

    const submission = await createHeadlessHost(fake.runner, base).obtainSubmission(
      input(draft, [checkOf(FIXED, () => FINDING)]),
    );

    expect(fake.answers).toStrictEqual([FINDING, repeated(FINDING), null]);
    expect(submission).toStrictEqual({
      payload: undefined,
      degraded: false,
      reason: 'no_progress',
      diagnostics: FINDING,
      submits: { attempts: 0, rejected: 0 },
      followUps: 2,
    });
  });

  it('(d) a run that dies after the stop still ends `no_progress`: the post-submit recovery does not deliver', async () => {
    const draft: Draft = { submitted: PAYLOAD };
    const idle: Step = { snapshot: endTurn([], 'The plan is submitted.') };
    const fake = scriptedRunner([idle, idle, idle], {
      throws: (partial) => new HeadlessRunError(new Error('provider 503'), partial),
    });
    const log = recordingObserver();
    const host = createHeadlessHost(fake.runner, base, log.observer);

    const submission = await host.obtainSubmission(input(draft, [checkOf(FIXED, () => FINDING)]));

    expect(submission).toMatchObject({
      payload: undefined,
      reason: 'no_progress',
      diagnostics: FINDING,
      followUps: 2,
    });
    // What the run spent is kept, and the recovery's line is not written.
    expect(host.lastRun().sessionId).toBe('sess-1');
    expect(log.said('headless.run.failed_after_submit')).toStrictEqual([]);
  });

  it('(e) a run that never submits ends `no_submit` after its nudges, not `no_progress`', async () => {
    const draft: Draft = { submitted: undefined };
    const silent: Step = { snapshot: endTurn([], 'I will submit the plan now.') };
    const fake = scriptedRunner([silent, silent, silent, silent, silent]);
    const log = recordingObserver();

    const submission = await createHeadlessHost(fake.runner, base, log.observer, undefined, {
      maxRejectedSubmits: 14,
      maxFollowUps: 3,
    }).obtainSubmission(input(draft, [checkOf(FIXED, () => FINDING)]));

    // Three identical nudges, none told it is a repeat; the fourth is past the bound.
    expect(fake.answers).toStrictEqual([SUBMIT_CALLED, SUBMIT_CALLED, SUBMIT_CALLED, null]);
    expect(submission).toStrictEqual({
      payload: undefined,
      degraded: false,
      reason: 'no_submit',
      diagnostics: 'Done.',
      submits: { attempts: 0, rejected: 0 },
      followUps: 3,
    });
    expect(log.said('completion.follow_up.no_progress')).toStrictEqual([]);
  });

  it('(e) a run whose every submit is refused ends `no_submit` after its nudges, not `no_progress`', async () => {
    const draft: Draft = { submitted: undefined };
    const refused: Step = { snapshot: endTurn([REFUSED], REFUSAL) };
    const fake = scriptedRunner([refused, refused, refused, refused, refused]);

    const submission = await createHeadlessHost(fake.runner, base, undefined, undefined, {
      maxRejectedSubmits: 14,
      maxFollowUps: 3,
    }).obtainSubmission(input(draft, [checkOf(FIXED, () => FINDING)]));

    expect(fake.answers).toStrictEqual([LAST_REJECTED, LAST_REJECTED, LAST_REJECTED, null]);
    expect(submission).toStrictEqual({
      payload: undefined,
      degraded: false,
      reason: 'no_submit',
      diagnostics: 'Done.',
      submits: { attempts: 4, rejected: 4, lastRejection: REFUSAL },
      followUps: 3,
    });
  });
});

// ── Through the engine: the accepted payload in the draft is not delivered ──────────────────────

const schema = z.object({ verdict: z.enum(['approve', 'revise']), note: z.string().min(1) });
type Payload = z.infer<typeof schema>;
const CONTRACT_ID = 'engine_no_progress@1';
const ENGINE_SERVER = 'rogo_engine_test';
const ENGINE_SUBMIT = 'submit_engine_test';
const RECORD = 'record-1';

function contract(
  checks: CompletionCheck<Payload, { forbiddenNote: string }>[],
): StructuredContract<Payload, { forbiddenNote: string }> {
  return {
    id: CONTRACT_ID,
    activityType: 'engine_test',
    serverName: ENGINE_SERVER,
    submitTool: ENGINE_SUBMIT,
    schema,
    buildTools: (tools) => {
      const state = new DraftState<Payload>(CONTRACT_ID);
      return {
        sessionTools: {
          serverName: ENGINE_SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema, submitTool: ENGINE_SUBMIT },
              description: 'Submit.',
              inputSchemaShape: schema.shape,
              activityRecordId: tools.activityRecordId,
              persister: tools.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve({ forbiddenNote: 'forbidden' }),
    gate: (payload, ctx) => (payload.note === ctx.forbiddenNote ? 'note is forbidden' : null),
    render: (payload) => [
      {
        artifactType: 'document',
        relativePath: '_rogo/change-requests/CR-7-engine/engine/verdict.md',
        content: `# ${payload.verdict}\n`,
      },
    ],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'approve', note: 'canned' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: `verdict ${payload.verdict}`,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
    }),
    allowedTools: [toolWireName(ENGINE_SERVER, ENGINE_SUBMIT), 'Read'],
    disallowedTools: ['Write', 'Edit'],
    completionChecks: checks,
  };
}

function context(): EngineRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'engine_test',
    crNumber: 7,
    crSlug: 'engine',
    crTitle: 'Engine',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-engine',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-10-29',
    agentId: 'agent-1',
  };
}

describe('the no-progress stop through the engine', () => {
  let store: InMemoryStore;
  let persister: FakeArtifactPersister;

  beforeEach(() => {
    store = createInMemoryStore();
    persister = new FakeArtifactPersister(store);
    registerArtifactPersister(persister);
    registerDecisionMemory(new FakeDecisionMemory());
    registerPriorOutputReader(new FakePriorOutputReader());
    store.activityRecords.set(RECORD, {
      id: RECORD,
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'engine_test',
      agentId: null,
      status: 'running',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: new Date(),
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterEach(() => {
    resetArtifactPersister();
    resetDecisionMemory();
    resetPriorOutputReader();
  });

  it('(d) a submit the gate accepted, its finding repeating: not delivered, failed `no_progress` with the finding as diagnostics', async () => {
    const accepted: Payload = { verdict: 'approve', note: 'cites plan.yaml#P1.S5' };
    const wire = toolWireName(ENGINE_SERVER, ENGINE_SUBMIT);
    const answers: (string | null)[] = [];
    const runner: IHeadlessAgentRunner = {
      async run(params): Promise<RunResult> {
        // Turn 1: the real submit tool, behind the engine's gate, accepts the payload.
        const submit = params.sessionTools?.tools.find((tool) => tool.name === ENGINE_SUBMIT);
        if (submit === undefined) throw new Error('no submit tool');
        await submit.handler(accepted, {
          callId: 'c1',
          emitEvent: noop,
        } as unknown as SessionToolContext);
        const submitted = endTurn([{ toolUseId: 't1', name: wire, input: {}, isError: false }]);
        const idle = endTurn([], 'The verdict is submitted.');
        for (const snapshot of [submitted, idle, idle, idle]) {
          const answer = (await params.onTurnEnd?.(snapshot)) ?? null;
          answers.push(answer);
          if (answer === null) break;
        }
        return {
          ...noRun(),
          turns: [...submitted.turns],
          followUps: answers.filter((answer) => answer !== null).length,
        };
      },
    };
    const host = createHeadlessHost(runner, base);
    const engine = createEngine({
      persister,
      comments: new TestStepComments(store),
      audit: new FakeAuditEmitter(),
    });

    const outcome = await engine.runActivity(
      { contract: contract([checkOf(FIXED, () => FINDING)]), activityRole: 'designer' },
      host,
      context(),
    );

    expect(answers).toStrictEqual([FINDING, repeated(FINDING), null]);
    expect(outcome).toStrictEqual({
      delivered: false,
      reason: 'no_progress',
      message:
        `engine_test: ${ENGINE_SUBMIT} was accepted, then the same payload kept drawing the same ` +
        'finding — the run made no progress, so it was stopped and nothing was delivered. ' +
        '(after 2 follow-ups)',
      diagnostics: FINDING,
    });
    // The message does not say the submit tool was never called.
    expect(outcome.delivered ? '' : outcome.message).not.toContain('before calling');
    // Nothing rendered or written. The record still holds the draft the submit tool wrote (its
    // payload and preview) until the executor closes it with the failed result's output.
    expect(persister.writtenArtifacts).toStrictEqual([]);
    expect(store.activityRecords.get(RECORD)?.outputData?.['submitted']).toStrictEqual(accepted);
  });
});
