// `obligations.disputed@1` (`audit@4`, design-review-convergence 7.9): an obligation still stood
// disputed when the run sealed — on the final record of its producer's chain, some review type's
// latest attestation disputed it. A dispute that a later record answered is a resolution, counted
// in `run.obligation_ledger` and never a finding here. The finding is on the producer's step: its
// answer is what did not hold.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { deliveryChecks, findingOf, resultOf } from './audit-check.js';
import { obligationLedger } from './obligation-ledger.js';
import { attemptEvidence, tailOf } from './reads.js';

export const [obligationsDisputed, obligationsDisputedExact] = deliveryChecks({
  legacy: 'obligations.disputed@1',
  current: 'obligations.disputed@2',
  title: 'No obligation stood disputed when the run sealed',
  severity: 'blocking',
  run(view, exact) {
    const { entries } = obligationLedger(view, exact);
    const standing = entries.filter(
      (entry) => entry.producer.final && entry.attestations.length > 0,
    );
    const findings: FindingDraft[] = standing.flatMap((entry) => {
      if (entry.standing !== 'disputed') return [];
      const dispute = entry.attestations.findLast((a) => a.row.assessment === 'disputed');
      const by = entry.disputedBy.join(', ');
      return [
        findingOf('blocking', {
          category: 'obligation_disputed',
          target: 'target_code',
          title: `${by} disputed ${entry.producer.run.activityType}'s answer to ${entry.obligation.id}${tailOf(': ', dispute?.row.reason ?? null)}`,
          step: entry.producer.run.activityType,
          key: entry.obligation.id,
          evidence: [
            attemptEvidence(entry.producer.run.last, 'documentConformance'),
            ...(dispute === undefined
              ? []
              : [attemptEvidence(dispute.by, 'upstreamConformance, disputed')]),
          ],
        }),
      ];
    });
    const resolved = entries.filter((entry) => entry.producer.final && entry.resolved).length;
    return resultOf(standing.length > 0, findings, { attested: standing.length, resolved });
  },
});
