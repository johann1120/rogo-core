// Does the change request's target branch merge into it (_plans/merge-conflict-with-main.md
// 1.1)? From a given commit of the CR: how many commits origin's target branch has that it does
// not, the newest of them when asked, and whether the target merges there cleanly — by
// `git merge-tree`, no checkout touched — with the files it conflicts in. The redo preview asks it
// from the point the redo returns to; the merge check asks it from the CR's head.
//
// `fetch` refreshes origin first, for at most `fetchMs`; a fetch that fails or takes longer is
// read as the clone stands, and `refresh` says which. Off by default: a read that compares
// against an earlier one (the redo after its preview) must see the clone as that one did.

import type { RedoPreview } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import type { BaseConflictCommit } from '../../domain/base-conflict.js';

// How long a read waits for a fetch of origin before it reads the clone as it stands.
export const BASE_FETCH_MS = 5000;

export type TargetBase = RedoPreview['branch']['base'];

// What became of the fetch: not asked, done, failed, or still running when the read went on.
export type BaseRefresh = 'skipped' | 'fetched' | 'failed' | 'timed_out';

export interface BaseRead {
  base: TargetBase;
  // The newest `listed` commits on the target that `from` lacks, newest first.
  commits: readonly BaseConflictCommit[];
  refresh: BaseRefresh;
  // Why the fetch failed, when it did.
  refreshError: string | null;
}

export interface ReadBaseOptions {
  // The CR commit the target is compared against; null: nothing to compare (`clean: null`).
  from: string | null;
  fetch?: boolean;
  fetchMs?: number;
  // How many of the commits ahead to name; 0 counts them only.
  listed?: number;
}

// Waits for `work` at most `ms`; what it does after that is its own business.
async function refreshWithin(
  work: Promise<unknown>,
  ms: number,
): Promise<{ refresh: BaseRefresh; error: string | null }> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<{ refresh: BaseRefresh; error: string | null }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ refresh: 'timed_out', error: null });
    }, ms);
  });
  try {
    const settled = work.then(
      () => ({ refresh: 'fetched' as const, error: null }),
      (error: unknown) => ({
        refresh: 'failed' as const,
        error: errorMessage(error),
      }),
    );
    return await Promise.race([settled, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function refreshOrigin(
  repositoryId: string,
  ms: number,
): Promise<{ refresh: BaseRefresh; error: string | null }> {
  const repo = await getRepositoryService().findById(repositoryId);
  if (repo === null) return { refresh: 'failed', error: `repository ${repositoryId} not found` };
  return refreshWithin(getGitService().ensureBareClone(repo.id, repo.repoUrl), ms);
}

export async function readBase(
  cr: { repositoryId: string; targetBranch: string },
  options: ReadBaseOptions,
): Promise<BaseRead> {
  const { refresh, error } =
    options.fetch === true
      ? await refreshOrigin(cr.repositoryId, options.fetchMs ?? BASE_FETCH_MS)
      : { refresh: 'skipped' as const, error: null };
  const git = getGitService();
  const sha = await git.headSha(cr.repositoryId, `origin/${cr.targetBranch}`);
  const base: TargetBase = { branch: cr.targetBranch, sha, ahead: 0, clean: null, conflicts: [] };
  let commits: readonly BaseConflictCommit[] = [];
  if (sha !== null && options.from !== null) {
    const ahead = await git.logRange(cr.repositoryId, options.from, sha, options.listed ?? 0);
    base.ahead = ahead.count;
    commits = ahead.commits;
    const check =
      base.ahead === 0
        ? { clean: true as const }
        : await git.mergeCheck(cr.repositoryId, options.from, sha);
    base.clean = check.clean;
    base.conflicts = check.clean ? [] : check.conflicts;
  }
  return { base, commits, refresh, refreshError: error };
}
