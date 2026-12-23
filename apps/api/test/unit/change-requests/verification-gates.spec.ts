import { readCompletionSourceReceipt } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { completionBindingOf } from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { CHECK_FINGERPRINT_EXCLUSION } from '../../../src/change-requests/core/domain/check-fingerprint.js';
import { verificationRefreshOf } from '../../../src/change-requests/core/domain/completion-action-routing.js';
import {
  resolveVerificationCommands,
  resolveVerificationPolicy,
} from '../../../src/change-requests/core/domain/verification-policy.js';
import {
  InMemoryKeptChecksStore,
  registerKeptChecksStore,
  resetKeptChecksStore,
} from '../../../src/change-requests/core/ports/KeptChecksStore.port.js';
import {
  type IVerificationRunner,
  registerVerificationRunner,
  resetVerificationRunner,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { baseRunChecksOf } from '../../../src/change-requests/core/verification/base-verification.js';
import { captureCheckFingerprint } from '../../../src/change-requests/core/verification/check-fingerprint.js';
import { assertCompletionBindingCurrent } from '../../../src/change-requests/core/verification/completion-binding.js';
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

const scripts = { 'check:quick': 'quick', check: 'normal', 'check:all': 'all', test: 'tests' };
const settings = {
  verification: {
    install: false,
    scripts: { smoke: { command: 'pnpm smoke' } },
    requiredScripts: ['smoke'],
  },
};
const context = {
  repositoryId: 'repo-1',
  changeRequestId: 'cr-1',
  activityRecordId: 'verification-1',
  worktreePath: '/wt',
  crDocsDir: '/wt/_rogo/change-requests/CR-1',
  phase: { phaseId: 'phase-1', phaseNumber: 1 },
} as AgentContext;

afterEach(() => {
  resetRepositoryService();
  resetVerificationRunner();
  resetGitService();
  resetKeptChecksStore();
});

describe('quick phase gates and normal final gate', () => {
  it.each([
    'npm',
    'pnpm',
    'yarn',
  ] as const)('%s selects quick between phases and check at the end', (pm) => {
    for (const placement of ['completion', 'phase', 'managed'] as const) {
      const policy = resolveVerificationPolicy({}, placement);
      expect(resolveVerificationCommands(pm, policy.options, scripts).commands).toEqual([
        {
          name: placement === 'managed' ? 'check' : 'check:quick',
          file: pm,
          args: ['run', placement === 'managed' ? 'check' : 'check:quick'],
        },
      ]);
    }
  });

  it('uses the existing fallbacks when a repository has no quick script', () => {
    const options = resolveVerificationPolicy({}, 'phase').options;
    expect(
      resolveVerificationCommands('pnpm', options, { check: 'normal', test: 'tests' }).commands.map(
        (command) => command.name,
      ),
    ).toEqual(['check']);
    expect(
      resolveVerificationCommands('pnpm', options, { lint: 'lint', test: 'tests' }).commands.map(
        (command) => command.name,
      ),
    ).toEqual(['lint', 'test']);
    expect(
      resolveVerificationCommands('pnpm', options, { 'check:all': 'all' }).nothingDetected,
    ).toBe(true);
  });

  it('preserves explicit operator commands', () => {
    const policy = resolveVerificationPolicy(
      { verification: { commands: ['node verify.js'] } },
      'phase',
    );
    expect(resolveVerificationCommands('pnpm', policy.options, scripts).commands).toEqual([
      { name: 'node verify.js', file: 'node', args: ['verify.js'] },
    ]);
  });

  it('the base check selects the same quick gate as developer completion', () => {
    const base = baseRunChecksOf(settings);
    expect(base.options).toEqual(resolveVerificationPolicy(settings, 'completion').options);
    expect(resolveVerificationCommands('pnpm', base.options, scripts).commands[0]?.name).toBe(
      'check:quick',
    );
  });

  it('defers required scripts to the final gate', () => {
    const phase = resolveVerificationPolicy(settings, 'phase');
    expect(phase.requiredScripts).toEqual([]);
    expect(phase.options.requiredScripts).toBeUndefined();
    expect(phase.options.excludeCommands).toEqual(['pnpm smoke']);
    expect(resolveVerificationPolicy(settings, 'managed').options.requiredScripts).toEqual([
      { name: 'smoke', command: 'pnpm smoke', timeoutMs: 1_200_000 },
    ]);
  });

  it('reuses the submit quick pass between phases, then executes the full final gate even on the same tree', async () => {
    const calls: VerifyOptions[] = [];
    const commands = (options: VerifyOptions) =>
      resolveVerificationCommands('pnpm', options, scripts).commands.map((command) =>
        [command.file, ...command.args].join(' '),
      );
    const runner: IVerificationRunner = {
      verify: (_path, options = {}) => {
        calls.push(options);
        return Promise.resolve({
          packageManager: 'pnpm',
          checks: [
            ...commands(options),
            ...(options.requiredScripts ?? []).map((script) => script.command),
          ]
            .filter((command) => !options.excludeCommands?.includes(command))
            .map((command) => ({
              name: command,
              command,
              ok: true,
              exitCode: 0,
              outputTail: 'ok',
            })),
        });
      },
      fingerprintInputs: (_path, options) =>
        Promise.resolve({
          packageManager: 'pnpm',
          quickCommands: commands(options),
          install: false,
          env: 'env',
          declared: '',
          worktree: 'wt',
        }),
    };
    registerVerificationRunner(runner);
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    registerGitService({ snapshotWorkingTree: () => Promise.resolve('same-tree') } as never);
    registerKeptChecksStore(new InMemoryKeptChecksStore());

    const submitted = await completionWorkspaceFor(context).verification(60_000);
    expect(submitted.checks.map((check) => check.command)).toEqual(['pnpm run check:quick']);
    const phase = await verifyHandler(context, runner);
    expect(phase.outputData).toMatchObject({
      decision: 'approved',
      reused: { key: expect.any(String) },
    });
    expect(calls).toHaveLength(1);

    const final = await verifyHandler({ ...context, phase: null }, runner);
    expect(final.outputData).toMatchObject({ decision: 'approved' });
    expect(final.outputData).toMatchObject({
      checks: [
        expect.objectContaining({ command: 'pnpm run check', ok: true }),
        expect.objectContaining({ command: 'pnpm smoke', ok: true }),
      ],
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.gate).toBeUndefined();
    expect(calls[1]?.requiredScripts).toHaveLength(1);
  });

  it('rejects unstable passes and refreshes only the same delivery without using the cache', async () => {
    let workspace = 'first';
    let calls = 0;
    const store = new InMemoryKeptChecksStore();
    registerKeptChecksStore(store);
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    registerGitService({ snapshotWorkingTree: () => Promise.resolve('tree') } as never);
    const runner: IVerificationRunner = {
      verify: () => {
        calls++;
        if (workspace === 'first') workspace = 'second';
        return Promise.resolve({
          packageManager: 'pnpm',
          checks: [
            {
              name: 'quick',
              command: 'pnpm run check:quick',
              ok: true,
              exitCode: 0,
              outputTail: '',
            },
          ],
        });
      },
      fingerprintInputs: () =>
        Promise.resolve({
          packageManager: 'pnpm',
          quickCommands: ['pnpm run check:quick'],
          install: false,
          env: 'env',
          declared: '',
          worktree: workspace,
        }),
    };
    registerVerificationRunner(runner);
    const unstable = await verifyHandler(
      {
        ...context,
        activityType: 'local_verification',
        completionInput: { level: 'developer', aggregate: false },
      },
      runner,
    );
    const receipt = readCompletionSourceReceipt(unstable.outputData, 'verification');
    expect(receipt).toMatchObject({
      outcome: 'saved',
      assessment: {
        eligible: false,
        evidence: [
          {
            state: 'unavailable',
            verificationDrift: { kind: 'environment', fields: ['worktree'] },
          },
        ],
      },
    });
    const refresh = verificationRefreshOf(
      {
        activityRecordId: context.activityRecordId,
        outputData: unstable.outputData ? { ...unstable.outputData } : null,
      },
      [],
      null,
    );
    expect(refresh).toMatchObject({ tree: 'tree', declared: '', drift: { kind: 'environment' } });
    expect(unstable.status).toBe('blocked');
    expect(unstable.outputData).toMatchObject({
      verificationDrift: { kind: 'environment', fields: ['worktree'] },
    });
    expect(store.kept.size).toBe(0);
    expect((await verifyHandler(context, runner)).status).toBe('success');
    expect(store.kept.size).toBe(1);
    expect((await verifyHandler(context, runner)).outputData).toHaveProperty('reused');
    expect(calls).toBe(2);
    const fresh = (tree: string, deliveryRecordId: string | null = null) =>
      verifyHandler(
        {
          ...context,
          stepParameters: {
            forceFreshVerification: true,
            verificationRefresh: { ...refresh, tree, declared: '', deliveryRecordId },
          },
        },
        runner,
      );
    expect((await fresh('other')).status).toBe('blocked');
    expect((await fresh('tree', 'unrelated')).status).toBe('blocked');
    expect(calls).toBe(2);
    expect((await fresh('tree')).status).toBe('success');
    expect(calls).toBe(3);
    workspace = 'third';
    const relocated = await verifyHandler(context, runner);
    expect(relocated.status).toBe('success');
    expect(relocated.outputData).not.toHaveProperty('verificationDrift');
    expect(relocated.outputData).not.toHaveProperty('reused');
    expect(calls).toBe(4);
    workspace = 'first';
    const developer = await completionWorkspaceFor(context).verification(60_000);
    expect(developer.verificationDrift).toMatchObject({
      kind: 'environment',
      fields: ['worktree'],
    });
    expect(calls).toBe(5);
  });

  it('revalidates each receipt against its selected gate without running commands', async () => {
    const runner: IVerificationRunner = {
      verify: () => {
        throw new Error('revalidation must not execute checks');
      },
      fingerprintInputs: (_path, options) =>
        Promise.resolve({
          packageManager: 'pnpm',
          install: false,
          env: 'env',
          declared: '',
          worktree: 'wt',
          quickCommands: resolveVerificationCommands('pnpm', options, scripts).commands.map(
            (command) => [command.file, ...command.args].join(' '),
          ),
        }),
    };
    const git = { snapshotWorkingTree: () => Promise.resolve('tree') };
    const target = {
      worktreePath: '/wt',
      changeRequestId: 'cr-1',
      crDocsDir: context.crDocsDir,
      settings,
    };
    const ports = {
      runner,
      git,
      settings,
      node: 'node',
      platform: 'test',
      trees: { underReview: () => Promise.resolve(null) },
    };
    for (const profile of ['completion', 'phase', 'managed'] as const) {
      const fingerprint = await captureCheckFingerprint({
        target,
        runner,
        git,
        node: 'node',
        platform: 'test',
        options: resolveVerificationPolicy(settings, profile).quickOptions,
      });
      const binding = completionBindingOf({
        conditionSetRevision: 'fixture',
        verificationProfile: profile,
        verificationFingerprint: fingerprint?.key ?? null,
        treeExclusion: CHECK_FINGERPRINT_EXCLUSION,
      });
      await expect(assertCompletionBindingCurrent(binding, target, ports)).resolves.toBeUndefined();
      await expect(
        assertCompletionBindingCurrent(
          { ...binding, verificationProfile: profile === 'managed' ? 'phase' : 'managed' },
          target,
          ports,
        ),
      ).rejects.toThrow('inputs changed');
    }
  });
});
