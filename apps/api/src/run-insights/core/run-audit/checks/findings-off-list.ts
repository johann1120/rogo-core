// `findings.off_list@1` (`audit@4`, design-review-convergence 7.9): a review that attested a
// stamped list stored a blocking finding (`must_fix`, `blocking`, `blocker`) that names no
// obligation, or names one it did not dispute. An agent's submission is refused for that (7.4), so
// a finding means it got through another way; a person's verdict is theirs to make and is not
// judged. The defects no obligation covers belong in questions and suggestions — the coverage
// gauge (`run.coverage@1`) counts those.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { deliveryChecks, findingOf, resultOf } from './audit-check.js';
import { obligationLedger } from './obligation-ledger.js';
import {
  attestedLedgersOf,
  byPerson,
  obligationAttestationsOf,
  reviewFindingsOf,
} from './obligation-reads.js';
import { attemptEvidence, textOf } from './reads.js';

export const [findingsOffList, findingsOffListExact] = deliveryChecks({
  legacy: 'findings.off_list@1',
  current: 'findings.off_list@2',
  title: 'Every blocking review finding names an obligation the review disputed',
  severity: 'blocking',
  run(view, exact) {
    const judged = obligationLedger(view, exact).reviewers.filter(
      (run) =>
        attestedLedgersOf(run.last).size > 0 &&
        !byPerson(run.last) &&
        !(exact && textOf(run.last.inputData, 'doerFlow') === 'doer-review-and-do'),
    );
    const findings: FindingDraft[] = judged.flatMap((run) => {
      const disputed = new Set(
        (obligationAttestationsOf(run.last) ?? [])
          .filter((row) => row.assessment === 'disputed')
          .map((row) => row.key),
      );
      return reviewFindingsOf(run.last).flatMap((finding) => {
        if (!finding.blocking) return [];
        if (finding.obligationId !== null && disputed.has(finding.obligationId)) return [];
        const why =
          finding.obligationId === null
            ? 'names no obligation'
            : `names ${finding.obligationId}, which it did not dispute`;
        return [
          findingOf('blocking', {
            category: 'finding_off_list',
            target: 'rogo_contract',
            title: `${run.activityType}'s ${finding.weight} finding ${finding.id} ${why}`,
            step: run.activityType,
            key: finding.id,
            evidence: [attemptEvidence(run.last, 'payload findings')],
          }),
        ];
      });
    });
    return resultOf(judged.length > 0, findings, { reviewers: judged.length });
  },
});
