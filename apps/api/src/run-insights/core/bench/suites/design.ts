// The design suite (post-deploy-bench 0.2; design-levels-adoption 0.3): what the design steps cost
// and deliver, each scenario run from its seed at the triage and stopped after the detailed
// design's gate. Assembled from the framework's ports: its measurers (`measurers/design-*.ts`), the
// numbers a summary takes the median of, and the budget rules its config may use.
//
// Per CR (each measurer one family):
//   design.input      the triage depth, requirement count, target SHA and document profile it ran
//                     on, and whether the depth was the scenario's expected one
//   design.timing     design wall clock, cost, tokens and rejected submits (seeded rows excluded)
//   design.levels     per level: claims, obligations, failure-matrix rows, gate rounds, revise
//                     comments by kind and the ones below the reviewer's level
//   design.pricing    the design steps whose cost is unpriced
//   design.execution  every design step's resolved agent, harness, model and effort

import type { BenchSuite, SummaryMetric } from '../framework/ports.js';
import type { ReportView } from '../framework/render.js';

// The numbers a summary takes a median and spread of, each read off one CR.
export const DESIGN_SUMMARY_METRICS: readonly SummaryMetric[] = [
  { name: 'designWallMin', read: (cr) => cr.designWallMs / 60_000 },
  { name: 'costUsd', read: (cr) => cr.costUsd },
  { name: 'tokensInM', read: (cr) => cr.tokensIn / 1_000_000 },
  { name: 'rejectedSubmits', read: (cr) => cr.rejectedSubmits },
  { name: 'saClaims', read: (cr) => cr.levels.solution_architect.claims },
  { name: 'ddClaims', read: (cr) => cr.levels.detailed_design.claims },
  { name: 'saObligations', read: (cr) => cr.levels.solution_architect.obligations },
  { name: 'ddObligations', read: (cr) => cr.levels.detailed_design.obligations },
  { name: 'ddFailureMatrixRows', read: (cr) => cr.levels.detailed_design.failureMatrixRows },
  { name: 'saRounds', read: (cr) => cr.levels.solution_architect.rounds },
  { name: 'ddRounds', read: (cr) => cr.levels.detailed_design.rounds },
  {
    name: 'belowLevelComments',
    read: (cr) =>
      cr.levels.solution_architect.belowLevelComments +
      cr.levels.detailed_design.belowLevelComments,
  },
];

export const DESIGN_SUITE: BenchSuite = {
  id: 'design',
  title: 'Design bench',
  measurers: [
    'design.input',
    'design.timing',
    'design.levels',
    'design.pricing',
    'design.execution',
  ],
  summaryMetrics: DESIGN_SUMMARY_METRICS,
  rules: [
    'hard.scenarios-completed',
    'hard.depth-matched',
    'hard.seed-accepted',
    'relative.median',
  ],
};

export const DESIGN_VIEW: ReportView = {
  title: DESIGN_SUITE.title,
  metrics: DESIGN_SUMMARY_METRICS.map((metric) => metric.name),
};
