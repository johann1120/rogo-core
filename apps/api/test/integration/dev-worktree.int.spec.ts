// Dev worktrees against REAL git in temp dirs — the VS Code remote-session
// workspace. Everything here was a hazard verified by hand before it was a
// test; see _plans/vscode-remote-sessions.md Phases 2 and 3.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
// The CR's on-disk directory name — `cr-<n>-<slug>`, what `crKey` composes
// from the row. The service resolves it; the id never reaches a path.
const CR_KEY = 'cr-1-dev-wt';
const DEV = 'johann';
const BRANCH = 'feature/cr-1-dev-wt';
const SAFE_BARE = { config: ['safe.bareRepository=all', 'safe.directory=*'] };

describe('dev worktrees (real git, temp dirs)', () => {
  let sourceRoot: string;
  let originBare: string;
  let scratch: string[];
  let svc: SimpleGitService;

  beforeEach(async () => {
    sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-dev-wt-source-'));
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-dev-wt-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-dev-wt-origin-'));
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
      () => Promise.resolve({ file: localEnv(), envPath: '.env', maskKeys: [] }),
    );
    await svc.ensureBareClone(REPO_ID, originBare);
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  // The repo's env file, `<product>/_local/<repo>/.env` (governed-repo-secrets).
  function localEnv(): string {
    return path.join(sourceRoot, '_local', 'repo', '.env');
  }

  function bareGit() {
    return simpleGit(path.join(sourceRoot, 'repos', `${REPO_ID}.git`), SAFE_BARE);
  }

  it('is a SIBLING directory on its own branch, at the CR branch tip', async () => {
    const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);

    expect(dev.path).toBe(`${rogo.path}-${DEV}`);
    expect(dev.branch).toBe(`dev/${DEV}/${CR_KEY}`);
    expect(dev.baseBranch).toBe(rogo.branch);

    // Same tip, different refs.
    const rogoHead = (await simpleGit(rogo.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim();
    const devHead = (await simpleGit(dev.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim();
    expect(devHead).toBe(rogoHead);
  });

  it('cannot share the CR branch — the reason it gets its own', async () => {
    // Git refuses to check one branch out in two worktrees. `--force` would
    // override it and put the dev back under syncFromOrigin's `merge --ff-only`,
    // which moves the shared ref out from under their open editor. This asserts
    // the constraint the design is built on, so a future "simplification" back
    // to a shared branch fails here rather than in production.
    const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await expect(
      bareGit().raw(['worktree', 'add', `${rogo.path}-shared`, rogo.branch]),
    ).rejects.toThrow(/already (checked out|used by worktree)/i);
  });

  it('Rogo advancing the CR branch does NOT move the dev worktree HEAD', async () => {
    const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    const devBefore = (await simpleGit(dev.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim();

    await svc.writeFile(rogo.path, 'rogo.txt', 'machinery\n');
    const committed = await svc.commitAll(rogo.path, 'rogo moves the branch');
    expect(committed.committed).toBe(true);

    const devAfter = (await simpleGit(dev.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim();
    expect(devAfter).toBe(devBefore);
    expect(devAfter).not.toBe(committed.sha);
  });

  it('is idempotent — a second open returns the same dir and keeps uncommitted edits', async () => {
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const first = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    await writeFile(path.join(first.path, 'wip.txt'), 'half-written\n');

    const second = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    expect(second.path).toBe(first.path);
    const status = await simpleGit(first.path, SAFE_BARE).raw(['status', '--porcelain']);
    expect(status).toContain('wip.txt');
  });

  it('reuses an existing dev branch after the worktree was removed — the dev commits survive', async () => {
    // A dev worktree removed without its branch (a reaper pass, a hand
    // `worktree remove`) leaves the branch behind WITH the dev's commits on
    // it. Re-opening must check that branch out as-is; `-B` would reset it to
    // the CR branch tip and silently throw the commits away.
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const first = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    await writeFile(path.join(first.path, 'dev-work.txt'), 'mine\n');
    const devGit = simpleGit(first.path, SAFE_BARE);
    await devGit.raw(['add', '-A']);
    await devGit.raw([
      '-c',
      'user.name=Jo Dev',
      '-c',
      'user.email=jo@example.com',
      'commit',
      '-m',
      'dev work in progress',
    ]);
    const devSha = (await devGit.raw(['rev-parse', 'HEAD'])).trim();

    // `--force` twice: Rogo locks every worktree it makes with its owner
    // (box-disk-maintenance 5.6), so a hand removal needs the second.
    await bareGit().raw(['worktree', 'remove', '--force', '--force', first.path]);
    // The branch is still there, the directory is not.
    expect((await bareGit().raw(['branch', '--list', first.branch])).trim()).not.toBe('');

    const second = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    expect(second.path).toBe(first.path);
    expect(second.branch).toBe(first.branch);
    const branchLog = await bareGit().raw(['log', '--oneline', second.branch]);
    expect(branchLog).toContain('dev work in progress');
    expect((await simpleGit(second.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim()).toBe(
      devSha,
    );
    expect(await readFile(path.join(second.path, 'dev-work.txt'), 'utf8')).toBe('mine\n');
  });

  // vscode-producer-steps Phase 3 — a dev worktree is created once and reused
  // for the whole CR, so everything Rogo commits to the CR branch after that
  // (this cycle's `instructions.md`, the reviewer's findings, a `rejected.md`)
  // is invisible in the tree the developer has open unless it is refreshed.
  describe('refreshDevWorktree', () => {
    it('fast-forwards a clean worktree to the CR branch tip', async () => {
      const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
      expect(await svc.refreshDevWorktree(REPO_ID, CR_ID, BRANCH, DEV)).toEqual({
        state: 'up-to-date',
      });

      // Rogo writes this cycle's brief on the CR branch, as `human-loop` does.
      await svc.writeFile(rogo.path, '_rogo/steps/s1/cycle-2/instructions.md', 'round 2\n');
      const committed = await svc.commitAll(rogo.path, 'rogo: instructions');
      expect(committed.committed).toBe(true);

      const refresh = await svc.refreshDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
      expect(refresh).toEqual({ state: 'fast-forwarded', sha: committed.sha });
      expect(
        await readFile(path.join(dev.path, '_rogo/steps/s1/cycle-2/instructions.md'), 'utf8'),
      ).toBe('round 2\n');
    });

    it('refuses to touch a dirty tree and says so', async () => {
      const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
      const before = (await simpleGit(dev.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim();

      await writeFile(path.join(dev.path, 'README.md'), 'the dev is mid-edit\n');
      await svc.writeFile(rogo.path, '_rogo/steps/s1/cycle-2/instructions.md', 'round 2\n');
      await svc.commitAll(rogo.path, 'rogo: instructions');

      expect(await svc.refreshDevWorktree(REPO_ID, CR_ID, BRANCH, DEV)).toEqual({ state: 'dirty' });
      // Untouched: HEAD did not move and the uncommitted edit is still there.
      expect((await simpleGit(dev.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim()).toBe(before);
      expect(await readFile(path.join(dev.path, 'README.md'), 'utf8')).toBe(
        'the dev is mid-edit\n',
      );
    });

    it("reports a divergence rather than rewriting the dev's own commits", async () => {
      const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
      await svc.writeFile(dev.path, 'design-notes.md', 'mine\n');
      const devCommit = await svc.commitAll(dev.path, 'dev work');
      await svc.writeFile(rogo.path, '_rogo/steps/s1/cycle-2/instructions.md', 'round 2\n');
      await svc.commitAll(rogo.path, 'rogo: instructions');

      expect(await svc.refreshDevWorktree(REPO_ID, CR_ID, BRANCH, DEV)).toEqual({
        state: 'diverged',
        ahead: 1,
        behind: 1,
      });
      expect((await simpleGit(dev.path, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim()).toBe(
        devCommit.sha,
      );
      expect(await readFile(path.join(dev.path, 'design-notes.md'), 'utf8')).toBe('mine\n');
    });

    it('distinguishes "no worktree" from "no CR branch to catch up to"', async () => {
      expect(await svc.refreshDevWorktree(REPO_ID, CR_ID, BRANCH, DEV)).toEqual({
        state: 'absent',
      });
      // A dev worktree can only exist off a CR branch, so `no-base` needs the
      // branch deleted underneath it.
      await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
      await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
      await bareGit().raw([
        'worktree',
        'remove',
        '--force',
        '--force',
        `${sourceRoot}/repos/${REPO_ID}-worktrees/${CR_KEY}`,
      ]);
      await bareGit().raw(['branch', '-D', BRANCH]);
      expect(await svc.refreshDevWorktree(REPO_ID, CR_ID, BRANCH, DEV)).toEqual({
        state: 'no-base',
      });
    });
  });

  it('rejects a dev name that is not a plain unix account', async () => {
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    // It becomes a path segment, a branch name and a URI authority.
    await expect(svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, '../escape')).rejects.toThrow(
      /invalid dev unix account/,
    );
  });

  it('lists dev worktrees per CR, and only the dev ones', async () => {
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, 'retha');
    expect(
      (await svc.listDevWorktrees(REPO_ID, CR_ID)).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['johann', 'retha']);
  });

  it('reports unpushed commits, so the reaper can refuse to destroy work', async () => {
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    expect(await svc.devWorktreeUnpushed(REPO_ID, CR_ID, BRANCH, DEV)).toBe(0);

    await svc.writeFile(dev.path, 'work.txt', 'the dev did something\n');
    await svc.commitAll(dev.path, 'dev work');
    expect(await svc.devWorktreeUnpushed(REPO_ID, CR_ID, BRANCH, DEV)).toBe(1);

    // null, not 0, when there is no such worktree — "nothing to lose" and
    // "nothing there" must not read the same to the caller.
    expect(await svc.devWorktreeUnpushed(REPO_ID, CR_ID, BRANCH, 'nobody')).toBeNull();
  });

  // governed-repo-secrets 7c — a person running the repo's checks in their own
  // session gets the file Rogo's run gets, and a reuse picks up a changed one.
  it("places the repo's env file in the dev worktree, and again on a reuse", async () => {
    await mkdir(path.dirname(localEnv()), { recursive: true });
    await writeFile(localEnv(), 'NPM_TOKEN=first\n');
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    expect(await readFile(path.join(dev.path, '.env'), 'utf8')).toBe('NPM_TOKEN=first\n');
    expect((await stat(path.join(dev.path, '.env'))).mode & 0o777).toBe(0o600);

    await writeFile(localEnv(), 'NPM_TOKEN=rotated\n');
    await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    expect(await readFile(path.join(dev.path, '.env'), 'utf8')).toBe('NPM_TOKEN=rotated\n');
  });

  it('removeWorktree leaves the dev worktree alone', async () => {
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    const dev = await svc.createDevWorktree(REPO_ID, CR_ID, BRANCH, DEV);
    await svc.removeWorktree(REPO_ID, CR_ID, BRANCH);

    expect(await svc.listDevWorktrees(REPO_ID, CR_ID)).toEqual([DEV]);
    const head = await simpleGit(dev.path, SAFE_BARE).raw(['rev-parse', 'HEAD']);
    expect(head.trim()).toHaveLength(40);

    await svc.removeDevWorktree(REPO_ID, CR_ID, DEV);
    expect(await svc.listDevWorktrees(REPO_ID, CR_ID)).toEqual([]);
  });

  it('never writes an identity into the shared bare config', async () => {
    // A worktree of a bare clone has NO config of its own: `git config` there
    // writes to the BARE's shared config. The old `createWorktree` did exactly
    // that, so `Rogo Bot` became the identity for every worktree of the repo —
    // including a dev's, where it beat their ~/.gitconfig and silently authored
    // their commits as the bot.
    await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    // Read the bare's config FILE, not `git config --get` — that one walks up
    // into the global config and would happily report the machine's identity.
    const config = await readFile(
      path.join(sourceRoot, 'repos', `${REPO_ID}.git`, 'config'),
      'utf8',
    );
    expect(config).not.toContain('[user]');
  });

  it('still commits as Rogo Bot without that config', async () => {
    const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(rogo.path, 'a.txt', 'x\n');
    const r = await svc.commitAll(rogo.path, 'machinery commit');
    expect(r.committed).toBe(true);
    const who = await simpleGit(rogo.path, SAFE_BARE).raw([
      'log',
      '-1',
      '--format=%an <%ae>|%cn <%ce>',
    ]);
    expect(who.trim()).toBe('Rogo Bot <rogo-bot@example.com>|Rogo Bot <rogo-bot@example.com>');
  });

  it('records an explicit author while keeping Rogo as committer', async () => {
    const rogo = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(rogo.path, 'b.txt', 'x\n');
    await svc.commitAll(rogo.path, 'ui action', {
      author: { name: 'Jo Dev', email: 'jo@example.com' },
    });
    const who = await simpleGit(rogo.path, SAFE_BARE).raw([
      'log',
      '-1',
      '--format=%an <%ae>|%cn <%ce>',
    ]);
    expect(who.trim()).toBe('Jo Dev <jo@example.com>|Rogo Bot <rogo-bot@example.com>');
  });
});
