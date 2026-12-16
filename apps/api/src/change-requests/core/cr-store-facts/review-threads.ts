// The legacy review threads in the CR store (one-cr-store 6.3): `doc.reviewThreads`, the rows of
// `change_requests.review_threads` copied whole by the backfill. Nothing writes a thread any more
// (the failed list replaced them), so there is no change for them; the run record reads the ones
// no reviewer record holds (`activity_records.review_threads`) from here.

import type { CrViewReviewThread } from '@rogo/api-schemas';

import type { LegacyReviewThread } from '../domain/legacy-review-threads.js';

// A thread of a document as its table's row was, in its column order.
export function reviewThreadRowOf(crId: string, thread: CrViewReviewThread): LegacyReviewThread {
  return {
    id: thread.id,
    changeRequestId: crId,
    stepId: thread.stepId,
    threadId: thread.threadId,
    obligationId: thread.obligationId,
    anchor: thread.anchor,
    openedBy: thread.openedBy,
    reviewers: thread.reviewers,
    openedCycle: thread.openedCycle,
    state: thread.state,
    disagreeRounds: thread.disagreeRounds,
    blocking: thread.blocking,
    outOfScope: thread.outOfScope,
    escalatedCycle: thread.escalatedCycle,
    messages: thread.messages,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// The threads of a document by step, creation and thread id — the table's read order.
export function reviewThreadsOf(
  crId: string,
  threads: readonly CrViewReviewThread[] | undefined,
): LegacyReviewThread[] {
  return (threads ?? [])
    .toSorted(
      (a, b) =>
        compareText(a.stepId, b.stepId) ||
        compareText(a.createdAt, b.createdAt) ||
        compareText(a.threadId, b.threadId),
    )
    .map((thread) => reviewThreadRowOf(crId, thread));
}
