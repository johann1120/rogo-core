// The write guard's kept folders (_plans/base-verification-runs-the-developer-gate-checks.md 1.5):
// with `keepWritesUnder`, a path inside a kept folder — the base run's CR docs folder, which the
// design steps write into while its checks run — is never looked at nor put back, while what the
// run left elsewhere is. On a temp folder, with git's status answered by a fake execution client.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  snapshotWorktree,
  undoWorktreeWrites,
} from '../../../src/change-requests/infrastructure/git/worktree-write-guard.js';
import type { GitExecutionClient } from '../../../src/shared/infrastructure/git/GitExecution.js';

const DOCS = '_rogo/change-requests/CR-1-base-checks';

const exists = async (file: string): Promise<boolean> =>
  stat(file).then(
    () => true,
    () => false,
  );

// A git that answers `status` with what the test says the worktree shows, and records the rest.
function fakeGit(statuses: string[]) {
  const calls: string[][] = [];
  const execution = {
    execFile: (args: readonly string[]) => {
      calls.push([...args]);
      const status = args.includes('status') ? (statuses.shift() ?? '') : '';
      return Promise.resolve({ stdout: status, stderr: '' });
    },
  } as unknown as GitExecutionClient;
  return { execution, calls };
}

describe('worktree write guard — kept folders', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'rogo-write-guard-'));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it('a file created inside a kept folder stays; one created elsewhere is removed', async () => {
    const { execution, calls } = fakeGit([
      '',
      `?? ${DOCS}/design/solution.md\0?? test-results/out.txt\0`,
    ]);
    const run = { cwd, env: {}, execution };
    const before = await snapshotWorktree(run, [DOCS]);
    if (before === null) throw new Error('no snapshot');
    await mkdir(path.join(cwd, DOCS, 'design'), { recursive: true });
    await writeFile(path.join(cwd, DOCS, 'design', 'solution.md'), '# design');
    await mkdir(path.join(cwd, 'test-results'), { recursive: true });
    await writeFile(path.join(cwd, 'test-results', 'out.txt'), 'leftover');

    const writes = await undoWorktreeWrites(run, before);

    expect(writes).toEqual([{ path: 'test-results/out.txt', change: 'created', undone: true }]);
    expect(await exists(path.join(cwd, DOCS, 'design', 'solution.md'))).toBe(true);
    expect(await exists(path.join(cwd, 'test-results', 'out.txt'))).toBe(false);
    // Nothing was checked out or unstaged inside the kept folder.
    expect(calls.filter((args) => args.some((arg) => arg.startsWith(DOCS)))).toEqual([]);
  });

  it('a tracked file changed inside a kept folder is left; one changed elsewhere is restored from HEAD', async () => {
    const { execution, calls } = fakeGit(['', ` M ${DOCS}/plan.yaml\0 M README.md\0`]);
    const run = { cwd, env: {}, execution };
    const before = await snapshotWorktree(run, [`${DOCS}/`]);
    if (before === null) throw new Error('no snapshot');

    const writes = await undoWorktreeWrites(run, before);

    expect(writes).toEqual([{ path: 'README.md', change: 'modified', undone: true }]);
    expect(calls).toContainEqual(expect.arrayContaining(['checkout', 'HEAD', '--', 'README.md']));
    expect(calls.filter((args) => args.includes(`${DOCS}/plan.yaml`))).toEqual([]);
  });

  it('no kept folder: every path the run wrote is put back, as for a reviewer’s check', async () => {
    const { execution } = fakeGit(['', `?? ${DOCS}/design/solution.md\0`]);
    const run = { cwd, env: {}, execution };
    const before = await snapshotWorktree(run);
    if (before === null) throw new Error('no snapshot');
    await mkdir(path.join(cwd, DOCS, 'design'), { recursive: true });
    await writeFile(path.join(cwd, DOCS, 'design', 'solution.md'), '# design');

    const writes = await undoWorktreeWrites(run, before);

    expect(writes).toEqual([
      { path: `${DOCS}/design/solution.md`, change: 'created', undone: true },
    ]);
    expect(await exists(path.join(cwd, DOCS, 'design', 'solution.md'))).toBe(false);
  });
});
