// Does the target branch merge into the change request (_plans/merge-conflict-with-main.md
// 1.5)? Pure: the CR's head and what `readBase` read from it → `clear`, `conflict` or `unknown`.
//
// No head (no worktree, nothing on the branch) or nothing ahead or a clean merge is `clear`. A
// fetch that failed or did not finish, or a target origin does not have, is `unknown`: the clone
// may be stale, so it neither clears a stored merge conflict nor says the CR merges. Else a
// `conflict`, with the target's commits the CR lacks (newest first) and the files.

import type { BaseConflictCommit } from '../../domain/base-conflict.js';

import type { BaseRead } from './base.js';

export type BaseCheck =
  | { readonly result: 'clear'; readonly why: 'no_head' | 'nothing_ahead' | 'merges' }
  | { readonly result: 'unknown'; readonly reason: string }
  | {
      readonly result: 'conflict';
      readonly targetBranch: string;
      readonly targetSha: string;
      readonly oursSha: string;
      readonly commits: readonly BaseConflictCommit[];
      readonly commitsTotal: number;
      readonly files: readonly string[];
    };

export interface CheckFacts {
  readonly head: string | null;
  readonly read: BaseRead;
  // How long the read waited for the fetch.
  readonly fetchMs: number;
}

// The refusal when the check could not be made. It never contains `BASE_CONFLICT_REASON`, so
// the Dashboard never reads it as a merge conflict.
export function uncheckedReason(targetBranch: string, why: string): string {
  return `Could not check whether ${targetBranch} merges into this change request: ${why}`;
}

export function classifyBase({ head, read, fetchMs }: CheckFacts): BaseCheck {
  const { base } = read;
  if (head === null) return { result: 'clear', why: 'no_head' };
  if (read.refresh === 'failed') {
    return {
      result: 'unknown',
      reason: uncheckedReason(
        base.branch,
        `the fetch of origin failed (${read.refreshError ?? 'no reason given'})`,
      ),
    };
  }
  if (read.refresh === 'timed_out') {
    return {
      result: 'unknown',
      reason: uncheckedReason(
        base.branch,
        `the fetch of origin did not finish within ${String(Math.round(fetchMs / 1000))} s`,
      ),
    };
  }
  if (base.sha === null || base.clean === null) {
    return {
      result: 'unknown',
      reason: uncheckedReason(base.branch, `origin has no ${base.branch}`),
    };
  }
  if (base.ahead === 0) return { result: 'clear', why: 'nothing_ahead' };
  if (base.clean) return { result: 'clear', why: 'merges' };
  return {
    result: 'conflict',
    targetBranch: base.branch,
    targetSha: base.sha,
    oursSha: head,
    commits: read.commits,
    commitsTotal: base.ahead,
    files: base.conflicts,
  };
}
