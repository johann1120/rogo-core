// The planner's level (design-levels-adoption 1.1): the release planner slices the detailed design
// into phases, one plan reviewer per assurance level judges the plan, and its delivery is held to
// the registered checks below. Its ids trace to the detailed design's (every design file placed),
// or — where no detailed design ran — to the high-level design's (every component placed).
// Its stage is `design` (3.4); a plan reviewer's below-level note goes to the developer (7.1).
//
// Pure data: the step tables are built from it (`pipeline/step-tables.ts`).

import { DOCUMENT_COMPLETION } from '../../doer-reviewer/completion-sources.js';
import type { LevelDefinition } from '../../doer-reviewer/level.js';

export const plannerLevel: LevelDefinition = {
  completion: DOCUMENT_COMPLETION,
  id: 'planner',
  doer: 'release_planner',
  reviewers: {
    1: ['plan_review_l1'],
    2: ['plan_review_l2'],
    3: ['plan_review_l3'],
  },
  parent: 'detailed_design',
  // Where the table skips the detailed design (a `minimal` triage, design-levels-adoption 9.2), the
  // planner builds on the architect's high-level design: its phases place that design's components.
  parentWhenSkipped: 'architect',
  checks: [
    'obligation-ledger',
    'claims',
    'planner.locator-resolve',
    'planner.area-placement',
    // Advisory (design-levels-adoption 6.1, principle 9): every phase's files are the detailed
    // design's; recorded for the plan reviewer, never a refusal.
    'design.trace',
  ],
  noteDownTo: 'developer',
  stage: 'design',
  // A plan reviewer's finding on the design under the plan, or an escape a design gate recorded,
  // goes back to that design's doer (verified-review-cycle 7.2): the plan gate routes the
  // correction, never the planner's revise.
  routesDesignCorrections: true,
};
