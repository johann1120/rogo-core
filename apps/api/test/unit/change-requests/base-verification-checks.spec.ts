// Drift spec (_plans/base-verification-runs-the-developer-gate-checks.md 3.1): the base run hands
// the runner the same checks the developer's completion check builds for the same settings — the
// completion workspace's `quickChecks` (read here through `checksReused`, which takes the check
// fingerprint with exactly those options) against `baseVerificationHandler`'s `verify` call — for no
// settings, configured `verification.commands`, and required scripts. Only what is the base run's
// own is left out of the comparison: the CR's provenance (`changeRequestId`, `baseCommit`), its
// write guard (`undoWrites`, `keepWritesUnder`), the signal and the fingerprint's declared inputs.
import { afterEach, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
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
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import { baseVerificationHandler } from '../../../src/change-requests/infrastructure/agents/system/base-verification.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { frozenValue } from '../../../src/platform/core/domain/settings/frozen.js';
import { headlessRunCapsOf } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const WORKTREE = '/wt/cr-1';

// A runner that records what it is asked for, and answers green.
function recordingRunner() {
  const verified: VerifyOptions[] = [];
  const fingerprinted: VerifyOptions[] = [];
  const runner: IVerificationRunner = {
    verify: (_worktree, options) => {
      verified.push(options ?? {});
      return Promise.resolve({
        packageManager: 'pnpm',
        checks: [{ name: 'lint', command: 'pnpm run lint', exitCode: 0, ok: true, outputTail: '' }],
      });
    },
    fingerprintInputs: (_worktree, options) => {
      fingerprinted.push(options);
      return Promise.resolve({
        packageManager: 'pnpm',
        quickCommands: ['pnpm run lint'],
        install: true,
        env: 'none',
        declared: '',
        worktree: 'wt',
      });
    },
  };
  return { runner, verified, fingerprinted };
}

// What selects and bounds the checks: everything but the base run's and the fingerprint's own.
function checksOf(options: VerifyOptions | undefined): Record<string, unknown> {
  const own = new Set([
    'changeRequestId',
    'baseCommit',
    'undoWrites',
    'keepWritesUnder',
    'signal',
    'declaredInputs',
  ]);
  return Object.fromEntries(Object.entries(options ?? {}).filter(([key]) => !own.has(key)));
}

async function bothSides(settings: Record<string, unknown>, frozen: Record<string, unknown> = {}) {
  const store = createInMemoryStore();
  const crs = new FakeChangeRequestService(store);
  const now = new Date();
  store.repositories.set('repo-1', {
    id: 'repo-1',
    projectId: 'project-1',
    name: 'fixture',
    description: null,
    repoUrl: 'file:///fixture.git',
    defaultBranch: 'main',
    clonePath: null,
    settings,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const cr = await crs.create({ repositoryId: 'repo-1', title: 'drift', requirements: 'r' });
  const row = store.changeRequests.get(cr.id);
  if (row === undefined) throw new Error('no row');
  store.changeRequests.set(cr.id, { ...row, worktreePath: WORKTREE, baseSha: 'base-1' });
  registerRepositoryService({
    findById: (id: string) => Promise.resolve(store.repositories.get(id) ?? null),
  } as never);
  const recorded = recordingRunner();
  registerVerificationRunner(recorded.runner);
  registerKeptChecksStore(new InMemoryKeptChecksStore());
  registerGitService({ snapshotWorkingTree: () => Promise.resolve('tree-1') } as never);
  const caps = headlessRunCapsOf((setting) => frozenValue(frozen, setting));
  const context = {
    repositoryId: 'repo-1',
    changeRequestId: cr.id,
    activityRecordId: 'record-1',
    worktreePath: WORKTREE,
    caps,
  } as AgentContext;

  // The developer's: the completion workspace's quick checks, as the fingerprint takes them.
  await completionWorkspaceFor(context).checksReused?.();
  // The base run's: what its handler hands `verify`.
  await baseVerificationHandler(context, {
    runner: recorded.runner,
    store: new FakeCrStore(store),
    changeRequests: crs,
  });
  return { developer: recorded.fingerprinted, base: recorded.verified };
}

afterEach(() => {
  resetRepositoryService();
  resetVerificationRunner();
  resetKeptChecksStore();
  resetGitService();
});

describe("the base run gets the developer's checks (drift)", () => {
  it.each([
    ['no settings', {}],
    [
      'configured verification.commands',
      { verification: { commands: ['pnpm lint', 'pnpm test'] } },
    ],
    [
      'required scripts (left to the managed run)',
      {
        verification: {
          scripts: { e2e: { command: 'pnpm e2e' } },
          requiredScripts: ['e2e'],
        },
      },
    ],
    [
      'configured commands beside required scripts, and an install rule',
      {
        verification: {
          commands: ['pnpm lint', 'pnpm test', 'pnpm e2e'],
          install: false,
          scripts: { e2e: { command: 'pnpm e2e' } },
          requiredScripts: ['e2e'],
        },
      },
    ],
  ])('%s', async (_label, settings) => {
    const { developer, base } = await bothSides(settings);
    expect(developer).toHaveLength(1);
    expect(base).toHaveLength(1);
    expect(checksOf(base[0])).toEqual(checksOf(developer[0]));
  });

  it('the frozen limits are the same on both sides', async () => {
    const { developer, base } = await bothSides(
      {},
      {
        'review-and-ship.verification.lintTimeoutMs': 900_000,
        'review-and-ship.verification.commandTimeoutMs': 120_000,
      },
    );
    expect(base[0]?.limits).toEqual(developer[0]?.limits);
    expect(base[0]?.limits).toMatchObject({ lintMs: 900_000, commandMs: 120_000 });
  });

  it('required scripts are excluded on both sides, never run by the base', async () => {
    const { base } = await bothSides({
      verification: { scripts: { e2e: { command: 'pnpm e2e' } }, requiredScripts: ['e2e'] },
    });
    expect(base[0]?.excludeCommands).toEqual(['pnpm e2e']);
    expect(base[0]?.requiredScripts).toBeUndefined();
  });
});
