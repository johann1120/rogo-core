// `run.document_ledger@1` (rogo-admin `document_ledger`): never fails. One row per attempt and
// document: the severity it was delivered at, what the attempt claimed (an allowed attempt's
// conformance row) and whether the gate verified it, and — on the producer's last attempt — the
// latest review's attestation and by which attempt, or the review the claim was not delivered to.
//
// `run.document_ledger@2` (`audit@2`, _plans/review-panels.md 5.3): the same rows, the
// attestations from the ledger that leaves panel members out. A member's attempt keeps its rows —
// what it was delivered and what it claimed — but no member's attestation lands on a producer.

import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import { documentLedger, type LedgerEntry, type LedgerRuns } from './document-ledger.js';
import { activityRuns, allowed, conformanceOf, deliveryOf } from './reads.js';

function documentIdsOf(attempt: AttemptView, entries: readonly LedgerEntry[]): string[] {
  const ids = [
    ...(deliveryOf(attempt)?.delivered.map((d) => d.id) ?? []),
    ...((allowed(attempt) ? conformanceOf(attempt) : null) ?? []).map((row) => row.documentId),
    ...entries.map((entry) => entry.documentId),
  ];
  return [...new Set(ids)];
}

function rowsOf(view: RecordView, folds: LedgerRuns): CheckRow[] {
  const { entries } = documentLedger(view, folds);
  const lastOf = new Map(activityRuns(view).map((run) => [run.activityRecordId, run.last.key]));
  return view.attempts.flatMap((attempt) => {
    const isLast = lastOf.get(attempt.activityRecordId) === attempt.key;
    const own = isLast
      ? entries.filter((e) => e.producer.activityRecordId === attempt.activityRecordId)
      : [];
    const delivered = deliveryOf(attempt)?.delivered ?? [];
    const claims = (allowed(attempt) ? conformanceOf(attempt) : null) ?? [];
    return documentIdsOf(attempt, own).map((documentId): CheckRow => {
      const claim = claims.find((row) => row.documentId === documentId) ?? null;
      const entry = own.find((e) => e.documentId === documentId) ?? null;
      return {
        attemptId: attempt.key,
        activityType: attempt.activityType,
        documentId,
        severity:
          delivered.find((d) => d.id === documentId)?.severity ??
          claim?.severity ??
          entry?.severity ??
          null,
        claimedStatus: claim?.status ?? null,
        verified: claim?.verified ?? null,
        attestation: entry?.attestation?.assessment ?? null,
        attestedByAttemptId: entry?.attestation?.by.key ?? null,
        notDeliveredTo: entry?.notDeliveredTo?.reviewer.activityType ?? null,
      };
    });
  });
}

function runDocumentLedgerOver(id: string, folds: LedgerRuns): AuditCheck {
  return {
    id,
    title: 'Documents × attempts: delivered, claimed, verified, attested',
    severity: 'advisory',
    run(view) {
      const rows = rowsOf(view, folds);
      return { status: 'pass', findings: [], metrics: { rows: rows.length }, rows };
    },
  };
}

export const runDocumentLedger = runDocumentLedgerOver('run.document_ledger@1', 'every_run');
export const runDocumentLedgerNoMembers = runDocumentLedgerOver(
  'run.document_ledger@2',
  'no_members',
);
