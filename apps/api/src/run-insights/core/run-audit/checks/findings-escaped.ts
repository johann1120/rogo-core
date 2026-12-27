// `findings.escaped@1` (`audit@10`, verified-review-cycle 0.5 and 7.3): a defect that escaped a
// gate — a later gate disputed an obligation an earlier gate had confirmed. For each obligation of
// a producer chain (`review-cycle.ts` `assessedObligationsOf`), in the order the reviews decided:
// when a review disputes it, every OTHER gate whose latest word on it until then was a confirm let
// it through. Counted once per gate and obligation, at the first later dispute.
//
// Reported per gate (7.3): the earlier gate's count is its quality number. Its rows are numbers
// (`run_insights.numbers`, scope `gate`): `escaped` on the gate that confirmed, `escapes_caught` on
// the gate that disputed. Advisory: one finding per escape, on the confirming review's step.
//
// `findings.escaped@2` (`audit@11`, verified-review-cycle 7.3) counts the escapes a gate recorded
// too (5.7): a new blocking finding on a part that did not change since the round before, kept as
// an escape and stamped on the review's output (`escapedFindings`) — a defect the gate's own
// earlier round let through. On the same gate: `escaped` is both kinds, each (producer,
// obligation) once per gate; `escaped_recorded` is the recorded ones alone. One finding per
// recorded escape, on the review that recorded it.

import { DESIGN_REVIEW_VERDICT, readReviewerVerdict } from '@rogo/api-schemas';

import type { RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckResult, CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, deliveryChecks, findingOf, resultOf } from './audit-check.js';
import { type ActivityRun, attemptEvidence, rowsOf, tailOf, textOf } from './reads.js';
import {
  type Assessment,
  assessedObligationsOf,
  positionsOf,
  reviewGatesOf,
} from './review-cycle.js';

interface Escape {
  producer: string;
  obligationId: string;
  // The earlier gate's latest confirm, and the later gate's dispute.
  confirmed: Assessment;
  disputed: Assessment;
}

