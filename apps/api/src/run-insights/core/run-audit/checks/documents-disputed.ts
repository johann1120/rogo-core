// `documents.disputed@1` (rogo-admin `disputed`): the latest review to attest a producer's claim
// disputed it. The finding is on the producer's step: the claim is what did not hold.
//
// `documents.disputed@2` (`audit@2`, _plans/review-panels.md 5.3): the same over the ledger that
// leaves panel members out — a member's attestation is one input to its consolidator, so only the
// consolidator's dispute stands.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { documentLedger, type LedgerRuns } from './document-ledger.js';
import { attemptEvidence, tailOf } from './reads.js';

function documentsDisputedOver(id: string, folds: LedgerRuns): AuditCheck {
  return {
    id,
    title: "No review disputed a producer's document claim",
    severity: 'blocking',
    run(view) {
      const { entries } = documentLedger(view, folds);
      const attested = entries.filter((entry) => entry.attestation !== null);
      const findings: FindingDraft[] = attested.flatMap((entry) => {
        const by = entry.attestation;
        if (by?.assessment !== 'disputed') return [];
        const reason = tailOf(': ', by.reason);
        return [
          findingOf('blocking', {
            category: 'document_disputed',
            target: 'target_code',
            title: `${by.by.activityType} disputed ${entry.producer.activityType}'s claim on ${entry.documentId}${reason}`,
            step: entry.producer.activityType,
            key: entry.documentId,
            evidence: [
              attemptEvidence(entry.producer.last, 'documentConformance'),
              attemptEvidence(by.by, 'upstreamConformance, disputed'),
            ],
          }),
        ];
      });
      return resultOf(attested.length > 0, findings);
    },
  };
}

export const documentsDisputed = documentsDisputedOver('documents.disputed@1', 'every_run');
export const documentsDisputedNoMembers = documentsDisputedOver(
  'documents.disputed@2',
  'no_members',
);
