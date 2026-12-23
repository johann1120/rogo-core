// A merge conflict with a change request's target branch, as stored
// (_plans/merge-conflict-with-main.md): one check found that the target branch at one sha does
// not merge into the CR's head — one `base_conflicts` row — and each conflict in it, one
// conflicted region of a text file or one file-level conflict, is a `base_conflict_items` row.
// **Left** is the target branch, **right** is this change request.
//
// Pure types and the park reason. The port, the CR's problem and the Dashboard's rule import it.

import { CR_TERMINAL_STATUSES } from '@rogo/api-schemas';

// How a merge-conflict park's reason starts. The seam throws
// `${BASE_CONFLICT_REASON}<target> in <files>`; a gate prefixes it with the validator it was
// refused for ("local_verification produced no verdict: ", "cr_reviewer produced no verdict: "),
// so a reader matches it with `includes`.
export const BASE_CONFLICT_REASON = 'Merge conflict with ';

export function baseConflictReason(targetBranch: string, files: readonly string[]): string {
  return `${BASE_CONFLICT_REASON}${targetBranch} in ${files.join(', ')}`;
}

// The change request statuses a settled-only claim (`ClaimOptions.settledOnly`) takes a merge
// conflict in: parked on it, or ended.
export const SETTLED_CR_STATUSES: readonly string[] = ['blocked', ...CR_TERMINAL_STATUSES];

// Who found it: the merge check before the merge gate's checks, a final review or the close, or a redo whose update
// from the target branch conflicted.
export type BaseConflictSource = 'check' | 'redo';

// `superseded`: a newer check, a clean one or a filed redo replaced it. `resolved`: its merge
// was written.
export type BaseConflictStatus = 'open' | 'superseded' | 'resolved';

// Where Claude's proposal stands.
export type BaseConflictProposalState = 'queued' | 'running' | 'proposed' | 'failed';

// `text`: a conflicted region of a text file, with both sides' lines. `file`: a whole file —
// the person takes one side; `why` says what each side did.
export type BaseConflictItemKind = 'text' | 'file';

export type FileConflictWhy =
  // The target branch deleted it, this change request changed it.
  | 'deleted_left'
  // This change request deleted it, the target branch changed it.
  | 'deleted_right'
  // Both added it, and it cannot be merged line by line (binary).
  | 'added_both'
  | 'binary'
  // A rename on one side collides with the other side's rename or deletion.
  | 'rename'
  // Over the limits: a side too long to show, or too many conflicts to show one by one.
  | 'too_large'
  // Anything else git cannot merge line by line (a file against a directory, a mode).
  | 'other';

export type ProposalChoice = 'left' | 'right' | 'merged';

export type ConflictDecisionOutcome = 'approved' | 'edited' | 'left' | 'right';

// A side's text longer than this, or more conflicts than `MAX_CONFLICTS` in one merge
// conflict, turns the files involved into file-level conflicts (Open decision H).
export const MAX_SIDE_CHARS = 20_000;
export const MAX_CONFLICTS = 100;
// The target's commits a merge conflict lists, newest first; the total is always whole.
export const COMMITS_LISTED = 50;

export interface BaseConflictCommit {
  readonly sha: string;
  readonly subject: string;
}

export interface NewBaseConflictItem {
  // The file, as the merge names it; a rename's original path.
  readonly path: string;
  // Its place in the merge conflict, from 0: by file, then by line.
  readonly ordinal: number;
  readonly kind: BaseConflictItemKind;
  // Set for a file-level conflict only.
  readonly why: FileConflictWhy | null;
  // A rename's path on each side, when it differs from `path`.
  readonly leftPath: string | null;
  readonly rightPath: string | null;
  // Each side's text: the region's lines for a text conflict, the whole file for a file-level
  // one. null: the side has no such file, or its text is not kept (binary, too large).
  readonly left: string | null;
  readonly right: string | null;
  readonly base: string | null;
  // Up to three lines around a text conflict; empty for a file-level one.
  readonly contextBefore: string;
  readonly contextAfter: string;
  // 1-based line where a text conflict begins in the merged file, every earlier conflict taken
  // as this change request's side; null for a file-level one.
  readonly startLine: number | null;
}

