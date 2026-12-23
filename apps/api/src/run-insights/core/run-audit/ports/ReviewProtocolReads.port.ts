// What the review cycle's checks (`audit@10`, verified-review-cycle 0.5) need of a delivery that
// the record does not say itself: which parts of a doer's work a revise changed, and which of those
// a reviewer's anchor names. Only the delivery's own contract can say — its review-protocol adapter
// (`whatChanged`, `partsAt`, `findingsOf`), the very reading the revise scope rule and the cycle
// brief use — and the run audit may not reach a contract (depcruise
// `run-audit-imports-only-its-ports`). So the composition root hands the checks a reader over the
// registered contracts (`registerAuditChecks`), and a check is as pure with it as without: each
// answer is a function of the stored outputs alone.
//
// Each read takes a stored activity output (`outputData`: `{ contractId, payload, … }`) and answers
// null when it cannot say — no contract of that id, one that declares no protocol or no `partsAt`,
// a payload its stored schema no longer reads. A check counts a null apart (`unknown`), never
// guesses.

import type { FindingHistoryRow } from '@rogo/api-schemas';

export type StoredOutput = Readonly<Record<string, unknown>>;

export interface ReviewProtocolReads {
  findingHistoryOf(
    records: readonly {
      id: string;
      activityType: string;
      inputData: unknown;
      outputData: unknown;
    }[],
  ): FindingHistoryRow[];
  /**
   * The parts of the doer's work that changed from one of its deliveries to the next, in its
   * adapter's part vocabulary (`component P2`, `narrative rollback`, a file); `[]` when none did.
   */
  changedParts(previous: StoredOutput, next: StoredOutput): string[] | null;
  /**
   * Of `changed`, the parts a reviewer's anchor names in the delivery it was written against
   * (`partsAt` — a section → the parts it renders, `P2` → itself, `src/a.ts:14` → the file).
   */
  partsChangedAt(
    anchor: string,
    reviewed: StoredOutput,
    changed: readonly string[],
  ): string[] | null;
  /** A review's findings' anchors, by the finding's id in its payload; a null anchor: nowhere. */
  findingAnchorsOf(review: StoredOutput): ReadonlyMap<string, string | null> | null;
}

// The reader when none is wired (a test, a script that registers the checks alone): it can say
// nothing, so whatever needs it is counted `unknown`.
export const NO_REVIEW_PROTOCOL_READS: ReviewProtocolReads = {
  findingHistoryOf: () => [],
  changedParts: () => null,
  partsChangedAt: () => null,
  findingAnchorsOf: () => null,
};
