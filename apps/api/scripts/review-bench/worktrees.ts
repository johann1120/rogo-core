// The base SHAs the bench checks designs against, each checked out once into a scratch git
// worktree (detached) under one scratch folder, and every one removed again when the pool closes —
// a failed run included: the runner closes it in a `finally`, and `main` on a signal.
//
// `repo` is any git directory holding the corpus's commits, bare or not. Inside the api container
// the clone is not mounted, so `pnpm review:bench` hands a bare mirror under `$DATA_DIR`
// (`run.sh`); on the host it is the clone itself.

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { processGitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';

// Where the bench reads the code a design is checked against.
export interface WorktreeSource {
  // The SHA checked out; the same folder for every design on it.
  at(sha: string): Promise<string>;
  // A file at a commit, or null when the commit has no such file.
  readAt(sha: string, relPath: string): Promise<string | null>;
  // The newest commit at or before `sha` that touched `pathspec` (git pathspec, `:(glob)` magic
  // allowed), with its subject; null when none did.
  lastTouching(sha: string, pathspec: string): Promise<{ sha: string; subject: string } | null>;
  // The commits after `from` up to and with `to` that touched `pathspec`, oldest first.
  commitsBetween(from: string, to: string, pathspec: string): Promise<string[]>;
  // The files commit `sha` changed under `pathspec`.
  changedFiles(sha: string, pathspec: string): Promise<string[]>;
  close(): Promise<void>;
}

// What a check may read of the repository's history: everything but the checkouts.
export type RepoHistory = Pick<
  WorktreeSource,
  'readAt' | 'lastTouching' | 'commitsBetween' | 'changedFiles'
>;

function lines(stdout: string): string[] {
  return stdout.split('\n').filter((line) => line.trim() !== '');
}

// The repository's owner may not be this process's user (a host clone read in a container):
// `safe.directory` on the command line lets git read it all the same.
function git(repo: string, args: readonly string[]): Promise<{ stdout: string }> {
  return processGitExecution.execFile(['-c', 'safe.directory=*', ...args], {
    cwd: repo,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** The git top level `from` is in, or null when it is in none. */
export async function gitTopLevel(from: string): Promise<string | null> {
  try {
    const { stdout } = await git(from, ['rev-parse', '--show-toplevel']);
    const top = stdout.trim();
    return top === '' ? null : top;
  } catch {
    return null;
  }
}

/** A pool of scratch worktrees of `repo`, under a folder of its own in `scratchParent`. */
export async function openWorktreePool(
  repo: string,
  scratchParent: string = os.tmpdir(),
): Promise<WorktreeSource> {
  await git(repo, ['rev-parse', '--git-dir']).catch((error: unknown) => {
    throw new Error(`review-bench: ${repo} is not a git repository (${errorMessage(error)})`, {
      cause: error,
    });
  });
  const scratch = await mkdtemp(path.join(scratchParent, 'rogo-review-bench-'));
  const checkedOut = new Map<string, Promise<string>>();
  let closed = false;

  const checkout = async (sha: string): Promise<string> => {
    await git(repo, ['cat-file', '-e', `${sha}^{commit}`]).catch(() => {
      throw new Error(`commit ${sha} is not in ${repo} — fetch it first`);
    });
    const dir = path.join(scratch, sha);
    await git(repo, ['worktree', 'add', '--detach', '--quiet', dir, sha]);
    return dir;
  };

  return {
    at(sha) {
      if (closed) return Promise.reject(new Error('review-bench: the worktree pool is closed'));
      let dir = checkedOut.get(sha);
      if (dir === undefined) {
        dir = checkout(sha);
        // A failed checkout is not kept: the next design on the SHA tries again.
        dir.catch(() => checkedOut.delete(sha));
        checkedOut.set(sha, dir);
      }
      return dir;
    },
    async readAt(sha, relPath) {
      try {
        const { stdout } = await git(repo, ['show', `${sha}:${relPath}`]);
        return stdout;
      } catch {
        return null;
      }
    },
    async lastTouching(sha, pathspec) {
      const { stdout } = await git(repo, ['log', '-1', '--format=%H%x09%s', sha, '--', pathspec]);
      const [line] = lines(stdout);
      if (line === undefined) return null;
      const tab = line.indexOf('\t');
      return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    },
    async commitsBetween(from, to, pathspec) {
      const { stdout } = await git(repo, [
        'log',
        '--reverse',
        '--format=%H',
        `${from}..${to}`,
        '--',
        pathspec,
      ]);
      return lines(stdout);
    },
    async changedFiles(sha, pathspec) {
      const { stdout } = await git(repo, [
        'diff-tree',
        '--root',
        '--no-commit-id',
        '--name-only',
        '-r',
        sha,
        '--',
        pathspec,
      ]);
      return lines(stdout);
    },
    async close() {
      if (closed) return;
      closed = true;
      const dirs = await Promise.allSettled(checkedOut.values());
      for (const settled of dirs) {
        if (settled.status !== 'fulfilled') continue;
        await git(repo, ['worktree', 'remove', '--force', settled.value]).catch(() => null);
      }
      await rm(scratch, { recursive: true, force: true });
      await git(repo, ['worktree', 'prune']).catch(() => null);
    },
  };
}
