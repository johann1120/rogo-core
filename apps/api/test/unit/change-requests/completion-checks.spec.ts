// _plans/headless-completion-checks.md Phases 1, 6, 7 — the checks that decide
// a headless run is finished, the layers they come in (base → role → activity),
// their triggers (end of turn, deadline) and kinds (pure, I/O), and the verifier
// that picks the one finding the model is told about.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import {
  NO_SUBMITS,
  type SubmitEvidence,
} from '../../../src/change-requests/core/domain/submit-evidence.js';
import type { VerificationResult } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  type AsyncCompletionCheck,
  type CompletionCheck,
  type CompletionContext,
  CompletionVerifier,
  type CompletionWorkspace,
  LastSubmitAcceptedCheck,
  SubmitBeforeDeadlineCheck,
  SubmitBeforeTurnCapCheck,
  SubmitCalledCheck,
  type UnavailableCheck,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { getLogger } from '../../../src/logger.js';

const SUBMIT = 'submit_design_review';

function ctx(overrides: Partial<CompletionContext> = {}): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'design_review_l2',
    submitTool: SUBMIT,
    submitted: undefined,
    rejections: [],
    submits: NO_SUBMITS,
    finalText: 'Submitting the L2 review.',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
    ...overrides,
  };
}

const refused = (lastRejection?: string): SubmitEvidence => ({
  attempts: 2,
  rejected: 2,
  ...(lastRejection !== undefined && { lastRejection }),
});

describe('SubmitCalledCheck', () => {
  const check = new SubmitCalledCheck();

  it('finds a run that ended its turn without calling the submit tool', () => {
    const finding = check.check(ctx());
    expect(finding?.checkId).toBe('submit-called');
    expect(finding?.message).toContain(`Call \`${SUBMIT}\` now`);
    expect(finding?.message).toContain('Do not re-read files.');
  });

  it('passes a run that called it, refused or not', () => {
    expect(check.check(ctx({ submits: refused() }))).toBeNull();
    expect(check.check(ctx({ submits: { attempts: 1, rejected: 0 }, submitted: {} }))).toBeNull();
  });

  // design-review-convergence 1.4: the accepted payload is the proof, even when
  // the captured calls show no submit the evidence could read.
  it('passes a run whose submission was accepted, whatever the evidence counted', () => {
    expect(check.check(ctx({ submits: NO_SUBMITS, submitted: { verdict: 'ok' } }))).toBeNull();
  });
});

describe('LastSubmitAcceptedCheck', () => {
  const check = new LastSubmitAcceptedCheck();

  it('finds a refused submit the run stopped on, and repeats the refusal', () => {
    const finding = check.check(ctx({ submits: refused('rows: expected array, received string') }));
    expect(finding?.checkId).toBe('last-submit-accepted');
    expect(finding?.message).toContain('rows: expected array, received string');
    expect(finding?.message).toContain('Fix exactly that');
  });

  it('caps the repeated refusal at 2000 characters', () => {
    const finding = check.check(ctx({ submits: refused('x'.repeat(5000)) }));
    expect(finding?.message.length).toBeLessThan(2200);
  });

  it('still says it was rejected when the refusal text did not survive', () => {
    expect(check.check(ctx({ submits: refused() }))?.message).toContain('was rejected');
  });

  it('passes an accepted submission and a run that never submitted (that is the other check)', () => {
    expect(check.check(ctx({ submits: refused(), submitted: { verdict: 'ok' } }))).toBeNull();
    expect(check.check(ctx())).toBeNull();
  });
});

// A check that always finds something.
function always(id: string): CompletionCheck {
  return { id, check: () => ({ checkId: id, message: `fix ${id}` }) };
}