export interface ConflictProposal {
  readonly choice: ProposalChoice;
  // The merged text, for `merged` only.
  readonly text: string | null;
  // Why, as a list that opens with its summary.
  readonly why: readonly string[];
}

export interface ConflictDecision {
  readonly outcome: ConflictDecisionOutcome;
  // The text the person approved (`approved`: Claude's, `edited`: theirs); null for a side.
  readonly text: string | null;
  // `actorId` of who decided.
  readonly by: string;
  readonly at: Date;
}

export interface BaseConflictItem extends NewBaseConflictItem {
  readonly id: string;
  readonly baseConflictId: string;
  readonly proposal: ConflictProposal | null;
  readonly decision: ConflictDecision | null;
}

export interface NewBaseConflict {
  readonly changeRequestId: string;
  readonly source: BaseConflictSource;
  // The redo request whose update conflicted, for source `redo`.
  readonly redoRequestId: string | null;
  // The activity whose check found it (`cr_reviewer`, `cr_closer`, or the refused one of a redo).
  readonly activityType: string;
  readonly targetBranch: string;
  // Left: the target branch's sha the check merged.
  readonly targetSha: string;
  // Right: the change request's head it merged into.
  readonly oursSha: string;
  // The target's commits not in the change request, newest first, at most `COMMITS_LISTED`.
  readonly commits: readonly BaseConflictCommit[];
  readonly commitsTotal: number;
  // The files the merge conflicts in.
  readonly files: readonly string[];
}

export interface BaseConflict extends NewBaseConflict {
  readonly id: string;
  // The refused activity records it parked — one per check that found it.
  readonly recordIds: readonly string[];
  readonly status: BaseConflictStatus;
  readonly proposalState: BaseConflictProposalState;
  readonly proposalError: string | null;
  readonly leaseHolder: string | null;
  readonly leaseExpiresAt: Date | null;
  // The agent that proposed.
  readonly proposedBy: string | null;
  readonly resolvedBy: string | null;
  readonly resolvedAt: Date | null;
  readonly mergeSha: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BaseConflictCounts {
  // Every conflict, and how many Claude proposed and a person decided.
  readonly conflicts: number;
  readonly proposed: number;
  readonly decided: number;
  // Per file, in the order the merge named them.
  readonly files: readonly { readonly path: string; readonly conflicts: number }[];
}

export interface BaseConflictWithCounts extends BaseConflict {
  readonly counts: BaseConflictCounts;
}

export interface BaseConflictWithItems extends BaseConflict {
  readonly items: readonly BaseConflictItem[];
}

// The open merge conflict a new finding is the same as: the same redo request, or — for a
// check — the same change request head and target sha.
export function sameMergeConflict(
  open: Pick<NewBaseConflict, 'redoRequestId' | 'oursSha' | 'targetSha'>,
  found: Pick<NewBaseConflict, 'redoRequestId' | 'oursSha' | 'targetSha'>,
): boolean {
  if (found.redoRequestId === null) {
    return (
      open.redoRequestId === null &&
      open.oursSha === found.oursSha &&
      open.targetSha === found.targetSha
    );
  }
  return open.redoRequestId === found.redoRequestId;
}

// The counts of a merge conflict's items.
export function countsOf(
  files: readonly string[],
  items: readonly Pick<BaseConflictItem, 'path' | 'proposal' | 'decision'>[],
): BaseConflictCounts {
  const perFile = new Map<string, number>();
  for (const path of files) perFile.set(path, 0);
  for (const item of items) perFile.set(item.path, (perFile.get(item.path) ?? 0) + 1);
  return {
    conflicts: items.length,
    proposed: items.filter((i) => i.proposal !== null).length,
    decided: items.filter((i) => i.decision !== null).length,
    files: [...perFile].map(([path, conflicts]) => ({ path, conflicts })),
  };
}
