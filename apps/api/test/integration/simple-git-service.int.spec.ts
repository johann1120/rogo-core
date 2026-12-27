// SimpleGitService write side (Phase 8) against REAL git in temp dirs. Builds
// a bare origin (the local-fixture recipe), clones it per-repo, then exercises
// commitAll / commitsAhead / squashMerge / pushBranch. No network, no GitHub.
/* eslint-disable security/detect-non-literal-fs-filename */

import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { itemsOf } from '../../src/change-requests/core/pipeline/base-conflict/hunks.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';

import {
  type GitBlobFixture,
  gitBlobFixture,
  legacyTreeEvidence,
  mixedBlobHistory,
} from '../_helpers/git-blob-fixture.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
// The CR's on-disk directory name — `cr-<n>-<slug>`, what `crKey` composes
// from the row. The service resolves it; the id never reaches a path.
const CR_KEY = 'cr-1-git';
const BRANCH = 'feature/cr-1-git';

// A service that places the repo's env file, `<root>/_local/repo/.env`, at `envPath`.
function withEnv(sourceRoot: string, envPath: string): SimpleGitService {
  return new SimpleGitService(
    sourceRoot,
    new FakeGitAuthProvider(),
    (id) => Promise.resolve(path.posix.join('repos', id)),
    () => Promise.resolve(CR_KEY),
    () =>
      Promise.resolve({
        file: path.join(sourceRoot, '_local', 'repo', '.env'),
        envPath,
        maskKeys: [],
      }),
  );
}

async function localEnv(sourceRoot: string, body: string): Promise<void> {
  await mkdir(path.join(sourceRoot, '_local', 'repo'), { recursive: true });
  await writeFile(path.join(sourceRoot, '_local', 'repo', '.env'), body);
}

