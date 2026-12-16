// `review.ready_check@1` (`audit@5`, design-review-convergence 8.8): never fails. One row per item
// a run's "ready for review?" turn answered (`payload.readyCheck`: `{ ref, outcome: confirmed |
// changed, proof }`, carried by the resubmission that replaced the accepted payload), with
// whether a LATER reviewer of the same scope disputed it anyway:
//
//   obligation  `<documentId>#<n>`: a later attestation of THIS run's activity type that disputes
//               it — what a doer confirmed or fixed and a reviewer still found wanting
//   thread      `T<n>`: a later finding that continues it, or a close that keeps it `still_open`
//   other       a finding id, a symbol, a weakest point: nothing later names it, so `disputedLater`
//               is null — counted, not compared
//
// "Later" is a run of the same scope (the same phase, or the change request's level) that started
// after this run was decided. The metrics are what says whether the turn earns its turn: changed
// items that no reviewer disputed afterwards are what it caught; confirmed items a reviewer
// disputed are what it missed. A contract it rarely helps is switched off (`readyForReview:
// false`). The rows are this check's answer; the audit keeps its metrics.

import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import { resultOf } from './audit-check.js';
import { obligationAttestationsOf } from './obligation-reads.js';
import {
  type ActivityRun,
  activityRuns,
  allowed,
  childrenOf,
  decidedAt,
  instantOf,
  isReviewerRecord,
  payloadOf,
  textOf,
} from './reads.js';

const THREAD_REF = /^T\d{1,4}$/;

export type RefKind = 'obligation' | 'thread' | 'other';

export interface ReadyItem {
  ref: string;
  outcome: string;
  kind: RefKind;
}

/** The ready-for-review answers an attempt's payload carries; [] when it carries none. */
export function readyCheckOf(attempt: AttemptView): ReadyItem[] {
  return childrenOf(payloadOf(attempt), 'readyCheck').flatMap((row): ReadyItem[] => {
    const ref = textOf(row, 'ref');
    const outcome = textOf(row, 'outcome');
    if (ref === null || outcome === null) return [];
    return [{ ref, outcome, kind: kindOf(ref) }];
  });
}

/** What a ref names: an obligation (`<documentId>#<n>`), a thread (`T<n>`), or anything else. */
export function kindOf(ref: string): RefKind {
  if (THREAD_REF.test(ref)) return 'thread';
  if (ref.includes('#')) return 'obligation';
  return 'other';
}

// A reviewer's run: its record's side (`isReviewerRecord`).
export function isReviewer(attempt: AttemptView): boolean {
  return isReviewerRecord(attempt);
}

// The thread ids a review continued or kept open.
function threadsDisputedBy(attempt: AttemptView): Set<string> {
  const payload = payloadOf(attempt);
  const findings = ['comments', 'findings', 'issues'].flatMap((key) => childrenOf(payload, key));
  const continued = findings.flatMap((row) => {
    const id = textOf(row, 'threadId');
    return id === null ? [] : [id];
  });
  const keptOpen = childrenOf(payload, 'closes').flatMap((row) => {
    const id = textOf(row, 'threadId');
    return id !== null && textOf(row, 'outcome') === 'still_open' ? [id] : [];
  });
  return new Set([...continued, ...keptOpen]);
}

// Who disputed the item later, by activity type; null when the item is not comparable.
export function disputedBy(
  item: Pick<ReadyItem, 'ref' | 'kind'>,
  run: ActivityRun,
  later: readonly ActivityRun[],
): string | null {
  for (const other of later) {
    if (item.kind === 'thread' && threadsDisputedBy(other.last).has(item.ref)) {
      return other.activityType;
    }
    if (item.kind === 'obligation') {
      const disputes = (obligationAttestationsOf(other.last) ?? []).some(
        (row) =>
          row.producer === run.activityType &&
          row.key === item.ref &&
          row.assessment === 'disputed',
      );
      if (disputes) return other.activityType;
    }
  }
  return null;
}

// The runs of this run's scope that started after it was decided.
export function laterRuns(run: ActivityRun, runs: readonly ActivityRun[]): ActivityRun[] {
  const at = instantOf(decidedAt(run.last));
  if (at === null) return [];
  return runs.filter((other) => {
    if (other.activityRecordId === run.activityRecordId) return false;
    if (other.last.phaseId !== run.last.phaseId || !allowed(other.last)) return false;
    const started = instantOf(other.last.startedAt);
    return started !== null && started > at;
  });
}

export const reviewReadyCheck: AuditCheck = {
  id: 'review.ready_check@1',
  title: "What each run's ready-for-review turn confirmed or changed, against later disputes",
  severity: 'advisory',
  run(view: RecordView) {
    const runs = activityRuns(view);
    const rows: CheckRow[] = [];
    let answered = 0;
    for (const run of runs) {
      const items = readyCheckOf(run.last);
      if (items.length === 0) continue;
      answered += 1;
      const later = laterRuns(run, runs);
      const role = isReviewer(run.last) ? 'reviewer' : 'doer';
      for (const item of items) {
        const comparable = item.kind !== 'other';
        const by = comparable ? disputedBy(item, run, later) : null;
        rows.push({
          attemptId: run.last.key,
          activityType: run.activityType,
          role,
          ref: item.ref,
          kind: item.kind,
          outcome: item.outcome,
          disputedLater: comparable ? by !== null : null,
          disputedBy: by,
        });
      }
    }
    const count = (match: (row: CheckRow) => boolean): number =>
      rows.filter((row) => match(row)).length;
    const result = resultOf(answered > 0, [], {
      runs: answered,
      items: rows.length,
      confirmed: count((row) => row['outcome'] === 'confirmed'),
      changed: count((row) => row['outcome'] === 'changed'),
      changedDisputedLater: count(
        (row) => row['outcome'] === 'changed' && row['disputedLater'] === true,
      ),
      changedHeld: count((row) => row['outcome'] === 'changed' && row['disputedLater'] === false),
      confirmedDisputedLater: count(
        (row) => row['outcome'] === 'confirmed' && row['disputedLater'] === true,
      ),
    });
    return { ...result, rows };
  },
};
