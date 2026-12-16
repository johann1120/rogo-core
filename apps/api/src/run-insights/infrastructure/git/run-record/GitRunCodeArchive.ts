// RunCodeArchive over the repository's bare clone (_plans/cr-retro/run-analysis-service.md, 4.2):
// git bundles of the commits a CR made, and the redo heads it kept, so a record's code survives a
// deleted branch or a redo. Reads the clone; the only write is a temporary ref at the bundle's
// tip, removed whatever happens.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp file this class names */

import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { barePath } from '../../../../change-requests/core/domain/worktree-layout.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../../shared/infrastructure/git/GitExecution.js';
import { gitFallback, noteGitFailure } from '../../../../shared/infrastructure/git/git-failure.js';
import { SAFE_BARE } from '../../../../shared/infrastructure/git/safe-bare.js';
import type {
  BundleRange,
  RunCodeArchive,
} from '../../../core/run-record/ports/RunCodeArchive.port.js';

export class GitRunCodeArchive implements RunCodeArchive {
  constructor(
    private readonly sourceRoot: string,
    private readonly resolveRepoRoot: (repoId: string) => Promise<string>,
    private readonly execution: GitExecutionClient = processGitExecution,
  ) {}

  async bundle(repositoryId: string, range: BundleRange): Promise<Uint8Array | 'empty'> {
    const git = await this.gitFor(repositoryId);
    await git.raw(['cat-file', '-e', `${range.to}^{commit}`]);
    const excluded = await this.existing(git, [
      ...(range.from === null ? [] : [range.from]),
      ...range.exclude,
    ]);
    const negated = excluded.map((rev) => `^${rev}`);
    const count = await git.raw(['rev-list', '--count', range.to, ...negated]);
    if (Number(count.trim()) === 0) return 'empty';
    // A bundle needs a ref at its tip; a bare sha is not one.
    const ref = `refs/rogo/run-record/tmp-${randomUUID()}`;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'run-record-'));
    const file = path.join(dir, 'code.bundle');
    await git.raw(['update-ref', ref, range.to]);
    try {
      await git.raw(['bundle', 'create', file, ref, ...negated]);
      return new Uint8Array(await readFile(file));
    } finally {
      // A temp ref already gone reads as absent and stays quiet.
      await git
        .raw(['update-ref', '-d', ref])
        .catch(gitFallback(undefined, { op: 'runCodeArchive.dropTempRef', extra: { ref } }));
      await rm(dir, { recursive: true, force: true });
    }
  }

  async redoHeads(repositoryId: string, crNumber: number): Promise<{ ref: string; sha: string }[]> {
    const git = await this.gitFor(repositoryId);
    const out = await git.raw([
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      `refs/rogo/redo/cr-${String(crNumber)}/`,
    ]);
    return out
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const [ref = '', sha = ''] = line.trim().split(' ');
        return { ref, sha };
      });
  }

  async readFile(repositoryId: string, sha: string, relPath: string): Promise<string | null> {
    const git = await this.gitFor(repositoryId);
    try {
      return await git.raw(['show', `${sha}:${relPath}`]);
    } catch (error) {
      noteGitFailure(error, { op: 'runCodeArchive.readFile', extra: { repositoryId, sha } });
      return null;
    }
  }

  private async gitFor(repositoryId: string) {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repositoryId));
    return this.execution.client(bare, SAFE_BARE);
  }

  // The revisions that resolve in the clone; a branch that is not there excludes nothing.
  private async existing(
    git: ReturnType<GitExecutionClient['client']>,
    revs: string[],
  ): Promise<string[]> {
    const found: string[] = [];
    for (const rev of revs) {
      const ok = await git
        .raw(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
        .then((out) => out.trim() !== '')
        .catch(gitFallback(false, { op: 'runCodeArchive.existing', extra: { rev } }));
      if (ok) found.push(rev);
    }
    return found;
  }
}