describe('SimpleGitService write side (real git, temp dirs)', () => {
  let sourceRoot: string;
  let seed: string;
  let originBare: string;
  let scratch: string[];
  let svc: SimpleGitService;

  beforeEach(async () => {
    sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-git-source-'));
    seed = await mkdtemp(path.join(tmpdir(), 'rogo-git-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-git-origin-'));
    originBare = path.join(originDir, 'origin.git');
    scratch = [sourceRoot, seed, originDir];

    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    await g.add('.');
    await g.commit('init');
    await simpleGit().clone(seed, originBare, ['--bare']);

    // Resolver maps the repoId to a clone root under SOURCE_ROOT. `repos/<id>`
    // keeps the on-disk layout this test asserts:
    // `<sourceRoot>/repos/<id>.git` and `<sourceRoot>/repos/<id>-worktrees/<crKey>`.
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

  // Reading the bare repo on a host with safe.bareRepository=explicit needs
  // the same safe flags the service uses.
  const SAFE_BARE = { config: ['safe.bareRepository=all', 'safe.directory=*'] };
  function bareGit() {
    return simpleGit(path.join(sourceRoot, 'repos', `${REPO_ID}.git`), SAFE_BARE);
  }

  // Someone else lands a commit on origin's develop after Rogo's clone —
  // the case every "what origin has" read must survive.
  async function advanceOrigin(relPath: string, content: string): Promise<string> {
    const g = simpleGit(seed);
    await writeFile(path.join(seed, relPath), content);
    await g.add('.');
    await g.commit(`origin: ${relPath}`);
    await g.push(originBare, 'develop');
    return (await g.revparse(['HEAD'])).trim();
  }

  // cr-test-must-not-merge Phase 1b — the bare mirrors origin under
  // refs/remotes/origin/*, and everything that means "origin's branch" reads
  // that mirror. A CR was once cut from a `main` the bare had not refreshed
  // since day one; these pin the fix.
  describe('origin mirror', () => {
    it('createWorktree bases on origin’s CURRENT tip, and diff / commitsAhead read the same base', async () => {
      const tip = await advanceOrigin('AFTER-CLONE.md', 'landed on origin after the clone\n');
      // What a CR create does: refresh, then branch.
      await svc.ensureBareClone(REPO_ID, originBare);
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const head = (await simpleGit(wt.path, SAFE_BARE).revparse(['HEAD'])).trim();
      expect(head).toBe(tip);
      expect(await svc.commitsAhead(REPO_ID, 'develop', BRANCH)).toBe(0);
      expect(await svc.diff(REPO_ID, CR_ID, 'develop')).toBe('');
      // The stale local ref is not what anything reads any more.
      const mirrored = (await bareGit().revparse(['origin/develop'])).trim();
      expect(mirrored).toBe(tip);
    });

    it('squashMerge lands on origin’s current tip so the push that follows is a fast-forward', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await svc.writeFile(wt.path, 'src/feature.ts', 'export const feature = true;\n');
      await svc.commitAll(wt.path, '[CR-1] feature');
      const moved = await advanceOrigin('MEANWHILE.md', 'origin moved while the CR ran\n');
      // The closer's path: refresh, integrate, push.
      await svc.ensureBareClone(REPO_ID, originBare);
      const { sha } = await svc.squashMerge(REPO_ID, BRANCH, 'develop', '[CR-1] feature');
      await svc.pushBranch(REPO_ID, originBare, 'develop');
      const firstParent = (await bareGit().revparse([`${sha}^1`])).trim();
      expect(firstParent).toBe(moved);
      const originTip = (await simpleGit(originBare, SAFE_BARE).revparse(['develop'])).trim();
      expect(originTip).toBe(sha);
    });

    // prod CR-7: the closer's `merge --squash` ran with no identity while only the commit after it
    // had one, and a worker container with no git user of its own failed it "Committer identity
    // unknown". A global config with `user.useConfigOnly` stands in for that container here.
    it('squashMerge needs no identity of the box: the merge and the commit carry the repo’s', async () => {
      const global = path.join(sourceRoot, 'no-identity.gitconfig');
      await writeFile(global, '[user]\n\tuseConfigOnly = true\n');
      vi.stubEnv('GIT_CONFIG_GLOBAL', global);
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
      try {
        const repoSvc = new SimpleGitService(
          sourceRoot,
          new FakeGitAuthProvider(),
          (id) => Promise.resolve(path.posix.join('repos', id)),
          () => Promise.resolve(CR_KEY),
          undefined,
          undefined,
          undefined,
          undefined,
          () => Promise.resolve({ name: 'Jo Repo', email: 'jo@example.com' }),
        );
        const wt = await repoSvc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
        await repoSvc.writeFile(wt.path, 'src/feature.ts', 'export const feature = true;\n');
        await repoSvc.commitAll(wt.path, '[CR-1] feature', { repoId: REPO_ID });
        vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(sourceRoot, 'none.gitconfig'));
        await advanceOrigin('MEANWHILE.md', 'origin moved while the CR ran\n');
        vi.stubEnv('GIT_CONFIG_GLOBAL', global);
        await repoSvc.ensureBareClone(REPO_ID, originBare);
        const { sha } = await repoSvc.squashMerge(REPO_ID, BRANCH, 'develop', '[CR-1] feature');
        const who = await bareGit().raw(['log', '-1', '--format=%an <%ae>|%cn <%ce>', sha]);
        expect(who.trim()).toBe('Jo Repo <jo@example.com>|Jo Repo <jo@example.com>');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('branch reads serve the clone as it stands, and origin’s tip once it is refreshed', async () => {
      await advanceOrigin('AREAS.md', 'a new area\n');
      // A read goes to no network: the clone has not seen the push.
      expect(await svc.listFilesAtBranch(REPO_ID, originBare, 'develop')).not.toContain('AREAS.md');
      expect(await svc.readFileAtBranch(REPO_ID, originBare, 'develop', 'AREAS.md')).toBeNull();
      // What a CR create and `rogo-release` do.
      await svc.ensureBareClone(REPO_ID, originBare);
      expect(await svc.listFilesAtBranch(REPO_ID, originBare, 'develop')).toContain('AREAS.md');
      expect(await svc.readFileAtBranch(REPO_ID, originBare, 'develop', 'AREAS.md')).toBe(
        'a new area\n',
      );
      expect(
        await svc.readFileAtBranch(REPO_ID, originBare, 'no-such-branch', 'AREAS.md'),
      ).toBeNull();
    });

    it('a branch read fetches when the clone does not have the branch yet', async () => {
      const g = simpleGit(seed);
      await g.checkoutLocalBranch('release');
      await writeFile(path.join(seed, 'RELEASE.md'), 'cut after the clone\n');
      await g.add('.');
      await g.commit('release');
      await g.push(originBare, 'release');
      expect(await svc.listFilesAtBranch(REPO_ID, originBare, 'release')).toContain('RELEASE.md');
      expect(await svc.readFileAtBranch(REPO_ID, originBare, 'release', 'RELEASE.md')).toBe(
        'cut after the clone\n',
      );
    });
  });

  // cr-assist-tool-limits 5.1: the branch's tip on the remote itself, read without a fetch.
  it('remoteHead: the remote’s own tip, null before the branch is there, a push from elsewhere seen', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    expect(await svc.remoteHead(REPO_ID, originBare, wt.branch)).toBeNull();
    const developTip = (await simpleGit(originBare, SAFE_BARE).revparse(['develop'])).trim();
    expect(await svc.remoteHead(REPO_ID, originBare, 'develop')).toBe(developTip);

    await svc.writeFile(wt.path, 'src/new.ts', 'export const x = 1;\n');
    const { sha } = await svc.commitAll(wt.path, '[CR-1] Phase 1: add new');
    expect(await svc.remoteHead(REPO_ID, originBare, wt.branch)).toBeNull();
    await svc.pushBranch(REPO_ID, originBare, wt.branch);
    expect(await svc.remoteHead(REPO_ID, originBare, wt.branch)).toBe(sha);

    // A commit pushed from elsewhere: the remote moves, the clone's own head does not.
    const elsewhere = path.join(sourceRoot, 'remote-head-elsewhere');
    await simpleGit().clone(originBare, elsewhere, ['--branch', wt.branch]);
    const other = simpleGit(elsewhere, SAFE_BARE);
    await other.addConfig('user.name', 'Alice');
    await other.addConfig('user.email', 'alice@example.com');
    await writeFile(path.join(elsewhere, 'other.md'), 'x\n');
    await other.add('.');
    await other.commit('elsewhere');
    await other.push('origin', wt.branch);
    const pushed = (await other.revparse(['HEAD'])).trim();
    expect(await svc.remoteHead(REPO_ID, originBare, wt.branch)).toBe(pushed);
    expect(await svc.headSha(REPO_ID, wt.branch)).toBe(sha);
  });

  it('two commits are compared with no change request, and history reads from the first', async () => {
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const before = (await bareGit().revparse(['origin/develop'])).trim();
    const g = simpleGit(seed);
    await writeFile(path.join(seed, 'later.txt'), 'later\n');
    await g.add('.');
    await g.commit('later');
    await g.push(originBare, 'develop');
    await bareGit().fetch(['origin']);
    const after = (await g.revparse(['HEAD'])).trim();

    await expect(svc.changedFiles(REPO_ID, null, before, after)).resolves.toMatchObject([
      { path: 'later.txt', op: 'A', additions: 1 },
    ]);
    const diff = await svc.fileDiff(REPO_ID, null, before, after, 'later.txt');
    expect(diff.diff).toContain('+later');
    await expect(svc.changedFiles(REPO_ID, null, before, null)).rejects.toThrow('two commits');
    const log = await svc.logRange(REPO_ID, null, after, 10);
    expect(log.commits.map(({ subject }) => subject)).toEqual(['later', 'init']);
  });

  it('two delivered trees are compared, new, changed and removed files alike, whatever the working tree holds now', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await writeFile(path.join(wt.path, 'route.ts'), 'one\n');
    await writeFile(path.join(wt.path, 'gone.ts'), 'gone\n');
    const from = await svc.snapshotDeliveredTree(wt.path, CR_ID, 'delivery-1');
    await writeFile(path.join(wt.path, 'route.ts'), 'two\n');
    await writeFile(path.join(wt.path, 'related.ts'), 'related\n');
    await rm(path.join(wt.path, 'gone.ts'));
    const to = await svc.snapshotDeliveredTree(wt.path, CR_ID, 'delivery-2');
    await writeFile(path.join(wt.path, 'route.ts'), 'three\n');

    await expect(svc.changedFiles(REPO_ID, CR_ID, from, to)).resolves.toEqual([
      { path: 'gone.ts', op: 'D', additions: 0, deletions: 1 },
      { path: 'related.ts', op: 'A', additions: 1, deletions: 0 },
      { path: 'route.ts', op: 'M', additions: 1, deletions: 1 },
    ]);
    const { diff } = await svc.fileDiff(REPO_ID, CR_ID, from, to, 'route.ts');
    expect(diff).toContain('-one');
    expect(diff).toContain('+two');
    expect(diff).not.toContain('three');
  });

  it('commitAll: clean tree → committed:false', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const r = await svc.commitAll(wt.path, '[CR-1] Phase 1: noop');
    expect(r.committed).toBe(false);
    expect(r.sha).toBeNull();
  });

  it('commitAll: dirty tree → committed:true with a 40-char sha, lands on the branch', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, 'src/new.ts', 'export const x = 1;\n');
    const r = await svc.commitAll(wt.path, '[CR-1] Phase 1: add new');
    expect(r.committed).toBe(true);
    expect(r.sha).toMatch(/^[0-9a-f]{40}$/);
    const log = await bareGit().raw(['log', '--oneline', wt.branch]);
    expect(log).toContain('add new');
  });

  it("commitAll never sweeps Rogo's provisioned tooling into a commit", async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, '.claude/commands/rogo-verdict.md', '# /rogo-verdict\n');
    await svc.writeFile(wt.path, 'README.md', '# changed\n');
    const r = await svc.commitAll(wt.path, '[CR-1] Phase 1: docs');
    expect(r.committed).toBe(true);
    const files = await bareGit().raw(['show', '--name-only', '--format=', wt.branch]);
    expect(files).toContain('README.md');
    expect(files).not.toContain('rogo-verdict.md');
    // The tooling is still there for the session, and git treats it as ignored.
    const status = await simpleGit(wt.path, SAFE_BARE).raw(['status', '--porcelain']);
    expect(status.trim()).toBe('');
  });

  it('commitAll: path-scoped add takes only the given paths, and the author is honoured', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, '_rogo/steps/s1/result.md', 'VERDICT: approved\n');
    await svc.writeFile(wt.path, 'src/half-written.ts', 'export const x = 1;\n');
    const r = await svc.commitAll(wt.path, 'rogo: step result', {
      paths: ['_rogo/steps/s1'],
      author: { name: 'Alice Reviewer', email: 'alice@example.com' },
    });
    expect(r.committed).toBe(true);
    const wtGit = simpleGit(wt.path, SAFE_BARE);
    const shown = await wtGit.raw(['show', '--stat', '--format=%an <%ae>', 'HEAD']);
    expect(shown).toContain('Alice Reviewer <alice@example.com>');
    expect(shown).toContain('_rogo/steps/s1/result.md');
    expect(shown).not.toContain('src/half-written.ts');
    // the out-of-scope file is still uncommitted
    const status = await wtGit.raw(['status', '--porcelain', '--untracked-files=all']);
    expect(status).toContain('src/half-written.ts');
    // a scoped commit with nothing new under its paths is a no-op
    const again = await svc.commitAll(wt.path, 'noop', { paths: ['_rogo/steps/s1'] });
    expect(again.committed).toBe(false);
  });

  it('commitAll: concurrent commits on one worktree are serialized, each with its own files', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, '_rogo/steps/a/result.md', 'A\n');
    await svc.writeFile(wt.path, '_rogo/steps/b/result.md', 'B\n');
    const [a, b] = await Promise.all([
      svc.commitAll(wt.path, 'step a', { paths: ['_rogo/steps/a'] }),
      svc.commitAll(wt.path, 'step b', { paths: ['_rogo/steps/b'] }),
    ]);
    expect(a.committed && b.committed).toBe(true);
    expect(a.sha).not.toBe(b.sha);
    const wtGit = simpleGit(wt.path, SAFE_BARE);
    const filesA = await wtGit.raw(['show', '--name-only', '--format=', a.sha ?? '']);
    const filesB = await wtGit.raw(['show', '--name-only', '--format=', b.sha ?? '']);
    expect(filesA.trim()).toBe('_rogo/steps/a/result.md');
    expect(filesB.trim()).toBe('_rogo/steps/b/result.md');
    expect(await svc.headSha(REPO_ID, wt.branch)).toBe(b.sha);
  });

  it('committed reads see HEAD only; syncFromOrigin fast-forwards a push made elsewhere', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, '_rogo/steps/s1/result.md', 'VERDICT: approved\n');
    // uncommitted → invisible to committed reads
    expect(await svc.readCommittedFile(wt.path, '_rogo/steps/s1/result.md')).toBeNull();
    expect(await svc.listCommittedFiles(wt.path, '_rogo/steps/s1')).toEqual([]);
    await svc.commitAll(wt.path, 'local result', { paths: ['_rogo/steps/s1'] });
    expect(await svc.readCommittedFile(wt.path, '_rogo/steps/s1/result.md')).toBe(
      'VERDICT: approved\n',
    );
    expect(await svc.listCommittedFiles(wt.path, '_rogo/steps/s1')).toEqual([
      '_rogo/steps/s1/result.md',
    ]);
    await svc.pushBranch(REPO_ID, originBare, wt.branch);

    // origin has no news → no-op
    expect(await svc.syncFromOrigin(REPO_ID, originBare, CR_ID, BRANCH)).toMatchObject({
      updated: false,
    });

    // someone else (a local Claude Code session) pushes a second step's result
    const elsewhere = path.join(sourceRoot, 'elsewhere');
    await simpleGit().clone(originBare, elsewhere, ['--branch', wt.branch]);
    const other = simpleGit(elsewhere, SAFE_BARE);
    await other.addConfig('user.name', 'Alice');
    await other.addConfig('user.email', 'alice@example.com');
    await mkdir(path.join(elsewhere, '_rogo/steps/s2'), { recursive: true });
    await writeFile(path.join(elsewhere, '_rogo/steps/s2/result.md'), 'VERDICT: rejected\n\nfix\n');
    await other.add('.');
    await other.raw(['commit', '-m', 'remote result']);
    await other.push('origin', wt.branch);

    const synced = await svc.syncFromOrigin(REPO_ID, originBare, CR_ID, BRANCH);
    expect(synced.updated).toBe(true);
    expect(await svc.headSha(REPO_ID, wt.branch)).toBe(synced.sha);
    expect(await svc.readCommittedFile(wt.path, '_rogo/steps/s2/result.md')).toBe(
      'VERDICT: rejected\n\nfix\n',
    );
    const info = await svc.commitInfo(REPO_ID, synced.sha ?? '');
    expect(info?.author).toEqual({ name: 'Alice', email: 'alice@example.com' });
  });

  it('commitsAhead reflects new feature commits; squashMerge advances develop; pushBranch propagates', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    expect(await svc.commitsAhead(REPO_ID, 'develop', wt.branch)).toBe(0);

    await svc.writeFile(wt.path, 'src/new.ts', 'export const x = 1;\n');
    await svc.commitAll(wt.path, '[CR-1] Phase 1');
    expect(await svc.commitsAhead(REPO_ID, 'develop', wt.branch)).toBe(1);

    const { sha } = await svc.squashMerge(REPO_ID, wt.branch, 'develop', '[CR-1] Phase 1');
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    const developLog = await bareGit().raw(['log', '--oneline', 'develop']);
    expect(developLog).toContain('Phase 1');

    await svc.pushBranch(REPO_ID, originBare, 'develop');
    const originLog = await simpleGit(originBare, SAFE_BARE).raw(['log', '--oneline', 'develop']);
    expect(originLog).toContain('Phase 1');
  });

  it('squashMerge never writes an identity into the shared bare config, yet commits as Rogo', async () => {
    // The merge runs in a throwaway worktree of the bare clone, which has NO
    // config of its own — `git config user.*` there lands in the BARE's shared
    // config and becomes the identity of every worktree of the repo, a dev's
    // included. The identity must ride on the merge command (`-c`) only.
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, 'src/merge.ts', 'export const m = 1;\n');
    await svc.commitAll(wt.path, '[CR-1] merge me');

    const configPath = path.join(sourceRoot, 'repos', `${REPO_ID}.git`, 'config');
    const before = await readFile(configPath, 'utf8');
    expect(before).not.toContain('[user]');

    const { sha } = await svc.squashMerge(REPO_ID, wt.branch, 'develop', '[CR-1] merge me');

    // Read the config FILE, not `git config --get` — that one walks up into
    // the global config and would happily report the machine's identity.
    const after = await readFile(configPath, 'utf8');
    expect(after).toBe(before);
    expect(after).not.toContain('[user]');

    // The squash commit still has the Rogo author and committer identity, and one parent.
    const who = await bareGit().raw(['log', '-1', '--format=%an <%ae>|%cn <%ce>', sha]);
    expect(who.trim()).toBe('Rogo Bot <rogo-bot@example.com>|Rogo Bot <rogo-bot@example.com>');
    const parents = await bareGit().raw(['log', '-1', '--format=%P', sha]);
    expect(parents.trim().split(' ')).toHaveLength(1);
  });

  // Production, exactly: husky's `prepare` ran during `local_verification`'s
  // install and wrote `core.hooksPath` into the BARE's shared config — which
  // every worktree of the repo reads. The repo's `pre-commit` then ran a
  // formatter over Rogo's own machine-written bookkeeping and failed the
  // delivery commit, parking the step. Rogo's commits pass
  // `-c core.hooksPath=/dev/null`, which outranks repo config.
  it('commits even when the target repo points core.hooksPath at a failing pre-commit', async () => {
    const hooksDir = await mkdtemp(path.join(tmpdir(), 'rogo-git-hooks-'));
    scratch.push(hooksDir);
    await writeFile(
      path.join(hooksDir, 'pre-commit'),
      '#!/bin/sh\necho "formatter says no" >&2\nexit 1\n',
    );
    await chmod(path.join(hooksDir, 'pre-commit'), 0o755);

    // ABSOLUTE path, in the bare's SHARED config — what husky's write amounts
    // to, and the only placement that tests `-c` outranking repo config. A
    // relative path would resolve against the process CWD, leaving the control
    // assertion below silently never firing. simple-git refuses to write
    // core.hooksPath unless the instance opts in, so arm it on its own instance.
    await simpleGit(path.join(sourceRoot, 'repos', `${REPO_ID}.git`), {
      ...SAFE_BARE,
      unsafe: { allowUnsafeHooksPath: true },
    }).raw(['config', 'core.hooksPath', hooksDir]);

    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, 'src/profile.json', '{\n  "a": 1\n}\n');

    // Control: without the override the hook really does block the commit.
    // Without this a typo in the fixture leaves the test green for ever.
    const plain = simpleGit(wt.path, SAFE_BARE);
    await plain.raw(['add', '-A']);
    await expect(
      plain.raw([
        '-c',
        'user.name=Rogo Bot',
        '-c',
        'user.email=rogo-bot@example.com',
        'commit',
        '-m',
        'blocked by the hook',
      ]),
      // Match the hook's own stderr: a rejection for any other reason (a bad
      // fixture path, a missing identity) would make the control meaningless.
    ).rejects.toThrow(/formatter says no/);

    const { committed, sha } = await svc.commitAll(wt.path, '[CR-1] delivery with hooks armed');
    expect(committed).toBe(true);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);

    const tip = await plain.raw(['rev-parse', BRANCH]);
    expect(tip.trim()).toBe(sha);
  });

  // Regression, and the reason the intake area picker was empty: `git clone
  // --bare` records NO fetch refspec, so ensureBareClone's `fetch --all`
  // updates FETCH_HEAD and nothing else. `refs/heads/<branch>` stayed pinned
  // at whatever the clone first saw, so every branch read served a snapshot
  // that aged silently — an area added to the default branch could never reach
  // the picker, and nothing ever reported an error. Branch reads no longer
  // fetch, so the refresh (a CR create, `rogo-release`) is what must land it.
  it('branch reads see commits pushed to origin AFTER the clone, once it is refreshed', async () => {
    // The bare clone was made in beforeEach; now move origin on underneath it.
    const author = await mkdtemp(path.join(tmpdir(), 'rogo-git-author-'));
    scratch.push(author);
    await simpleGit().clone(originBare, author, ['--branch', 'develop']);
    const a = simpleGit(author);
    await a.addConfig('user.email', 'rogo-bot@example.com');
    await a.addConfig('user.name', 'Rogo Bot');
    await mkdir(path.join(author, '_rogo'), { recursive: true });
    await writeFile(path.join(author, '_rogo', 'functional-areas.yaml'), 'area: billing\n');
    await a.add('.');
    await a.commit('declare the billing area');
    await a.push('origin', 'develop');

    await svc.ensureBareClone(REPO_ID, originBare);
    const files = await svc.listFilesAtBranch(REPO_ID, originBare, 'develop');
    expect(files).toContain('_rogo/functional-areas.yaml');

    const body = await svc.readFileAtBranch(
      REPO_ID,
      originBare,
      'develop',
      '_rogo/functional-areas.yaml',
    );
    expect(body).toContain('billing');
  });
  // governed-repo-secrets 7c — a CR worktree gets the repo's env file
  // (`<product>/_local/<repo>/.env`) at the repo's `envPath` when it is made,
  // and only when git ignores that path there.
  describe("a CR worktree gets the repo's env file", () => {
    it('places it at envPath, mode 0600, and git never sees it', async () => {
      await advanceOrigin('.gitignore', '.env\n');
      await svc.ensureBareClone(REPO_ID, originBare);
      await localEnv(sourceRoot, 'NPM_TOKEN=repo-token\n');
      const wt = await withEnv(sourceRoot, '.env').createWorktree(
        REPO_ID,
        CR_ID,
        BRANCH,
        'develop',
      );
      expect(await readFile(path.join(wt.path, '.env'), 'utf8')).toBe('NPM_TOKEN=repo-token\n');
      expect((await stat(path.join(wt.path, '.env'))).mode & 0o777).toBe(0o600);
      const status = await simpleGit(wt.path, SAFE_BARE).raw(['status', '--porcelain']);
      expect(status.trim()).toBe('');
    });

    it('no env file: none in the worktree, and the create succeeds', async () => {
      await advanceOrigin('.gitignore', '.env\n');
      await svc.ensureBareClone(REPO_ID, originBare);
      const wt = await withEnv(sourceRoot, '.env').createWorktree(
        REPO_ID,
        CR_ID,
        BRANCH,
        'develop',
      );
      await expect(stat(path.join(wt.path, '.env'))).rejects.toThrow();
    });

    it('refuses the placement when the worktree does not ignore envPath', async () => {
      await localEnv(sourceRoot, 'NPM_TOKEN=repo-token\n');
      const wt = await withEnv(sourceRoot, '.env').createWorktree(
        REPO_ID,
        CR_ID,
        BRANCH,
        'develop',
      );
      await expect(stat(path.join(wt.path, '.env'))).rejects.toThrow();
    });
  });

  // `extensions.worktreeConfig` removes git's special case for `core.bare`, so
  // a bare clone with the extension on and `core.bare` still in the SHARED
  // config hands every linked worktree `core.bare = true` — and `git status`
  // there dies with "fatal: this operation must be run in a work tree". That is
  // what broke "Open in VS Code": createDevWorktree turns the extension on to
  // scope the dev's SSH pushurl, and from then on the refresh, Rogo's own
  // commit path and every status read failed for the whole repo.
  describe('extensions.worktreeConfig does not make linked worktrees bare', () => {
    it('moves core.bare into the bare’s own config.worktree, and status still works', async () => {
      const bare = path.join(sourceRoot, 'repos', `${REPO_ID}.git`);
      // The state a previous Rogo left behind: extension on, flag still shared.
      await bareGit().raw(['config', 'extensions.worktreeConfig', 'true']);
      await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const wt = path.join(sourceRoot, 'repos', `${REPO_ID}-worktrees`, CR_KEY);
      await expect(simpleGit(wt, SAFE_BARE).raw(['status', '--porcelain'])).rejects.toThrow(
        /must be run in a work tree/,
      );

      // ensureBareClone is the repair pass every CR runs.
      await svc.ensureBareClone(REPO_ID, originBare);

      await expect(simpleGit(wt, SAFE_BARE).raw(['status', '--porcelain'])).resolves.toBeDefined();
      // Still a bare repo — the flag moved, it did not go away.
      const shared = await readFile(path.join(bare, 'config'), 'utf8');
      expect(shared).not.toMatch(/bare = true/);
      const perWorktree = await readFile(path.join(bare, 'config.worktree'), 'utf8');
      expect(perWorktree).toMatch(/bare = true/);
      expect((await bareGit().raw(['rev-parse', '--is-bare-repository'])).trim()).toBe('true');
    });
  });
  // A dev worktree talks to GitHub as the DEVELOPER, over SSH — their key,
  // their commit attribution, their access revoked when they leave.
  //
  // That used to be a `remote.origin.pushurl`, which covered push and left
  // FETCH on the shared https URL on the theory that a public read needs no
  // credential. Rogo's repos are private, so `git fetch` in the dev's worktree
  // died with "could not read Username for 'https://github.com'" — taking
  // `git pull --rebase` with it, the very command the stale-worktree warning
  // tells the dev to run.
  // The bare is cloned from the local fixture; only its RECORDED origin is
  // repointed at github, which is all `createDevWorktree` reads. No network.
  async function withGithubOrigin(): Promise<void> {
    await bareGit().raw(['remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git']);
  }

  describe('dev worktree talks to GitHub over SSH, fetch included', () => {
    it('rewrites https → ssh for fetch AND push, in that worktree only', async () => {
      await withGithubOrigin();
      const info = await svc.createDevWorktree(REPO_ID, CR_ID, 'develop', 'devon');

      const remotes = await simpleGit(info.path, SAFE_BARE).raw(['remote', '-v']);
      expect(remotes).toContain('git@github.com:acme/widgets.git (fetch)');
      expect(remotes).toContain('git@github.com:acme/widgets.git (push)');
      expect(remotes).not.toContain('https://github.com/acme/widgets.git');

      // Rogo's own side keeps the https origin it authenticates with.
      const bare = await bareGit().raw(['remote', '-v']);
      expect(bare).toContain('https://github.com/acme/widgets.git');
    });

    it('leaves no stale pushurl behind — one push line, not two', async () => {
      await withGithubOrigin();
      const info = await svc.createDevWorktree(REPO_ID, CR_ID, 'develop', 'devon');
      // The state an earlier Rogo left: a pushurl beside the rewrite.
      await simpleGit(info.path, SAFE_BARE).raw([
        'config',
        '--worktree',
        'remote.origin.pushurl',
        'git@github.com:acme/widgets.git',
      ]);

      // A second open is the repair pass.
      await svc.createDevWorktree(REPO_ID, CR_ID, 'develop', 'devon');
      const remotes = await simpleGit(info.path, SAFE_BARE).raw(['remote', '-v']);
      expect(remotes.split('\n').filter((l) => l.includes('(push)'))).toHaveLength(1);
    });

    it('leaves a non-github origin alone — the fixture repos need no rewrite', async () => {
      const info = await svc.createDevWorktree(REPO_ID, CR_ID, 'develop', 'devon');
      const rewrite = await simpleGit(info.path, SAFE_BARE)
        .raw(['config', '--get-regexp', String.raw`^url\.`])
        .catch(() => '');
      expect(rewrite).toBe('');
    });
  });

  // A merge conflict with the CR's target branch (_plans/merge-conflict-with-main.md 1.2): what
  // each conflicted file holds, read from the bare clone, and the merge written in the CR worktree
  // once every path is settled.
  describe('merge conflicts with the target branch', () => {
    const TEN = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n';

    // origin's develop gains the shared files; the CR is cut from it and changes them one way,
    // origin's develop the other way. The CR's head and origin's tip, as the clone has them.
    async function conflicting(): Promise<{ ours: string; theirs: string; wtPath: string }> {
      const g = simpleGit(seed);
      await writeFile(path.join(seed, 'a.txt'), TEN);
      await writeFile(path.join(seed, 'gone.txt'), 'kept\n');
      await writeFile(path.join(seed, 'b.bin'), Buffer.from([0, 1, 2, 3]));
      await writeFile(path.join(seed, 'same.txt'), 'untouched\n');
      await g.add('.');
      await g.commit('the shared files');
      await g.push(originBare, 'develop');
      await svc.ensureBareClone(REPO_ID, originBare);

      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await svc.writeFile(
        wt.path,
        'a.txt',
        TEN.replace('two', 'TWO-cr').replace('nine', 'NINE-cr'),
      );
      await svc.writeFile(wt.path, 'gone.txt', 'changed by the CR\n');
      await writeFile(path.join(wt.path, 'b.bin'), Buffer.from([0, 9, 9]));
      const { sha: ours } = await svc.commitAll(wt.path, '[CR-1] the CR’s side');
      if (ours === null) throw new Error('nothing committed');

      await writeFile(
        path.join(seed, 'a.txt'),
        TEN.replace('two', 'TWO-dev').replace('nine', 'NINE-dev'),
      );
      await g.rm(['gone.txt']);
      await writeFile(path.join(seed, 'b.bin'), Buffer.from([0, 8, 8]));
      await g.add('.');
      await g.commit('develop’s side');
      await g.push(originBare, 'develop');
      await svc.ensureBareClone(REPO_ID, originBare);
      const theirs = await svc.headSha(REPO_ID, 'origin/develop');
      if (theirs === null) throw new Error('no origin/develop');
      return { ours, theirs, wtPath: wt.path };
    }

    it('names each conflicted file: its sides, and a content conflict’s marked text', async () => {
      const { ours, theirs } = await conflicting();

      const out = await svc.mergeConflicts(REPO_ID, ours, theirs);

      if (out.clean) throw new Error('expected a conflict');
      const byPath = new Map(out.files.map((f) => [f.path, f]));
      expect([...byPath.keys()].toSorted((a, b) => a.localeCompare(b))).toEqual([
        'a.txt',
        'b.bin',
        'gone.txt',
      ]);
      expect(byPath.get('a.txt')).toMatchObject({
        kind: 'content',
        oursPath: null,
        theirsPath: null,
        base: TEN,
        ours: TEN.replace('two', 'TWO-cr').replace('nine', 'NINE-cr'),
        theirs: TEN.replace('two', 'TWO-dev').replace('nine', 'NINE-dev'),
      });
      // Two conflicts in one file, diff3, labelled with the two commits as passed.
      const marked = byPath.get('a.txt')?.marked ?? '';
      expect(marked.split(`<<<<<<< ${ours}\n`)).toHaveLength(3);
      expect(marked).toContain(`TWO-cr\n||||||| `);
      expect(marked).toContain(`two\n=======\nTWO-dev\n>>>>>>> ${theirs}\n`);
      expect(marked).toContain('three\nfour\n');
      // develop deleted it, the CR changed it.
      expect(byPath.get('gone.txt')).toMatchObject({
        kind: 'deleted_theirs',
        base: 'kept\n',
        ours: 'changed by the CR\n',
        theirs: null,
        marked: null,
      });
      // Read as the merge conflict's items: two text conflicts and two file-level ones.
      const items = itemsOf(out.files, { ours, theirs });
      expect(items.map((i) => [i.path, i.kind, i.why, i.left, i.right])).toEqual([
        ['a.txt', 'text', null, 'TWO-dev\n', 'TWO-cr\n'],
        ['a.txt', 'text', null, 'NINE-dev\n', 'NINE-cr\n'],
        ['b.bin', 'file', 'binary', null, null],
        ['gone.txt', 'file', 'deleted_left', null, 'changed by the CR\n'],
      ]);
      expect(items[0]).toMatchObject({ base: 'two\n', contextBefore: 'one\n', startLine: 2 });
      // Binary: no side is read.
      expect(byPath.get('b.bin')).toMatchObject({
        kind: 'binary',
        base: null,
        ours: null,
        theirs: null,
        marked: null,
      });
    });

    it('a rename on each side is one conflict naming both new paths', async () => {
      const g = simpleGit(seed);
      await writeFile(path.join(seed, 'moved.txt'), 'x\ny\nz\n');
      await g.add('.');
      await g.commit('a file to move');
      await g.push(originBare, 'develop');
      await svc.ensureBareClone(REPO_ID, originBare);
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await simpleGit(wt.path, SAFE_BARE).raw(['mv', 'moved.txt', 'moved-cr.txt']);
      const { sha: ours } = await svc.commitAll(wt.path, '[CR-1] move it here');
      await g.raw(['mv', 'moved.txt', 'moved-dev.txt']);
      await g.commit('move it there');
      await g.push(originBare, 'develop');
      await svc.ensureBareClone(REPO_ID, originBare);
      const theirs = await svc.headSha(REPO_ID, 'origin/develop');
      if (ours === null || theirs === null) throw new Error('missing commits');

      const out = await svc.mergeConflicts(REPO_ID, ours, theirs);

      expect(out).toEqual({
        clean: false,
        files: [
          {
            path: 'moved.txt',
            kind: 'rename',
            oursPath: 'moved-cr.txt',
            theirsPath: 'moved-dev.txt',
            base: 'x\ny\nz\n',
            ours: 'x\ny\nz\n',
            theirs: 'x\ny\nz\n',
            marked: null,
          },
        ],
      });
    });

    it('a target that merges cleanly is clean', async () => {
      const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await svc.writeFile(wt.path, 'src/cr.ts', 'export const cr = 1;\n');
      const { sha: ours } = await svc.commitAll(wt.path, '[CR-1] its own file');
      const theirs = await advanceOrigin('ELSEWHERE.md', 'another file\n');
      await svc.ensureBareClone(REPO_ID, originBare);
      if (ours === null) throw new Error('nothing committed');

      expect(await svc.mergeConflicts(REPO_ID, ours, theirs)).toEqual({ clean: true });
    });

    it('writes the merge with every path settled: two parents, Rogo’s committer, a clean tree', async () => {
      const { ours, theirs, wtPath } = await conflicting();

      const out = await svc.commitMergeResolution(
        REPO_ID,
        CR_ID,
        theirs,
        [
          { path: 'a.txt', content: TEN.replace('two', 'TWO-both').replace('nine', 'NINE-dev') },
          { path: 'gone.txt', take: 'theirs' },
          { path: 'b.bin', take: 'ours' },
        ],
        'rogo: merge develop into CR-1 — 3 conflicts decided by ada',
      );

      if (!out.merged) throw new Error(`refused: ${out.conflicts.join(', ')}`);
      const wtGit = simpleGit(wtPath, SAFE_BARE);
      expect((await wtGit.revparse(['HEAD'])).trim()).toBe(out.sha);
      const parents = await wtGit.raw(['log', '-1', '--format=%P', out.sha]);
      expect(parents.trim().split(' ')).toEqual([ours, theirs]);
      // Read back through the port from the shared clone, as a repeat after a crash reads it.
      expect(await svc.commitParents(REPO_ID, out.sha)).toEqual([ours, theirs]);
      expect(await svc.commitParents(REPO_ID, ours)).toHaveLength(1);
      expect(await svc.commitParents(REPO_ID, 'f'.repeat(40))).toBeNull();
      const who = await wtGit.raw(['log', '-1', '--format=%cn <%ce>|%s', out.sha]);
      expect(who.trim()).toBe(
        'Rogo Bot <rogo-bot@example.com>|rogo: merge develop into CR-1 — 3 conflicts decided by ada',
      );
      expect(await readFile(path.join(wtPath, 'a.txt'), 'utf8')).toBe(
        TEN.replace('two', 'TWO-both').replace('nine', 'NINE-dev'),
      );
      // Taking develop's side of a file develop deleted removes it.
      await expect(stat(path.join(wtPath, 'gone.txt'))).rejects.toThrow();
      expect([...(await readFile(path.join(wtPath, 'b.bin')))]).toEqual([0, 9, 9]);
      expect(await wtGit.raw(['status', '--porcelain'])).toBe('');
      // The target is in the CR now: nothing of it is left to merge.
      expect(await svc.mergeConflicts(REPO_ID, out.sha, theirs)).toEqual({ clean: true });
    });

    it('refuses with a path left unsettled: the merge aborted, HEAD where it was', async () => {
      const { ours, theirs, wtPath } = await conflicting();

      const out = await svc.commitMergeResolution(
        REPO_ID,
        CR_ID,
        theirs,
        [
          { path: 'gone.txt', remove: true },
          { path: 'b.bin', take: 'theirs' },
        ],
        'rogo: merge develop into CR-1',
      );

      expect(out).toEqual({ merged: false, conflicts: ['a.txt'] });
      const wtGit = simpleGit(wtPath, SAFE_BARE);
      expect((await wtGit.revparse(['HEAD'])).trim()).toBe(ours);
      expect(await wtGit.raw(['status', '--porcelain'])).toBe('');
      // No merge in progress (`-q` answers an empty line, not an error).
      expect((await wtGit.raw(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).trim()).toBe('');
    });

    // A park's worktree holds a step's bookkeeping a later commit carries (plan.yaml's statuses):
    // git refuses to merge over an uncommitted change to a file the merge writes
    // (merge-conflict-with-main 4.6).
    it('merges over uncommitted changes: carried across where the merge kept the file, its version where not', async () => {
      const { ours, theirs, wtPath } = await conflicting();
      await writeFile(path.join(wtPath, 'a.txt'), `${TEN}an uncommitted line\n`);
      await writeFile(path.join(wtPath, 'b.bin'), Buffer.from([0, 9, 9, 7]));
      await writeFile(path.join(wtPath, 'same.txt'), 'untouched, edited\n');
      const merged = TEN.replace('two', 'TWO-both').replace('nine', 'NINE-dev');

      const out = await svc.commitMergeResolution(
        REPO_ID,
        CR_ID,
        theirs,
        [
          { path: 'a.txt', content: merged },
          { path: 'gone.txt', take: 'theirs' },
          { path: 'b.bin', take: 'ours' },
        ],
        'rogo: merge develop into CR-1 — 3 conflicts decided by ada',
      );

      if (!out.merged) throw new Error(`refused: ${out.conflicts.join(', ')}`);
      // a.txt was decided: the merge's version stands, and says so.
      expect(out.setAside).toEqual(['a.txt']);
      expect(await svc.commitParents(REPO_ID, out.sha)).toEqual([ours, theirs]);
      expect(await readFile(path.join(wtPath, 'a.txt'), 'utf8')).toBe(merged);
      // b.bin kept the CR's side, which the change was made against: carried across.
      expect([...(await readFile(path.join(wtPath, 'b.bin')))]).toEqual([0, 9, 9, 7]);
      // same.txt was never the merge's: left where it was, and not committed.
      expect(await readFile(path.join(wtPath, 'same.txt'), 'utf8')).toBe('untouched, edited\n');
      const wtGit = simpleGit(wtPath, SAFE_BARE);
      expect((await wtGit.raw(['show', `${out.sha}:same.txt`])).trim()).toBe('untouched');
      const status = await wtGit.raw(['status', '--porcelain']);
      expect(
        status
          .split('\n')
          .filter(Boolean)
          .toSorted((a, b) => a.localeCompare(b)),
      ).toEqual([' M b.bin', ' M same.txt']);
    });

    it('a refused merge puts every uncommitted change back', async () => {
      const { ours, theirs, wtPath } = await conflicting();
      await writeFile(path.join(wtPath, 'a.txt'), `${TEN}an uncommitted line\n`);

      const out = await svc.commitMergeResolution(
        REPO_ID,
        CR_ID,
        theirs,
        [{ path: 'b.bin', take: 'theirs' }],
        'rogo: merge develop into CR-1',
      );

      expect(out.merged).toBe(false);
      const wtGit = simpleGit(wtPath, SAFE_BARE);
      expect((await wtGit.revparse(['HEAD'])).trim()).toBe(ours);
      expect(await readFile(path.join(wtPath, 'a.txt'), 'utf8')).toBe(
        `${TEN}an uncommitted line\n`,
      );
    });

    it('refuses a path outside the worktree before touching anything', async () => {
      const { theirs } = await conflicting();
      await expect(
        svc.commitMergeResolution(
          REPO_ID,
          CR_ID,
          theirs,
          [{ path: '../escape.txt', content: 'x' }],
          'rogo: merge',
        ),
      ).rejects.toThrow('outside the worktree');
    });
  });
});

