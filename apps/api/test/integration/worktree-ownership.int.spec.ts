// Worktree ownership and local work against REAL git in temp dirs
// (box-disk-maintenance 5.6, 5.7): every tree Rogo makes is locked with its
// owner, `rogo:<stack>:<crId>`, in the same command that adds it; a locked tree
// still goes through `removeWorktree` (`--force` twice); and what a tree holds
// that exists nowhere else — staged, unstaged, untracked, unpushed — is read
// the way the leftover reaper's clean-tree check needs it.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { worktreeOwnerReason } from '../../src/change-requests/core/domain/worktree-layout.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { holdsNoLocalWork } from '../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO_ID = 'repo-1';
const CR_ID = '0b9a7c1e-5f43-4f5e-9d0e-3a1b2c3d4e5f';
const CR_KEY = 'cr-1-ownership';
const BRANCH = 'feature/cr-1-ownership';
const DEV = 'ann';
const STACK = 'rogo-local';
const SAFE_BARE = { config: ['safe.bareRepository=all', 'safe.directory=*'] };

async function commitIn(dir: string, file: string): Promise<void> {
  await writeFile(path.join(dir, file), `${file}\n`);
  const g = simpleGit(dir, SAFE_BARE);
  await g.raw(['add', file]);
  await g.raw(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-m', file]);
}

describe('worktree ownership and local work (real git, temp dirs)', () => {
  let sourceRoot: string;
  let originBare: string;
  let scratch: string[];
  let svc: SimpleGitService;

  beforeEach(async () => {
    sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-own-source-'));
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-own-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-own-origin-'));
    originBare = path.join(originDir, 'origin.git');
    scratch = [sourceRoot, seed, originDir];

    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'seed@example.com');
    await g.addConfig('user.name', 'Seed');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    await writeFile(path.join(seed, '.gitignore'), '.env\n');
    await g.add('.');
    await g.commit('init');
    await simpleGit().clone(seed, originBare, ['--bare']);

    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve(CR_KEY),
      undefined,
      STACK,
    );
    await svc.ensureBareClone(REPO_ID, originBare);
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  function bareGit() {
    return simpleGit(path.join(sourceRoot, 'repos', `${REPO_ID}.git`), SAFE_BARE);
  }

  describe('the owner lock (5.6)', () => {
    it("locks Rogo's CR worktree with this stack and CR as it adds it", async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      expect(await svc.worktreeLockOwner(wt.path)).toBe(worktreeOwnerReason(STACK, CR_ID));
      expect(worktreeOwnerReason(STACK, CR_ID)).toBe(`rogo:${STACK}:${CR_ID}`);
    });

    it("locks a developer's worktree the same way", async () => {
      await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
      expect(await svc.resolveDevWorktreePath(REPO_ID, CR_ID, DEV)).toBe(dev.path);
      expect(await svc.worktreeLockOwner(dev.path)).toBe(worktreeOwnerReason(STACK, CR_ID));
    });

    it('a single --force does not remove a locked tree — the reason dropWorktree passes two', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await expect(bareGit().raw(['worktree', 'remove', '--force', wt.path])).rejects.toThrow(
        /locked/i,
      );
    });

    it('removeWorktree and removeDevWorktree still remove locked trees', async () => {
      await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);

      await svc.removeDevWorktree(REPO_ID, CR_ID, DEV);
      expect(await svc.listDevWorktrees(REPO_ID, CR_ID)).toEqual([]);
      await svc.removeWorktree(REPO_ID, CR_ID, BRANCH);
      expect(await svc.worktreeExists(REPO_ID, CR_ID)).toBe(false);
      const list = await bareGit().raw(['worktree', 'list', '--porcelain']);
      expect(list).not.toContain(CR_KEY);
    });

    it('reads null for an unlocked tree, and the reason as written for a hand-locked one', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await bareGit().raw(['worktree', 'unlock', wt.path]);
      expect(await svc.worktreeLockOwner(wt.path)).toBeNull();
      await bareGit().raw(['worktree', 'lock', '--reason', 'rogo:rogo-develop:other', wt.path]);
      expect(await svc.worktreeLockOwner(wt.path)).toBe('rogo:rogo-develop:other');
      await bareGit().raw(['worktree', 'unlock', wt.path]);
      await bareGit().raw(['worktree', 'lock', wt.path]);
      expect(await svc.worktreeLockOwner(wt.path)).toBe('');
    });

    it('throws for a path that is not there', async () => {
      await expect(svc.worktreeLockOwner(path.join(sourceRoot, 'nowhere'))).rejects.toThrow();
    });
  });

  describe('local work (5.7)', () => {
    it('a fresh tree holds none', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const work = await svc.worktreeLocalWork(wt.path);
      expect(work).toEqual({ state: 'read', staged: 0, unstaged: 0, untracked: 0, unpushed: 0 });
      expect(holdsNoLocalWork(work)).toBe(true);
    });

    it('counts a staged file', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await writeFile(path.join(wt.path, 'staged.txt'), 'x\n');
      await simpleGit(wt.path, SAFE_BARE).raw(['add', 'staged.txt']);
      const work = await svc.worktreeLocalWork(wt.path);
      expect(work).toMatchObject({ state: 'read', staged: 1, unstaged: 0, untracked: 0 });
      expect(holdsNoLocalWork(work)).toBe(false);
    });

    it('counts an unstaged change', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await writeFile(path.join(wt.path, 'README.md'), 'changed\n');
      const work = await svc.worktreeLocalWork(wt.path);
      expect(work).toMatchObject({ state: 'read', staged: 0, unstaged: 1, untracked: 0 });
      expect(holdsNoLocalWork(work)).toBe(false);
    });

    it('counts an untracked file, even inside a new folder', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await mkdir(path.join(wt.path, 'new', 'deep'), { recursive: true });
      await writeFile(path.join(wt.path, 'new', 'deep', 'a.txt'), 'x\n');
      await writeFile(path.join(wt.path, 'new', 'b.txt'), 'x\n');
      const work = await svc.worktreeLocalWork(wt.path);
      expect(work).toMatchObject({ state: 'read', staged: 0, unstaged: 0, untracked: 2 });
    });

    it('does not count an ignored file', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await writeFile(path.join(wt.path, '.env'), 'SECRET=1\n');
      expect(holdsNoLocalWork(await svc.worktreeLocalWork(wt.path))).toBe(true);
    });

    it('counts a commit no origin ref holds, and stops once it is pushed', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await commitIn(wt.path, 'local.txt');
      expect(await svc.worktreeLocalWork(wt.path)).toMatchObject({ state: 'read', unpushed: 1 });

      await svc.pushBranch(REPO_ID, originBare, BRANCH);
      await svc.ensureBareClone(REPO_ID, originBare);
      expect(holdsNoLocalWork(await svc.worktreeLocalWork(wt.path))).toBe(true);
    });

    it("counts a developer's unpushed commit in their tree", async () => {
      await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
      await commitIn(dev.path, 'mine.txt');
      expect(await svc.worktreeLocalWork(dev.path)).toMatchObject({ state: 'read', unpushed: 1 });
    });

    it('a missing tree is missing', async () => {
      expect(await svc.worktreeLocalWork(path.join(sourceRoot, 'gone'))).toEqual({
        state: 'missing',
      });
    });

    it('a directory that is not a worktree root is unreadable, never clean', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const inside = path.join(wt.path, 'sub');
      await mkdir(inside);
      const nested = await svc.worktreeLocalWork(inside);
      expect(nested.state).toBe('unreadable');
      const plain = await mkdtemp(path.join(tmpdir(), 'rogo-own-plain-'));
      scratch.push(plain);
      const notGit = await svc.worktreeLocalWork(plain);
      expect(notGit.state).toBe('unreadable');
      expect(holdsNoLocalWork(notGit)).toBe(false);
    });
  });
});
