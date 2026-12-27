// `verdicts.flipped@1` (`audit@10`, verified-review-cycle 0.5): a review's verdict on an
// obligation that turned on the same answer — one review confirmed it, a later one disputed it (or
// the other way round), in another round or another gate, while the producer's answer kept its
// digest (the same record, or the same status, locator and further locators — what
// `answerDigest` hashes) and the files it cites kept theirs.
//
// Each confirm or dispute (`review-cycle.ts` `assessedObligationsOf`: over every record of the
// producer's chain, never a panel member's) is compared with the latest one before it made in
// another round or gate; two reviews of one round disagreeing is no flip. The cited files are
// known unchanged only where both rows carry the attest-time stamp (`citedFiles`, a confirm under
// `review-and-ship.recheckScope: failed`): a pair whose files moved is no flip, and a pair without
// both stamps is counted a flip with its files unchecked (`filesUnchecked`) — a dispute is never
// stamped, so a confirm turned dispute always is.
//
// Advisory: one finding per flip, on the later review's step. Its rows are numbers per gate of
// the later review (`run_insights.numbers`, scope `gate`): `flips` and `flips_files_checked`.

import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { deliveryChecks, findingOf, resultOf } from './audit-check.js';
import { attemptEvidence } from './reads.js';
import {
  type Assessment,
  assessedObligationsOf,
  citedFilesBetween,
  positionsOf,
  reviewGatesOf,
  sameAnswer,
  samePosition,
} from './review-cycle.js';

interface Flip {
  producer: string;
  obligationId: string;
  before: Assessment;
  after: Assessment;
  filesChecked: boolean;
}

function where(a: Assessment): string {
  return `${a.position.gate} round ${String(a.position.round)}`;
}

export const [verdictsFlipped, verdictsFlippedExact] = deliveryChecks({
  legacy: 'verdicts.flipped@1',
  current: 'verdicts.flipped@2',
  title: 'No review turned an earlier verdict on an unchanged answer',
  severity: 'advisory',
  run(view, exact) {
    const gates = reviewGatesOf(view);
    const obligations = assessedObligationsOf(view, positionsOf(gates), exact);
    let compared = 0;
    const flips: Flip[] = [];
    for (const { producer, obligationId, assessments } of obligations) {
      for (const [index, after] of assessments.entries()) {
        const before = assessments
          .slice(0, index)
          .findLast((candidate) => !samePosition(candidate.position, after.position));
        if (before === undefined) continue;
        compared += 1;
        if (before.assessment === after.assessment || !sameAnswer(before, after)) continue;
        const files = citedFilesBetween(before, after, producer, obligationId);
        if (files === 'changed') continue;
        flips.push({ producer, obligationId, before, after, filesChecked: files === 'same' });
      }
    }

    const byGate = new Map<string, { flips: number; checked: number }>();
    for (const flip of flips) {
      const tally = byGate.get(flip.after.position.gate) ?? { flips: 0, checked: 0 };
      tally.flips += 1;
      if (flip.filesChecked) tally.checked += 1;
      byGate.set(flip.after.position.gate, tally);
    }
    const rows: CheckRow[] = [...byGate].flatMap(([key, tally]) => [
      { scope: 'gate', key, metric: 'flips', value: tally.flips },
      { scope: 'gate', key, metric: 'flips_files_checked', value: tally.checked },
    ]);

    const findings: FindingDraft[] = flips.map((flip) => {
      const { before, after } = flip;
      const reviewer = after.landed.by.activityType;
      return findingOf('advisory', {
        category: 'verdict_flipped',
        target: 'rogo_prompt',
        title: `${reviewer} ${after.assessment} ${flip.producer}'s ${flip.obligationId} (${where(after)}), which ${before.landed.by.activityType} ${before.assessment} (${where(before)}) on the same answer${flip.filesChecked ? ' and the same cited files' : ''}`,
        step: reviewer,
        key: `${flip.producer}:${flip.obligationId}@${after.position.gate}#${String(after.position.round)}`,
        evidence: [
          attemptEvidence(before.landed.by, `upstreamConformance, ${before.assessment}`),
          attemptEvidence(after.landed.by, `upstreamConformance, ${after.assessment}`),
          attemptEvidence(after.entry.producer.run.last, 'documentConformance'),
        ],
      });
    });

    const acrossGates = flips.filter(
      (flip) => flip.before.position.gate !== flip.after.position.gate,
    ).length;
    return {
      ...resultOf(compared > 0, findings, {
        compared,
        flips: flips.length,
        filesChecked: flips.filter((flip) => flip.filesChecked).length,
        filesUnchecked: flips.filter((flip) => !flip.filesChecked).length,
        acrossGates,
        acrossRounds: flips.length - acrossGates,
      }),
      rows,
    };
  },
});