describe('tree evidence complete Git preservation baseline', () => {
  let fixture: GitBlobFixture;
  beforeEach(async () => {
    fixture = await gitBlobFixture();
  });
  afterEach(async () => {
    await fixture.close();
  });

  it('preserves complete patch, Git path order, null sides, bytes, symlinks and file-to-directory display', async () => {
    const { from, to } = await mixedBlobHistory(fixture);
    const expected = await legacyTreeEvidence(fixture, from, to);
    const result = await fixture.service.treeEvidence('repo', from, to);
    expect(result).toEqual(expected);
    expect(result.changes.map((entry) => entry.path)).toEqual([
      'add.txt',
      'binary.bin',
      'delete.txt',
      'empty.txt',
      'file-dir',
      'file-dir/child.txt',
      'link',
      'modify.txt',
      'rename-new.txt',
      'rename-old.txt',
      'space 雪\n"quote".txt',
    ]);
    expect(result.changes.find((entry) => entry.path === 'add.txt')).toEqual({
      path: 'add.txt',
      before: null,
      after: 'added\n',
    });
    expect(result.changes.find((entry) => entry.path === 'binary.bin')).toEqual({
      path: 'binary.bin',
      before: Buffer.from([0, 255, 13, 10]).toString('utf8'),
      after: Buffer.from([0, 254, 0, 10]).toString('utf8'),
    });
    expect(result.changes.find((entry) => entry.path === 'file-dir')?.after).toContain('child.txt');
    expect(result.changes.find((entry) => entry.path === 'link')).toEqual({
      path: 'link',
      before: 'modify.txt',
      after: 'add.txt',
    });
    expect(result.diff).toContain('deleted file mode');
    expect(result.diff).toContain('new file mode');
    expect(result.diff).not.toContain('rename from');
  });

  it('retains gitlink commit rendering and missing foreign object null outcomes', async () => {
    await fixture.file('start.txt', 'initial\n');
    const initial = await fixture.commit();
    await fixture.git(['update-index', '--add', '--cacheinfo', `160000,${initial},module`]);
    await fixture.git(['commit', '-m', 'link']);
    const from = (await fixture.git(['rev-parse', 'HEAD'])).trim();
    await fixture.git(['update-index', '--cacheinfo', `160000,${from},module`]);
    await fixture.git([
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${'f'.repeat(40)},missing-module`,
    ]);
    await fixture.git(['commit', '-m', 'links']);
    const to = (await fixture.git(['rev-parse', 'HEAD'])).trim();
    await fixture.refresh();
    const result = await fixture.service.treeEvidence('repo', from, to);
    expect(result).toEqual(await legacyTreeEvidence(fixture, from, to));
    expect(result.changes.find((entry) => entry.path === 'module')?.before).toContain(
      `commit ${initial}`,
    );
    expect(result.changes.find((entry) => entry.path === 'module')?.after).toContain(
      `commit ${from}`,
    );
    expect(result.changes.find((entry) => entry.path === 'missing-module')).toEqual({
      path: 'missing-module',
      before: null,
      after: null,
    });
  });

  it('characterizes complete many-path evidence without the test queue becoming its oracle', async () => {
    await fixture.file('start.txt', 'initial\n');
    const from = await fixture.commit();
    const names = Array.from(
      { length: 150 },
      (_, index) => `many/file-${String(index).padStart(3, '0')}.txt`,
    );
    for (const name of names) await fixture.file(name, `whole ${name}\n`);
    const to = await fixture.commit();
    await fixture.refresh();
    const result = await fixture.service.treeEvidence('repo', from, to);
    expect(result.changes).toEqual(
      names.map((name) => ({ path: name, before: null, after: `whole ${name}\n` })),
    );
    expect(result.diff).toContain(names[0]);
    expect(result.diff).toContain(names.at(-1));
  });
});