describe('CompletionVerifier', () => {
  it('is satisfied by an accepted submission with no contract checks', () => {
    const verifier = new CompletionVerifier();
    expect(
      verifier.firstFinding(ctx({ submits: { attempts: 1, rejected: 0 }, submitted: {} })),
    ).toBeNull();
  });

  it('runs the base checks before the contract’s own', () => {
    const verifier = new CompletionVerifier({ activity: { checks: [always('contract.rule')] } });
    expect(verifier.firstFinding(ctx())?.checkId).toBe('submit-called');
  });

  it('reaches the contract’s checks once the base set passes, in registration order', () => {
    const verifier = new CompletionVerifier({
      activity: { checks: [always('contract.first'), always('contract.second')] },
    });
    const done = ctx({ submits: { attempts: 1, rejected: 0 }, submitted: {} });
    expect(verifier.firstFinding(done)).toEqual({
      checkId: 'contract.first',
      message: 'fix contract.first',
    });
  });

  it('hands a contract check the gate context it was built with', () => {
    const seen: unknown[] = [];
    const verifier = new CompletionVerifier<unknown, { blocking: string[] }>({
      activity: {
        checks: [
          {
            id: 'reads.gate',
            check: (c) => {
              seen.push(c.gateContext.blocking);
              return null;
            },
          },
        ],
      },
    });
    verifier.firstFinding({
      ...ctx({ submits: { attempts: 1, rejected: 0 }, submitted: {} }),
      gateContext: { blocking: ['rule.a'] },
    });
    expect(seen).toEqual([['rule.a']]);
  });
});

const DONE = { submits: { attempts: 1, rejected: 0 }, submitted: {} } as const;

describe('SubmitBeforeDeadlineCheck', () => {
  const check = new SubmitBeforeDeadlineCheck();

  it('is asked at the deadline only', () => {
    expect(check.triggers).toEqual(['deadline']);
  });

  it('tells a run with nothing accepted to submit what it has', () => {
    const finding = check.check(ctx({ trigger: 'deadline' }));
    expect(finding?.checkId).toBe('submit-before-deadline');
    expect(finding?.message).toContain(`Call \`${SUBMIT}\` now`);
  });

  it('passes a run whose submission was accepted', () => {
    expect(check.check(ctx({ trigger: 'deadline', ...DONE }))).toBeNull();
  });
});

describe('CompletionVerifier — layers (Phase 6)', () => {
  const roles = { reviewer: { checks: [always('role.reviewer')] } };

  it('runs base → role → activity', () => {
    const verifier = new CompletionVerifier({
      role: 'reviewer',
      roles,
      activity: { checks: [always('activity.rule')] },
    });
    expect(verifier.firstFinding(ctx())?.checkId).toBe('submit-called');
    expect(verifier.firstFinding(ctx(DONE))?.checkId).toBe('role.reviewer');
  });

  it('gives a role’s checks to that role only', () => {
    const verifier = new CompletionVerifier({
      role: 'planner',
      roles,
      activity: { checks: [always('activity.rule')] },
    });
    expect(verifier.firstFinding(ctx(DONE))?.checkId).toBe('activity.rule');
  });

  it('ships no role checks yet — a role with none adds nothing', () => {
    expect(new CompletionVerifier({ role: 'reviewer' }).firstFinding(ctx(DONE))).toBeNull();
  });
});

describe('CompletionVerifier — triggers (Phase 7)', () => {
  it('asks only the checks declared for the trigger', () => {
    const verifier = new CompletionVerifier();
    // At the deadline the end-of-turn wording ("You ended your turn") is wrong.
    expect(verifier.firstFinding(ctx({ trigger: 'deadline' }))?.checkId).toBe(
      'submit-before-deadline',
    );
    expect(verifier.firstFinding(ctx())?.checkId).toBe('submit-called');
  });

  it('asks nothing at the deadline once a submission is accepted', () => {
    expect(new CompletionVerifier().firstFinding(ctx({ trigger: 'deadline', ...DONE }))).toBeNull();
  });
});

const workspace: CompletionWorkspace = {
  verification: () => Promise.resolve({ packageManager: 'pnpm', checks: [] } as VerificationResult),
};

function io(
  id: string,
  outcome: 'finds' | 'passes' | 'throws' | 'hangs',
  timeoutMs?: number,
): AsyncCompletionCheck {
  return {
    id,
    ...(timeoutMs !== undefined && { timeoutMs }),
    check: () => {
      if (outcome === 'finds') return Promise.resolve({ checkId: id, message: `fix ${id}` });
      if (outcome === 'passes') return Promise.resolve(null);
      if (outcome === 'throws') return Promise.reject(new Error('lint binary missing'));
      return new Promise<never>(() => {
        // Never settles: the check hangs.
      });
    },
  };
}

