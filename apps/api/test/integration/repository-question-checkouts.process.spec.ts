import { chmod, lstat, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { repositoryQuestionOwnerReason } from '../../src/change-requests/core/domain/worktree-layout.js';
import { GitRepositoryQuestionCheckouts } from '../../src/models/infrastructure/git/GitRepositoryQuestionCheckouts.js';
import { ReadOnlyWorktrees } from '../../src/shared/infrastructure/git/ReadOnlyWorktrees.js';
import { SAFE_BARE } from '../../src/shared/infrastructure/git/safe-bare.js';
import { describeQuestionCheckouts } from '../port-contracts/RepositoryQuestionCheckouts.contract.js';

async function world() {
  const root = await mkdtemp(path.join(tmpdir(), 'rogo-question-'));
  const seed = simpleGit(root);
  await seed.init(['-b', 'main']);
  await seed.addConfig('user.name', 'Fixture');
  await seed.addConfig('user.email', 'fixture@example.org');
  await writeFile(path.join(root, 'value.txt'), 'first');
  await symlink('../../outside', path.join(root, 'escape'));
  await seed.add('.');
  await seed.commit('first');
  const revision = (await seed.revparse(['HEAD'])).trim();
  await writeFile(path.join(root, 'value.txt'), 'second');
  await seed.commit('second', ['value.txt']);
  const bare = path.join(root, 'repository.git');
  await seed.clone(root, bare, ['--bare']);
  await writeFile(path.join(bare, 'hooks', 'post-checkout'), '#!/bin/sh\nexit 1\n', {
    mode: 0o755,
  });
  const git = simpleGit(bare, SAFE_BARE);
  const baseDir = path.join(root, 'questions');
  const treesFor = (stack: string) =>
    new ReadOnlyWorktrees({
      sourceRoot: root,
      baseDir,
      owner: (id) => repositoryQuestionOwnerReason(stack, id),
      resolveRepoRoot: () => Promise.resolve('repository'),
      git: {
        ensureBareClone: () => Promise.reject(new Error('Missing pin')),
        headSha: () => Promise.resolve(revision),
      },
      repositories: {
        findById: (id) =>
          Promise.resolve({
            id,
            name: 'app',
            projectId: 'project',
            description: null,
            repoUrl: bare,
            defaultBranch: 'main',
            clonePath: null,
            settings: {},
            assuranceLevelPin: null,
            allowDirectMerge: true,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
      },
    });
  const trees = treesFor('local');
  const port = new GitRepositoryQuestionCheckouts(trees);
  const head = async (dir: string) => {
    const stats = await lstat(dir).catch(() => null);
    if (!stats) return null;
    return (await simpleGit(dir).revparse(['HEAD'])).trim();
  };
  return { root, port, trees, treesFor, git, revision, head };
}

let h: Awaited<ReturnType<typeof world>>;
beforeEach(async () => {
  h = await world();
});
afterEach(async () => {
  for (const id of await h.trees.ids()) await h.trees.release(id);
  await rm(h.root, { recursive: true, force: true });
});

describeQuestionCheckouts('git', () => h);

it('keeps writes, hooks, symlinks and the newer tip out of both roots and detects a tampered copy', async () => {
  const main = await h.port.prepare('repository', h.revision);
  const copy = await main.lookOnlyCopy.open();
  for (const cwd of [main.cwd, copy.path]) {
    expect(await readFile(path.join(cwd, 'value.txt'), 'utf8')).toBe('first');
    expect((await lstat(path.join(cwd, 'escape'))).isSymbolicLink()).toBe(false);
    expect((await lstat(cwd)).mode & 0o222).toBe(0);
    expect((await lstat(path.join(cwd, 'value.txt'))).mode & 0o222).toBe(0);
  }
  const records = await h.git.raw(['worktree', 'list', '--porcelain']);
  expect(records.match(/locked rogo:local:repository-question:/g)).toHaveLength(2);
  const target = path.join(copy.path, 'value.txt');
  await chmod(target, 0o644);
  await writeFile(target, 'changed');
  expect((await main.lookOnlyCopy.changes(copy)).paths).toEqual(['value.txt']);
  expect(await readFile(path.join(main.cwd, 'value.txt'), 'utf8')).toBe('first');
  await main.release();
  expect(await h.trees.ids()).toEqual([]);
});

it('releases a partially prepared checkout', async () => {
  await expect(h.port.prepare('repository', '0'.repeat(40))).rejects.toThrow('Missing pin');
  expect(await h.trees.ids()).toEqual([]);
});

it('reclaims only inactive checkouts with the exact owner lock', async () => {
  const foreign = h.treesFor('another');
  const pins = [{ repositoryId: 'repository', sha: h.revision }];
  const old = await h.trees.prepare('old', pins);
  const other = await foreign.prepare('other', pins);
  const recent = await h.trees.prepare('recent', pins);
  const unlocked = await h.trees.prepare('unlocked', pins);
  await h.git.raw(['worktree', 'unlock', path.join(unlocked.root, 'app')]);
  const active = await h.port.prepare('repository', h.revision);
  for (const dir of [old.root, other.root, unlocked.root, path.dirname(active.cwd)])
    await utimes(dir, 0, 0);
  const next = await h.port.prepare('repository', h.revision);
  expect(await h.head(path.join(old.root, 'app'))).toBeNull();
  for (const dir of [other.root, recent.root, unlocked.root])
    expect(await h.head(path.join(dir, 'app'))).toBe(h.revision);
  expect(await h.head(active.cwd)).toBe(h.revision);
  await active.release();
  await next.release();
  await foreign.release('other');
  await h.trees.release('recent');
  await h.trees.release('unlocked');
});
