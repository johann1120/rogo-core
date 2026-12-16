// The developer's own full completion run is the submit's (model-step-tools 6.5): a `run_check
// completion` that passed is kept under the tree's check fingerprint, so the submit's
// `RepoChecksPassCheck`, through the completion workspace, reuses it on an identical tree and runs
// nothing; a passing one-spec run is information only and the submit runs its checks. And the
// submit's run is kept with the run's checks, for `check_results`. Fakes throughout: the runner
// tells its fingerprint inputs, the git service the tree, an in-memory store keeps the run.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  InMemoryKeptChecksStore,
  registerKeptChecksStore,
  resetKeptChecksStore,
} from '../../../src/change-requests/core/ports/KeptChecksStore.port.js';
import {
  type IVerificationRunner,
  registerVerificationRunner,
  resetVerificationRunner,
  type VerificationResult,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  keepCheckedRun,
  keptRunFor,
  takeCheckFingerprint,
} from '../../../src/change-requests/core/verification/check-fingerprint.js';
import {
  closeRunChecks,
  createRunChecks,
  openRunChecks,
} from '../../../src/change-requests/core/verification/check-runs.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { stubCheckSources } from '../../_helpers/run-tools.js';

const SETTINGS = { verification: { commands: ['pnpm lint', 'pnpm test'] } };
const RUN = 'rec-dev-1';

const passedOf = (options: VerifyOptions | undefined): VerificationResult => ({
  packageManager: 'pnpm',
  checks: commandsOf(options).map((command) => ({
    name: command,
    command,
    exitCode: 0,
    ok: true,
    outputTail: 'ok',
  })),
});

function commandsOf(options: VerifyOptions | undefined): string[] {
  if (options?.commands !== undefined) return options.commands;
  return (options?.invocations ?? []).map((invocation) =>
    ['pnpm', 'run', invocation.script ?? invocation.name, ...(invocation.args ?? [])].join(' '),
  );
}

let calls: (VerifyOptions | undefined)[];
let store: InMemoryKeptChecksStore;

beforeEach(() => {
  calls = [];
  store = new InMemoryKeptChecksStore();
  registerKeptChecksStore(store);
  const runner: IVerificationRunner = {
    verify: (_path, options) => {
      calls.push(options);
      return Promise.resolve(passedOf(options));
    },
    fingerprintInputs: (_path, options) =>
      Promise.resolve({
        packageManager: 'pnpm',
        quickCommands: commandsOf(options),
        install: options.install !== false,
        env: 'env',
        declared: '',
        worktree: 'wt-1',
      }),
  };
  registerVerificationRunner(runner);
  registerGitService({ snapshotWorkingTree: () => Promise.resolve('tree-1') } as never);
  registerRepositoryService({
    findById: () => Promise.resolve({ name: 'repo', settings: SETTINGS }),
  } as never);
  openRunChecks(RUN);
});

afterEach(() => {
  closeRunChecks(RUN);
  resetVerificationRunner();
  resetKeptChecksStore();
  resetGitService();
  resetRepositoryService();
});

const target = { worktreePath: '/wt', changeRequestId: 'cr-1', settings: SETTINGS };

// The developer's run checks, wired as `run-reads.ts` wires them.
function developerChecks() {
  return createRunChecks({
    ledger: openRunChecks(RUN),
    runner: { verify: (path, options) => registeredVerify(path, options) },
    sources: stubCheckSources({
      settings: () => Promise.resolve(SETTINGS),
      pathKind: () => Promise.resolve('file'),
    }),
    worktreePath: '/wt',
    changeRequestId: 'cr-1',
    undoWrites: false,
    fingerprint: (options) => takeCheckFingerprint(target, options),
    kept: (fingerprint) => keptRunFor('cr-1', fingerprint),
    keep: (run) => keepCheckedRun({ changeRequestId: 'cr-1', ...run }),
  });
}

let registered: (path: string, options?: VerifyOptions) => Promise<VerificationResult>;
function registeredVerify(path: string, options?: VerifyOptions): Promise<VerificationResult> {
  return registered(path, options);
}

const workspace = () =>
  completionWorkspaceFor({
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    worktreePath: '/wt',
    activityRecordId: RUN,
  });

describe('a run’s own full completion run is the submit’s', () => {
  beforeEach(() => {
    registered = (_path, options) => {
      calls.push(options);
      return Promise.resolve(passedOf(options));
    };
  });

  it('a passed full run is reused at the submit on the same tree: nothing runs again', async () => {
    const checks = developerChecks();
    const ran = await checks.run({ check: 'completion' }, 5000);
    expect(ran).toMatchObject({ state: 'passed', kept: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.commands).toEqual(['pnpm lint', 'pnpm test']);

    const submit = await workspace().verification(60_000);
    expect(submit.reused).toBeDefined();
    expect(submit.checks.every((check) => check.reusedFrom !== undefined)).toBe(true);
    expect(calls).toHaveLength(1);
    // The submit's run is kept with the run's checks, for `check_results`.
    expect(checks.results()).toMatchObject({
      check: 'the submit’s completion check',
      state: 'passed',
    });
  });

  it('a passing one-spec run is not: the submit runs its checks', async () => {
    const checks = developerChecks();
    const ran = await checks.run({ check: 'spec', files: ['src/a.spec.ts'] }, 5000);
    expect(ran.state).toBe('passed');
    expect(ran.kept).toBeUndefined();
    expect(store.kept.size).toBe(0);

    const submit = await workspace().verification(60_000);
    expect(submit.reused).toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.commands).toEqual(['pnpm lint', 'pnpm test']);
  });
});
