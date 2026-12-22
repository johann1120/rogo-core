import { afterEach, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import {
  commandTimeoutMs,
  interpretVerification,
  mandatoryScriptFor,
  nameEmptyQuickReuse,
  resolveVerificationCommands,
  resolveVerificationPolicy,
  verificationInstallArgs,
  verificationLockfile,
  verificationSkipReason,
} from '../../../src/change-requests/core/domain/verification-policy.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  InMemoryKeptChecksStore,
  registerKeptChecksStore,
  resetKeptChecksStore,
} from '../../../src/change-requests/core/ports/KeptChecksStore.port.js';
import {
  type IVerificationRunner,
  registerVerificationRunner,
  resetVerificationRunner,
  type VerificationCheck,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { takeCheckFingerprint } from '../../../src/change-requests/core/verification/check-fingerprint.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const check = (over: Partial<VerificationCheck> = {}): VerificationCheck => ({
  name: 'check',
  command: 'pnpm check',
  ok: false,
  exitCode: 1,
  outputTail: 'An informational suggestion, not attribution proof.',
  ...over,
});
const required = { name: 'browser', command: 'pnpm e2e:smoke', timeoutMs: 1_200_000 };
const settings = {
  verification: {
    commands: ['pnpm check', required.command],
    install: false,
    timeoutMs: 600_000,
    scripts: { browser: required, alias: { command: 'pnpm  e2e:smoke', timeoutMs: 700_000 } },
    requiredScripts: ['browser'],
  },
};

afterEach(() => {
  resetRepositoryService();
  resetVerificationRunner();
  resetGitService();
  resetKeptChecksStore();
  resetChangeRequestService();
});

