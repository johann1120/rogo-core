// A round as a checkpoint (verified-review-cycle 5.9): the snapshot's `gateCheckpoints`, read for
// one round tab. The api built them with the review protocol's checkpoint, diff and concern keys
// (`snapshot-checkpoints.ts`); this only finds the one a round shows and sorts its concerns into
// the tab's columns — nothing here compares words.
//
// Which findings closed is the api's answer, per concern: the reviewer's own 5.5 row where it gave
// one (`source: 'reviewer'`), else derived from what the round raised and attested
// (`source: 'derived'`). The page shows which.

import type {
  GateCheckpoints,
  SnapshotCheckpoint,
  SnapshotCheckpointDiff,
  SnapshotCheckpointFinding,
  SnapshotFindingClosure,
} from '@/change-requests/lib/snapshotTypes';

import type { Issue } from './issues';

/**
 * The checkpoint a round shows: the one its own record is (the doer delivery) or reviewed — else,
 * while that record has not delivered (a review still running), the one another record of the
 * round names (the revise it is reviewing). `ids` in that order: the round's record, then the
 * rest of the round's. Null when no gate's checkpoints name any — a record outside a cycling gate,
 * a check that is no review, a snapshot from before checkpoints.
 */
export function checkpointOfRound(
  gates: readonly GateCheckpoints[] | undefined,
  ids: readonly string[],
): SnapshotCheckpoint | null {
  const all = (gates ?? []).flatMap((gate) => gate.checkpoints);
  for (const id of ids) {
    const found = all.find(
      (checkpoint) => checkpoint.recordId === id || checkpoint.reviewRecordIds.includes(id),
    );
    if (found !== undefined) return found;
  }
  return null;
}

/** A concern still open at this checkpoint: where it stands, and how this round raised it. */
export interface OpenConcern {
  readonly closure: SnapshotFindingClosure;
  // This round's own wording of it when it raised it again; null when it did not.
  readonly now: SnapshotCheckpointFinding | null;
}

export interface ConcernColumns {
  // The round before's concerns this checkpoint closed.
  readonly closed: readonly SnapshotFindingClosure[];
  // The round before's concerns not closed: still raised, not re-checked, or awaiting review.
  readonly open: readonly OpenConcern[];
  // What this round raised that the round before did not.
  readonly added: readonly SnapshotCheckpointFinding[];
  // This checkpoint's round has no review yet.
  readonly pending: boolean;
}

/** A checkpoint's concerns, by column. */
export function concernColumns(checkpoint: SnapshotCheckpoint): ConcernColumns {
  const raised = new Map(checkpoint.raised.map((finding) => [finding.key, finding]));
  return {
    closed: checkpoint.previous.filter((closure) => closure.status === 'closed'),
    open: checkpoint.previous
      .filter((closure) => closure.status !== 'closed')
      .map((closure) => ({ closure, now: raised.get(closure.finding.key) ?? null })),
    added: checkpoint.raised.filter((finding) => finding.isNew),
    pending: checkpoint.reviewRecordIds.length === 0,
  };
}

/** Whether the round tab can show this checkpoint's concerns by key instead of by their words. */
export function readsConcerns(
  checkpoint: SnapshotCheckpoint | null,
): checkpoint is SnapshotCheckpoint {
  return checkpoint?.findingsRead === true;
}

/** The diff's one-line summary: what changed, in counts, with nothing said about a zero. */
export function diffSummary(diff: SnapshotCheckpointDiff): string {
  const parts = [
    [diff.changed.length, 'changed'],
    [diff.added.length, 'added'],
    [diff.removed.length, 'removed'],
    [diff.unchanged.length, 'unchanged'],
  ] as const;
  const said = parts.filter(([n]) => n > 0).map(([n, word]) => `${String(n)} ${word}`);
  return said.length === 0 ? 'no parts' : said.join(' · ');
}

// What a closure's source and status say, as a reader reads it.
const STATUS_WORDS = new Map<SnapshotFindingClosure['status'], string>([
  ['closed', 'closed'],
  ['accepted_dispute', 'dispute accepted'],
  ['not_closed', 'not closed'],
  ['unchecked', 'not re-checked'],
  ['pending', 'awaiting review'],
]);

export function closureWords(closure: SnapshotFindingClosure): string {
  return STATUS_WORDS.get(closure.status) ?? closure.status;
}

export function closureTitle(closure: SnapshotFindingClosure): string {
  if (closure.source === 'reviewer') {
    return `${closure.answeredBy ?? 'The reviewer'} answered this concern`;
  }
  if (closure.status === 'pending') return 'This round has not been reviewed yet';
  if (closure.status === 'unchecked') {
    return 'Derived: no reviewer of this round raised it again or attested its obligation';
  }
  return closure.status === 'closed'
    ? 'Derived: not raised again, and a reviewer of this round attested its obligation'
    : 'Derived: a reviewer of this round raised it again';
}

/** A concern as an issue card draws it: what its finding said, its dispute, where it points. */
export function issueOfConcern(finding: SnapshotCheckpointFinding): Issue {
  const what = finding.text ?? finding.reason;
  return {
    key: finding.key,
    severity: 'blocking',
    what,
    more: finding.text !== null && finding.reason !== what ? [finding.reason] : [],
    toHold: finding.toHold,
    at: finding.target ?? finding.anchor,
    files: [],
  };
}
