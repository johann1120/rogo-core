// Co-change mining (design-stage req §34) — the fold over `git log` output.
//
// The parsing is what breaks: commit messages containing what look like
// paths, a shallow clone with one commit, a file that changed alongside the
// query set exactly once. Tested as a pure function over canned log text so
// none of it needs a repository.

import type { SimpleGit } from 'simple-git';
import { describe, expect, it, vi } from 'vitest';

import {
  foldCoChange,
  GitLogCoChangeIndex,
} from '../../../src/governance/infrastructure/git/GitLogCoChangeIndex.js';

import { GitExecution } from '../../../src/shared/infrastructure/git/GitExecution.js';

// `--pretty=format:%x00%H --name-only` — NUL, sha, then the files.
function log(...commits: { sha: string; files: string[] }[]): string {
  return commits.map((c) => `\0${c.sha}\n${c.files.join('\n')}\n`).join('');
}

describe('foldCoChange', () => {
  it('counts files that changed alongside the query set', () => {
    const raw = log(
      { sha: 'aaa', files: ['src/pay.ts', 'src/pay.test.ts'] },
      { sha: 'bbb', files: ['src/pay.ts', 'src/pay.test.ts', 'docs/pay.md'] },
      { sha: 'ccc', files: ['src/pay.ts', 'src/pay.test.ts'] },
    );
    const report = foldCoChange(raw, new Set(['src/pay.ts']));
    expect(report.commitsScanned).toBe(3);
    expect(report.partners).toEqual([{ path: 'src/pay.test.ts', count: 3, lastSha: 'aaa' }]);
  });

  it('drops one-off partners — a single co-occurrence is noise', () => {
    const raw = log(
      { sha: 'aaa', files: ['src/pay.ts', 'src/pay.test.ts'] },
      { sha: 'bbb', files: ['src/pay.ts', 'src/pay.test.ts'] },
      { sha: 'ccc', files: ['src/pay.ts', 'README.md'] },
    );
    const report = foldCoChange(raw, new Set(['src/pay.ts']));
    expect(report.partners.map((p) => p.path)).toEqual(['src/pay.test.ts']);
  });

  it('never reports the query files as their own partners', () => {
    const raw = log(
      { sha: 'aaa', files: ['a.ts', 'b.ts'] },
      { sha: 'bbb', files: ['a.ts', 'b.ts'] },
    );
    const report = foldCoChange(raw, new Set(['a.ts', 'b.ts']));
    expect(report.partners).toEqual([]);
  });

  it('ignores commits that never touched the query set', () => {
    const raw = log(
      { sha: 'aaa', files: ['unrelated.ts', 'other.ts'] },
      { sha: 'bbb', files: ['unrelated.ts', 'other.ts'] },
    );
    const report = foldCoChange(raw, new Set(['src/pay.ts']));
    expect(report.commitsScanned).toBe(2);
    expect(report.partners).toEqual([]);
  });

  it('reports the most recent sha a partner was seen in', () => {
    // git log is newest-first, so the FIRST sighting is the latest commit.
    const raw = log(
      { sha: 'newest', files: ['a.ts', 'p.ts'] },
      { sha: 'oldest', files: ['a.ts', 'p.ts'] },
    );
    const report = foldCoChange(raw, new Set(['a.ts']));
    expect(report.partners[0]?.lastSha).toBe('newest');
  });

  it('says nothing about an empty history rather than throwing', () => {
    expect(foldCoChange('', new Set(['a.ts']))).toEqual({ partners: [], commitsScanned: 0 });
  });

  it('ranks partners by how often they travel together', () => {
    const raw = log(
      { sha: 'a', files: ['q.ts', 'often.ts', 'rare.ts'] },
      { sha: 'b', files: ['q.ts', 'often.ts'] },
      { sha: 'c', files: ['q.ts', 'often.ts', 'rare.ts'] },
    );
    const report = foldCoChange(raw, new Set(['q.ts']));
    expect(report.partners.map((p) => p.path)).toEqual(['often.ts', 'rare.ts']);
  });
});

function adapter(raw: (args: string[]) => Promise<string>) {
  const factory = vi.fn(() => ({ raw, outputHandler: vi.fn() }) as unknown as SimpleGit);
  const execution = new GitExecution(
    {},
    { repositoryOf: (dir) => Promise.resolve(dir), clientFactory: factory },
  );
  return { index: new GitLogCoChangeIndex(execution), factory };
}

describe('GitLogCoChangeIndex execution boundary', () => {
  it('mines through the injected shared executor without starting a process', async () => {
    const raw = vi.fn(() =>
      Promise.resolve(
        log({ sha: 'new', files: ['a.ts', 'pair.ts'] }, { sha: 'old', files: ['a.ts', 'pair.ts'] }),
      ),
    );
    const { index, factory } = adapter(raw);
    expect(await index.partners('/worktree', ['a.ts'])).toEqual({
      partners: [{ path: 'pair.ts', count: 2, lastSha: 'new' }],
      commitsScanned: 2,
    });
    expect(factory).toHaveBeenCalledWith(
      '/worktree',
      expect.objectContaining({ maxConcurrentProcesses: 1 }),
    );
    expect(raw).toHaveBeenCalledWith([
      'log',
      '--max-count=500',
      '--name-only',
      '--pretty=format:%x00%H',
    ]);
  });

  it('skips Git for no paths and retains the unavailable-history fallback', async () => {
    const raw = vi.fn(() => Promise.reject(new Error('history unavailable')));
    const { index, factory } = adapter(raw);
    expect(await index.partners('/worktree', [])).toEqual({ partners: [], commitsScanned: 0 });
    expect(factory).not.toHaveBeenCalled();
    expect(await index.partners('/worktree', ['a.ts'])).toEqual({
      partners: [],
      commitsScanned: 0,
    });
    expect(raw).toHaveBeenCalledOnce();
  });
});