describe('one verification profile policy', () => {
  it('keeps managed commands out of completion while preserving managed limits and installation', () => {
    // The repository's 600 s per command, and lint's own setting (50 min) beside it.
    const limits = {
      installMs: 600_000,
      lintMs: 3_000_000,
      commandMs: 600_000,
      requiredScriptMs: 1_200_000,
    };
    expect(
      resolveVerificationPolicy(settings, 'completion', { completionTimeoutMs: 900_000 }),
    ).toMatchObject({
      options: {
        commands: ['pnpm check'],
        install: false,
        limits,
        excludeCommands: [required.command],
      },
      requiredScripts: [required],
    });
    expect(resolveVerificationPolicy(settings, 'managed').options).toEqual({
      commands: ['pnpm check', required.command],
      install: false,
      limits,
      requiredScripts: [required],
    });
    expect(
      resolveVerificationPolicy(settings, 'completion', { completionTimeoutMs: 10_000 }).options
        .limits,
    ).toEqual({ ...limits, installMs: 10_000, commandMs: 10_000 });
  });

  it.each([
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2_147_483_648,
  ])('rejects unsafe timer %s rather than overflowing or silently changing it', (timeoutMs) => {
    expect(resolveVerificationPolicy({ verification: { timeoutMs } }, 'managed').error).toContain(
      'timer limit',
    );
    expect(
      resolveVerificationPolicy({}, 'completion', { completionTimeoutMs: timeoutMs }).error,
    ).toContain('timer limit');
  });

  it('inherits managed placement by normalized command alias and keeps the alias limit', () => {
    expect(mandatoryScriptFor(settings, 'alias', settings.verification.scripts.alias)).toEqual({
      name: 'alias',
      command: 'pnpm  e2e:smoke',
      timeoutMs: 700_000,
    });
    expect(() =>
      mandatoryScriptFor(
        {
          verification: {
            scripts: { alias: { command: required.command } },
            requiredScripts: ['alias'],
          },
        },
        'alias',
        { command: required.command },
      ),
    ).not.toThrow();
    expect(() =>
      mandatoryScriptFor(
        {
          verification: {
            scripts: { alias: { command: required.command, timeoutMs: -1 } },
            requiredScripts: ['alias'],
          },
        },
        'alias',
        { command: required.command },
      ),
    ).toThrow('invalid');
  });

  it('a repository with its own `check` runs only `check`, with lint’s limit (prod CR-3)', () => {
    const scripts = { check: 'all of it', lint: 'lint', test: 'tests' };
    expect(
      resolveVerificationCommands('npm', undefined, scripts).commands.map((entry) => [
        entry.name,
        entry.args,
      ]),
    ).toEqual([['check', ['run', 'check']]]);
    const limits = { installMs: 1, lintMs: 50, commandMs: 5 } as never;
    expect(commandTimeoutMs({ name: 'check', file: 'npm', args: ['run', 'check'] }, limits)).toBe(
      50,
    );
    // As the run's budget names it: the whole command, split.
    expect(
      commandTimeoutMs({ name: 'npm run check', file: 'npm', args: ['run', 'check'] }, limits),
    ).toBe(50);
  });

  it('preserves default script order, named aliases, explicit commands and package-manager installation', () => {
    const scripts = { test: 'tests', 'type-check': 'tsc', lint: 'lint', build: 'build' };
    expect(
      resolveVerificationCommands('yarn', undefined, scripts).commands.map((entry) => [
        entry.name,
        entry.file,
        entry.args,
      ]),
    ).toEqual([
      ['lint', 'yarn', ['run', 'lint']],
      ['type-check', 'yarn', ['run', 'type-check']],
      ['test', 'yarn', ['run', 'test']],
    ]);
    expect(
      resolveVerificationCommands('pnpm', { scripts: ['typecheck', 'missing'] }, scripts).commands,
    ).toEqual([
      { name: 'typecheck', file: 'pnpm', args: ['run', 'type-check'] },
      {
        name: 'missing',
        file: 'pnpm',
        args: ['run', 'missing'],
        notRun: 'not run: package.json has no "missing" script',
      },
    ]);
    expect(
      resolveVerificationCommands('npm', { commands: [' node   script.js --flag '] }, scripts)
        .commands,
    ).toEqual([{ name: ' node   script.js --flag ', file: 'node', args: ['script.js', '--flag'] }]);
    for (const pm of ['npm', 'pnpm', 'yarn'] as const) {
      expect(verificationInstallArgs(pm)).toEqual(
        pm === 'npm' ? ['ci'] : ['install', '--frozen-lockfile'],
      );
      expect(verificationLockfile(pm)).toBe(
        new Map([
          ['npm', 'package-lock.json'],
          ['pnpm', 'pnpm-lock.yaml'],
          ['yarn', 'yarn.lock'],
        ]).get(pm),
      );
    }
  });

  it('names a legitimate managed-only quick skip without letting a missing command become a skip', () => {
    const resolved = resolveVerificationCommands('pnpm', undefined, { lint: 'lint' });
    expect(verificationSkipReason(resolved, [], ['pnpm run lint'])).toBe(
      'all applicable checks require managed verification',
    );
    expect(verificationSkipReason(resolved, [required], ['pnpm run lint'])).toBeUndefined();
    expect(
      verificationSkipReason(
        resolveVerificationCommands('pnpm', { scripts: ['missing'] }, {}),
        [],
        [],
      ),
    ).toBeUndefined();
    expect(verificationSkipReason(resolveVerificationCommands('npm', undefined, {}), [], [])).toBe(
      'no checks detected',
    );
  });
});

