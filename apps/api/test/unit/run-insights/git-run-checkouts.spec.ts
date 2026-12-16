// The run record's git adapters on real repositories (_plans/cr-retro/run-analysis-service.md,
// 4.2 and 6.2): a bundle of an attempt's commits made in one clone survives into another, where
// an analysis checks it out read-only, reads its files and diffs, works a throwaway copy, and is
// released without a trace. The same clones are the repositories' commit log (RepositoryLog,
// top-improvements-tool 2.4): its shared contract runs here on real git.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp sandbox */

import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GitRunCheckouts } from '../../../src/run-insights/infrastructure/git/run-analysis/GitRunCheckouts.js';
import { GitRunCodeArchive } from '../../../src/run-insights/infrastructure/git/run-record/GitRunCodeArchive.js';
import { describeRepositoryLogContract } from '../../port-contracts/RepositoryLog.contract.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

function resolveRepoRoot(): Promise<string> {
  return Promise.resolve('r');
}

describe('the run record git adapters', () => {
  let sandbox: string;
  let sourceRoot: string;
  let work: string;
  let base: string;
  let delivered: string;
  const REPO = 'repo-1';

  beforeEach(async () => {
    sandbox = await mkdtemp(path.join(os.tmpdir(), 'run-git-'));
    sourceRoot = path.join(sandbox, 'source');
    work = path.join(sandbox, 'work');
    execFileSync('mkdir', ['-p', work, sourceRoot]);
    git(work, 'init', '-q', '-b', 'main');
    await writeFile(path.join(work, 'README.md'), 'base\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'base');
    base = git(work, 'rev-parse', 'HEAD');
    // The clone Rogo keeps: `<sourceRoot>/<clone root>.git`.
    git(sandbox, 'clone', '-q', '--bare', work, path.join(sourceRoot, 'r.git'));
    // The CR's attempt: a commit the clone gets, as the branch would bring it.
    git(work, 'checkout', '-q', '-b', 'cr-1');
    await writeFile(path.join(work, 'src.ts'), 'export const x = 1;\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'attempt');
    delivered = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', path.join(sourceRoot, 'r.git'), 'cr-1');
  });

  afterEach(async () => {
    // A checkout left read-only on purpose would refuse the removal.
    execFileSync('chmod', ['-R', 'u+w', sandbox]);
    await rm(sandbox, { recursive: true, force: true });
  });

  it('bundles an attempt, and an empty range is no bundle', async () => {
    const archive = new GitRunCodeArchive(sourceRoot, resolveRepoRoot);
    expect(await archive.bundle(REPO, { from: delivered, to: delivered, exclude: ['main'] })).toBe(
      'empty',
    );
    const bundle = await archive.bundle(REPO, {
      from: base,
      to: delivered,
      exclude: ['main', 'gone'],
    });
    expect(bundle).toBeInstanceOf(Uint8Array);
    expect(await archive.readFile(REPO, delivered, 'src.ts')).toBe('export const x = 1;\n');
    expect(await archive.readFile(REPO, delivered, 'nope.ts')).toBeNull();
    // No temp ref is left behind.
    expect(git(path.join(sourceRoot, 'r.git'), 'for-each-ref', 'refs/rogo/')).toBe('');
  });

  it('checks a bundle out read-only after the branch is gone, then leaves nothing', async () => {
    const archive = new GitRunCodeArchive(sourceRoot, resolveRepoRoot);
    const bundle = await archive.bundle(REPO, { from: base, to: delivered, exclude: ['main'] });
    if (bundle === 'empty') throw new Error('expected a bundle');
    // The branch is deleted and its objects pruned: only the bundle still holds the commit.
    const bare = path.join(sourceRoot, 'r.git');
    git(bare, 'branch', '-D', 'cr-1');
    git(bare, 'reflog', 'expire', '--expire=now', '--all');
    git(bare, 'gc', '-q', '--prune=now');
    expect(() => git(bare, 'cat-file', '-e', `${delivered}^{commit}`)).toThrow();

    const checkouts = new GitRunCheckouts({ dataDir: sandbox, sourceRoot, resolveRepoRoot });
    const prepared = await checkouts.prepare('an-1', [
      { repositoryId: REPO, name: 'target', head: delivered, bundles: [bundle] },
    ]);
    const dir = prepared.dirs[0];
    expect(dir?.problem).toBeNull();
    const target = path.join(prepared.root, 'target');
    expect(await readFile(path.join(target, 'src.ts'), 'utf8')).toBe('export const x = 1;\n');
    // Read-only.
    expect(((await stat(path.join(target, 'src.ts'))).mode & 0o222) === 0).toBe(true);
    expect(
      [...((await checkouts.files(REPO, delivered)) ?? [])].toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['README.md', 'src.ts']);
    expect(await checkouts.diff(REPO, { toSha: delivered })).toContain('+export const x = 1;');

    // A throwaway copy: a write there is seen, and goes with the copy.
    const access_ = checkouts.lookOnlyCopy('an-1');
    const copy = await access_.open();
    await writeFile(path.join(copy.path, 'target', 'src.ts'), 'changed\n');
    expect(await access_.changes(copy)).toEqual({
      paths: ['target/src.ts'],
      indexMoved: false,
      headMoved: false,
    });
    await access_.remove(copy);
    await expect(access(copy.path)).rejects.toThrow();
    expect(await readFile(path.join(target, 'src.ts'), 'utf8')).toBe('export const x = 1;\n');

    await checkouts.release('an-1');
    await expect(access(prepared.root)).rejects.toThrow();
    expect(git(bare, 'for-each-ref', 'refs/rogo/')).toBe('');
    expect(git(bare, 'worktree', 'list')).not.toContain('an-1');
  });

  it('sweeps what no open analysis holds', async () => {
    const checkouts = new GitRunCheckouts({ dataDir: sandbox, sourceRoot, resolveRepoRoot });
    await checkouts.prepare('an-open', [
      { repositoryId: REPO, name: 'target', head: base, bundles: [] },
    ]);
    await checkouts.prepare('an-left', [
      { repositoryId: REPO, name: 'target', head: base, bundles: [] },
    ]);
    expect(await checkouts.sweep(['an-open'])).toEqual(['an-left']);
    await access(path.join(sandbox, 'worktrees', 'run-analysis', 'an-open'));
    await expect(
      access(path.join(sandbox, 'worktrees', 'run-analysis', 'an-left')),
    ).rejects.toThrow();
  });

  it('names a bundle the clone cannot take, and still prepares the rest', async () => {
    const checkouts = new GitRunCheckouts({ dataDir: sandbox, sourceRoot, resolveRepoRoot });
    const prepared = await checkouts.prepare('an-2', [
      { repositoryId: REPO, name: 'target', head: 'f'.repeat(40), bundles: [] },
    ]);
    expect(prepared.dirs[0]?.problem).toBeTruthy();
    await checkouts.release('an-2');
  });
});

// The commit log on real git: each harness a bare clone of its own, `repo-1` only.
const logSandboxes: string[] = [];
afterAll(async () => {
  for (const dir of logSandboxes) await rm(dir, { recursive: true, force: true });
});

describeRepositoryLogContract('GitRunCheckouts', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'run-git-log-'));
  logSandboxes.push(sandbox);
  const sourceRoot = path.join(sandbox, 'source');
  const work = path.join(sandbox, 'work');
  execFileSync('mkdir', ['-p', work, sourceRoot]);
  git(work, 'init', '-q', '-b', 'main');
  const log = new GitRunCheckouts({
    dataDir: path.join(sandbox, 'data'),
    sourceRoot,
    resolveRepoRoot: (repositoryId) =>
      repositoryId === 'repo-1'
        ? Promise.resolve('r')
        : Promise.reject(new Error(`no repository ${repositoryId}`)),
  });
  return {
    log,
    seed: async (_repositoryId, commits) => {
      const shas: string[] = [];
      for (const commit of commits) {
        for (const [file, content] of Object.entries(commit.files)) {
          execFileSync('mkdir', ['-p', path.dirname(path.join(work, file))]);
          await writeFile(path.join(work, file), content);
        }
        git(work, 'add', '.');
        git(work, 'commit', '-q', '-m', commit.subject);
        shas.push(git(work, 'rev-parse', 'HEAD'));
      }
      git(sandbox, 'clone', '-q', '--bare', work, path.join(sourceRoot, 'r.git'));
      return shas;
    },
  };
});
