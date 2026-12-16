// `pnpm review:bench`'s scratch worktrees (_plans/design-review-rework/verified-review-cycle.md
// 0.3), on a throwaway git repository: one worktree per SHA, reused by every design on it; a file
// read at a commit; a commit the repository lacks refused; and every worktree gone once the pool
// closes.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { gitTopLevel, openWorktreePool } from '../../../scripts/review-bench/worktrees.js';

let root: string;
let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
}

async function commit(file: string, content: string): Promise<string> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the spec's own temp repo
  await writeFile(path.join(repo, file), content);
  git('add', file);
  git('-c', 'user.name=bench', '-c', 'user.email=bench@example.com', 'commit', '-q', '-m', file);
  return git('rev-parse', 'HEAD');
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'review-bench-spec-'));
  repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('review-bench worktrees', () => {
  it('checks each SHA out once, reads a file at a commit, and removes every worktree on close', async () => {
    const first = await commit('a.txt', 'one\n');
    const second = await commit('a.txt', 'two\n');
    const pool = await openWorktreePool(repo, root);
    const atFirst = await pool.at(first);
    expect(await pool.at(first)).toBe(atFirst);
    const atSecond = await pool.at(second);
    expect(atSecond).not.toBe(atFirst);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the pool's own worktree
    expect(await readFile(path.join(atFirst, 'a.txt'), 'utf8')).toBe('one\n');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the pool's own worktree
    expect(await readFile(path.join(atSecond, 'a.txt'), 'utf8')).toBe('two\n');
    expect(await pool.readAt(first, 'a.txt')).toBe('one\n');
    expect(await pool.readAt(first, 'missing.txt')).toBeNull();
    expect(git('worktree', 'list')).toContain(atFirst);
    await pool.close();
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the pool's own worktree
    expect(existsSync(atFirst)).toBe(false);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the pool's own worktree
    expect(existsSync(atSecond)).toBe(false);
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
    await expect(pool.at(first)).rejects.toThrow(/closed/);
  });

  it("reads the history a delivery's change request is rebuilt from", async () => {
    const triage = await commit('t.json', '{}\n');
    const other = await commit('a.txt', 'one\n');
    const again = await commit('t.json', '{"n":2}\n');
    const pool = await openWorktreePool(repo, root);
    expect(await pool.lastTouching(`${again}^`, 't.json')).toEqual({
      sha: triage,
      subject: 't.json',
    });
    expect(await pool.lastTouching(again, 't.json')).toEqual({ sha: again, subject: 't.json' });
    expect(await pool.lastTouching(other, 'missing.txt')).toBeNull();
    expect(await pool.commitsBetween(triage, again, ':(glob)*.json')).toEqual([again]);
    expect(await pool.commitsBetween(triage, again, '.')).toEqual([other, again]);
    expect(await pool.changedFiles(other, '.')).toEqual(['a.txt']);
    expect(await pool.changedFiles(triage, '.')).toEqual(['t.json']);
    await pool.close();
  });

  it('refuses a commit the repository lacks, and still closes clean', async () => {
    await commit('a.txt', 'one\n');
    const pool = await openWorktreePool(repo, root);
    await expect(pool.at('0123456789abcdef0123456789abcdef01234567')).rejects.toThrow(
      /is not in .* — fetch it first/,
    );
    await pool.close();
    expect(git('worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('says a folder outside any repository has no top level, and refuses it as the repository', async () => {
    expect(await gitTopLevel(root)).toBeNull();
    expect(await gitTopLevel(repo)).toBe(await realTop(repo));
    await expect(openWorktreePool(root, root)).rejects.toThrow(/is not a git repository/);
  });
});

// `git rev-parse --show-toplevel` answers with the real path (macOS's /var is /private/var).
async function realTop(dir: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return await realpath(dir);
}
