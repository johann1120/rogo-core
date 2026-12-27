// `obligations.ledger_mismatch@1` (`audit@4`, design-review-convergence 7.9): a review attested a
// producer's list under a digest that is not the one the producer's record stamped — or the record
// it lands on stamped none. The reviewer's list is the doer's byte for byte (7.2), and the gate
// refuses a list judged against a digest it did not show, so this must never happen: a finding is
// a defect in Rogo, and Grafana alerts on it (`docker/grafana/provisioning/alerting/run-audit.yaml`).

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { deliveryChecks, findingOf, resultOf } from './audit-check.js';
import { obligationLedger } from './obligation-ledger.js';
import { attestedLedgersOf } from './obligation-reads.js';
import { attemptEvidence } from './reads.js';

export const [obligationsLedgerMismatch, obligationsLedgerMismatchExact] = deliveryChecks({
  legacy: 'obligations.ledger_mismatch@1',
  current: 'obligations.ledger_mismatch@2',
  title: 'Every review attested the very list its producer stamped',
  severity: 'blocking',
  run(view, exact) {
    const { reviewers, mismatches } = obligationLedger(view, exact);
    const attesting = reviewers.filter((run) => attestedLedgersOf(run.last).size > 0);
    const findings: FindingDraft[] = mismatches.map((mismatch) =>
      findingOf('blocking', {
        category: 'obligation_ledger_mismatch',
        target: 'rogo_contract',
        title:
          mismatch.stamped === null
            ? `${mismatch.reviewer.activityType} attested ${mismatch.producer}'s list ${mismatch.attested}, but the record it reviewed stamped no list`
            : `${mismatch.reviewer.activityType} attested ${mismatch.producer}'s list ${mismatch.attested}, but the record stamped ${mismatch.stamped}`,
        step: mismatch.reviewer.activityType,
        key: mismatch.producer,
        evidence: [
          attemptEvidence(mismatch.reviewer.last, `attestedLedgers.${mismatch.producer}`),
          ...(mismatch.producerRun === null
            ? []
            : [attemptEvidence(mismatch.producerRun.last, 'obligationLedger')]),
        ],
      }),
    );
    return resultOf(attesting.length > 0, findings, { reviewers: attesting.length });
  },
});
