// Every sentence the merge-conflict panel says (_plans/merge-conflict-with-main.md 3.3), pure,
// as `attentionWords.ts` and `dispatchWords.ts` keep theirs. The api sends the merge conflict as
// facts (`BaseConflictSummary`, the park's `problem.conflict`); this says it as a person reads
// it. Left is the target branch, right is this change request.

import type { BaseConflictSummary } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';

export const RESOLVE_LABEL = 'Resolve the conflicts';
export const REDO_LABEL = 'Redo…';
export const CANCEL_LABEL = 'Cancel';

// How much of a commit's sha a line shows.
const SHORT_SHA = 7;

/** "⚠ Merge conflict with develop", and where it parked when that is known. */
export function mergeConflictTitle(
  conflict: Pick<BaseConflictSummary, 'targetBranch'>,
  stepLabel: string | null,
): string {
  const where = stepLabel === null ? '' : ` at ${stepLabel}`;
  return `⚠ Merge conflict with ${conflict.targetBranch}${where}`;
}

/**
 * The panel's brief: the line, then — folded under it — the target's commits not yet in this
 * change request (newest first, "and K more" when the list was cut) and each file with its
 * conflicts.
 */
export function mergeConflictBrief(
  conflict: Pick<BaseConflictSummary, 'targetBranch' | 'commits' | 'commitsTotal' | 'files'>,
): string[] {
  const target = conflict.targetBranch;
  const files = countOf(conflict.files.length, 'file');
  const total = conflict.commitsTotal;
  const verb = total === 1 ? 'conflicts' : 'conflict';
  const line =
    total === 0
      ? `${target} conflicts with this change request in ${files}.`
      : `${countOf(total, 'commit')} on ${target} not yet in this change request ${verb} with it in ${files}.`;
  const more = total - conflict.commits.length;
  return [
    line,
    ...conflict.commits.map((c) => `${c.sha.slice(0, SHORT_SHA)} ${c.subject}`),
    ...(more > 0 ? [`and ${String(more)} more`] : []),
    ...conflict.files.map((f) => `${f.path}: ${countOf(f.conflicts, 'conflict')}`),
  ];
}

/** Where Claude's proposal stands. */
export function proposalWords(
  conflict: Pick<BaseConflictSummary, 'proposalState' | 'proposalError' | 'proposed' | 'conflicts'>,
): string {
  switch (conflict.proposalState) {
    case 'queued': {
      return 'Claude is about to propose a fix for every conflict.';
    }
    case 'running': {
      return 'Claude is proposing a fix for every conflict…';
    }
    case 'proposed': {
      return `Claude proposed a fix for ${String(conflict.proposed)} of ${countOf(conflict.conflicts, 'conflict')}.`;
    }
    case 'failed': {
      return conflict.proposalError === null || conflict.proposalError === ''
        ? 'Claude could not propose a fix.'
        : `Claude could not propose a fix: ${conflict.proposalError}`;
    }
  }
}

/** How many a person has decided. */
export function decidedWords(conflict: Pick<BaseConflictSummary, 'decided' | 'conflicts'>): string {
  return `Decided: ${String(conflict.decided)} of ${String(conflict.conflicts)}.`;
}

/** What clears it. */
export const MERGE_CONFLICT_ADVICE =
  'Nothing is merged until every conflict is decided; then the step runs again on the merged branch.';

// ── The tool: the list, the pane and the header (Phase 4) ────────────────────

export const MERGE_LABEL = 'Merge and resume';
export const MERGING_LABEL = 'Merging…';
export const APPROVE_LABEL = 'Approve';
export const EDIT_LABEL = 'Edit then approve';
export const APPROVE_EDIT_LABEL = 'Approve this edit';
export const CANCEL_EDIT_LABEL = 'Cancel the edit';
export const USE_LEFT_LABEL = 'Use left';
export const USE_RIGHT_LABEL = 'Use right';
export const ASK_LABEL = 'Ask Claude';
export const PROPOSE_AGAIN_LABEL = 'Propose again';
export const ASSIST_LABEL = 'Assist';
export const SUGGESTION_HEADING = 'Claude’s suggestion';
export const RIGHT_SIDE = 'this change request';
export const NO_CONFLICT =
  'There is no merge conflict to resolve on this change request: it was merged, replaced by a newer check, or never found.';

/** The tool's title. */
export function toolTitle(conflict: Pick<BaseConflictSummary, 'targetBranch'>): string {
  return `Merge conflict with ${conflict.targetBranch}`;
}

/** "Decided 2 of 3". */
export function decidedOf(conflict: Pick<BaseConflictSummary, 'decided' | 'conflicts'>): string {
  return `Decided ${String(conflict.decided)} of ${String(conflict.conflicts)}`;
}

