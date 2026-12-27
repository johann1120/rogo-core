// `gates.rounds@1` (`audit@10`, verified-review-cycle 0.5): how many review rounds each gate of
// the run took (`review-cycle.ts`: a gate is a step a review delivered under, a round one in which
// a review delivered). Information only — it never fails and files no finding.
//
// Its rows are numbers per gate (`run_insights.numbers`, scope `gate`, key `<producer>@<step>`):
// `rounds`, `reviews` (the review deliveries over every round) and `revises` (the producer's
// deliveries after its opening one, a verify-only one included). Its metrics sum them over the
// run: the gates, their rounds, the most rounds one gate took, and the gates that took more than
// one.

import type { CheckResult, CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import { reviewerVerdictOf } from './reads.js';
import {
  type ReviewGate,
  type ReviewGateTurns,
  reviewGatesOf,
  reviewGateTurnsOf,
} from './review-cycle.js';

function roundsResult(gates: readonly ReviewGate[]) {
  const rows: CheckRow[] = gates.flatMap((gate) => {
    const reviews = gate.rounds.reduce((sum, round) => sum + round.reviews.length, 0);
    return [
      { scope: 'gate', key: gate.key, metric: 'rounds', value: gate.rounds.length },
      { scope: 'gate', key: gate.key, metric: 'reviews', value: reviews },
      { scope: 'gate', key: gate.key, metric: 'revises', value: gate.revises },
    ];
  });
  const rounds = gates.map((gate) => gate.rounds.length);
  return {
    status: gates.length === 0 ? 'not_applicable' : 'pass',
    findings: [],
    metrics: {
      gates: gates.length,
      rounds: rounds.reduce((sum, n) => sum + n, 0),
      maxRounds: Math.max(0, ...rounds),
      gatesRevised: rounds.filter((n) => n > 1).length,
    },
    rows,
  } satisfies CheckResult;
}

export const gatesRounds: AuditCheck = {
  id: 'gates.rounds@1',
  title: 'How many review rounds each gate took',
  severity: 'advisory',
  run: (view) => roundsResult(reviewGatesOf(view)),
};

function approvedRounds(gate: ReviewGate): number {
  return gate.rounds.filter((round) =>
    round.reviews.every((run) => reviewerVerdictOf(run.last).decision === 'approved'),
  ).length;
}

export const gatesRoundsV2: AuditCheck = {
  id: 'gates.rounds@2',
  title: gatesRounds.title,
  severity: 'advisory',
  run(view) {
    const gates = reviewGateTurnsOf(view);
    const base = roundsResult(gates);
    const rows: CheckRow[] = gates.flatMap((gate) => [
      {
        scope: 'gate',
        key: gate.key,
        metric: 'reviewerRevisions',
        value: gate.reviewerRevisions,
      },
      {
        scope: 'gate',
        key: gate.key,
        metric: 'sendBacks',
        value: gate.revises - gate.reviewerRevisions,
      },
      { scope: 'gate', key: gate.key, metric: 'approvedRounds', value: approvedRounds(gate) },
      { scope: 'gate', key: gate.key, metric: 'retries', value: gate.retries },
    ]);
    const sum = (of: (gate: ReviewGateTurns) => number) =>
      gates.reduce((n, gate) => n + of(gate), 0);
    return {
      ...base,
      metrics: {
        ...base.metrics,
        reviewerRevisions: sum((gate) => gate.reviewerRevisions),
        sendBacks: sum((gate) => gate.revises - gate.reviewerRevisions),
      },
      rows: [...base.rows, ...rows],
    };
  },
};
