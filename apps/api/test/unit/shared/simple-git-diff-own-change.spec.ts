// `GitService.diff` is the change request's OWN change (final-review-sends-fixes-to-developer 1.3):
// the worktree against the merge base of `origin/<target>` and the branch — three-dot semantics,
// working tree included. Against origin's tip itself (two dots), every file the target gained
// after the CR's last merge from it read as the CR's: CR-12's functional area findings named files
// develop's own commit had delivered. Real git in temp dirs; no network.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs this spec created */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { changedFilesFromDiff } from '../../../src/change-requests/core/domain/cross-phase-oracle.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
const BRANCH = 'feature/cr-1-own-change';

describe('GitService.diff — the change request’s own change', () => {
  let sourceRoot: string;
  let seed: string;
  let originBare: string;
  let scratch: string[];
  let svc: SimpleGitService;

  beforeEach(async () => {
    sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-diff-source-'));
    seed = await mkdtemp(path.join(tmpdir(), 'rogo-diff-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-diff-origin-'));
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
      () => Promise.resolve('cr-1-own-change'),
    );
    await svc.ensureBareClone(REPO_ID, originBare);
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  // Someone else lands a commit on origin's develop.
  async function advanceOrigin(relPath: string): Promise<void> {
    const g = simpleGit(seed);
    await writeFile(path.join(seed, relPath), `${relPath} landed on develop\n`);
    await g.add('.');
    await g.commit(`origin: ${relPath}`);
    await g.push(originBare, 'develop');
  }

  async function changed(): Promise<string[]> {
    return changedFilesFromDiff(await svc.diff(REPO_ID, CR_ID, 'develop')).toSorted((a, b) =>
      a.localeCompare(b),
    );
  }

  it('leaves out what the target gained after the branch was cut', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, 'src/feature.ts', 'export const feature = true;\n');
    await svc.commitAll(wt.path, '[CR-1] feature');
    await advanceOrigin('DEVELOP-ONLY.md');
    await svc.ensureBareClone(REPO_ID, originBare);

    expect(await changed()).toEqual(['src/feature.ts']);
  });

  it('leaves out what a merge from the target brought in, and what the target gained after it', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, 'src/feature.ts', 'export const feature = true;\n');
    await svc.commitAll(wt.path, '[CR-1] feature');
    // The CR merges develop in (CR-12: the conversations work arrived this way) …
    await advanceOrigin('MERGED-IN.md');
    await svc.ensureBareClone(REPO_ID, originBare);
    const g = simpleGit(wt.path);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await g.raw(['merge', '--no-ff', '--no-edit', 'origin/develop']);
    // … and develop moves on after the merge.
    await advanceOrigin('AFTER-MERGE.md');
    await svc.ensureBareClone(REPO_ID, originBare);

    expect(await changed()).toEqual(['src/feature.ts']);
  });

  it('counts the uncommitted edits in the worktree as the change request’s', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, 'src/feature.ts', 'export const feature = true;\n');
    await svc.commitAll(wt.path, '[CR-1] feature');
    await writeFile(path.join(wt.path, 'README.md'), 'fixture, edited by the fix\n');
    await advanceOrigin('DEVELOP-ONLY.md');
    await svc.ensureBareClone(REPO_ID, originBare);

    expect(await changed()).toEqual(['README.md', 'src/feature.ts']);
  });
  it('throws when the branch shares no history with the target — there is no own change to read', async () => {
    const wt = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
    await svc.writeFile(wt.path, 'src/feature.ts', 'export const feature = true;\n');
    await svc.commitAll(wt.path, '[CR-1] feature');
    // develop is replaced by a history the branch never shared.
    const g = simpleGit(seed);
    await g.raw(['checkout', '--orphan', 'rewritten']);
    await writeFile(path.join(seed, 'OTHER.md'), 'another history\n');
    await g.raw(['add', '-A']);
    await g.commit('unrelated root');
    await g.raw(['push', '--force', originBare, 'rewritten:develop']);
    await svc.ensureBareClone(REPO_ID, originBare);

    await expect(svc.diff(REPO_ID, CR_ID, 'develop')).rejects.toThrow(
      'diff: no merge base between origin/develop and HEAD',
    );
  });
});