describe('CompletionVerifier — I/O checks (Phase 7)', () => {
  it('runs them once every pure check passes', async () => {
    const verifier = new CompletionVerifier({ activity: { ioChecks: [io('io.lint', 'finds')] } });
    expect((await verifier.finding(ctx(), workspace))?.checkId).toBe('submit-called');
    expect((await verifier.finding(ctx(DONE), workspace))?.checkId).toBe('io.lint');
  });

  it('runs the role’s before the activity’s', async () => {
    const verifier = new CompletionVerifier({
      role: 'coder',
      roles: { coder: { ioChecks: [io('role.io', 'finds')] } },
      activity: { ioChecks: [io('activity.io', 'finds')] },
    });
    expect((await verifier.finding(ctx(DONE), workspace))?.checkId).toBe('role.io');
  });

  it('never runs them at the deadline, nor without a workspace', async () => {
    const verifier = new CompletionVerifier({ activity: { ioChecks: [io('io.lint', 'finds')] } });
    expect(await verifier.finding(ctx({ trigger: 'deadline', ...DONE }), workspace)).toBeNull();
    expect(await verifier.finding(ctx(DONE))).toBeNull();
  });

  it('reports a check that throws or times out as unavailable — never to the model', async () => {
    const unavailable: UnavailableCheck[] = [];
    const verifier = new CompletionVerifier({
      activity: {
        ioChecks: [io('io.throws', 'throws'), io('io.hangs', 'hangs', 20), io('io.ok', 'passes')],
      },
    });
    expect(
      await verifier.finding(ctx(DONE), workspace, (u) => {
        unavailable.push(u);
      }),
    ).toBeNull();
    expect(unavailable).toEqual([
      { checkId: 'io.throws', reason: 'lint binary missing' },
      { checkId: 'io.hangs', reason: 'timed out after 20 ms' },
    ]);
  });

  // 6.6: the bound is `withTimeout`'s. The check's signal is aborted before the verifier answers,
  // so what the check records of a cancelled call is in place by then; its failure after that is
  // late and dropped, never an unhandled rejection.
  it('aborts a timed-out check before it answers unavailable, and drops its late failure', async () => {
    const heard: string[] = [];
    const unavailable: UnavailableCheck[] = [];
    const listens: AsyncCompletionCheck = {
      id: 'io.listens',
      timeoutMs: 20,
      check: (_ctx, _workspace, signal) =>
        new Promise<never>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              heard.push((signal.reason as Error).message);
              reject(new Error('cancelled by the verifier'));
            },
            { once: true },
          );
        }),
    };
    const verifier = new CompletionVerifier({ activity: { ioChecks: [listens] } });
    expect(
      await verifier.finding(ctx(DONE), workspace, (u) => {
        unavailable.push(u);
      }),
    ).toBeNull();
    expect(heard).toEqual(['timed out after 20 ms']);
    expect(unavailable).toEqual([{ checkId: 'io.listens', reason: 'timed out after 20 ms' }]);
  });

  it('runs a check with no bound (`null`) until it settles', async () => {
    const verifier = new CompletionVerifier({
      activity: {
        ioChecks: [
          {
            id: 'io.slow',
            timeoutMs: null,
            check: () =>
              new Promise((resolve) => {
                setTimeout(() => {
                  resolve({ checkId: 'io.slow', message: 'fix io.slow' });
                }, 30);
              }),
          },
        ],
      },
    });
    expect((await verifier.finding(ctx(DONE), workspace))?.checkId).toBe('io.slow');
  });
});

