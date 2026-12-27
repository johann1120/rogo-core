// `obligations.unattested@1` (`audit@4`, design-review-convergence 7.9): a review attested a
// producer's record but no review attested one of its `must` or `explain` obligations (a blocking
// document on a record from before the ledger). When the obligation's document was not delivered
// to that review, the finding says so: nothing was skipped, the reviewer never saw it. A review
// that attested nothing of the record — a person's one-click verdict — makes it no reviewer of it.
// One finding per producer type and obligation.
//
// `obligations.unattested@2` (`audit@7`, obligation-list-review-and-scoped-revision 4.3) is `@1`
// that does not fire on a carried confirm: a reviewer that re-checks only what failed
// (`review-and-ship.recheckScope: failed`) carries its earlier confirm of an obligation instead of
// attesting it again (`carriedConfirms` on its output), landed on the producer record its rows
// would land on. `@1` stays registered, unchanged, for the sets that name it.

import type { RecordView } from '../../run-analysis/checks/record-view.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import type { ObligationLedger } from './obligation-ledger.js';
import {
  foldedRuns,
  type ObligationEntry,
  obligationLedger,
  producerAt,
} from './obligation-ledger.js';
import { carriedConfirmsOf, isOwed } from './obligation-reads.js';
import { attemptEvidence, decidedAt, instantOf } from './reads.js';

function titleOf(entry: ObligationEntry): string {
  const head = `${entry.producer.run.activityType}'s ${entry.obligation.level ?? ''} obligation ${entry.obligation.id}`;
  const missed = entry.producer.notDeliveredTo.get(entry.obligation.documentId);
  return missed === undefined
    ? `${head} was attested by no review of it`
    : `${head} was not delivered to ${missed.activityType}, so no review attested it`;
}

// The check's result over a ledger's reviewed entries: one finding per producer type and
// obligation still unattested where it stands, an entry in `carried` (record id, obligation id)
// left out.
function unattestedResult(ledger: ObligationLedger, carried: ReadonlySet<string>) {
  const reviewed = ledger.entries.filter(
    (entry) =>
      entry.producer.reviewers.length > 0 && (entry.proof?.reviewOwed ?? isOwed(entry.obligation)),
  );
  const seen = new Set<string>();
  const findings: FindingDraft[] = reviewed.flatMap((entry) => {
    const key = `${entry.producer.run.activityType}\n${entry.obligation.id}`;
    if (entry.standing !== 'unattested' || seen.has(key)) return [];
    if (carried.has(carriedKey(entry.producer.run.activityRecordId, entry.obligation.id))) {
      return [];
    }
    seen.add(key);
    return [
      findingOf('blocking', {
        category: 'obligation_unattested',
        target: 'rogo_contract',
        title: titleOf(entry),
        step: entry.producer.run.activityType,
        key: entry.obligation.id,
        evidence: [attemptEvidence(entry.producer.run.last, 'obligationLedger')],
      }),
    ];
  });
  return resultOf(reviewed.length > 0, findings, { owed: reviewed.length });
}

function carriedKey(producerRecordId: string, obligationId: string): string {
  return `${producerRecordId}\n${obligationId}`;
}

// Every confirm a review carried, landed as its rows land: on the latest record of its producer's
// type that had started when the review decided.
function carriedConfirmsLanded(view: RecordView, ledger: ObligationLedger): Set<string> {
  const runs = foldedRuns(view);
  const carried = new Set<string>();
  for (const reviewer of ledger.reviewers) {
    const at = instantOf(decidedAt(reviewer.last));
    if (at === null) continue;
    for (const confirm of carriedConfirmsOf(reviewer.last)) {
      const producer = producerAt(runs, confirm.producer, at);
      if (producer !== null)
        carried.add(carriedKey(producer.activityRecordId, confirm.obligationId));
    }
  }
  return carried;
}

export const obligationsUnattested: AuditCheck = {
  id: 'obligations.unattested@1',
  title: 'A review attested every must and explain obligation of each record it reviewed',
  severity: 'blocking',
  run(view) {
    return unattestedResult(obligationLedger(view), new Set());
  },
};

export const obligationsUnattestedCarried: AuditCheck = {
  id: 'obligations.unattested@2',
  title:
    'A review attested, or carried its earlier confirm of, every must and explain obligation of each record it reviewed',
  severity: 'blocking',
  run(view) {
    const ledger = obligationLedger(view);
    return unattestedResult(ledger, carriedConfirmsLanded(view, ledger));
  },
};

export const obligationsUnattestedExact: AuditCheck = {
  id: 'obligations.unattested@3',
  title: 'Each reviewed delivery has its required assessments or carried confirmations',
  severity: 'blocking',
  run(view) {
    return unattestedResult(obligationLedger(view, true), new Set());
  },
};
