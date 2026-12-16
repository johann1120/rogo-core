// Baseline (_plans/cr-throughput-review-and-verification.md 0.3, "Behaviour to
// preserve"): a reviewer's `run_check` must not change the code it judges.
// Pinned here, on the run-bound check owner model-step-tools Phase 6 moved `run_check` onto:
//   - one real path to "could NOT be put back" through the real runner and
//     guard: an uncommitted file too big to hold, removed by the check.
// `run-check.spec.ts` covers the allowlist, the package-manager choice and the put-back path.

/* eslint-disable security/detect-non-literal-fs-filename -- temp repos the test itself creates */

import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeRunChecks } from '../../../src/change-requests/core/verification/check-runs.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { checksOn } from '../../_helpers/run-tools.js';

const NOTE =
  'This check wrote to the worktree. Rogo put back what it could — a check must not change ' +
  "the code under review; none of these files is part of the developer's change.";

let run = 0;

// The first command's result, with what the guard reported (model-step-tools Phase 6's answer).
async function runCheck(dir: string, check: string): Promise<Record<string, unknown>> {
  run += 1;
  const id = `wp-${String(run)}`;
  try {
    const answer = (await checksOn(new ChildProcessVerificationRunner(), {
      worktreePath: dir,
      changeRequestId: 'cr-7',
      activityRecordId: id,
    }).run({ check: check as never }, 60_000)) as unknown as {
      results?: { commands: Record<string, unknown>[]; worktreeWrites?: string[] };
      writesNote?: string;
    };
    return {
      check,
      ...answer.results?.commands[0],
      ...(answer.results?.worktreeWrites !== undefined && {
        worktreeWrites: answer.results.worktreeWrites,
      }),
      ...(answer.writesNote !== undefined && { note: answer.writesNote }),
    };
  } finally {
    closeRunChecks(id);
  }
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

// The real runner and guard. An uncommitted file over the guard's 1 MiB hold
// limit is compared by its git status alone: when the check removes it the
// status moves, and the guard says it could NOT put it back.
describe('run_check baseline — the real guard, a file too big to hold', () => {
  let root: string;
  let n = 0;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'rogo-run-check-baseline-'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function repo(scripts: Record<string, string>, lockfile: boolean): Promise<string> {
    n++;
    const dir = path.join(root, `repo-${String(n)}`);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, 'package.json'),
      `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, scripts })}\n`,
    );
    if (lockfile) await writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n');
    const git = simpleGit(dir);
    await git.init();
    await git.addConfig('user.name', 'test');
    await git.addConfig('user.email', 'test@example.com');
    await git.add('.');
    await git.commit('init');
    return dir;
  }

  it('a removed uncommitted file over 1 MiB is reported "could NOT be put back", and stays gone', async () => {
    const dir = await repo({ test: `node -e "require('node:fs').rmSync('big.bin')"` }, false);
    await writeFile(path.join(dir, 'big.bin'), Buffer.alloc(1024 * 1024 + 1, 1));

    const result = await runCheck(dir, 'test');

    expect(result).toMatchObject({ command: 'npm run test', status: 'passed' });
    expect(result['worktreeWrites']).toEqual(['big.bin (modified, could NOT be put back)']);
    expect(result['note']).toBe(NOTE);
    expect(await exists(path.join(dir, 'big.bin'))).toBe(false);
  });

  it('an uncommitted file over 1 MiB rewritten in place (status unchanged) is not reported', async () => {
    const dir = await repo(
      { test: `node -e "require('node:fs').writeFileSync('big.bin', Buffer.alloc(1048577, 2))"` },
      false,
    );
    await writeFile(path.join(dir, 'big.bin'), Buffer.alloc(1024 * 1024 + 1, 1));

    const result = await runCheck(dir, 'test');

    expect(result).toMatchObject({ status: 'passed' });
    expect(result).not.toHaveProperty('worktreeWrites');
  });

  it('with a lockfile and no node_modules, the real run installs nothing: the first check is the script', async () => {
    const dir = await repo({ test: `node -e "console.log('ran')"` }, true);

    const result = await runCheck(dir, 'test');

    expect(result).toMatchObject({ check: 'test', command: 'npm run test', status: 'passed' });
    expect(await exists(path.join(dir, 'node_modules'))).toBe(false);
  });
});
