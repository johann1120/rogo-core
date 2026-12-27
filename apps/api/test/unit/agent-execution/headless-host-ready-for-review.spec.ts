// design-review-convergence 8.8 — the headless host asks the "ready for review?" turn: once, after
// the first accepted submit, at the end of a turn, never beside Phase 1's `submit-called` nudge,
// and as one follow-up the runner's bound makes room for, so the change request's own bound on
// "you are not finished" follow-ups stays what it froze.

import { describe, expect, it } from 'vitest';
import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
  TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  followUpBound,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type {
  CompletionCheck,
  CompletionContext,
  ObtainInput,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { READY_FOR_REVIEW_CHECK_ID } from '../../../src/change-requests/core/structured-contract/index.js';

const SERVER = 'release_plan';
const SUBMIT = 'submit_release_plan';
const WIRE = `mcp__${SERVER}__${SUBMIT}`;
const NOTHING: unknown = void 0;

const PAYLOAD = {
  documentConformance: [
    {
      documentId: 'checklists.side-effects',
      status: 'holds',
      items: [{ n: 1, status: 'holds', locator: 'P1' }],
    },
  ],
  replies: [{ threadId: 'T1', kind: 'fixed', anchor: 'P1.S2' }],
};

function turnOf(names: string[], rejected = false): CapturedTurn {
  return {
    index: 1,
    textBytes: 0,
    startedAt: '2026-10-15T00:00:00Z',
    endedAt: '2026-10-15T00:00:00Z',
    toolCalls: names.map((name, i) => ({
      toolUseId: `t${String(i)}`,
      name,
      input: {},
      isError: rejected,
      ...(rejected && { resultSummary: 'refused' }),
    })),
  };
}

interface Draft {
  submitted: unknown;
}

// A doer contract as the turn reads it: it answers obligations (a past payload's `replies` to the
// retired review threads are asked about by nothing, obligation-list-review-and-scoped-revision 5.4).
function input(
  draft: Draft,
  over: { readyForReview?: false; checks?: CompletionCheck[] } = {},
): ObtainInput {
  return {
    spec: {
      contract: {
        serverName: SERVER,
        submitTool: SUBMIT,
        answersObligations: {
          answersOf: (payload: typeof PAYLOAD) => payload.documentConformance,
          contextOf: () => ({}),
        },
        reviewProtocol: {
          side: 'doer',
          anchorKinds: ['phase', 'step'],
          contextOf: (): undefined => void 0,
          repliesOf: (payload: typeof PAYLOAD) => payload.replies,
          decisionsOf: () => [],
          whatChanged: () => [],
        },
        ...(over.readyForReview !== undefined && { readyForReview: over.readyForReview }),
        ...(over.checks !== undefined && { completionChecks: over.checks }),
      },
      activityRole: 'planner',
    },
    context: {
      activityType: 'release_planner',
      stepParameters: { assuranceLevel: 2 },
      priorOutputs: {},
    },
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

interface Step {
  readonly snapshot: TurnEndSnapshot;
  readonly before?: () => void;
}

const endTurn = (names: string[], rejected = false): TurnEndSnapshot => ({
  trigger: 'end_turn',
  turns: [turnOf(names, rejected)],
  finalText: 'Done.',
});

// A runner that keeps `maxFollowUps` the way the ACP runner does: an end-of-turn follow-up is
// asked only while one can still be sent, and a null ends the run.
function boundedRunner(steps: readonly Step[]): {
  runner: IHeadlessAgentRunner;
  params: () => RunParams;
  answers: (string | null)[];
} {
  let got: RunParams | undefined;
  const answers: (string | null)[] = [];
  return {
    answers,
    params: () => {
      if (got === undefined) throw new Error('never ran');
      return got;
    },
    runner: {
      async run(params): Promise<RunResult> {
        got = params;
        let followUps = 0;
        for (const step of steps) {
          step.before?.();
          if (step.snapshot.trigger === 'end_turn' && followUps >= (params.maxFollowUps ?? 0))
            break;
          const answer = (await params.onTurnEnd?.(step.snapshot)) ?? null;
          answers.push(answer);
          if (answer === null) break;
          if (step.snapshot.trigger === 'end_turn') followUps += 1;
        }
        return { ...noRun(), followUps };
      },
    },
  };
}

import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';

const base = { prompt: 'go', cwd: '/w', model: 'm', authMode: 'none' as const };

describe('the ready-for-review turn in the headless host', () => {
  it('passes the verified frozen gate to the ready-for-review check', async () => {
    const definition = await gateDefinitionFixture();
    const opening = definition.cr.steps.find((step) => step.id === 'default-cr-7');
    const gate = definition.cr.steps.find((step) => step.id === 'default-cr-8');
    if (opening === undefined || gate?.kind !== 'gate_cycle') throw new Error('missing plan gate');
    opening.id = 'recorded-plan';
    gate.id = 'recorded-plan-review';
    gate.config.validatorsByLevel = {
      1: ['plan_review_l1'],
      2: ['plan_review_l3'],
      3: ['plan_review_l3'],
    };
    const draft: Draft = { submitted: PAYLOAD };
    const request = input(draft);
    request.definition = definition;
    Object.assign(request.context, { stepKey: 'recorded-plan--release_planner/cycle-1' });
    const fake = boundedRunner([{ snapshot: endTurn([WIRE]) }]);
    await createHeadlessHost(fake.runner, base).obtainSubmission(request);
    expect(fake.answers[0]).toContain('`plan_review_l3`');
    expect(fake.answers[0]).not.toContain('`plan_review_l2`');
  });

  it('fires once, after the first accepted submit — never with the submit-called nudge', async () => {
    const draft: Draft = { submitted: NOTHING };
    const fake = boundedRunner([
      // No submit yet: the submit-called nudge, not the turn.
      { snapshot: endTurn(['Read']) },
      // Accepted: the turn.
      {
        snapshot: endTurn([WIRE]),
        before: () => {
          draft.submitted = PAYLOAD;
        },
      },
      // The resubmission came in: nothing more — the turn is asked once.
      { snapshot: endTurn([WIRE]) },
    ]);
    const host = createHeadlessHost(fake.runner, base);
    await host.obtainSubmission(input(draft));

    expect(fake.answers[0]).toContain('You ended your turn without calling');
    expect(fake.answers[0]).not.toContain('ready to be reviewed');
    expect(fake.answers[1]).toContain(
      'This goes to review next: `plan_review_l2` will check items `checklists.side-effects#1`.',
    );
    expect(fake.answers[1]).toContain('Are you ready to be reviewed on this?');
    expect(fake.answers[1]).not.toContain('You ended your turn without calling');
    expect(fake.answers[2]).toBeNull();
    expect(host.lastRun().followUpChecks).toStrictEqual([
      'submit-called',
      READY_FOR_REVIEW_CHECK_ID,
    ]);
  });

  it('hands every check the ids it already sent, and what the run was told', async () => {
    const seen: CompletionContext[] = [];
    const recorder: CompletionCheck = {
      id: 'recorder',
      check: (ctx) => {
        seen.push(ctx);
        return null;
      },
    };
    const draft: Draft = { submitted: PAYLOAD };
    const fake = boundedRunner([{ snapshot: endTurn([WIRE]) }, { snapshot: endTurn([WIRE]) }]);
    await createHeadlessHost(fake.runner, base).obtainSubmission(
      input(draft, { checks: [recorder] }),
    );

    expect(seen.map((ctx) => ctx.followUpsSent)).toStrictEqual([[], [READY_FOR_REVIEW_CHECK_ID]]);
    expect(seen[0]?.run).toStrictEqual({
      canAskPerson: false,
      stepParameters: { assuranceLevel: 2 },
      priorOutputs: {},
    });
  });

  it('counts as one follow-up, and the runner’s bound makes room for it', async () => {
    const fake = boundedRunner([]);
    await createHeadlessHost(fake.runner, base).obtainSubmission(input({ submitted: PAYLOAD }));
    expect(fake.params().maxFollowUps).toBe(11);

    const off = boundedRunner([]);
    await createHeadlessHost(off.runner, base).obtainSubmission(
      input({ submitted: PAYLOAD }, { readyForReview: false }),
    );
    expect(off.params().maxFollowUps).toBe(10);

    const capped = boundedRunner([]);
    await createHeadlessHost(capped.runner, base, undefined, undefined, {
      maxRejectedSubmits: 14,
      maxFollowUps: 1,
    }).obtainSubmission(input({ submitted: PAYLOAD }));
    expect(capped.params().maxFollowUps).toBe(3);

    expect(followUpBound([3, 1])).toBe(4);
    expect(followUpBound([3])).toBe(3);
    // 0 means no follow-up at all — the turn included.
    expect(followUpBound([0, 0])).toBe(0);
  });

  it('keeps every other end-of-turn follow-up within the change request’s bound', async () => {
    // Never accepted: four refused submits in a row. The CR froze 3 follow-ups; the ready turn's
    // extra slot must not become a fourth "fix it" nudge.
    const draft: Draft = { submitted: NOTHING };
    const refused = { snapshot: endTurn([WIRE], true) };
    const fake = boundedRunner([refused, refused, refused, refused, refused, refused]);
    const host = createHeadlessHost(fake.runner, base);
    await host.obtainSubmission(input(draft));

    expect(fake.params().maxFollowUps).toBe(11);
    expect(fake.answers.slice(0, 5).every((answer) => answer?.includes('was rejected'))).toBe(true);
    expect(fake.answers[5]).toBeNull();
    expect(host.lastRun().followUpChecks).toStrictEqual([
      'last-submit-accepted',
      'last-submit-accepted',
      'last-submit-accepted',
      'last-submit-accepted',
      'last-submit-accepted',
    ]);
  });

  it('still asks the turn after the bound’s other follow-ups were spent', async () => {
    const draft: Draft = { submitted: NOTHING };
    const refused = { snapshot: endTurn([WIRE], true) };
    const fake = boundedRunner([
      refused,
      refused,
      refused,
      {
        snapshot: endTurn([WIRE]),
        before: () => {
          draft.submitted = PAYLOAD;
        },
      },
    ]);
    const host = createHeadlessHost(fake.runner, base);
    await host.obtainSubmission(input(draft));

    expect(fake.answers[3]).toContain('Are you ready to be reviewed on this?');
    expect(host.lastRun().followUpChecks).toStrictEqual([
      'last-submit-accepted',
      'last-submit-accepted',
      'last-submit-accepted',
      READY_FOR_REVIEW_CHECK_ID,
    ]);
  });
});