/** Why Merge and resume is not offered yet; null when it is. */
export function mergeBlockedWords(
  conflict: Pick<BaseConflictSummary, 'decided' | 'conflicts'> & { readonly parked: boolean },
): string | null {
  const left = conflict.conflicts - conflict.decided;
  if (left > 0) return `Decide every conflict first: ${countOf(left, 'conflict')} left.`;
  if (!conflict.parked) {
    return 'The change request is not parked on this merge conflict now, so nothing would run on its merge.';
  }
  return null;
}

/** What happened once the merge was written. */
export function mergedWords(merged: {
  readonly mergeSha: string;
  readonly resumed: boolean;
  readonly resumeError: string | null;
}): string {
  const sha = merged.mergeSha.slice(0, SHORT_SHA);
  if (merged.resumed) return `Merged as ${sha}; the step runs again on the merged branch.`;
  return `Merged as ${sha}, but the step could not be resumed (${merged.resumeError ?? 'no reason given'}). Resume it from the change request.`;
}

type DecisionOutcome = 'approved' | 'edited' | 'left' | 'right';

/** A decision in words, as the list and the pane say it. */
export function outcomeWords(outcome: DecisionOutcome, targetBranch: string): string {
  switch (outcome) {
    case 'approved': {
      return 'Claude’s fix approved';
    }
    case 'edited': {
      return 'edited and approved';
    }
    case 'left': {
      return `${targetBranch}’s side`;
    }
    case 'right': {
      return `${RIGHT_SIDE}’s side`;
    }
  }
}

/** What Claude proposed for one conflict, in words. */
export function choiceWords(choice: 'left' | 'right' | 'merged', targetBranch: string): string {
  switch (choice) {
    case 'merged': {
      return 'a merged fix';
    }
    case 'left': {
      return `keeping ${targetBranch}’s side`;
    }
    case 'right': {
      return `keeping ${RIGHT_SIDE}’s side`;
    }
  }
}

/** One conflict's state in the list: decided, proposed, or where Claude stands. */
export function itemStateWords(
  item: {
    readonly proposal: { readonly choice: 'left' | 'right' | 'merged' } | null;
    readonly decision: { readonly outcome: DecisionOutcome } | null;
  },
  conflict: Pick<BaseConflictSummary, 'proposalState' | 'targetBranch'>,
): string {
  if (item.decision !== null) {
    return `Decided: ${outcomeWords(item.decision.outcome, conflict.targetBranch)}`;
  }
  if (item.proposal !== null) {
    return `Claude proposed ${choiceWords(item.proposal.choice, conflict.targetBranch)}`;
  }
  return conflict.proposalState === 'failed' ? 'Claude could not propose' : 'Claude is proposing';
}

type FileWhy =
  | 'deleted_left'
  | 'deleted_right'
  | 'added_both'
  | 'binary'
  | 'rename'
  | 'too_large'
  | 'other';

/** What each side did to a file that conflicts whole. */
export function fileWhyWords(why: FileWhy | null, targetBranch: string): string {
  switch (why) {
    case 'deleted_left': {
      return `${targetBranch} deleted this file; this change request changed it.`;
    }
    case 'deleted_right': {
      return `This change request deleted this file; ${targetBranch} changed it.`;
    }
    case 'added_both': {
      return `Both ${targetBranch} and this change request added this file, and it cannot be merged line by line.`;
    }
    case 'binary': {
      return `Both sides changed this file, and it is not text: one side is kept whole.`;
    }
    case 'rename': {
      return `A rename on one side collides with the other side’s rename or deletion.`;
    }
    case 'too_large': {
      return `This file’s conflicts are too large to show one by one: one side is kept whole.`;
    }
    default: {
      return `Git cannot merge this file line by line: one side is kept whole.`;
    }
  }
}

/** Where a text conflict sits. */
export function whereWords(item: {
  readonly key: string;
  readonly path: string;
  readonly startLine: number | null;
}): string {
  const line = item.startLine === null ? '' : `, from line ${String(item.startLine)}`;
  return `${item.key} · ${item.path}${line}`;
}

/** Where Claude stands on a conflict it has not proposed for yet. */
export function pendingSuggestionWords(
  conflict: Pick<BaseConflictSummary, 'proposalState' | 'proposalError'>,
): string {
  if (conflict.proposalState !== 'failed') return 'Claude is proposing a fix…';
  return conflict.proposalError === null
    ? 'Claude could not propose a fix.'
    : `Claude could not propose a fix: ${conflict.proposalError}`;
}
