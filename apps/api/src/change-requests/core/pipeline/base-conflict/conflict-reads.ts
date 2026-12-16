// What a merge conflict's readers look up (model-step-tools 9.1): one conflict with Claude's
// proposal, a whole file on either side, what one of the target's commits changed in a file — the
// one owner the merge conflict chat (`chat-tools.ts`) and a merge resolution's run
// (`features/agent-tools/merge.ts`) both call, each over the change request's git reads
// (`crGitReads`). Reads only.

import { truncate } from '@rogo/api-schemas/primitives';

import type { RunGitReads } from '../../../../shared/core/ports/run-git.js';
import type { BaseConflictWithItems } from '../../domain/base-conflict.js';
import { conflictKey } from './contract.js';
import type { ConflictRead } from './run-facts-port.js';

// How much of a file or a diff one answer carries.
export const CONFLICT_READ_CHARS = 100_000;

// What one answer holds of a text: at most CONFLICT_READ_CHARS, a cut noted (`… [N more]`).
export function shownOf(text: string | null): { text: string | null; truncated: boolean } {
  if (text === null) return { text: null, truncated: false };
  const shown = truncate(text, CONFLICT_READ_CHARS, { noting: true });
  return { text: shown, truncated: shown !== text };
}

/** Every conflict of the merge conflict by id, its file and kind, and the two shas it was found at. */
export function conflictsListed(merge: BaseConflictWithItems): Record<string, unknown> {
  return {
    targetBranch: merge.targetBranch,
    // Left: the target branch at the sha the merge conflict was found at; right: the change
    // request's head then. `file_at` reads either by its sha.
    leftSha: merge.targetSha,
    rightSha: merge.oursSha,
    conflicts: merge.items.map((item) => ({
      id: conflictKey(item.ordinal),
      path: item.path,
      kind: item.kind,
      ...(item.why !== null && { why: item.why }),
    })),
    // The target's commits this change request lacks, newest first; `history` reads one by sha.
    commits: merge.commits,
    commitsTotal: merge.commitsTotal,
  };
}

/** One conflict, by its id (c1, c2, …), with both sides, its base, its context and the proposal. */
export function conflictOf(merge: BaseConflictWithItems, id: string): ConflictRead {
  const item = merge.items.find((i) => conflictKey(i.ordinal) === id);
  if (item === undefined)
    return {
      error: `No conflict ${id}; this merge conflict has ${merge.items.map((i) => conflictKey(i.ordinal)).join(', ')}.`,
    };
  return {
    id: conflictKey(item.ordinal),
    path: item.path,
    kind: item.kind,
    why: item.why,
    leftPath: item.leftPath,
    rightPath: item.rightPath,
    startLine: item.startLine,
    contextBefore: item.contextBefore,
    left: item.left,
    base: item.base,
    right: item.right,
    contextAfter: item.contextAfter,
    proposal: item.proposal,
    decision: item.decision === null ? null : { outcome: item.decision.outcome },
  };
}

/** A whole file as one side has it: `left` the target at its sha, `right` the change request. */
export async function sideFileOf(
  merge: BaseConflictWithItems,
  side: 'left' | 'right',
  path: string,
  git: Pick<RunGitReads, 'fileAt'>,
): Promise<ConflictRead> {
  const sha = side === 'left' ? merge.targetSha : merge.oursSha;
  return { side, sha, path, ...shownOf(await git.fileAt(sha, path)) };
}

/** What one of the target's commits the merge conflict lists changed in one file, as a diff. */
export async function commitDiffOf(
  merge: BaseConflictWithItems,
  asked: string,
  path: string,
  git: Pick<RunGitReads, 'parentOf' | 'fileDiff'>,
): Promise<ConflictRead> {
  const commit = merge.commits.find((c) => c.sha.startsWith(asked));
  if (commit === undefined)
    return {
      error: `Commit ${asked} is not one of the target's commits this merge conflict lists.`,
    };
  const parent = await git.parentOf(commit.sha);
  if (parent === null) return { error: `Commit ${commit.sha} has no parent to compare with.` };
  const diff = await git.fileDiff(parent, commit.sha, path);
  return {
    sha: commit.sha,
    subject: commit.subject,
    path,
    diff: shownOf(diff.diff).text,
    truncated: diff.truncated || diff.diff.length > CONFLICT_READ_CHARS,
  };
}
