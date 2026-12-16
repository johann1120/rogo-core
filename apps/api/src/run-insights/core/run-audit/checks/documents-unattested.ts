// `documents.unattested@1` (rogo-admin `unattested`, as it is): a producer's blocking claim that no
// review attested, though a review step (design, plan, code or integration review) finished
// after it. When the claim missed that review's delivery cap, the finding says so: nothing was
// skipped, the reviewer never saw it.
//
// `documents.unattested@2` (`audit@2`, _plans/review-panels.md 5.3): the same over the ledger that
// leaves panel members out — a member is no reviewer that finished after a claim, its attestation
// lands nowhere, and its own claims are not producers' claims; its consolidator stands for it.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { documentLedger, type LedgerEntry, type LedgerRuns } from './document-ledger.js';
import { type ActivityRun, attemptEvidence, decidedAt, instantOf } from './reads.js';

function reviewedAfter(reviewers: readonly ActivityRun[], claimedAt: number | null): boolean {
  return reviewers.some((reviewer) => {
    const at = instantOf(decidedAt(reviewer.last));
    return at !== null && (claimedAt === null || at > claimedAt);
  });
}

function titleOf(entry: LedgerEntry): string {
  const head = `${entry.producer.activityType}'s blocking claim on ${entry.documentId}`;
  return entry.notDeliveredTo === null
    ? `${head} was attested by no later review`
    : `${head} was not delivered to ${entry.notDeliveredTo.reviewer.activityType}, so no review attested it`;
}

function documentsUnattestedOver(id: string, folds: LedgerRuns): AuditCheck {
  return {
    id,
    title: "A later review attested every producer's blocking claim",
    severity: 'blocking',
    run(view) {
      const { entries, reviewers } = documentLedger(view, folds);
      const claims = entries.filter(
        (entry) => entry.claim !== null && entry.severity === 'blocking',
      );
      const findings: FindingDraft[] = claims.flatMap((entry) => {
        if (entry.attestation !== null) return [];
        if (!reviewedAfter(reviewers, instantOf(decidedAt(entry.producer.last)))) return [];
        return [
          findingOf('blocking', {
            category: 'document_unattested',
            target: 'rogo_contract',
            title: titleOf(entry),
            step: entry.producer.activityType,
            key: entry.documentId,
            evidence: [attemptEvidence(entry.producer.last, 'documentConformance')],
          }),
        ];
      });
      return resultOf(claims.length > 0, findings);
    },
  };
}

export const documentsUnattested = documentsUnattestedOver('documents.unattested@1', 'every_run');
export const documentsUnattestedNoMembers = documentsUnattestedOver(
  'documents.unattested@2',
  'no_members',
);
