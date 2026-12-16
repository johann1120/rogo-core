// The page's reads of a LIVE worktree (`changedFiles`, `fileDiff` — `/changes` while a phase
// runs) never write its index. Porcelain `git diff` against the working tree refreshes the
// index's stat cache under `index.lock`, and the worker committing a step into the same
// worktree at that moment failed `index.lock: File exists` — CR-15 parked `post-run:` in prod
// (2026-11-04). Real git in temp dirs; no network.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs this spec created */

import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
const BRANCH = 'feature/cr-1-live-reads';

describe('GitService live worktree reads — the index is never written', () => {
  let sourceRoot: string;
  let seed: string;
  let originBare: string;
  let scratch: string[];
  let svc: SimpleGitService;

  beforeEach(async () => {
    sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-live-source-'));
    seed = await mkdtemp(path.join(tmpdir(), 'rogo-live-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-live-origin-'));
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

    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve('cr-1-live-reads'),
    );
    await svc.ensureBareClone(REPO_ID, originBare);
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  // A worktree mid-phase: one committed file only touched (stat-dirty, same content — the
  // case porcelain `git diff` rewrites the index for), one edited, one new.
  async function livePhase(): Promise<{ wt: string; head: string; index: string }> {
    const wt = (await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop')).path;
    await svc.writeFile(wt, 'src/feature.ts', 'export const feature = true;\n');
    await svc.commitAll(wt, '[CR-1] feature');
    const g = simpleGit(wt);
    const head = (await g.revparse(['HEAD'])).trim();
    const later = new Date(Date.now() + 60_000);
    await utimes(path.join(wt, 'src/feature.ts'), later, later);
    await writeFile(path.join(wt, 'README.md'), 'fixture, edited\n');
    await writeFile(path.join(wt, 'NEW.md'), 'one\ntwo\n');
    const gitDir = (await g.raw(['rev-parse', '--absolute-git-dir'])).trim();
    return { wt, head, index: path.join(gitDir, 'index') };
  }

  it('reads the running phase without rewriting the index', async () => {
    const { head, index } = await livePhase();
    const before = { bytes: await readFile(index), mtimeMs: (await stat(index)).mtimeMs };

    const rows = await svc.changedFiles(REPO_ID, CR_ID, head, null);
    const readme = await svc.fileDiff(REPO_ID, CR_ID, head, null, 'README.md');

    expect(rows.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'NEW.md', op: 'A', additions: 2, deletions: 0 },
      { path: 'README.md', op: 'M', additions: 1, deletions: 1 },
    ]);
    expect(readme.diff).toContain('+fixture, edited');
    expect((await stat(index)).mtimeMs).toBe(before.mtimeMs);
    expect(await readFile(index)).toEqual(before.bytes);
  });

  // _plans/dispatcher-keeps-work-moving.md, 6.2: a committed rename carries its former path, so
  // the overlap hold counts both (`changeEvidenceOf`).
  it('reads a committed rename with its former path', async () => {
    const wt = (await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop')).path;
    const g = simpleGit(wt);
    const before = (await g.revparse(['HEAD'])).trim();
    await g.raw(['mv', 'README.md', 'DOCS.md']);
    await svc.commitAll(wt, '[CR-1] rename');
    const after = (await g.revparse(['HEAD'])).trim();

    expect(await svc.changedFiles(REPO_ID, CR_ID, before, after)).toEqual([
      { path: 'DOCS.md', op: 'R', additions: 0, deletions: 0, from: 'README.md' },
    ]);
  });

  it('reads while a commit holds index.lock', async () => {
    const { head, index } = await livePhase();
    await writeFile(`${index}.lock`, '');

    const rows = await svc.changedFiles(REPO_ID, CR_ID, head, null);
    const readme = await svc.fileDiff(REPO_ID, CR_ID, head, null, 'README.md');

    expect(rows.map((r) => r.path).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'NEW.md',
      'README.md',
    ]);
    expect(readme.diff).toContain('-fixture');
  });
});
