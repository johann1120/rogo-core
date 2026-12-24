import type { ValidationRecord } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  IHeadlessAgentRunner,
  RunResult,
  TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import {
  SELF_REVIEW_CHECK_ID,
  unreportedWorkMessage,
  WORK_REPORTED_CHECK_ID,
  withSelfReviewAsked,
  withWorkBinding,
} from '../../../src/change-requests/core/structured-contract/completion/self-review.js';
import type {
  AsyncCompletionCheck,
  CompletionWorkspace,
  ObtainInput,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { READY_FOR_REVIEW_CHECK_ID } from '../../../src/change-requests/core/structured-contract/index.js';
import { emptyValidationRecord } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

const SERVER = 'developer';
const SUBMIT = 'submit_file_changes';
const WIRE = `mcp__${SERVER}__${SUBMIT}`;
const ASK = 'Look at your work once more.';
const FIRST = { summary: 'first report' };
const SECOND = { summary: 'report after the second look' };
const AT = '2026-12-23T00:00:00.000Z';

interface Run {
  submitted: unknown;
  record: ValidationRecord | undefined;
  tree: string | null;
  checked: string[];
}

function accepted(run: Run, payload: unknown, tree: string | null): void {
  run.submitted = payload;
  run.tree = tree;
  run.record = withWorkBinding(
    run.record ?? emptyValidationRecord(null),
    { digest: payloadDigest(payload), tree },
    AT,
  );
}

function newRun(): Run {
  return { submitted: undefined, record: undefined, tree: 'tree-a', checked: [] };
}

function input(run: Run, over: { selfReview?: false } = {}): ObtainInput {
  const repoChecks: AsyncCompletionCheck = {
    id: 'repo-checks',
    check: () => {
      run.checked.push(run.tree ?? 'unreadable');
      return Promise.resolve(null);
    },
  };
  return {
    spec: {
      contract: {
        serverName: SERVER,
        submitTool: SUBMIT,
        reviewProtocol: {
          side: 'doer',
          anchorKinds: ['file'],
          contextOf: (): undefined => void 0,
          repliesOf: () => [],
          decisionsOf: () => [],
          whatChanged: () => [],
        },
        readyForReview: false,
        ...(over.selfReview !== false && { selfReview: { ask: ASK } }),
        ioCompletionChecks: [repoChecks],
      },
      activityRole: 'developer',
    },
    context: { activityType: 'developer', stepParameters: {}, priorOutputs: {} },
    gateContext: {},
    outputSchema: '## Output schema',
    session: {
      sessionTools: { serverName: SERVER, tools: [] },
      tools: [],
      allowedTools: [WIRE],
      disallowedTools: [],
      state: {
        submitted: () => run.submitted,
        rejections: () => [],
        validationRecord: () => run.record,
        recordValidationRecord: (record: ValidationRecord) => {
          run.record = record;
        },
      },
    },
  } as unknown as ObtainInput;
}

function turnOf(names: string[]): CapturedTurn {
  return {
    index: 1,
    textBytes: 0,
    startedAt: AT,
    endedAt: AT,
    toolCalls: names.map((name, i) => ({
      toolUseId: `t${String(i)}`,
      name,
      input: {},
      isError: false,
    })),
  };
}

const endTurn = (names: string[] = []): TurnEndSnapshot => ({
  trigger: 'end_turn',
  turns: [turnOf(names)],
  finalText: 'Done.',
});

function runnerOf(steps: readonly (() => void)[]): {
  runner: IHeadlessAgentRunner;
  answers: (string | null)[];
} {
  const answers: (string | null)[] = [];
  return {
    answers,
    runner: {
      async run(params): Promise<RunResult> {
        let followUps = 0;
        for (const before of steps) {
          before();
          if (followUps >= (params.maxFollowUps ?? 0)) break;
          const answer = (await params.onTurnEnd?.(endTurn([WIRE]))) ?? null;
          answers.push(answer);
          if (answer === null) break;
          followUps += 1;
        }
        return { ...noRun(), followUps };
      },
    },
  };
}

const base = { prompt: 'go', cwd: '/w', model: 'm', authMode: 'none' as const };

function workspaceOf(run: Run): CompletionWorkspace {
  return { workTree: () => Promise.resolve(run.tree) } as unknown as CompletionWorkspace;
}

async function drive(run: Run, steps: readonly (() => void)[], request = input(run)) {
  const fake = runnerOf(steps);
  const host = createHeadlessHost(fake.runner, base, undefined, workspaceOf(run));
  await host.obtainSubmission(request);
  return { answers: fake.answers, sent: host.lastRun().followUpChecks ?? [] };
}

describe('the self-review turn in the headless host', () => {
  it('asks once after the first accepted submit, in the same session, and ends on no edits', async () => {
    const run = newRun();
    const { answers, sent } = await drive(run, [
      () => {
        accepted(run, FIRST, 'tree-a');
      },
      vi.fn(),
    ]);

    expect(answers[0]).toContain(ASK);
    expect(answers[0]).toContain(`call \`${WIRE}\` again`);
    expect(answers[0]).not.toContain('Are you ready to be reviewed');
    expect(answers[1]).toBeNull();
    expect(sent).toStrictEqual([SELF_REVIEW_CHECK_ID]);
    expect(sent).not.toContain(READY_FOR_REVIEW_CHECK_ID);
    expect(run.record?.selfReview?.askedAt).toBeDefined();
    expect(run.submitted).toBe(FIRST);
  });

  it('runs the repository checks only after the turn, on the final tree', async () => {
    const run = newRun();
    await drive(run, [
      () => {
        accepted(run, FIRST, 'tree-a');
      },
      () => {
        accepted(run, SECOND, 'tree-b');
      },
    ]);
    expect(run.checked).toStrictEqual(['tree-b']);
  });

  it('accepts a corrected defect as a replacement and does not ask again', async () => {
    const run = newRun();
    const { answers, sent } = await drive(run, [
      () => {
        accepted(run, FIRST, 'tree-a');
      },
      () => {
        accepted(run, SECOND, 'tree-b');
      },
      vi.fn(),
    ]);
    expect(answers).toHaveLength(2);
    expect(answers[1]).toBeNull();
    expect(sent).toStrictEqual([SELF_REVIEW_CHECK_ID]);
    expect(run.submitted).toBe(SECOND);
  });

  it('holds an edit with no accepted replacement until it is reported', async () => {
    const run = newRun();
    const { answers, sent } = await drive(run, [
      () => {
        accepted(run, FIRST, 'tree-a');
      },
      () => {
        run.tree = 'tree-b';
      },
      () => {
        accepted(run, SECOND, 'tree-b');
      },
    ]);
    expect(answers[1]).toBe(unreportedWorkMessage(WIRE));
    expect(answers[2]).toBeNull();
    expect(sent).toStrictEqual([SELF_REVIEW_CHECK_ID, WORK_REPORTED_CHECK_ID]);
    expect(run.checked).toStrictEqual(['tree-b']);
  });

  it('after a restart past the turn, does not ask again and still holds an unreported edit', async () => {
    const run = newRun();
    accepted(run, FIRST, 'tree-a');
    run.record = withSelfReviewAsked(run.record ?? emptyValidationRecord(null), AT);
    run.tree = 'tree-b';
    const { answers } = await drive(run, [
      vi.fn(),
      () => {
        accepted(run, SECOND, 'tree-b');
      },
    ]);
    expect(answers[0]).toBe(unreportedWorkMessage(WIRE));
    expect(answers[1]).toBeNull();
  });

  it('after a restart before the turn, asks it when the run is driven again', async () => {
    const run = newRun();
    accepted(run, FIRST, 'tree-a');
    const { answers } = await drive(run, [vi.fn(), vi.fn()]);
    expect(answers[0]).toContain(ASK);
    expect(answers[1]).toBeNull();
  });

  it('asks nothing of an accepted submit that has no binding', async () => {
    const run = newRun();
    run.submitted = FIRST;
    const { answers } = await drive(run, [vi.fn()]);
    expect(answers).toStrictEqual([null]);
  });

  it('asks nothing where the contract declares no self-review', async () => {
    const run = newRun();
    const { answers } = await drive(
      run,
      [
        () => {
          accepted(run, FIRST, 'tree-a');
        },
      ],
      input(run, { selfReview: false }),
    );
    expect(answers).toStrictEqual([null]);
  });
});
