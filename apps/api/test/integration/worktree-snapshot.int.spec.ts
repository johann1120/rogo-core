// A writing step's worktree goes back to how its attempt found it when the run fails over to the
// next subscription link (_plans/subscription-fallback/design.md, D6, Q10) — against REAL git in
// temp dirs. Snapshot content, not status: from a clean start and from a dirty one (gate cycle 2
// onward, a Resume), a tracked file changed before the attempt and again by it comes back to its
// pre-attempt content; an untracked file edited by it comes back; a file it deleted comes back; a
// file it created goes; a path it staged is unstaged; the edits from before the attempt survive;
// the branch head never moves. A commit made by the attempt refuses the restore.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { WorktreeHeadMovedError } from '../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
const BRANCH = 'feature/cr-1-snap';

async function exists(file: string): Promise<boolean> {
  return await stat(file).then(
    () => true,
    () => false,
  );
}

describe('worktree snapshot and restore (real git)', () => {
  let scratch: string[];
  let svc: SimpleGitService;
  let wt: string;

  beforeEach(async () => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-snap-source-'));
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-snap-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-snap-origin-'));
    scratch = [sourceRoot, seed, originDir];
    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    await mkdir(path.join(seed, 'src'));
    await writeFile(path.join(seed, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(seed, 'src', 'b.ts'), 'export const b = 1;\n');
    await g.add('.');
    await g.commit('init');
    const origin = path.join(originDir, 'origin.git');
    await simpleGit().clone(seed, origin, ['--bare']);
    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve('cr-1-snap'),
    );
    await svc.ensureBareClone(REPO_ID, origin);
    wt = (await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop')).path;
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  const read = (rel: string) => readFile(path.join(wt, rel), 'utf8');
  const write = (rel: string, body: string) => writeFile(path.join(wt, rel), body);
  const head = async () => (await simpleGit(wt).revparse(['HEAD'])).trim();
  const staged = async () => (await simpleGit(wt).raw(['diff', '--cached', '--name-only'])).trim();

  it('from a clean start, puts every file and the index back, and never moves the branch', async () => {
    const before = await head();
    const snapshot = await svc.snapshotWorktree(REPO_ID, CR_ID);

    await write('src/a.ts', 'export const a = 2; // half done\n');
    await rm(path.join(wt, 'src', 'b.ts'));
    await write('src/new.ts', 'export const created = true;\n');
    await simpleGit(wt).add('src/a.ts');

    await svc.restoreWorktree(REPO_ID, CR_ID, snapshot);

    expect(await read('src/a.ts')).toBe('export const a = 1;\n');
    expect(await read('src/b.ts')).toBe('export const b = 1;\n');
    expect(await exists(path.join(wt, 'src', 'new.ts'))).toBe(false);
    expect(await staged()).toBe('');
    expect(await head()).toBe(before);
  });

  it('from a dirty start, keeps the earlier cycle and drops only what the attempt did', async () => {
    // Gate cycle 1's edits, uncommitted until the phase committer.
    await write('src/a.ts', 'export const a = 10; // cycle 1\n');
    await write('src/cycle1.ts', 'export const one = 1;\n');
    await mkdir(path.join(wt, 'src', 'fresh'));
    await write('src/fresh/x.ts', 'export const x = 1;\n');
    await simpleGit(wt).add('src/cycle1.ts');
    const before = await head();
    const snapshot = await svc.snapshotWorktree(REPO_ID, CR_ID);

    // The failed attempt.
    await write('src/a.ts', 'export const a = 11; // attempt\n');
    await write('src/cycle1.ts', 'export const one = 2; // attempt\n');
    await write('src/fresh/x.ts', 'export const x = 2; // attempt\n');
    await write('src/fresh/y.ts', 'export const y = 1; // attempt\n');
    await rm(path.join(wt, 'README.md'));
    await simpleGit(wt).add('src/a.ts');

    await svc.restoreWorktree(REPO_ID, CR_ID, snapshot);

    expect(await read('src/a.ts')).toBe('export const a = 10; // cycle 1\n');
    expect(await read('src/cycle1.ts')).toBe('export const one = 1;\n');
    expect(await read('src/fresh/x.ts')).toBe('export const x = 1;\n');
    expect(await exists(path.join(wt, 'src', 'fresh', 'y.ts'))).toBe(false);
    expect(await read('README.md')).toBe('fixture\n');
    // The index is cycle 1's: its staged file, nothing the attempt staged.
    expect(await staged()).toBe('src/cycle1.ts');
    expect(await head()).toBe(before);
  });

  it('refuses when the attempt committed, restoring nothing', async () => {
    const snapshot = await svc.snapshotWorktree(REPO_ID, CR_ID);
    await write('src/a.ts', 'export const a = 3;\n');
    await svc.commitAll(wt, 'attempt committed from its shell');
    await write('src/b.ts', 'export const b = 3;\n');

    await expect(svc.restoreWorktree(REPO_ID, CR_ID, snapshot)).rejects.toBeInstanceOf(
      WorktreeHeadMovedError,
    );
    expect(await read('src/b.ts')).toBe('export const b = 3;\n');
  });
});
