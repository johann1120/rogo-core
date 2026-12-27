// Phase 0 baseline of the jev pilots (`_plans/jev/jev-pilots-implementation.md`,
// item 0.4): what the headless host (`createHeadlessHost`) does TODAY, pinned
// with exact values —
//
//   - `followUpFor`'s finding per turn-end snapshot: the exact follow-up text,
//     or none, for each trigger (`end_turn`, `deadline`, `turn_budget`), with
//     and without a submit, with and without final text, through every layer
//     (base → role → activity → I/O), and across several turn ends of one run;
//   - the context the checks are handed (8.8 added `followUpsSent` and `run`);
//   - the params the host hands its runner;
//   - the submission it returns with a submit, without one (per stop reason),
//     and when the run dies (after a submit, or before one) — `degraded` is
//     false on every path today.
//
// `followUpFor` is not exported: it is reached as the `onTurnEnd` the host
// hands its runner, here a scripted fake runner. Phase 6 asks a provider-error
// question from `followUpFor` and after a run without a submit; it must change
// none of this. The file stays green and UNCHANGED through every later phase; a
// phase that needs it to change stops and says why.

import type { Logger } from 'pino';
import { describe, expect, it } from 'vitest';
import type {
  CapturedToolCall,
  CapturedTurn,
} from '../../../src/agent-execution/core/domain/agent.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  type TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  type HeadlessBaseParams,
  type HeadlessHostObserver,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type {
  AsyncCompletionCheck,
  CompletionCheck,
  CompletionContext,
  CompletionWorkspace,
  ObtainInput,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';

const SERVER = 'design_review';
const SUBMIT = 'submit_design_review';
const WIRE = `mcp__${SERVER}__${SUBMIT}`;
const ACTIVITY = 'design_review_l2';
const REFUSAL = 'verdict: expected object, received string';
const PAYLOAD = { verdict: 'approve' };
// What the draft holds before any accepted submit.
const NOTHING: unknown = void 0;

// The four base findings, word for word.
const SUBMIT_CALLED =
  `You ended your turn without calling \`${WIRE}\`. The tool call is the deliverable; ` +
  `prose is not. Call \`${WIRE}\` now with the result you reached. Do not re-read files.`;
const lastRejected = (said: string): string =>
  `Your last \`${WIRE}\` was rejected${said}\n\nFix exactly that and call \`${WIRE}\` again.`;
const DEADLINE =
  'Time is almost up: this run is stopped in a few minutes, and anything not submitted by ' +
  `then is lost. Stop exploring. Call \`${WIRE}\` now with the best result you have reached ` +
  'so far.';
const TURN_CAP =
  "You have used almost all of this run's tool calls; the run is stopped after a few more, " +
  'and anything not submitted by then is lost. Stop exploring. Call ' +
  `\`${WIRE}\` now with the best result you have reached so far.`;

const base: HeadlessBaseParams = {
  prompt: 'go',
  cwd: '/w',
  model: 'm',
  authMode: 'none',
  correlationId: 'corr-1',
};

function submitCall(
  name: string = WIRE,
  outcome: { isError?: boolean; resultSummary?: string } = {},
): CapturedToolCall {
  return { toolUseId: `t-${name}`, name, input: {}, ...outcome };
}

const ACCEPTED = submitCall(WIRE, { isError: false, resultSummary: 'accepted' });
const REFUSED = submitCall(WIRE, { isError: true, resultSummary: REFUSAL });

function turnOf(toolCalls: CapturedToolCall[], index = 1): CapturedTurn {
  return {
    index,
    textBytes: 0,
    toolCalls,
    startedAt: '2026-10-08T00:00:00.000Z',
    endedAt: '2026-10-08T00:00:00.000Z',
  };
}

function snapshot(
  trigger: TurnEndSnapshot['trigger'],
  toolCalls: CapturedToolCall[] = [],
  finalText = '',
): TurnEndSnapshot {
  return { trigger, turns: [turnOf(toolCalls)], finalText };
}

// The draft the run's tools write: `submitted()` is read live, so a step of the
// script can change it between turn ends.
interface Draft {
  submitted: unknown;
}

function input(
  draft: Draft,
  layers: {
    checks?: CompletionCheck[];
    ioChecks?: AsyncCompletionCheck[];
    role?: string;
    rejections?: unknown[];
  } = {},
): ObtainInput {
  return {
    spec: {
      contract: {
        serverName: SERVER,
        submitTool: SUBMIT,
        ...(layers.checks !== undefined && { completionChecks: layers.checks }),
        ...(layers.ioChecks !== undefined && { ioCompletionChecks: layers.ioChecks }),
      },
      activityRole: layers.role ?? 'reviewer',
    },
    context: { activityType: ACTIVITY },
    gateContext: { round: 2 },
    outputSchema: '## Output schema',
    session: {
      sessionTools: { serverName: SERVER, tools: [] },
      tools: ['Read', 'Grep'],
      allowedTools: ['Read', WIRE],
      disallowedTools: ['Bash'],
      state: {
        submitted: () => draft.submitted,
        rejections: () => layers.rejections ?? [],
      },
    },
  } as unknown as ObtainInput;
}

// One step of the fake run: a turn end the runner reports (and, before it,
// whatever the run's tools did to the draft).
interface TurnEndStep {
  readonly snapshot: TurnEndSnapshot;
  readonly before?: () => void;
}

// A runner that asks its `onTurnEnd` at each scripted turn end, keeps every
// answer, then returns (or throws) what it is told to.
function scriptedRunner(
  steps: readonly TurnEndStep[],
  outcome: RunResult | Error | ((answers: readonly (string | null)[]) => RunResult),
): { runner: IHeadlessAgentRunner; calls: RunParams[]; answers: (string | null)[] } {
  const calls: RunParams[] = [];
  const answers: (string | null)[] = [];
  return {
    calls,
    answers,
    runner: {
      async run(params): Promise<RunResult> {
        calls.push(params);
        for (const step of steps) {
          step.before?.();
          if (params.onTurnEnd === undefined) throw new Error('the host handed no onTurnEnd');
          answers.push(await params.onTurnEnd(step.snapshot));
        }
        if (outcome instanceof Error) throw outcome;
        return typeof outcome === 'function' ? outcome(answers) : outcome;
      },
    },
  };
}

function runResult(over: Partial<RunResult> = {}): RunResult {
  return { ...noRun(), sessionId: 'sess-1', model: 'm', ...over };
}

interface LogLine {
  readonly level: 'info' | 'warn';
  readonly msg: string | undefined;
  readonly obj: unknown;
}

const noop = (): undefined => undefined;

function recordingObserver(captureContent = false): {
  observer: HeadlessHostObserver;
  lines: LogLine[];
  said: (msg: string) => unknown[];
} {
  const lines: LogLine[] = [];
  const logger = {
    debug: noop,
    error: noop,
    info: (obj: unknown, msg?: string) => lines.push({ level: 'info', msg, obj }),
    warn: (obj: unknown, msg?: string) => lines.push({ level: 'warn', msg, obj }),
  } as unknown as Logger;
  return {
    observer: { logger, captureContent },
    lines,
    said: (msg) => lines.filter((line) => line.msg === msg).map((line) => line.obj),
  };
}

// ── followUpFor: the finding per turn-end snapshot ─────────────────────────

interface FindingCase {
  readonly name: string;
  readonly snapshot: TurnEndSnapshot;
  readonly submitted: unknown;
  readonly expected: { readonly checkId: string; readonly message: string } | null;
}

const long = 'x'.repeat(3000);

const FINDING_CASES: readonly FindingCase[] = [
  // end_turn
  {
    name: 'end_turn, nothing submitted, no calls, no final text → submit-called',
    snapshot: snapshot('end_turn'),
    submitted: NOTHING,
    expected: { checkId: 'submit-called', message: SUBMIT_CALLED },
  },
  {
    name: 'end_turn, nothing submitted, prose as final text → submit-called',
    snapshot: snapshot('end_turn', [submitCall('Read')], 'Submitting the L2 review.'),
    submitted: NOTHING,
    expected: { checkId: 'submit-called', message: SUBMIT_CALLED },
  },
  {
    name: 'end_turn, nothing submitted, a provider error as final text → submit-called (the text is not read)',
    snapshot: snapshot(
      'end_turn',
      [],
      'Error: 503 Service Unavailable — upstream connect error or disconnect/reset before headers',
    ),
    submitted: NOTHING,
    expected: { checkId: 'submit-called', message: SUBMIT_CALLED },
  },
  {
    // design-review-convergence 1.4: an accepted submission answers `submit-called`
    // whatever the captured calls say (a harness whose wire name the evidence
    // misread was nudged after an accepted submit — CR-5's Codex reviewers, whose
    // `mcp.rogo_design_review.…` calls drew three `submit-called` nudges each).
    // Was: → submit-called.
    name: 'end_turn, a draft already submitted but no submit call in these turns → nothing',
    snapshot: snapshot('end_turn', [submitCall('Read')], 'Done.'),
    submitted: PAYLOAD,
    expected: null,
  },
  {
    name: 'end_turn, a call that only resembles the submit tool → submit-called',
    snapshot: snapshot('end_turn', [submitCall(`${SUBMIT}_draft`, { isError: false })]),
    submitted: NOTHING,
    expected: { checkId: 'submit-called', message: SUBMIT_CALLED },
  },
  {
    name: 'end_turn, nothing submitted, a refused submit with its reason → last-submit-accepted, quoting it',
    snapshot: snapshot('end_turn', [REFUSED], REFUSAL),
    submitted: NOTHING,
    expected: { checkId: 'last-submit-accepted', message: lastRejected(`: ${REFUSAL}`) },
  },
  {
    name: 'end_turn, nothing submitted, a refused submit whose reason was not captured → last-submit-accepted, no quote',
    snapshot: snapshot('end_turn', [submitCall(WIRE, { isError: true })]),
    submitted: NOTHING,
    expected: { checkId: 'last-submit-accepted', message: lastRejected('') },
  },
  {
    name: 'end_turn, nothing submitted, a submit not flagged as an error → last-submit-accepted, no quote',
    snapshot: snapshot('end_turn', [ACCEPTED]),
    submitted: NOTHING,
    expected: { checkId: 'last-submit-accepted', message: lastRejected('') },
  },
  {
    name: 'end_turn, two refusals → the last reason that survived capture is quoted',
    snapshot: snapshot('end_turn', [
      submitCall(WIRE, { isError: true, resultSummary: 'first reason' }),
      submitCall(WIRE, { isError: true }),
    ]),
    submitted: NOTHING,
    expected: { checkId: 'last-submit-accepted', message: lastRejected(': first reason') },
  },
  {
    name: 'end_turn, a refusal reason over 2000 characters → quoted cut at 2000',
    snapshot: snapshot('end_turn', [submitCall(WIRE, { isError: true, resultSummary: long })]),
    submitted: NOTHING,
    expected: {
      checkId: 'last-submit-accepted',
      message: lastRejected(`: ${long.slice(0, 2000)}`),
    },
  },
  {
    name: 'end_turn, the submit under its bare name, refused → counted as a submit',
    snapshot: snapshot('end_turn', [submitCall(SUBMIT, { isError: true, resultSummary: 'bare' })]),
    submitted: NOTHING,
    expected: { checkId: 'last-submit-accepted', message: lastRejected(': bare') },
  },
  {
    name: 'end_turn, submitted, the accepted call in the turns → none',
    snapshot: snapshot('end_turn', [ACCEPTED], 'Submitted.'),
    submitted: PAYLOAD,
    expected: null,
  },
  {
    name: 'end_turn, submitted, only refused calls in the turns → none',
    snapshot: snapshot('end_turn', [REFUSED], REFUSAL),
    submitted: PAYLOAD,
    expected: null,
  },
  {
    name: 'end_turn, submitted, the submit prefixed twice over → none',
    snapshot: snapshot('end_turn', [submitCall(`mcp__rogo__${WIRE}`, { isError: false })]),
    submitted: PAYLOAD,
    expected: null,
  },
  // deadline
  {
    name: 'deadline, nothing submitted, no calls → submit-before-deadline',
    snapshot: snapshot('deadline'),
    submitted: NOTHING,
    expected: { checkId: 'submit-before-deadline', message: DEADLINE },
  },
  {
    name: 'deadline, nothing submitted, a refused submit and final text → submit-before-deadline',
    snapshot: snapshot('deadline', [REFUSED], 'Error: 429 Too Many Requests'),
    submitted: NOTHING,
    expected: { checkId: 'submit-before-deadline', message: DEADLINE },
  },
  {
    name: 'deadline, submitted, the accepted call in the turns → none',
    snapshot: snapshot('deadline', [ACCEPTED]),
    submitted: PAYLOAD,
    expected: null,
  },
  {
    name: 'deadline, submitted, no submit call in these turns → none (submit-called is end_turn only)',
    snapshot: snapshot('deadline', [submitCall('Read')]),
    submitted: PAYLOAD,
    expected: null,
  },
  // turn_budget
  {
    name: 'turn_budget, nothing submitted, no calls → submit-before-turn-cap',
    snapshot: snapshot('turn_budget', [submitCall('Read')]),
    submitted: NOTHING,
    expected: { checkId: 'submit-before-turn-cap', message: TURN_CAP },
  },
  {
    name: 'turn_budget, nothing submitted, a refused submit and final text → submit-before-turn-cap',
    snapshot: snapshot('turn_budget', [REFUSED], 'Upstream error from provider: 502'),
    submitted: NOTHING,
    expected: { checkId: 'submit-before-turn-cap', message: TURN_CAP },
  },
  {
    name: 'turn_budget, submitted → none',
    snapshot: snapshot('turn_budget', [ACCEPTED]),
    submitted: PAYLOAD,
    expected: null,
  },
];

describe('followUpFor — the finding per turn-end snapshot', () => {
  it.each(FINDING_CASES)('$name', async ({ snapshot: asked, submitted, expected }) => {
    const fake = scriptedRunner([{ snapshot: asked }], (answers) =>
      runResult({ turns: [...asked.turns], followUps: answers.filter((a) => a !== null).length }),
    );
    const log = recordingObserver();
    const host = createHeadlessHost(fake.runner, base, log.observer);

    await host.obtainSubmission(input({ submitted }));

    expect(fake.answers).toStrictEqual([expected?.message ?? null]);
    expect(host.lastRun().followUpChecks).toStrictEqual(
      expected === null ? undefined : [expected.checkId],
    );
    expect(log.said('completion.follow_up')).toStrictEqual(
      expected === null
        ? []
        : [
            {
              correlationId: 'corr-1',
              activityType: ACTIVITY,
              checkId: expected.checkId,
              trigger: asked.trigger,
              followUp: 1,
            },
          ],
    );
  });

  it('hands every check the same assembled context: wire name, live draft, rejections, submit evidence, final text, gate context', async () => {
    const seen: CompletionContext[] = [];
    const recorder: CompletionCheck = {
      id: 'recorder',
      triggers: ['end_turn', 'deadline', 'turn_budget'],
      check: (ctx) => {
        seen.push(ctx);
        return null;
      },
    };
    const rejection = { at: '2026-10-08T00:00:00.000Z', reason: REFUSAL };
    const fake = scriptedRunner(
      [
        { snapshot: snapshot('deadline', [ACCEPTED], 'Working.') },
        { snapshot: snapshot('end_turn', [REFUSED, ACCEPTED], 'Submitted.') },
      ],
      runResult(),
    );

    await createHeadlessHost(fake.runner, base).obtainSubmission(
      input({ submitted: PAYLOAD }, { checks: [recorder], rejections: [rejection] }),
    );

    expect(seen).toStrictEqual([
      {
        trigger: 'deadline',
        limits: defaultHeadlessRunCaps(),
        activityType: ACTIVITY,
        submitTool: WIRE,
        submitted: PAYLOAD,
        rejections: [rejection],
        submits: { attempts: 1, rejected: 0 },
        finalText: 'Working.',
        gateContext: { round: 2 },
        // design-review-convergence 8.8: the ids already sent and what the run was told (this
        // fake context tells nothing) — what the once-per-run "ready for review?" turn reads.
        followUpsSent: [],
        run: { canAskPerson: false, stepParameters: undefined, priorOutputs: undefined },
      },
      {
        trigger: 'end_turn',
        limits: defaultHeadlessRunCaps(),
        activityType: ACTIVITY,
        submitTool: WIRE,
        submitted: PAYLOAD,
        rejections: [rejection],
        submits: { attempts: 2, rejected: 1, lastRejection: REFUSAL },
        finalText: 'Submitted.',
        gateContext: { round: 2 },
        followUpsSent: [],
        run: { canAskPerson: false, stepParameters: undefined, priorOutputs: undefined },
      },
    ]);
  });
});

// A pure check that finds `message` (or nothing) and records each trigger it
// was asked at.
function counting(
  id: string,
  message: string | null,
  triggers?: CompletionCheck['triggers'],
): { check: CompletionCheck; asked: string[] } {
  const asked: string[] = [];
  const check: CompletionCheck = {
    id,
    ...(triggers !== undefined && { triggers }),
    check: (ctx) => {
      asked.push(ctx.trigger);
      return message === null ? null : { checkId: id, message };
    },
  };
  return { check, asked };
}

// An I/O check that finds `outcome`, finds nothing, or throws it, and records
// the workspace it was handed.
function countingIo(
  id: string,
  outcome: string | null | Error,
): { check: AsyncCompletionCheck; asked: CompletionWorkspace[] } {
  const asked: CompletionWorkspace[] = [];
  const check: AsyncCompletionCheck = {
    id,
    check: (_ctx, workspace) => {
      asked.push(workspace);
      if (outcome instanceof Error) return Promise.reject(outcome);
      return Promise.resolve(outcome === null ? null : { checkId: id, message: outcome });
    },
  };
  return { check, asked };
}

describe('followUpFor — the layers: base, then role, then activity, then I/O', () => {
  const workspace: CompletionWorkspace = {
    verification: () => Promise.resolve({ packageManager: null, checks: [] }),
  };

  it('a base finding wins: the activity check is not asked', async () => {
    const rows = counting('rows', 'File every row.');
    const fake = scriptedRunner([{ snapshot: snapshot('end_turn') }], runResult());
    await createHeadlessHost(fake.runner, base).obtainSubmission(
      input({ submitted: NOTHING }, { checks: [rows.check] }),
    );
    expect(fake.answers).toStrictEqual([SUBMIT_CALLED]);
    expect(rows.asked).toStrictEqual([]);
  });

  it('once the base passes, the activity’s own check speaks, in its order', async () => {
    const rows = counting('rows', 'File every row.');
    const later = counting('later', 'Never reached.');
    const fake = scriptedRunner([{ snapshot: snapshot('end_turn', [ACCEPTED]) }], runResult());
    const host = createHeadlessHost(fake.runner, base);
    await host.obtainSubmission(
      input({ submitted: PAYLOAD }, { checks: [rows.check, later.check] }),
    );
    expect(fake.answers).toStrictEqual(['File every row.']);
    expect(later.asked).toStrictEqual([]);
    expect(host.lastRun().followUpChecks).toStrictEqual(['rows']);
  });

  it('an activity check is asked only at its triggers (end_turn when it names none)', async () => {
    const atDeadline = counting('wrap-up', 'Wrap up.', ['deadline']);
    const atEnd = counting('rows', null);
    const fake = scriptedRunner(
      [
        { snapshot: snapshot('end_turn', [ACCEPTED]) },
        { snapshot: snapshot('deadline', [ACCEPTED]) },
        { snapshot: snapshot('turn_budget', [ACCEPTED]) },
      ],
      runResult(),
    );
    await createHeadlessHost(fake.runner, base).obtainSubmission(
      input({ submitted: PAYLOAD }, { checks: [atDeadline.check, atEnd.check] }),
    );
    expect(fake.answers).toStrictEqual([null, 'Wrap up.', null]);
    expect(atDeadline.asked).toStrictEqual(['deadline']);
    expect(atEnd.asked).toStrictEqual(['end_turn']);
  });

  it('I/O checks: asked at end_turn with the workspace given, once every pure check passes', async () => {
    const lint = countingIo('lint', 'Fix the lint.');
    const fake = scriptedRunner([{ snapshot: snapshot('end_turn', [ACCEPTED]) }], runResult());
    const host = createHeadlessHost(fake.runner, base, undefined, workspace);
    await host.obtainSubmission(input({ submitted: PAYLOAD }, { ioChecks: [lint.check] }));
    expect(fake.answers).toStrictEqual(['Fix the lint.']);
    expect(lint.asked).toHaveLength(1);
    expect(lint.asked[0]).toBe(workspace);
    expect(host.lastRun().followUpChecks).toStrictEqual(['lint']);
  });

  it('I/O checks: never without a workspace, never at deadline or turn_budget, never behind a pure finding', async () => {
    const noWorkspace = countingIo('lint', 'Fix the lint.');
    const fake1 = scriptedRunner([{ snapshot: snapshot('end_turn', [ACCEPTED]) }], runResult());
    await createHeadlessHost(fake1.runner, base).obtainSubmission(
      input({ submitted: PAYLOAD }, { ioChecks: [noWorkspace.check] }),
    );
    expect(fake1.answers).toStrictEqual([null]);
    expect(noWorkspace.asked).toStrictEqual([]);

    const other = countingIo('lint', 'Fix the lint.');
    const fake2 = scriptedRunner(
      [
        { snapshot: snapshot('deadline', [ACCEPTED]) },
        { snapshot: snapshot('turn_budget', [ACCEPTED]) },
      ],
      runResult(),
    );
    await createHeadlessHost(fake2.runner, base, undefined, workspace).obtainSubmission(
      input({ submitted: PAYLOAD }, { ioChecks: [other.check] }),
    );
    expect(fake2.answers).toStrictEqual([null, null]);
    expect(other.asked).toStrictEqual([]);

    // Behind a pure finding: nothing submitted, so `submit-called` speaks and the
    // I/O check is never asked. (Before design-review-convergence 1.4 this used an
    // accepted draft; an accepted submission no longer draws `submit-called`.)
    const behind = countingIo('lint', 'Fix the lint.');
    const fake3 = scriptedRunner([{ snapshot: snapshot('end_turn') }], runResult());
    await createHeadlessHost(fake3.runner, base, undefined, workspace).obtainSubmission(
      input({ submitted: NOTHING }, { ioChecks: [behind.check] }),
    );
    expect(fake3.answers).toStrictEqual([SUBMIT_CALLED]);
    expect(behind.asked).toStrictEqual([]);
  });

  it('I/O checks: one that throws is logged as unavailable and skipped; the next is asked', async () => {
    const broken = countingIo('typecheck', new Error('tsc not found'));
    const lint = countingIo('lint', 'Fix the lint.');
    const log = recordingObserver();
    const fake = scriptedRunner([{ snapshot: snapshot('end_turn', [ACCEPTED]) }], runResult());
    await createHeadlessHost(fake.runner, base, log.observer, workspace).obtainSubmission(
      input({ submitted: PAYLOAD }, { ioChecks: [broken.check, lint.check] }),
    );
    expect(fake.answers).toStrictEqual(['Fix the lint.']);
    expect(log.said('completion.check.unavailable')).toStrictEqual([
      {
        correlationId: 'corr-1',
        activityType: ACTIVITY,
        checkId: 'typecheck',
        reason: 'tsc not found',
      },
    ]);
  });
});

describe('followUpFor — several turn ends in one run', () => {
  it('each finding in order, counted 1, 2 …; the check ids land on the run, the message only under content capture', async () => {
    const draft: Draft = { submitted: NOTHING };
    const steps: TurnEndStep[] = [
      { snapshot: snapshot('end_turn', [submitCall('Read')], 'Submitting.') },
      { snapshot: snapshot('end_turn', [REFUSED], REFUSAL) },
      {
        snapshot: snapshot('end_turn', [ACCEPTED], 'Submitted.'),
        before: () => {
          draft.submitted = PAYLOAD;
        },
      },
    ];
    const run = runResult({ turns: [turnOf([ACCEPTED])], followUps: 2, finalText: 'Submitted.' });

    for (const captureContent of [false, true]) {
      draft.submitted = NOTHING;
      const fake = scriptedRunner(steps, run);
      const log = recordingObserver(captureContent);
      const host = createHeadlessHost(fake.runner, base, log.observer);

      const submission = await host.obtainSubmission(input(draft));

      expect(fake.answers).toStrictEqual([SUBMIT_CALLED, lastRejected(`: ${REFUSAL}`), null]);
      expect(host.lastRun()).toStrictEqual({
        ...run,
        followUpChecks: ['submit-called', 'last-submit-accepted'],
      });
      expect(submission).toStrictEqual({
        payload: PAYLOAD,
        degraded: false,
        submits: { attempts: 1, rejected: 0 },
        followUps: 2,
      });
      const line = (checkId: string, followUp: number, message: string) => ({
        correlationId: 'corr-1',
        activityType: ACTIVITY,
        checkId,
        trigger: 'end_turn',
        followUp,
        ...(captureContent && { message }),
      });
      expect(log.said('completion.follow_up')).toStrictEqual([
        line('submit-called', 1, SUBMIT_CALLED),
        line('last-submit-accepted', 2, lastRejected(`: ${REFUSAL}`)),
      ]);
    }
  });

  it('every finding handed back is listed, sent or not; the submission’s followUps is the runner’s count', async () => {
    const fake = scriptedRunner([{ snapshot: snapshot('deadline') }], runResult());
    const host = createHeadlessHost(fake.runner, base);

    const submission = await host.obtainSubmission(input({ submitted: NOTHING }));

    expect(fake.answers).toStrictEqual([DEADLINE]);
    expect(host.lastRun().followUpChecks).toStrictEqual(['submit-before-deadline']);
    expect(submission.followUps).toBe(0);
  });
});

// ── What the host hands its runner ──────────────────────────────────────────

describe('the params the host hands its runner', () => {
  it('the base params, plus the contract’s tools, the bounds and the output schema — exactly', async () => {
    const fake = scriptedRunner([], runResult());
    const obtain = input({ submitted: PAYLOAD });
    await createHeadlessHost(fake.runner, {
      ...base,
      maxTurns: 25,
      systemPromptAppend: 'You review.',
    }).obtainSubmission(obtain);

    expect(fake.calls).toStrictEqual([
      {
        prompt: 'go',
        cwd: '/w',
        model: 'm',
        authMode: 'none',
        correlationId: 'corr-1',
        maxTurns: 25,
        systemPromptAppend: 'You review.\n\n## Output schema',
        sessionTools: obtain.session.sessionTools,
        submitTool: SUBMIT,
        maxRejectedSubmits: 14,
        tools: ['Read', 'Grep'],
        allowedTools: ['Read', WIRE],
        disallowedTools: ['Bash'],
        onTurnEnd: expect.any(Function) as unknown,
        // one-citation-reader-and-shared-helpers 1.4: why a null turn end stopped the run
        // (`no_progress`), so the runner's end line and session say it.
        hostStop: expect.any(Function) as unknown,
        maxFollowUps: 10,
        softMaxTurns: 22,
      },
    ]);
  });

  it.each([
    [undefined, undefined],
    [1, 0],
    [10, 9],
    [300, 270],
  ] as const)('maxTurns %s → softMaxTurns %s', async (maxTurns, softMaxTurns) => {
    const fake = scriptedRunner([], runResult());
    await createHeadlessHost(fake.runner, {
      ...base,
      ...(maxTurns !== undefined && { maxTurns }),
    }).obtainSubmission(input({ submitted: PAYLOAD }));
    expect(fake.calls[0]?.softMaxTurns).toBe(softMaxTurns);
    expect(fake.calls[0] !== undefined && 'softMaxTurns' in fake.calls[0]).toBe(
      softMaxTurns !== undefined,
    );
  });

  it('a subscription context without a workspace restore is passed through as it is', async () => {
    const subscription = { holder: 'rec-1' };
    const fake = scriptedRunner([], runResult());
    await createHeadlessHost(fake.runner, { ...base, subscription }).obtainSubmission(
      input({ submitted: PAYLOAD }),
    );
    expect(fake.calls[0]?.subscription).toBe(subscription);
  });
});

// ── The submission: with a submit, without one, and when the run dies ──────

describe('the submission the host returns', () => {
  it('with a submit: the payload, not degraded, the submit evidence, followUps 0 when the runner reports none', async () => {
    const run = runResult({ turns: [turnOf([REFUSED, ACCEPTED])], finalText: 'Submitted.' });
    const fake = scriptedRunner([], run);
    const host = createHeadlessHost(fake.runner, base);
    expect(host.lastRun()).toStrictEqual(noRun());

    const submission = await host.obtainSubmission(input({ submitted: PAYLOAD }));

    expect(submission).toStrictEqual({
      payload: PAYLOAD,
      degraded: false,
      submits: { attempts: 2, rejected: 1, lastRejection: REFUSAL },
      followUps: 0,
    });
    expect(host.lastRun()).toBe(run);
  });

  it.each([
    ['end_turn', 'no_submit'],
    ['error', 'no_submit'],
    ['max_turns', 'max_turns'],
    ['budget', 'budget'],
    ['rejected_submits', 'rejected_submits'],
  ] as const)('without a submit, stopped %s: no payload, not degraded, reason %s, the final text as diagnostics', async (stopReason, reason) => {
    const run = runResult({
      stopReason,
      finalText: 'Submitting the L2 review.',
      turns: [turnOf([REFUSED, submitCall(WIRE, { isError: true })])],
      followUps: 3,
    });
    const fake = scriptedRunner([], run);

    const submission = await createHeadlessHost(fake.runner, base).obtainSubmission(
      input({ submitted: NOTHING }),
    );

    expect(submission).toStrictEqual({
      payload: undefined,
      degraded: false,
      reason,
      diagnostics: 'Submitting the L2 review.',
      submits: { attempts: 2, rejected: 2, lastRejection: REFUSAL },
      followUps: 3,
    });
  });

  it('without a submit and without calls: no submits counted, empty diagnostics', async () => {
    const fake = scriptedRunner([], runResult());
    const submission = await createHeadlessHost(fake.runner, base).obtainSubmission(
      input({ submitted: NOTHING }),
    );
    expect(submission).toStrictEqual({
      payload: undefined,
      degraded: false,
      reason: 'no_submit',
      diagnostics: '',
      submits: { attempts: 0, rejected: 0 },
      followUps: 0,
    });
  });

  // prod 2026-09-25, `release_planner` on gpt-6-luna: the payload was accepted, then the harness
  // failed the run on the model's empty closing reply, and the step failed with the deliverable
  // in hand.
  it('the run dies after a submit was accepted: the payload is delivered, not degraded, followUps 0, and the partial is kept', async () => {
    const partial = runResult({ turns: [turnOf([ACCEPTED])], stopReason: 'error', followUps: 1 });
    const failure = new HeadlessRunError(
      new Error('Internal error: turn failed: provider 503'),
      partial,
    );
    // It was told a follow-up before it died: that check is not kept.
    const fake = scriptedRunner([{ snapshot: snapshot('end_turn', [ACCEPTED]) }], failure);
    const log = recordingObserver();
    const host = createHeadlessHost(fake.runner, base, log.observer);

    const submission = await host.obtainSubmission(
      input(
        { submitted: PAYLOAD },
        {
          checks: [{ id: 'rows', check: () => ({ checkId: 'rows', message: 'File every row.' }) }],
        },
      ),
    );

    expect(fake.answers).toStrictEqual(['File every row.']);
    expect(submission).toStrictEqual({ payload: PAYLOAD, degraded: false, followUps: 0 });
    expect(host.lastRun()).toBe(partial);
    // The error itself under `err` (run-logging 18.2), not its message under `reason`.
    expect(log.said('headless.run.failed_after_submit')).toStrictEqual([
      { correlationId: 'corr-1', activityType: ACTIVITY, err: failure },
    ]);
  });

  it('the run dies after a submit with no partial: delivered, and the last run stays the empty one', async () => {
    const fake = scriptedRunner([], new Error('socket hang up'));
    const host = createHeadlessHost(fake.runner, base);

    const submission = await host.obtainSubmission(input({ submitted: PAYLOAD }));

    expect(submission).toStrictEqual({ payload: PAYLOAD, degraded: false, followUps: 0 });
    expect(host.lastRun()).toStrictEqual(noRun());
  });

  it('the run dies before any submit: the same error is thrown, the partial kept when there is one', async () => {
    const partial = runResult({ turns: [turnOf([REFUSED])], stopReason: 'error' });
    const withPartial = new HeadlessRunError(new Error('provider 503'), partial);
    const host1 = createHeadlessHost(scriptedRunner([], withPartial).runner, base);
    await expect(host1.obtainSubmission(input({ submitted: NOTHING }))).rejects.toBe(withPartial);
    expect(host1.lastRun()).toBe(partial);

    const noPartial = new HeadlessRunError(new Error('spawn ENOENT'), null);
    const host2 = createHeadlessHost(scriptedRunner([], noPartial).runner, base);
    await expect(host2.obtainSubmission(input({ submitted: NOTHING }))).rejects.toBe(noPartial);
    expect(host2.lastRun()).toStrictEqual(noRun());

    const plain = new Error('socket hang up');
    const host3 = createHeadlessHost(scriptedRunner([], plain).runner, base);
    await expect(host3.obtainSubmission(input({ submitted: NOTHING }))).rejects.toBe(plain);
    expect(host3.lastRun()).toStrictEqual(noRun());
  });
});