describe('one interpretation of verification evidence', () => {
  it('distinguishes ordinary unproven failure, immutable baseline evidence and unavailable evidence', () => {
    const unknown = check();
    const baseline = check({
      environmentFailure: 'base exports are unbuilt',
      environmentEvidence: {
        kind: 'workspace_export',
        baseCommit: 'a'.repeat(40),
        paths: ['packages/a/dist/index.js'],
      },
    });
    expect(interpretVerification({ packageManager: 'pnpm', checks: [unknown] })).toMatchObject({
      outcome: 'failed',
      findings: [{ kind: 'unknown', action: 'diagnose', check: unknown }],
    });
    expect(interpretVerification({ packageManager: 'pnpm', checks: [baseline] })).toMatchObject({
      outcome: 'unavailable',
      findings: [{ kind: 'baseline', action: 'environment_recovery', check: baseline }],
    });
    expect(interpretVerification({ packageManager: 'pnpm', checks: [] })).toMatchObject({
      outcome: 'unavailable',
      findings: [{ check: null }],
    });
  });

  it('reads a check with no evidence exactly as before evidence existed', () => {
    const plain = check({ failingTests: ['src/a.test.ts > a > fails'] });
    expect(interpretVerification({ packageManager: 'pnpm', checks: [plain] })).toEqual({
      outcome: 'failed',
      reason: 'pnpm check failed; attribution is not proved',
      findings: [
        {
          kind: 'unknown',
          reasonId: 'verification.attribution_unknown',
          reason: 'pnpm check failed; attribution is not proved',
          action: 'diagnose',
          check: plain,
        },
      ],
    });
    const lockfile = check({
      name: 'install',
      command: 'pnpm install',
      outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE',
    });
    expect(interpretVerification({ packageManager: 'pnpm', checks: [lockfile] })).toMatchObject({
      outcome: 'failed',
      findings: [
        { kind: 'candidate', reasonId: 'verification.lockfile_mismatch', action: 'repair_here' },
      ],
    });
  });

  it('retains code and environment causes together instead of flattening either one', () => {
    const code = check({
      name: 'install',
      command: 'pnpm install',
      outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE E401',
    });
    const environment = check({ name: 'browser', environmentFailure: 'AUTH0_ISSUER is missing' });
    const interpreted = interpretVerification({
      packageManager: 'pnpm',
      checks: [code, environment],
    });
    expect(interpreted).toMatchObject({
      outcome: 'mixed',
      findings: [
        { kind: 'candidate', action: 'repair_here', check: code },
        { kind: 'environment', action: 'environment_recovery', check: environment },
      ],
    });
    expect(interpreted.reason).toContain('AUTH0_ISSUER');
    expect(interpreted.reason).toContain('manifest and lockfile');
  });

  it('treats diagnostics before a timeout as an execution limit and never a repair command', () => {
    const timed = check({ timedOut: true });
    expect(interpretVerification({ packageManager: 'pnpm', checks: [timed] })).toMatchObject({
      outcome: 'unavailable',
      findings: [{ kind: 'timeout', action: 'environment_recovery', check: timed }],
    });
  });

  it('does not let explicit skip or ok flags hide contradictory execution facts', () => {
    expect(
      interpretVerification({ packageManager: 'pnpm', checks: [], skipped: 'no package.json' })
        .outcome,
    ).toBe('skipped');
    expect(
      interpretVerification({
        packageManager: 'pnpm',
        checks: [check()],
        skipped: 'no package.json',
      }).outcome,
    ).toBe('failed');
    expect(
      interpretVerification({
        packageManager: 'pnpm',
        checks: [check({ ok: true, timedOut: true })],
      }).outcome,
    ).toBe('unavailable');
  });

  it('keeps a missing command and actual spawn failure unavailable without guessing from diagnostic text', () => {
    for (const failed of [
      check({ notRun: 'script missing' }),
      check({ spawnError: { code: 'ENOENT', message: 'could not spawn command' } }),
    ]) {
      expect(interpretVerification({ packageManager: 'pnpm', checks: [failed] })).toMatchObject({
        outcome: 'unavailable',
        findings: [{ kind: 'not_run', check: failed }],
      });
    }
    expect(
      interpretVerification({
        packageManager: 'pnpm',
        checks: [check({ outputTail: 'ENOENT missing exports' })],
      }).findings[0]?.kind,
    ).toBe('unknown');
  });
});

