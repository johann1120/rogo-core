// The planning suite (plan-review-on-the-shared-doer-reviewer-base 0.6, 7.1): the real planner and
// its plan reviewers, each scenario run from its seed at the triage — so the designs run too, on
// the same input every run — and stopped once Plan review (the planner's review gate) has settled,
// before any implementation. Config `apps/api/scripts/plan-bench.json`; its reference is explicit
// (`--reference <run-id>`): `after` is judged against the `before` it names, never one it picked.
//
// Per CR (each measurer one family):
//   design.input        the triage depth, requirement count, target SHA and document profile
//   design.timing       the design steps' wall clock, cost, tokens and rejected submits
//   design.levels       per design level: claims, obligations, rounds, revise comments
//   design.pricing      the design steps whose cost is unpriced
//   planning.execution  every design and planning step's resolved agent, harness, model, effort
//   planning.plan       the planner's level: cost, rounds, rejected submits on each side, every
//                       plan-review verdict, the plan's phases and the hand-offs refused
//
// A failed drive is measured too, as a partial run (`CrNumbers.completed: false`): its numbers are
// summed apart from the completed runs' and never compared with them.

import type { CrNumbers } from '../framework/domain.js';
import type { BenchSuite, SummaryMetric } from '../framework/ports.js';
import type { ReportView } from '../framework/render.js';

// A verdict that sends the plan back: every delivered verdict but `approve`.
function nonApprove(verdicts: Readonly<Record<string, number>>): number {
  return Object.entries(verdicts).reduce(
    (sum, [verdict, count]) => sum + (verdict === 'approve' ? 0 : count),
    0,
  );
}

// The numbers a summary takes a median and spread of, each read off one CR.
export const PLANNING_SUMMARY_METRICS: readonly SummaryMetric[] = [
  // The design steps' cost and the planner's level's: what a run spent through Plan review.
  { name: 'totalCostUsd', read: (cr) => cr.costUsd + (cr.planning?.costUsd ?? 0) },
  { name: 'planCostUsd', read: (cr) => cr.planning?.costUsd ?? null },
  {
    name: 'planWallMin',
    read: (cr) => (cr.planning === undefined ? null : cr.planning.wallMs / 60_000),
  },
  { name: 'planRounds', read: (cr) => cr.planning?.rounds ?? null },
  { name: 'planRejectedSubmits', read: (cr) => cr.planning?.plannerRejectedSubmits ?? null },
  { name: 'planReviewRejectedSubmits', read: (cr) => cr.planning?.reviewerRejectedSubmits ?? null },
  {
    name: 'planReviewSendBacks',
    read: (cr) => (cr.planning === undefined ? null : nonApprove(cr.planning.verdicts)),
  },
  // Null when the evidence is unavailable: left out of the spread, never a zero.
  { name: 'handoffRefusals', read: (cr) => cr.planning?.handoffRefusals ?? null },
  { name: 'phases', read: (cr) => cr.planning?.phases ?? null },
  { name: 'costUsd', read: (cr) => cr.costUsd },
  { name: 'saRounds', read: (cr) => cr.levels.solution_architect.rounds },
  { name: 'ddRounds', read: (cr) => cr.levels.detailed_design.rounds },
];

function verdictsText(verdicts: Readonly<Record<string, number>>): string {
  const parts = Object.entries(verdicts).map(([verdict, count]) => `${verdict} ${String(count)}`);
  return parts.length === 0 ? 'no verdict' : parts.join(' · ');
}

function money(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/** A CR's planner level on its `## Runs` line. */
export function planningRunDetail(cr: CrNumbers): string {
  const plan = cr.planning;
  if (plan === undefined) return 'plan not measured';
  const refused =
    plan.handoffRefusals === null
      ? `hand-off evidence ${plan.handoffEvidence}`
      : `${String(plan.handoffRefusals)} hand-off refusal(s)`;
  return [
    `plan ${String(plan.rounds)} round(s), ${verdictsText(plan.verdicts)}`,
    `$${money(plan.costUsd)}`,
    `${String(plan.plannerRejectedSubmits)} planner / ${String(plan.reviewerRejectedSubmits)} reviewer rejected submits`,
    `${plan.phases === null ? '?' : String(plan.phases)} phase(s)`,
    refused,
  ].join(', ');
}

export const PLANNING_SUITE: BenchSuite = {
  id: 'planning',
  title: 'Planning bench',
  runDetail: planningRunDetail,
  measurers: [
    'design.input',
    'design.timing',
    'design.levels',
    'design.pricing',
    'planning.execution',
    'planning.plan',
  ],
  summaryMetrics: PLANNING_SUMMARY_METRICS,
  rules: [
    'hard.scenarios-completed',
    'hard.no-handoff-refusal',
    'hard.depth-matched',
    'hard.seed-accepted',
    'relative.median',
  ],
};

export const PLANNING_VIEW: ReportView = {
  title: PLANNING_SUITE.title,
  metrics: PLANNING_SUMMARY_METRICS.map((metric) => metric.name),
  runDetail: planningRunDetail,
};
