// The output schema the headless host appends to the system prompt, and how it is measured. The
// host's follow-ups, params and submission are `headless-host.baseline.spec.ts`.

import { describe, expect, it, vi } from 'vitest';
import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import { CompletionVerifier } from '../../../src/change-requests/core/structured-contract/completion/verifier.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';

const SUBMIT = 'submit_design_review';

function turnWith(names: { name: string; isError?: boolean }[]): CapturedTurn {
  return {
    index: 1,
    textBytes: 0,
    startedAt: '2026-09-23T00:00:00Z',
    endedAt: '2026-09-23T00:00:00Z',
    toolCalls: names.map((call, i) => ({
      toolUseId: `t${String(i)}`,
      name: call.name,
      input: {},
      ...(call.isError !== undefined && { isError: call.isError }),
    })),
  };
}

// A runner that ends its turn once (or hits its deadline), asks `onTurnEnd`,
// and returns what it saw.
function runnerAsking(
  turns: CapturedTurn[],
  trigger: 'end_turn' | 'deadline' | 'turn_budget' = 'end_turn',
): {
  runner: IHeadlessAgentRunner;
  params: () => RunParams;
  said: () => (string | null)[];
} {
  let got: RunParams | undefined;
  const said: (string | null)[] = [];
  return {
    params: () => {
      if (got === undefined) throw new Error('never ran');
      return got;
    },
    said: () => said,
    runner: {
      async run(params): Promise<RunResult> {
        got = params;
        said.push((await params.onTurnEnd?.({ trigger, turns, finalText: 'Submitting.' })) ?? null);
        return { ...noRun(), turns, finalText: 'Submitting.', followUps: said.length };
      },
    },
  };
}

function input(submitted?: unknown): ObtainInput {
  return {
    spec: {
      contract: { serverName: 'design_review', submitTool: SUBMIT },
      activityRole: 'reviewer',
    },
    context: { activityType: 'design_review_l2' },
    gateContext: {},
    outputSchema: '## Output schema',
    session: {
      sessionTools: { serverName: 'design_review', tools: [] },
      tools: [],
      allowedTools: [],
      disallowedTools: [],
      state: { submitted: () => submitted, rejections: () => [] },
    },
  } as unknown as ObtainInput;
}

const base = { prompt: 'go', cwd: '/w', model: 'm', authMode: 'none' as const };

// pipeline-efficiency #6 — `promptBytes` missed the output schema the host
// appends to the system prompt (77.5 KB for the architect).
describe('the output schema the host appends', () => {
  it('is measured on the string sent, separator included', async () => {
    const fake = runnerAsking([turnWith([{ name: SUBMIT }])]);
    const host = createHeadlessHost(fake.runner, { ...base, systemPromptAppend: 'You review.' });
    expect(host.outputSchemaBytes()).toBeUndefined();

    await host.obtainSubmission(input({ verdict: 'ok' }));

    const sent = fake.params().systemPromptAppend ?? '';
    expect(sent).toBe('You review.\n\n## Output schema');
    expect(host.outputSchemaBytes()).toBe(
      Buffer.byteLength(sent, 'utf8') - Buffer.byteLength('You review.', 'utf8'),
    );
    expect(host.outputSchemaBytes()).toBe(18);
  });

  it('is the whole system prompt when there is no template', async () => {
    const fake = runnerAsking([turnWith([{ name: SUBMIT }])]);
    const host = createHeadlessHost(fake.runner, base);

    await host.obtainSubmission(input({ verdict: 'ok' }));

    expect(host.outputSchemaBytes()).toBe(Buffer.byteLength('## Output schema', 'utf8'));
  });
});

describe('independent completion-check allowances', () => {
  it('sends repo-check findings after another check spent its whole allowance', async () => {
    let submitted: unknown;
    const requested = input();
    requested.session.state.submitted = () => submitted;
    requested.spec.contract.ioCompletionChecks = [new RepoChecksPassCheck()];
    const answers: (string | null)[] = [];
    const verification = vi.fn().mockResolvedValue({
      checks: [
        {
          name: 'install',
          command: 'pnpm install',
          ok: false,
          exitCode: 1,
          outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE',
        },
      ],
    });
    let bound: number | undefined;
    const runner: IHeadlessAgentRunner = {
      async run(params) {
        bound = params.maxFollowUps;
        for (let n = 0; n < (bound ?? 0); n++) {
          if (n === 2) submitted = { summary: 'done' };
          const answer = await params.onTurnEnd?.({
            trigger: 'end_turn',
            turns: [],
            finalText: '',
          });
          answers.push(answer ?? null);
          if (answer == null) break;
        }
        return { ...noRun(), followUps: answers.filter((answer) => answer !== null).length };
      },
    };
    await createHeadlessHost(
      runner,
      base,
      undefined,
      { verification },
      {
        maxRejectedSubmits: 14,
        maxFollowUps: 2,
      },
    ).obtainSubmission(requested);
    expect(bound).toBe(6);
    expect(answers.slice(0, 2).every((answer) => answer?.includes('without calling'))).toBe(true);
    expect(
      answers
        .slice(2, 4)
        .every((answer) => answer?.includes('repository checks have unresolved evidence')),
    ).toBe(true);
    expect(answers[4]).toBeNull();
    // The per-command bound, and the verifier's abort so an expired run stops its commands (early-lint 1.4).
    expect(verification).toHaveBeenCalledWith(
      defaultHeadlessRunCaps().completionIoTimeoutMs,
      expect.any(AbortSignal),
    );
  });

  it('derives the runner ceiling from check declarations, including panel checks', async () => {
    const requested = input({ summary: 'done' });
    requested.spec.contract.completionChecks = [
      {
        id: 'panel-member-check',
        followUpBound: (limits) => limits.maxFollowUps + 1,
        check: () => null,
      },
    ];
    const fake = runnerAsking([]);
    await createHeadlessHost(fake.runner, base, undefined, undefined, {
      maxRejectedSubmits: 14,
      maxFollowUps: 2,
    }).obtainSubmission(requested);
    expect(fake.params().maxFollowUps).toBe(7);
  });

  it('uses the concrete frozen timeout and soft-turn share', async () => {
    const requested = input({ summary: 'done' });
    const caps = { ...defaultHeadlessRunCaps(), completionIoTimeoutMs: 5, softTurnCapShare: 0.5 };
    const fake = runnerAsking([]);
    await createHeadlessHost(
      fake.runner,
      { ...base, maxTurns: 20 },
      undefined,
      undefined,
      caps,
    ).obtainSubmission(requested);
    expect(fake.params().softMaxTurns).toBe(10);
    vi.useFakeTimers();
    try {
      const verifier = new CompletionVerifier({
        activity: {
          ioChecks: [
            {
              id: 'slow-check',
              check: () =>
                new Promise<null>((resolve) => {
                  setTimeout(() => {
                    resolve(null);
                  }, 1000);
                }),
            },
          ],
        },
      });
      const unavailable = vi.fn();
      const checking = verifier.finding(
        {
          trigger: 'end_turn',
          activityType: 'developer',
          submitTool: 'submit',
          submitted: {},
          rejections: [],
          submits: { attempts: 1, rejected: 0 },
          finalText: '',
          gateContext: {},
          followUpsSent: [],
          run: { stepParameters: {}, priorOutputs: {} },
          limits: caps,
        },
        { verification: vi.fn() },
        unavailable,
      );
      await vi.advanceTimersByTimeAsync(5);
      expect(await checking).toBeNull();
      expect(unavailable).toHaveBeenCalledWith({
        checkId: 'slow-check',
        reason: 'timed out after 5 ms',
      });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