function bump(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

// A gate's recorded escape (5.7): the review that recorded it, and its entry.
interface Recorded {
  gate: string;
  review: ActivityRun;
  producer: string;
  obligationId: string;
  target: string | null;
  toHold: string | null;
}

// Every escape a gate's reviews recorded, in the gates' order: the entries of each review's
// `escapedFindings` that name a producer and an obligation.
function recordedEscapesOf(view: RecordView): Recorded[] {
  return reviewGatesOf(view).flatMap((gate) =>
    gate.rounds.flatMap((round) => round.reviews.flatMap((review) => recordedBy(gate.key, review))),
  );
}

function recordedBy(gate: string, review: ActivityRun): Recorded[] {
  // The design reviewer's extension part (`escapes`, stored before the delivery layout as
  // `escapedFindings`), read as one off any review's record — as the stored key always was.
  const raw: unknown = readReviewerVerdict(review.last.outputData, {
    extension: DESIGN_REVIEW_VERDICT,
  }).escapes;
  return rowsOf(raw).flatMap((row): Recorded[] => {
    const producer = textOf(row, 'producer');
    const obligationId = textOf(row, 'obligationId');
    if (producer === null || obligationId === null) return [];
    return [
      {
        gate,
        review,
        producer,
        obligationId,
        target: textOf(row, 'target'),
        toHold: textOf(row, 'toHold'),
      },
    ];
  });
}

// The advisory finding of one recorded escape, on the review that recorded it.
function recordedFindingOf(entry: Recorded): FindingDraft {
  const on = entry.target === null ? '' : ` on ${entry.target}`;
  return findingOf('advisory', {
    category: 'finding_escaped',
    target: 'rogo_prompt',
    title: `${entry.review.activityType} recorded an escape at ${entry.gate}: ${entry.producer}'s ${entry.obligationId}${on} did not change since the round before${tailOf(': ', entry.toHold)}`,
    step: entry.review.activityType,
    key: `${entry.producer}:${entry.obligationId}@${entry.gate}#${entry.target ?? '-'}`,
    evidence: [attemptEvidence(entry.review.last, 'escapedFindings')],
  });
}

export const findingsEscaped: AuditCheck = {
  id: 'findings.escaped@1',
  title: 'No gate confirmed an obligation a later gate disputed',
  severity: 'advisory',
  run(view) {
    return escapesAcrossGates(view).result;
  },
};

export const [findingsEscapedV2, findingsEscapedExact] = deliveryChecks({
  legacy: 'findings.escaped@2',
  current: 'findings.escaped@3',
  title: 'No gate let through a defect a later round or gate found',
  severity: 'advisory',
  run(view, exact) {
    const across = escapesAcrossGates(view, exact);
    const recorded = recordedEscapesOf(view);
    const counted = new Set(
      across.escapes.map((leak) => leakKey(leak.confirmed.position.gate, leak)),
    );
    const extra = new Map<string, number>();
    const recordedPerGate = new Map<string, number>();
    for (const entry of recorded) {
      bump(recordedPerGate, entry.gate);
      const key = leakKey(entry.gate, entry);
      if (counted.has(key)) continue;
      counted.add(key);
      bump(extra, entry.gate);
    }
    const findings = recorded.map((entry) => recordedFindingOf(entry));
    const escaped = new Map(across.escaped);
    for (const [gate, value] of extra) escaped.set(gate, (escaped.get(gate) ?? 0) + value);
    const rows: CheckRow[] = [
      ...[...escaped].map(([key, value]) => ({ scope: 'gate', key, metric: 'escaped', value })),
      ...[...recordedPerGate].map(([key, value]) => ({
        scope: 'gate',
        key,
        metric: 'escaped_recorded',
        value,
      })),
      ...[...across.caught].map(([key, value]) => ({
        scope: 'gate',
        key,
        metric: 'escapes_caught',
        value,
      })),
    ];
    const total = [...escaped.values()].reduce((sum, value) => sum + value, 0);
    return {
      ...resultOf(
        across.compared > 0 || recorded.length > 0,
        [...across.result.findings, ...findings],
        {
          compared: across.compared,
          escaped: total,
          recorded: recorded.length,
          gatesLeaking: escaped.size,
        },
      ),
      rows,
    };
  },
});

function leakKey(gate: string, leak: { producer: string; obligationId: string }): string {
  return `${gate}\u0000${leak.producer}\u0000${leak.obligationId}`;
}

// One obligation's escapes, in the order its reviews decided: when a review disputes it, every
// OTHER gate whose latest word on it until then was a confirm let it through — once per gate.
function escapesOfObligation(
  producer: string,
  obligationId: string,
  assessments: readonly Assessment[],
): Escape[] {
  const escapes: Escape[] = [];
  const latest = new Map<string, Assessment>();
  const counted = new Set<string>();
  for (const assessment of assessments) {
    const { gate } = assessment.position;
    if (assessment.assessment === 'disputed') {
      for (const [earlier, word] of latest) {
        if (earlier === gate || word.assessment !== 'confirmed' || counted.has(earlier)) continue;
        counted.add(earlier);
        escapes.push({ producer, obligationId, confirmed: word, disputed: assessment });
      }
    }
    latest.set(gate, assessment);
  }
  return escapes;
}

// `findings.escaped@1`'s count — a later gate disputing what an earlier one confirmed — with its
// per-gate maps, for `@2` to add the recorded escapes to.
function escapesAcrossGates(
  view: RecordView,
  exact = false,
): {
  result: CheckResult;
  escapes: Escape[];
  escaped: Map<string, number>;
  caught: Map<string, number>;
  compared: number;
} {
  {
    const obligations = assessedObligationsOf(view, positionsOf(reviewGatesOf(view)), exact);
    let compared = 0;
    const escapes: Escape[] = [];
    for (const { producer, obligationId, assessments } of obligations) {
      if (new Set(assessments.map((a) => a.position.gate)).size > 1) compared += 1;
      escapes.push(...escapesOfObligation(producer, obligationId, assessments));
    }

    const escaped = new Map<string, number>();
    const caught = new Map<string, number>();
    for (const leak of escapes) {
      bump(escaped, leak.confirmed.position.gate);
      bump(caught, leak.disputed.position.gate);
    }
    const rows: CheckRow[] = [
      ...[...escaped].map(([key, value]) => ({ scope: 'gate', key, metric: 'escaped', value })),
      ...[...caught].map(([key, value]) => ({
        scope: 'gate',
        key,
        metric: 'escapes_caught',
        value,
      })),
    ];

    const findings: FindingDraft[] = escapes.map((leak) => {
      const { confirmed, disputed } = leak;
      return findingOf('advisory', {
        category: 'finding_escaped',
        target: 'rogo_prompt',
        title: `${confirmed.landed.by.activityType} confirmed ${leak.producer}'s ${leak.obligationId} at ${confirmed.position.gate}; ${disputed.landed.by.activityType} disputed it later at ${disputed.position.gate}${tailOf(': ', disputed.landed.row.reason)}`,
        step: confirmed.landed.by.activityType,
        key: `${leak.producer}:${leak.obligationId}@${confirmed.position.gate}`,
        evidence: [
          attemptEvidence(confirmed.landed.by, 'upstreamConformance, confirmed'),
          attemptEvidence(disputed.landed.by, 'upstreamConformance, disputed'),
        ],
      });
    });

    return {
      result: {
        ...resultOf(compared > 0, findings, {
          compared,
          escaped: escapes.length,
          gatesLeaking: escaped.size,
        }),
        rows,
      },
      escapes,
      escaped,
      caught,
      compared,
    };
  }
}
