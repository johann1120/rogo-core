import type { CompletionAssessment } from '@rogo/api-schemas';
import { vi } from 'vitest';
// _plans/headless-completion-checks.md Phase 8 — the developer's repo checks
// run before its session closes, and a failure is the next prompt of the run
// that wrote the code instead of a `local_verification` rejection after it.

import { afterEach, describe, expect, it } from 'vitest';

import {
  RepoChecksPassCheck,
  scopeCompletionCheck,
} from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { assessCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-assessment.js';
import { completionBindingOf } from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { NO_SUBMITS } from '../../../src/change-requests/core/domain/submit-evidence.js';
import {
  type IVerificationRunner,
  registerVerificationRunner,
  resetVerificationRunner,
  type VerificationCheck,
  type VerificationResult,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type {
  CompletionContext,
  CompletionWorkspace,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';

const ctx: CompletionContext = {
  trigger: 'end_turn',
  activityType: 'developer',
  submitTool: 'submit_file_changes',
  submitted: {},
  rejections: [],
  submits: NO_SUBMITS,
  finalText: '',
  gateContext: {},
  followUpsSent: [],
  run: { stepParameters: {}, priorOutputs: {} },
};

const check = (name: string, ok: boolean, outputTail = ''): VerificationCheck => ({
  name,
  command: `pnpm run ${name}`,
  exitCode: ok ? 0 : 1,
  ok,
  outputTail,
});

const answering = (result: VerificationResult): CompletionWorkspace => ({
  verification: () => Promise.resolve(result),
});

describe('scope completion before verification', () => {
  it.each([
    'mandatory',
    'advisory',
  ] as const)('retains the declared %s force of the prepared scope facts', (enforcement) => {
    const binding = completionBindingOf({ conditionSetRevision: null });
    const prepared = assessCompletion({
      transition: 'record_submission',
      targetAttempt: null,
      binding,
      conditions: [
        {
          id: 'scope:authorized-files',
          source: { kind: 'scope', id: 'revise', revision: 'revision-1' },
          owner: { level: 'developer', recordId: null, capability: 'person_correction' },
          transitions: ['record_submission', 'finish_attempt'],
          proof: 'inspection',
          enforcement,
          admission: 'existing',
          unknown: 'block',
          permittedWork: ['README.md'],
        },
      ],
      evidence: [
        {
          conditionId: 'scope:authorized-files',
          sourceRecordId: null,
          receiptId: null,
          state: 'failed',
          attribution: 'candidate',
          reason: 'An unreported source edit is outside the accepted bounds',
          binding,
        },
      ],
      authorizations: [],
    });
    const finding = scopeCompletionCheck.check({
      ...ctx,
      gateContext: { scopeCompletion: prepared },
    });
    if (enforcement === 'advisory') expect(finding).toBeNull();
    else {
      expect(finding?.handoff?.assessment).toMatchObject({
        transition: 'finish_attempt',
        eligible: false,
        unresolved: [{ owner: { capability: 'person_correction' }, permittedWork: ['README.md'] }],
      });
      expect(finding?.message).toContain('verification diagnostics grant no additional files');
    }
  });
});

describe('RepoChecksPassCheck', () => {
  const repoChecks = new RepoChecksPassCheck();

  it('is registered on the developer contract', () => {
    expect(developerContract.ioCompletionChecks?.map((c) => c.id)).toEqual([
      'developer.repo-checks-pass',
    ]);
  });

  it('passes when every check passes, and when verification was skipped', async () => {
    expect(
      await repoChecks.check(
        ctx,
        answering({ packageManager: 'pnpm', checks: [check('lint', true)] }),
      ),
    ).toBeNull();
    expect(
      await repoChecks.check(
        ctx,
        answering({ packageManager: null, checks: [], skipped: 'no package.json' }),
      ),
    ).toBeNull();
  });

  it('sends the failing commands and their output back, and asks for a resubmit', async () => {
    const finding = await repoChecks.check(
      ctx,
      answering({
        packageManager: 'pnpm',
        checks: [
          check('lint', true),
          check('typecheck', false, "src/a.ts(3,1): error TS2304: Cannot find name 'x'."),
        ],
      }),
    );
    expect(finding?.checkId).toBe('developer.repo-checks-pass');
    expect(finding?.message).toContain('$ pnpm run typecheck (exit 1)');
    expect(finding?.message).toContain("Cannot find name 'x'");
    expect(finding?.message).not.toContain('pnpm run lint');
    expect(finding?.message).toContain('call `submit_file_changes` again');
  });

  it('keeps the tail of a long failure, bounded', async () => {
    const finding = await repoChecks.check(
      ctx,
      answering({
        packageManager: 'pnpm',
        checks: [check('test', false, `${'x'.repeat(9000)}LAST`)],
      }),
    );
    expect(finding?.message).toContain('LAST');
    expect(finding?.message.length).toBeLessThan(2600);
  });

  it('retains a timeout as execution evidence and requests one owning handoff', async () => {
    const timedOut = {
      ...check('lint', false, 'src/unrelated.ts: consider a repair'),
      timedOut: true,
    };
    const finding = await repoChecks.check(
      ctx,
      answering({ packageManager: 'pnpm', checks: [timedOut] }),
    );
    expect(finding?.handoff?.assessment).toMatchObject({
      eligible: false,
      unresolved: [
        {
          owner: { capability: 'environment_recovery' },
          permittedWork: [],
          evidence: { state: 'failed', attribution: 'timeout' },
        },
      ],
    });
    expect(finding?.message).not.toContain('Fix these in the worktree');
  });

  it('uses bounded diagnosis for unknown attribution and preserves mixed failure owners', async () => {
    const unknown = await repoChecks.check(
      ctx,
      answering({ packageManager: 'pnpm', checks: [check('test', false)] }),
    );
    expect(unknown?.handoff).toBeUndefined();
    expect(unknown?.handoffOnRepeat?.assessment.unresolved[0]?.evidence?.attribution).toBe(
      'unknown',
    );
    const mixed = await repoChecks.check(
      ctx,
      answering({
        packageManager: 'pnpm',
        checks: [
          { ...check('install', false), environmentFailure: 'Registry is unavailable' },
          check('test', false),
        ],
      }),
    );
    expect(
      mixed?.handoff?.assessment.unresolved.map((action) => action.evidence?.attribution),
    ).toEqual(['environment', 'unknown']);
  });

  it('does not treat unexplained empty evidence as a pass', async () => {
    const finding = await repoChecks.check(ctx, answering({ packageManager: 'pnpm', checks: [] }));
    expect(finding?.handoff?.assessment).toMatchObject({
      eligible: false,
      unresolved: [{ evidence: { state: 'unavailable' } }],
    });
  });
});

// Wires a verification runner answering `result`, and a repository with its own
// verification settings; returns the options each verify call was given.
function wire(result: VerificationResult): VerifyOptions[] {
  const calls: VerifyOptions[] = [];
  const runner: IVerificationRunner = {
    verify: (_path, options) => {
      calls.push(options ?? {});
      return Promise.resolve(result);
    },
  };
  registerVerificationRunner(runner);
  registerRepositoryService({
    findById: () =>
      Promise.resolve({
        name: 'rogo-mvp-test',
        settings: { verification: { commands: ['pnpm lint'] } },
      }),
  } as never);
  return calls;
}

describe('RepoChecksPassCheck — its bound and its abort (early-lint 1.4)', () => {
  it('the whole-check ceiling is the attempt’s two hours, never below lint’s own limit', async () => {
    expect(await new RepoChecksPassCheck().timeoutMs({})).toBe(7_200_000);
    expect(await new RepoChecksPassCheck().timeoutMs({})).toBeGreaterThan(3_000_000);
  });

  it('hands the verifier’s abort to the workspace, so an expired run stops its commands', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    await new RepoChecksPassCheck()
      .check(
        {
          trigger: 'end_turn',
          activityType: 'developer',
          submitTool: 'submit_file_changes',
          submitted: { fileChanges: [] },
          rejections: [],
          submits: { attempts: 1, rejected: 0 },
          finalText: '',
          gateContext: {},
          followUpsSent: [],
          run: { stepParameters: {}, priorOutputs: {} },
        } as never,
        {
          verification: (_timeoutMs, signal) => {
            seen = signal;
            return Promise.resolve({
              packageManager: 'pnpm',
              checks: [],
              skipped: 'no checks detected',
            });
          },
        },
        controller.signal,
      )
      .catch(() => null);
    expect(seen).toBe(controller.signal);
  });
});

describe('completionWorkspaceFor', () => {
  afterEach(() => {
    resetVerificationRunner();
    resetRepositoryService();
  });

  const context = { repositoryId: 'r1', changeRequestId: 'cr1', worktreePath: '/w' };

  it('an aborted run (its bound passed) keeps no pass and throws its reason', async () => {
    wire({ packageManager: 'pnpm', checks: [] });
    const controller = new AbortController();
    controller.abort(new Error('timed out after 1 ms'));
    await expect(
      completionWorkspaceFor(context).verification(1234, controller.signal),
    ).rejects.toThrow('timed out after 1 ms');
  });

  it('runs the repository’s own verification settings with the check’s per-command bound', async () => {
    const calls = wire({ packageManager: 'pnpm', checks: [] });
    await completionWorkspaceFor(context).verification(1234);
    // `pnpm lint` is the repository's lint: it gets lint's own limit, the rest the check's bound.
    expect(calls).toEqual([
      {
        commands: ['pnpm lint'],
        gate: 'quick',
        limits: {
          installMs: 1234,
          lintMs: 3_000_000,
          commandMs: 1234,
          requiredScriptMs: 1_200_000,
        },
        changeRequestId: 'cr1',
      },
    ]);
  });

  it('retains the facts of an install the environment broke for the shared policy', async () => {
    wire({
      packageManager: 'npm',
      checks: [{ ...check('install', false, 'npm error code E401'), command: 'npm ci' }],
    });
    const result = await completionWorkspaceFor(context).verification(1000);
    expect(result.checks[0]).toMatchObject({
      name: 'install',
      ok: false,
      outputTail: 'npm error code E401',
    });
  });

  it('refuses to start with too little of the attempt left', async () => {
    const calls = wire({ packageManager: 'pnpm', checks: [] });
    await expect(
      completionWorkspaceFor({ ...context, deadlineAt: Date.now() + 60_000 }).verification(1000),
    ).rejects.toThrow(/too little of the attempt left/);
    expect(calls).toEqual([]);
  });
});

describe('current verification source receipts', () => {
  const modern = {
    ...ctx,
    run: {
      ...ctx.run,
      activityRecordId: 'dev-current',
      generation: 0,
      completionPolicy: { revision: 'completion-v1', sources: ['verification' as const] },
    },
  };
  it.each([
    {
      name: 'pass',
      result: {
        packageManager: 'pnpm',
        checks: [check('lint', true)],
        inputFingerprint: 'fingerprint',
      },
      state: 'proved',
      eligible: true,
    },
    {
      name: 'skip',
      result: { packageManager: 'pnpm', checks: [], skipped: 'No package manifest' },
      state: 'not_applicable',
      eligible: true,
    },
    {
      name: 'empty',
      result: { packageManager: 'pnpm', checks: [] },
      state: 'unavailable',
      eligible: false,
    },
    {
      name: 'unbound pass',
      result: { packageManager: 'pnpm', checks: [check('lint', true)] },
      state: 'unavailable',
      eligible: false,
    },
  ])('records $name once without asking the runner again', async ({ result, state, eligible }) => {
    const saved: CompletionAssessment[] = [];
    const verification = vi.fn(() => Promise.resolve(result));
    const finding = await new RepoChecksPassCheck()
      .forRun({
        recordAssessment: (assessment) => {
          saved.push(assessment);
          return Promise.resolve();
        },
      })
      .check(modern, { verification });
    expect(verification).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ eligible, evidence: [{ state }], binding: { generation: 0 } });
    expect(finding === null).toBe(eligible);
    if (!eligible) expect(finding?.handoff).toBeDefined();
  });
});