it('reuses the same eligible quick input across actual completion and managed adapters while every mandatory command executes', async () => {
  let tree = 'tree-one';
  registerGitService({ snapshotWorkingTree: () => Promise.resolve(tree) } as never);
  registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
  registerKeptChecksStore(new InMemoryKeptChecksStore());
  const calls: VerifyOptions[] = [];
  const quick = check({ ok: true, exitCode: 0 });
  const managed = check({ name: required.name, command: required.command, ok: true, exitCode: 0 });
  const runner: IVerificationRunner = {
    fingerprintInputs: () =>
      Promise.resolve({
        packageManager: 'pnpm',
        quickCommands: [quick.command],
        install: false,
        env: 'env-one',
        declared: '',
        worktree: 'worktree-one',
      }),
    verify: (_worktree, options) => {
      calls.push(options ?? {});
      const checks =
        options?.requiredScripts === undefined
          ? [quick]
          : [
              ...(options.excludeCommands?.includes(quick.command) === true ? [] : [quick]),
              managed,
            ];
      return Promise.resolve({ packageManager: 'pnpm', checks });
    },
  };
  registerVerificationRunner(runner);
  const context = {
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'validator-1',
    worktreePath: '/fixture',
    crDocsDir: '/fixture/_rogo/change-requests/CR-1',
    phase: null,
  } as AgentContext;
  const workspace = completionWorkspaceFor(context);
  const first = await workspace.verification(20_000);
  const reused = await workspace.verification(10_000);
  expect(first.inputFingerprint).toBeTruthy();
  expect(reused.inputFingerprint).toBe(first.inputFingerprint);
  expect(reused.reused?.key).toBe(first.inputFingerprint);
  await verifyHandler(context, runner);
  await verifyHandler(context, runner);
  expect(calls).toHaveLength(3);
  expect(calls[0]).toMatchObject({
    commands: ['pnpm check'],
    excludeCommands: [required.command],
    limits: {
      installMs: 20_000,
      lintMs: 3_000_000,
      commandMs: 20_000,
      requiredScriptMs: 1_200_000,
    },
  });
  expect(
    calls
      .slice(1)
      .every(
        (options) =>
          options.requiredScripts?.[0]?.command === required.command &&
          options.excludeCommands?.includes(quick.command) === true,
      ),
  ).toBe(true);
  tree = 'tree-two';
  const changed = await verifyHandler(context, runner);
  expect(calls).toHaveLength(4);
  const changedOutput = changed.outputData;
  if (changedOutput?.shape !== 'system_result')
    throw new Error('expected managed verification output');
  expect(changedOutput).toMatchObject({ inputFingerprint: expect.any(String) });
  expect(changedOutput).not.toMatchObject({ inputFingerprint: first.inputFingerprint });
  expect(calls[3]?.excludeCommands).toBeUndefined();
});

it('a developer completion check that fails then passes on the same tree costs no follow-up turn', async () => {
  registerChangeRequestService({
    findById: () => Promise.resolve({ id: 'cr-1', repositoryId: 'repo-1', baseSha: 'base-sha' }),
  } as never);
  registerGitService({
    snapshotWorkingTree: () => Promise.resolve('tree-one'),
    changedFiles: () => Promise.resolve([{ path: 'src/feature.ts' }]),
  } as never);
  registerRepositoryService({
    findById: () =>
      Promise.resolve({ settings: { verification: { commands: ['pnpm check'], install: false } } }),
  } as never);
  registerKeptChecksStore(new InMemoryKeptChecksStore());
  const calls: VerifyOptions[] = [];
  registerVerificationRunner({
    fingerprintInputs: () =>
      Promise.resolve({
        packageManager: 'pnpm',
        quickCommands: ['pnpm check'],
        install: false,
        env: 'env-one',
        declared: '',
        worktree: 'worktree-one',
      }),
    verify: (_worktree, options) => {
      calls.push(options ?? {});
      const ok = calls.length > 1;
      return Promise.resolve({
        packageManager: 'pnpm',
        checks: [
          check({
            ok,
            exitCode: ok ? 0 : 1,
            outputTail: ok ? '' : ' FAIL  src/other.test.ts > other > flakes',
          }),
        ],
      });
    },
  });
  const workspace = completionWorkspaceFor({
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'developer-1',
    worktreePath: '/fixture',
    crDocsDir: '/fixture/_rogo/change-requests/CR-1',
    phase: null,
  } as AgentContext);
  const result = await workspace.verification(20_000);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ commands: ['pnpm check'], install: false });
  expect(result.checks).toMatchObject([
    { ok: true, flaky: { exitCode: 1, failingTests: ['src/other.test.ts > other > flakes'] } },
  ]);
  expect(interpretVerification(result)).toMatchObject({ outcome: 'passed', findings: [] });
  expect(
    await new RepoChecksPassCheck().check(
      {
        trigger: 'end_turn',
        activityType: 'developer',
        submitTool: 'submit_file_changes',
        submitted: {},
        rejections: [],
        submits: { attempts: 1, rejected: 0 },
        finalText: '',
        gateContext: {},
        followUpsSent: [],
        run: { stepParameters: {}, priorOutputs: {} },
      },
      { verification: () => Promise.resolve(result) },
    ),
  ).toBeNull();
});

