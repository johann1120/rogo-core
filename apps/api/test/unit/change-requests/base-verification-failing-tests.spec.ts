// The failing tests of a red base, from the command's whole output to the park's message
// (_plans/base-verification-runs-the-developer-gate-checks.md 2.1, 3.2): the real
// `ChildProcessVerificationRunner` reads them before the output is cut to its last 2000
// characters, so a failure printed early in a long run reaches the fact and the message. Only the
// process launcher (`verification-process.ts`) and the write guard are faked: nothing is started.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { baseParkOf } from '../../../src/change-requests/core/verification/base-park.js';
import {
  baseRunChecksOf,
  baseVerification,
} from '../../../src/change-requests/core/verification/base-verification.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import type { VerificationProcessResult } from '../../../src/change-requests/infrastructure/git/verification-process.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const launcher = vi.hoisted(() => ({
  answers: new Map<string, Partial<VerificationProcessResult>>(),
}));

vi.mock('../../../src/change-requests/infrastructure/git/verification-process.js', () => ({
  verificationProcess: (file: string, args: string[]): Promise<VerificationProcessResult> =>
    Promise.resolve({
      stdout: '',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      ...launcher.answers.get([file, ...args].join(' ')),
    }),
}));

// The base run puts back what its checks write; here the guard has nothing to look at.
vi.mock('../../../src/change-requests/infrastructure/git/worktree-write-guard.js', () => ({
  snapshotWorktree: () => Promise.resolve({ fake: true }),
  undoWorktreeWrites: () => Promise.resolve([]),
}));

// A vitest run that names its failures first, then prints far more than the tail keeps.
const EARLY = [' FAIL  src/early.spec.ts > adds', ' FAIL  src/early.spec.ts > subtracts'];
const LONG_OUTPUT = `${EARLY.join('\n')}\n${'\u001B[2m noise line \u001B[22m\n'.repeat(400)}`;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-base-failing-'));
  launcher.answers.clear();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function worktree(): Promise<string> {
  const dir = path.join(root, 'wt');
  await mkdir(path.join(dir, 'node_modules'), { recursive: true });
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      private: true,
      scripts: { lint: 'eslint .', typecheck: 'tsc', test: 'vitest run' },
    }),
  );
  await writeFile(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  return dir;
}

describe('failing tests beyond the output tail', () => {
  it('a red test names its early failures on the check, the fact and the message', async () => {
    const wt = await worktree();
    launcher.answers.set('pnpm run test', { exitCode: 1, stdout: LONG_OUTPUT });
    const runner = new ChildProcessVerificationRunner();

    // The runner: the tail no longer holds them, the check does.
    const direct = await runner.verify(wt, { scripts: ['test'], install: false });
    const check = direct.checks.find((candidate) => candidate.name === 'test');
    expect(check?.outputTail.length).toBeLessThanOrEqual(2000);
    expect(check?.outputTail).not.toContain('src/early.spec.ts');
    expect(check?.failingTests).toEqual([
      'src/early.spec.ts > adds',
      'src/early.spec.ts > subtracts',
    ]);

    // The base run: the fact's red check and the park's message carry them.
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
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    const cr = await crs.create({ repositoryId: 'repo-1', title: 'red base', requirements: 'r' });
    const row = store.changeRequests.get(cr.id);
    if (row === undefined) throw new Error('no row');
    store.changeRequests.set(cr.id, { ...row, worktreePath: wt, baseSha: 'base-red-1' });
    const checks = baseRunChecksOf({ verification: { install: false } });
    const outcome = await baseVerification(
      { changeRequestId: cr.id, checks, runId: 'record-1:1' },
      { runner, store: new FakeCrStore(store), changeRequests: crs },
    );
    expect(outcome).toMatchObject({ kind: 'recorded', fact: { outcome: 'red' } });
    const fact = outcome.kind === 'recorded' ? outcome.fact : null;
    expect(fact?.ran).toEqual(['lint', 'typecheck', 'test']);
    expect(fact?.red.map((red) => red.command)).toEqual(['pnpm run test']);
    expect(fact?.red[0]?.failingTests).toEqual([
      'src/early.spec.ts > adds',
      'src/early.spec.ts > subtracts',
    ]);
    const park = baseParkOf(fact, { baseSha: 'base-red-1', targetBranch: 'main' }, checks.key);
    expect(park?.reason).toBe('base_red');
    expect(park?.message).toContain(
      'The base `base-red-1` fails `pnpm run test`:\n- src/early.spec.ts > adds\n- src/early.spec.ts > subtracts',
    );
    expect(park?.message).toContain('Fix this on `main`, then restart this change request.');
  });

  it('a passing command names no failing tests', async () => {
    const wt = await worktree();
    launcher.answers.set('pnpm run test', { exitCode: 0, stdout: EARLY.join('\n') });
    const result = await new ChildProcessVerificationRunner().verify(wt, {
      scripts: ['test'],
      install: false,
    });
    expect(result.checks[0]?.failingTests).toBeUndefined();
  });
});
