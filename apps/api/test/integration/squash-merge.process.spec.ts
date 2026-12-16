// A change request lands as ONE commit (_plans/cr-lands-as-one-commit.md 2.1, 2.6), against REAL
// git in temp dirs: SimpleGitService.squashMerge squashes a CR branch of several commits into one
// commit on the target, whose tree is the branch head's; LocalGitIntegrator pushes it to origin
// with the landing message; a conflict fails and leaves nothing behind; deleteRemoteBranch removes
// the landed branch on origin. No network, no GitHub.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { gitLimitsOf } from '../../src/change-requests/core/domain/git-limits.js';
import { LocalGitIntegrator } from '../../src/change-requests/infrastructure/git/LocalGitIntegrator.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
const CR_KEY = 'cr-1-squash';
const BRANCH = 'feature/cr-1-squash';
const TARGET = 'develop';
// Reading a bare repo on a host with safe.bareRepository=explicit needs the flags the service uses.
const SAFE_BARE = { config: ['safe.bareRepository=all', 'safe.directory=*'] };

async function rev(git: ReturnType<typeof simpleGit>, ref: string): Promise<string> {
  const out = await git.revparse([ref]);
  return out.trim();
}

describe('a change request lands as one commit (real git, temp dirs)', () => {
  let sourceRoot: string;
  let seed: string;
  let originBare: string;
  let scratch: string[];
  let svc: SimpleGitService;

  beforeEach(async () => {
    sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-squash-source-'));
    seed = await mkdtemp(path.join(tmpdir(), 'rogo-squash-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-squash-origin-'));
    originBare = path.join(originDir, 'origin.git');
    scratch = [sourceRoot, seed, originDir];

    const g = simpleGit(seed);
    await g.init(['-b', TARGET]);
    await g.addConfig('user.email', 'someone@example.com');
    await g.addConfig('user.name', 'Someone');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    await writeFile(path.join(seed, 'shared.txt'), 'base\n');
    await g.add('.');
    await g.commit('init');
    await simpleGit().clone(seed, originBare, ['--bare']);

    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve(CR_KEY),
    );
    await svc.ensureBareClone(REPO_ID, originBare);
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  function bareGit() {
    return simpleGit(path.join(sourceRoot, 'repos', `${REPO_ID}.git`), SAFE_BARE);
  }
  function originGit() {
    return simpleGit(originBare, SAFE_BARE);
  }

  // A CR branch of three commits, the last one taking a file away.
  async function crBranchOfThreeCommits(): Promise<string> {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, TARGET);
    await svc.writeFile(wt.path, 'src/a.ts', 'export const a = 1;\n');
    await svc.commitAll(wt.path, '[CR-1] Phase 1: a');
    await svc.writeFile(wt.path, 'src/b.ts', 'export const b = 2;\n');
    await svc.writeFile(wt.path, 'shared.txt', 'changed by the CR\n');
    await svc.commitAll(wt.path, '[CR-1] Phase 2: b');
    await svc.writeFile(wt.path, 'src/a.ts', 'export const a = 3;\n');
    await svc.commitAll(wt.path, '[CR-1] Phase 3: a again');
    return wt.path;
  }

  // Someone else lands a commit on origin's target after Rogo's clone.
  async function landOnOrigin(relPath: string, content: string): Promise<string> {
    const g = simpleGit(seed);
    await writeFile(path.join(seed, relPath), content);
    await g.add('.');
    await g.commit(`origin: ${relPath}`);
    await g.push(originBare, TARGET);
    return rev(g, 'HEAD');
  }

  it('a branch of several commits lands as ONE commit whose tree is the branch head’s, pushed to origin', async () => {
    await crBranchOfThreeCommits();
    const before = await rev(originGit(), TARGET);
    const branchHead = await rev(bareGit(), BRANCH);
    expect(await svc.commitsAhead(REPO_ID, TARGET, BRANCH)).toBe(3);

    const integrator = new LocalGitIntegrator(svc);
    const result = await integrator.integrate({
      changeRequestId: CR_ID,
      repoId: REPO_ID,
      repoUrl: originBare,
      featureBranch: BRANCH,
      targetBranch: TARGET,
      title: '[CR-1] squash',
      body: 'body',
      crNumber: 1,
      crTitle: 'squash',
      phaseSummaries: ['Phase 1: a', 'Phase 2: b', 'Phase 3: a again'],
      merge: true,
      limits: gitLimitsOf(null),
    });

    expect(result.merged).toBe(true);
    const sha = result.mergeSha ?? '';
    // Origin's target is the landed commit, exactly one commit past where it was.
    expect(await rev(originGit(), TARGET)).toBe(sha);
    const landed = await originGit().raw(['rev-list', `${before}..${TARGET}`]);
    expect(landed.trim().split('\n')).toEqual([sha]);
    // One parent — no merge commit — and it is the target as it was.
    const parents = await originGit().raw(['log', '-1', '--format=%P', sha]);
    expect(parents.trim()).toBe(before);
    // The tree on the target is the branch head's tree, whole.
    expect(await rev(originGit(), `${sha}^{tree}`)).toBe(
      await rev(bareGit(), `${branchHead}^{tree}`),
    );
    // The landing message, Rogo's identity.
    const message = await originGit().raw(['log', '-1', '--format=%B', sha]);
    expect(message.trim()).toBe('[CR-1] squash\n\n- Phase 1: a\n- Phase 2: b\n- Phase 3: a again');
    const who = await originGit().raw(['log', '-1', '--format=%an <%ae>|%cn <%ce>', sha]);
    expect(who.trim()).toBe('Rogo Bot <rogo-bot@example.com>|Rogo Bot <rogo-bot@example.com>');
    // None of the branch's own commits reached the target.
    const subjects = await originGit().raw(['log', '--format=%s', TARGET]);
    expect(subjects).not.toContain('Phase 2: b');
  });

  it('lands on origin’s current tip when the target moved, keeping what landed there', async () => {
    await crBranchOfThreeCommits();
    const moved = await landOnOrigin('MEANWHILE.md', 'origin moved while the CR ran\n');
    await svc.ensureBareClone(REPO_ID, originBare);

    const { sha } = await svc.squashMerge(REPO_ID, BRANCH, TARGET, '[CR-1] squash');
    await svc.pushBranch(REPO_ID, originBare, TARGET);

    expect((await bareGit().raw(['log', '-1', '--format=%P', sha])).trim()).toBe(moved);
    const files = await originGit().raw(['ls-tree', '-r', '--name-only', TARGET]);
    expect(files.split('\n')).toEqual(
      expect.arrayContaining(['MEANWHILE.md', 'src/a.ts', 'src/b.ts', 'shared.txt']),
    );
  });

  it('a conflict fails, leaves the target where origin has it and no merge worktree behind', async () => {
    await crBranchOfThreeCommits();
    const theirs = await landOnOrigin('shared.txt', 'changed on origin too\n');
    await svc.ensureBareClone(REPO_ID, originBare);

    await expect(svc.squashMerge(REPO_ID, BRANCH, TARGET, '[CR-1] squash')).rejects.toThrow(
      /conflict/i,
    );

    // The bare's target went no further than origin's tip, and nothing was pushed.
    expect(await rev(bareGit(), `refs/heads/${TARGET}`)).toBe(theirs);
    expect(await rev(originGit(), TARGET)).toBe(theirs);
    // The throwaway worktree is gone, from disk and from git's list.
    const tmpWt = path.join(sourceRoot, 'repos', `${REPO_ID}-worktrees`, `_merge-${TARGET}`);
    await expect(stat(tmpWt)).rejects.toThrow();
    const listed = await bareGit().raw(['worktree', 'list', '--porcelain']);
    expect(listed).not.toContain(`_merge-${TARGET}`);
  });

  it('a branch that changes nothing on the target makes no commit', async () => {
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, TARGET);
    const before = await rev(bareGit(), `origin/${TARGET}`);

    const { sha } = await svc.squashMerge(REPO_ID, BRANCH, TARGET, '[CR-1] nothing');

    expect(sha).toBe(before);
    expect(await rev(bareGit(), `refs/heads/${TARGET}`)).toBe(before);
  });

  it('deleteRemoteBranch removes the landed branch on origin, and a second delete is a no-op', async () => {
    await crBranchOfThreeCommits();
    await svc.pushBranch(REPO_ID, originBare, BRANCH);
    expect(await svc.remoteHead(REPO_ID, originBare, BRANCH)).not.toBeNull();

    await svc.deleteRemoteBranch(REPO_ID, originBare, BRANCH);

    expect(await svc.remoteHead(REPO_ID, originBare, BRANCH)).toBeNull();
    const branches = await originGit().raw(['branch', '--list']);
    expect(branches).not.toContain(BRANCH);
    // The local branch, Rogo's own, is untouched: the workflow removes it with the worktree.
    expect(await svc.headSha(REPO_ID, BRANCH)).not.toBeNull();
    await expect(svc.deleteRemoteBranch(REPO_ID, originBare, BRANCH)).resolves.toBeUndefined();
  });

  // _plans/cr-lands-as-one-commit.md 1.3: Rogo's CR folder is never a commit, whichever way it is
  // staged — a whole-tree commit, an explicit path, or an agent's `git add -f`.
  describe('the CR folder is never committed', () => {
    const STEP = '_rogo/change-requests/CR-1-squash/steps/s/cycle-1/result.md';

    it('a whole-tree commit leaves it out; the code beside it is committed', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, TARGET);
      await svc.writeFile(wt.path, STEP, 'VERDICT: completed\n');
      await svc.writeFile(wt.path, 'src/a.ts', 'export const a = 1;\n');
      const { committed } = await svc.commitAll(wt.path, '[CR-1] Phase 1: a');
      expect(committed).toBe(true);
      const files = await simpleGit(wt.path, SAFE_BARE).raw([
        'show',
        '--name-only',
        '--format=',
        'HEAD',
      ]);
      expect(files.trim().split('\n')).toEqual(['src/a.ts']);
      // Still on disk, for the agents of later steps.
      expect((await stat(path.join(wt.path, STEP))).isFile()).toBe(true);
      // And git ignores it: `status` does not list it.
      const status = await simpleGit(wt.path, SAFE_BARE).raw(['status', '--porcelain']);
      expect(status).not.toContain('_rogo/change-requests');
    });

    it('an explicit CR-folder path commits nothing', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, TARGET);
      await svc.writeFile(wt.path, STEP, 'VERDICT: completed\n');
      expect(await svc.commitAll(wt.path, 'rogo: step', { paths: [STEP] })).toEqual({
        committed: false,
        sha: null,
      });
    });

    it('a force-added CR-folder file is unstaged before the commit', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, TARGET);
      await svc.writeFile(wt.path, STEP, 'VERDICT: completed\n');
      await svc.writeFile(wt.path, 'src/b.ts', 'export const b = 2;\n');
      await simpleGit(wt.path, SAFE_BARE).raw(['add', '-f', STEP]);
      await svc.commitAll(wt.path, '[CR-1] Phase 1: b');
      const files = await simpleGit(wt.path, SAFE_BARE).raw([
        'show',
        '--name-only',
        '--format=',
        'HEAD',
      ]);
      expect(files.trim().split('\n')).toEqual(['src/b.ts']);
    });

    // 2.4: a branch that still carries a step record (one started before they left git) lands
    // without it — the target's CR folder stays as it was.
    it('a squash brings none of a branch’s step records onto the target', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, TARGET);
      const g = simpleGit(wt.path, SAFE_BARE);
      await svc.writeFile(wt.path, STEP, 'VERDICT: completed\n');
      await g.raw(['add', '-f', STEP]);
      await g.raw([
        '-c',
        'user.name=Old Rogo',
        '-c',
        'user.email=old@example.com',
        'commit',
        '-m',
        'rogo: an old step commit',
      ]);
      await svc.writeFile(wt.path, 'src/c.ts', 'export const c = 3;\n');
      await svc.commitAll(wt.path, '[CR-1] Phase 1: c');

      const { sha } = await svc.squashMerge(REPO_ID, BRANCH, TARGET, '[CR-1] squash');
      const landed = await bareGit().raw(['show', '--name-only', '--format=', sha]);
      expect(landed.trim().split('\n')).toEqual(['src/c.ts']);
    });
  });
  it("a repository's own git identity authors and commits Rogo's commits, not Rogo Bot", async () => {
    const own = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve(CR_KEY),
      undefined,
      'unknown',
      undefined,
      undefined,
      (id) =>
        Promise.resolve(id === REPO_ID ? { name: 'Johann', email: 'johann@shyfox.ai' } : null),
    );
    const wt = await own.createWorktree(REPO_ID, CR_ID, BRANCH, TARGET);
    await own.writeFile(wt.path, 'src/a.ts', 'export const a = 1;\n');
    await own.commitAll(wt.path, '[CR-1] Phase 1: a', { repoId: REPO_ID });
    const phase = await bareGit().raw(['log', '-1', '--format=%an <%ae>|%cn <%ce>', BRANCH]);
    expect(phase.trim()).toBe('Johann <johann@shyfox.ai>|Johann <johann@shyfox.ai>');

    const { sha } = await own.squashMerge(REPO_ID, BRANCH, TARGET, '[CR-1] own identity');
    const landed = await bareGit().raw(['log', '-1', '--format=%an <%ae>|%cn <%ce>', sha]);
    expect(landed.trim()).toBe('Johann <johann@shyfox.ai>|Johann <johann@shyfox.ai>');
  });
});