describe('SubmitBeforeTurnCapCheck', () => {
  const check = new SubmitBeforeTurnCapCheck();

  it('is asked at the turn budget only, and tells an undelivered run to submit', () => {
    expect(check.triggers).toEqual(['turn_budget']);
    const finding = check.check(ctx({ trigger: 'turn_budget' }));
    expect(finding?.checkId).toBe('submit-before-turn-cap');
    expect(finding?.message).toContain(`Call \`${SUBMIT}\` now`);
    expect(check.check(ctx({ trigger: 'turn_budget', ...DONE }))).toBeNull();
  });

  it('is the one base check the verifier asks at the turn budget', () => {
    expect(new CompletionVerifier().firstFinding(ctx({ trigger: 'turn_budget' }))?.checkId).toBe(
      'submit-before-turn-cap',
    );
  });
});

// run-logging 6.2 / 6.3 — each check that ran is a `completion.check.ran` line (a pure check at
// debug, an I/O check at info) with its verdict and duration; a thrown I/O check keeps its error;
// a lookup of kept checks that throws is a warning; the repository's checks log each command's
// exit code and a failing command's output tail.
function ranLines(spy: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return spy.mock.calls
    .filter(([, msg]) => msg === 'completion.check.ran')
    .map(([fields]) => fields as Record<string, unknown>);
}

describe('CompletionVerifier — its log lines', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a pure check is a debug line with its verdict and duration', () => {
    const debug = vi.spyOn(getLogger(), 'debug');
    new CompletionVerifier().firstFinding(ctx());
    expect(ranLines(debug)[0]).toMatchObject({
      check: 'submit-called',
      kind: 'pure',
      trigger: 'end_turn',
      verdict: 'finding',
      durationMs: expect.any(Number) as unknown,
    });
  });

  it('an I/O check is an info line; one that throws keeps its error', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    const verifier = new CompletionVerifier({
      activity: { ioChecks: [io('io.throws', 'throws'), io('io.lint', 'finds')] },
    });
    await verifier.finding(ctx(DONE), workspace);
    const [thrown, found] = ranLines(info);
    expect(thrown).toMatchObject({
      check: 'io.throws',
      kind: 'io',
      verdict: 'unavailable',
      reason: 'lint binary missing',
    });
    expect((thrown as { err?: Error } | undefined)?.err?.message).toBe('lint binary missing');
    expect(found).toMatchObject({ check: 'io.lint', kind: 'io', verdict: 'finding' });
  });

  it('a timed-out check carries no error; a check’s own timeout error is its failure', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    const ownTimeout = Object.assign(new Error('registry timed out'), { name: 'TimeoutError' });
    const verifier = new CompletionVerifier({
      activity: {
        ioChecks: [
          io('io.hangs', 'hangs', 20),
          { id: 'io.own', check: () => Promise.reject(ownTimeout) },
        ],
      },
    });
    await verifier.finding(ctx(DONE), workspace);
    const [hung, own] = ranLines(info);
    expect(hung).toMatchObject({ check: 'io.hangs', reason: 'timed out after 20 ms' });
    expect(hung).not.toHaveProperty('err');
    expect(own).toMatchObject({ check: 'io.own', reason: 'registry timed out', err: ownTimeout });
  });

  it('the repository checks: a failing command logs its exit code and output tail', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    const failing: CompletionWorkspace = {
      verification: () =>
        Promise.resolve({
          packageManager: 'pnpm',
          checks: [
            { name: 'lint', command: 'pnpm lint', exitCode: 0, ok: true, outputTail: '' },
            {
              name: 'typecheck',
              command: 'pnpm typecheck',
              exitCode: 2,
              ok: false,
              outputTail: 'src/a.ts(1,1): error TS2322',
            },
          ],
        }),
    };
    const finding = await new RepoChecksPassCheck().check(ctx(DONE), failing);
    expect(finding?.checkId).toBe('developer.repo-checks-pass');
    const fields = info.mock.calls.find(([, msg]) => msg === 'developer.repo_checks.ran')?.[0];
    expect(fields).toMatchObject({
      outcome: 'failed',
      durationMs: expect.any(Number) as unknown,
      checks: [
        { command: 'pnpm lint', exitCode: 0, ok: true },
        {
          command: 'pnpm typecheck',
          exitCode: 2,
          ok: false,
          evidence: 'src/a.ts(1,1): error TS2322',
        },
      ],
    });
  });
});
