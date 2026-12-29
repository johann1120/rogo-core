// A look-only run's copy of the CR worktree (_plans/subscription-fallback/codex-look-only-steps.md)
// — against REAL git in temp dirs. The copy reads as the worktree (tracked, untracked, staged and
// unstaged edits: the same `git status` and `git diff`); a write, a delete, a create, a stage-only
// and an unstage-only change, a commit and a branch move there are all reported, and none reaches
// the worktree, its index or its branch; a sibling writing, committing and pushing in the worktree
// meanwhile is left as it was and is not read as the copy's; two copies of one CR live at once;
// removal, and the sweep `removeWorktree` does of what a crash left; a merge resolution written into
// a copy for a check (model-step-tools 9.1).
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
const BRANCH = 'feature/cr-1-look';

const git = (dir: string) => simpleGit(dir);
const status = async (dir: string) => git(dir).raw(['status', '--porcelain=v1', '-uall']);
const diff = async (dir: string, ...args: string[]) => git(dir).raw(['diff', ...args]);
const head = async (dir: string) => (await git(dir).revparse(['HEAD'])).trim();

async function exists(file: string): Promise<boolean> {
  return await stat(file).then(
    () => true,
    () => false,
  );
}

describe('a look-only copy of the CR worktree (real git)', () => {
  let scratch: string[];
  let svc: SimpleGitService;
  let wt: string;

  beforeEach(async () => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-look-source-'));
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-look-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-look-origin-'));
    scratch = [sourceRoot, seed, originDir];
    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    await writeFile(path.join(seed, '.gitignore'), 'node_modules/\n.env\n');
    await mkdir(path.join(seed, 'src'));
    await writeFile(path.join(seed, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(seed, 'src', 'b.ts'), 'export const b = 1;\n');
    await writeFile(path.join(seed, 'src', 'c.ts'), 'export const c = 1;\n');
    await g.add('.');
    await g.commit('init');
    await g.addTag('v1');
    const origin = path.join(originDir, 'origin.git');
    await simpleGit().clone(seed, origin, ['--bare']);
    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve('cr-1-look'),
    );
    await svc.ensureBareClone(REPO_ID, origin);
    wt = (await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop')).path;
    // A dirty worktree, as a review round finds it: an unstaged edit, a staged
    // one, a staged-then-edited file, an untracked file and ignored ones.
    await writeFile(path.join(wt, 'src', 'a.ts'), 'export const a = 2;\n');
    await writeFile(path.join(wt, 'src', 'b.ts'), 'export const b = 2;\n');
    await simpleGit(wt).add('src/b.ts');
    await writeFile(path.join(wt, 'src', 'b.ts'), 'export const b = 3;\n');
    await writeFile(path.join(wt, 'notes.md'), 'untracked\n');
    await mkdir(path.join(wt, 'node_modules'));
    await writeFile(path.join(wt, 'node_modules', 'x.js'), 'ignored\n');
    await writeFile(path.join(wt, '.env'), 'SECRET=1\n');
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  it('reads as the worktree — status, diff, staged diff, HEAD, branches and tags — without ignored files', async () => {
    const started = Date.now();
    const copy = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-1');
    const took = Date.now() - started;

    expect(copy.path).toBe(path.join(path.dirname(wt), 'cr-1-look.look-only', 'copy-1'));
    expect(await status(copy.path)).toBe(await status(wt));
    expect(await diff(copy.path)).toBe(await diff(wt));
    expect(await diff(copy.path, '--cached')).toBe(await diff(wt, '--cached'));
    expect(await head(copy.path)).toBe(await head(wt));
    expect(await git(copy.path).raw(['rev-parse', 'develop', BRANCH, 'v1', 'origin/develop'])).toBe(
      await git(wt).raw(['rev-parse', 'develop', BRANCH, 'v1', 'origin/develop']),
    );
    expect(await git(copy.path).raw(['remote'])).toBe('');
    expect(await exists(path.join(copy.path, 'node_modules'))).toBe(false);
    expect(await exists(path.join(copy.path, '.env'))).toBe(false);
    expect(await svc.lookOnlyCopyChanges(copy)).toEqual({
      paths: [],
      indexMoved: false,
      headMoved: false,
    });
    // ~0.3 s on rogo-mvp (2,662 files); a fixture is far below.
    expect(took).toBeLessThan(10_000);
  });

  it('holds the files of the change request, read-only and no change of its own', async () => {
    const inFolder = path.join('_rogo', 'change-requests', 'CR-1-look', 'files', 'node_modules');
    await mkdir(path.join(wt, inFolder, 'app', 'src'), { recursive: true });
    await writeFile(path.join(wt, inFolder, 'app', 'src', 'page.html'), '<h1>Sample</h1>');
    const copy = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-1');

    const placed = path.join(copy.path, inFolder, 'app', 'src', 'page.html');
    expect(await readFile(placed, 'utf8')).toBe('<h1>Sample</h1>');
    expect((await stat(placed)).mode & 0o222).toBe(0);
    expect(await status(copy.path)).not.toContain('_rogo');
    expect((await svc.lookOnlyCopyChanges(copy)).paths).toEqual([]);
    await svc.removeLookOnlyCopy(copy);
    expect(await exists(copy.path)).toBe(false);
  });

  it('reports a write, a delete, a create, a stage and an unstage — none reaching the worktree', async () => {
    const before = { status: await status(wt), staged: await diff(wt, '--cached') };
    const copy = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-1');

    await writeFile(path.join(copy.path, 'src', 'a.ts'), 'export const a = 99;\n');
    await rm(path.join(copy.path, 'src', 'c.ts'));
    await writeFile(path.join(copy.path, 'src', 'new.ts'), 'created\n');
    const written = await svc.lookOnlyCopyChanges(copy);
    expect(written).toEqual({
      paths: ['src/a.ts', 'src/c.ts', 'src/new.ts'],
      indexMoved: false,
      headMoved: false,
    });

    const stageOnly = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-2');
    await git(stageOnly.path).add('src/a.ts');
    expect(await svc.lookOnlyCopyChanges(stageOnly)).toEqual({
      paths: [],
      indexMoved: true,
      headMoved: false,
    });

    const unstageOnly = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-3');
    await git(unstageOnly.path).raw(['restore', '--staged', 'src/b.ts']);
    expect(await svc.lookOnlyCopyChanges(unstageOnly)).toEqual({
      paths: [],
      indexMoved: true,
      headMoved: false,
    });

    expect(await status(wt)).toBe(before.status);
    expect(await diff(wt, '--cached')).toBe(before.staged);
    expect(await readFile(path.join(wt, 'src', 'a.ts'), 'utf8')).toBe('export const a = 2;\n');
    expect(await readFile(path.join(wt, 'src', 'c.ts'), 'utf8')).toBe('export const c = 1;\n');
    expect(await exists(path.join(wt, 'src', 'new.ts'))).toBe(false);
  });

  it('reports a commit and a branch move, and neither reaches the worktree’s branch', async () => {
    const branchAt = await head(wt);
    const committed = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-1');
    const c = git(committed.path);
    await c.addConfig('user.email', 'gpt@example.com');
    await c.addConfig('user.name', 'GPT');
    await c.add('.');
    await c.commit('from the copy');
    expect(await svc.lookOnlyCopyChanges(committed)).toMatchObject({
      indexMoved: true,
      headMoved: true,
    });

    const moved = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-2');
    await git(moved.path).raw(['branch', '-f', BRANCH, 'develop~0']);
    await git(moved.path).raw(['tag', 'v2']);
    expect(await svc.lookOnlyCopyChanges(moved)).toEqual({
      paths: [],
      indexMoved: false,
      headMoved: true,
    });

    expect(await head(wt)).toBe(branchAt);
    expect(await git(wt).raw(['rev-parse', BRANCH])).toBe(`${branchAt}\n`);
    expect(await git(wt).raw(['tag', '--list'])).toBe('v1\n');
  });

  it('leaves a sibling’s write, commit and push in the worktree as it was, and does not read it as the copy’s', async () => {
    const copy = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-1');

    // A sibling reviewer's delivery, while the copy's run goes on.
    await mkdir(path.join(wt, '_rogo'), { recursive: true });
    await writeFile(path.join(wt, '_rogo', 'review.md'), 'sibling\n');
    await svc.commitAll(wt, 'deliver the sibling review');
    await git(wt).raw(['push', 'origin', `HEAD:${BRANCH}`]);
    const sibling = { head: await head(wt), status: await status(wt) };
    await writeFile(path.join(copy.path, 'src', 'a.ts'), 'from the copy\n');

    expect(await svc.lookOnlyCopyChanges(copy)).toEqual({
      paths: ['src/a.ts'],
      indexMoved: false,
      headMoved: false,
    });
    await svc.removeLookOnlyCopy(copy);
    expect(await head(wt)).toBe(sibling.head);
    expect(await status(wt)).toBe(sibling.status);
    expect(await readFile(path.join(wt, '_rogo', 'review.md'), 'utf8')).toBe('sibling\n');
  });

  it('holds two copies of one CR at once, removes each, and the sweep takes what a crash left', async () => {
    const one = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-1');
    const two = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-2');
    await writeFile(path.join(one.path, 'README.md'), 'one\n');
    expect((await svc.lookOnlyCopyChanges(one)).paths).toEqual(['README.md']);
    expect((await svc.lookOnlyCopyChanges(two)).paths).toEqual([]);

    await svc.removeLookOnlyCopy(one);
    expect(await exists(one.path)).toBe(false);
    expect(await exists(two.path)).toBe(true);
    await svc.removeLookOnlyCopy(two);
    expect(await exists(path.dirname(two.path))).toBe(false);
    await svc.removeLookOnlyCopy(two);

    const left = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'copy-3');
    await svc.removeWorktree(REPO_ID, CR_ID, BRANCH);
    expect(await exists(path.dirname(left.path))).toBe(false);
  });

  // model-step-tools 9.1 — `check_resolution`'s merge: a proposal's resolution written into a copy
  // at the change request's side, the target merged in, nothing reaching the worktree.
  it('writes a merge resolution into a copy at `ours`, left uncommitted, the worktree untouched', async () => {
    const w = simpleGit(wt);
    await writeFile(path.join(wt, 'src', 'c.ts'), "export const c = 'ours';\n");
    await w.add('.');
    await w.commit('ours', { '--no-verify': null });
    const ours = await head(wt);
    await w.raw(['checkout', '-q', '-b', 'theirs', `${ours}~1`]);
    await writeFile(path.join(wt, 'src', 'c.ts'), "export const c = 'theirs';\n");
    await w.add('src/c.ts');
    await w.commit('theirs', { '--no-verify': null });
    const theirs = await head(wt);
    await w.raw(['checkout', '-q', BRANCH]);

    const copy = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'merge-1');
    expect(await svc.mergeInLookOnlyCopy(copy, ours, theirs, [])).toEqual({
      merged: false,
      conflicts: ['src/c.ts'],
    });
    const settled = await svc.openLookOnlyCopy(REPO_ID, CR_ID, 'merge-2');
    expect(
      await svc.mergeInLookOnlyCopy(settled, ours, theirs, [
        { path: 'src/c.ts', content: "export const c = 'both';\n" },
      ]),
    ).toEqual({ merged: true, sha: ours });
    expect(await readFile(path.join(settled.path, 'src', 'c.ts'), 'utf8')).toBe(
      "export const c = 'both';\n",
    );
    // Uncommitted in the copy; the worktree's branch, head and file as they were.
    expect(await head(settled.path)).toBe(ours);
    expect(await head(wt)).toBe(ours);
    expect(await readFile(path.join(wt, 'src', 'c.ts'), 'utf8')).toBe("export const c = 'ours';\n");
    await svc.removeLookOnlyCopy(copy);
    await svc.removeLookOnlyCopy(settled);
  });

  it('refuses a copy id that is not letters, digits and dashes', async () => {
    await expect(svc.openLookOnlyCopy(REPO_ID, CR_ID, '../escape')).rejects.toThrow(
      /invalid look-only copy id/,
    );
  });
});