it('names an old empty kept receipt from the current managed-only profile and still executes required verification', async () => {
  const currentSettings = {
    verification: { ...settings.verification, commands: [required.command] },
  };
  registerGitService({ snapshotWorkingTree: () => Promise.resolve('managed-only-tree') } as never);
  registerRepositoryService({
    findById: () => Promise.resolve({ settings: currentSettings }),
  } as never);
  const store = new InMemoryKeptChecksStore();
  registerKeptChecksStore(store);
  const calls: VerifyOptions[] = [];
  const runner: IVerificationRunner = {
    fingerprintInputs: () =>
      Promise.resolve({
        packageManager: 'pnpm',
        quickCommands: [],
        install: false,
        env: 'env-one',
        declared: '',
        worktree: 'worktree-one',
      }),
    verify: (_worktree, options) => {
      calls.push(options ?? {});
      return Promise.resolve({
        packageManager: 'pnpm',
        checks: [check({ name: required.name, command: required.command, ok: true, exitCode: 0 })],
      });
    },
  };
  registerVerificationRunner(runner);
  const context = {
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'validator-1',
    worktreePath: '/fixture',
    crDocsDir: '/fixture/_rogo/change-requests/CR-1',
    phase: null,
  } as AgentContext;
  const current = resolveVerificationPolicy(currentSettings, 'completion');
  const fingerprint = await takeCheckFingerprint(
    {
      worktreePath: context.worktreePath,
      changeRequestId: context.changeRequestId,
      crDocsDir: context.crDocsDir,
      settings: currentSettings,
    },
    current.quickOptions,
    runner,
  );
  if (fingerprint === null) throw new Error('expected current resolved fingerprint');
  await store.keep(context.changeRequestId, {
    key: fingerprint.key,
    at: '2026-11-13T12:00:00Z',
    seconds: 0,
    packageManager: 'pnpm',
    checks: [],
  });
  const result = await completionWorkspaceFor(context).verification(10_000);
  expect(result).toMatchObject({
    skipped: 'all applicable checks require managed verification',
    reused: { key: fingerprint.key },
    checks: [],
  });
  expect(interpretVerification(result).outcome).toBe('skipped');
  expect(calls).toHaveLength(0);
  const managed = await verifyHandler(context, runner);
  expect(managed.outputData).toMatchObject({
    decision: 'approved',
    checks: [{ command: required.command, ok: true }],
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.requiredScripts).toEqual([required]);
});

it('never names an unexplained empty result from a receipt or profile alone', () => {
  const empty = { packageManager: 'pnpm', checks: [] };
  const current = { key: 'old-empty-key', quickCommands: [], managedCommands: [required.command] };
  const receipt = { ...empty, reused: { key: 'old-empty-key', at: '2026-11-13T12:00:00Z' } };
  for (const result of [
    nameEmptyQuickReuse(empty, current),
    nameEmptyQuickReuse(receipt, null),
    nameEmptyQuickReuse(receipt, { ...current, key: 'other-key' }),
    nameEmptyQuickReuse(receipt, { ...current, quickCommands: ['pnpm check'] }),
  ]) {
    expect(interpretVerification(result).outcome).toBe('unavailable');
    expect(result.skipped).toBeUndefined();
  }
});
