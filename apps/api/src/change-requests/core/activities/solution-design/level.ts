// The architect's level (design-levels-adoption 1.1): the solution architect delivers the
// high-level design, one design reviewer per assurance level judges it, and its delivery is held to
// the registered checks below. The top level: its ids trace to the request's requirements alone.
// A reviewer's below-level note goes to the detailed design.
//
// Pure data: the step tables are built from it (`pipeline/step-tables.ts`).

import { DOCUMENT_COMPLETION } from '../../doer-reviewer/completion-sources.js';
import type { LevelDefinition } from '../../doer-reviewer/level.js';

export const architectLevel: LevelDefinition = {
  completion: DOCUMENT_COMPLETION,
  id: 'architect',
  doer: 'solution_architect',
  // WHO reviews is the assurance level's answer (review-levels Phase 3/5): one reviewer per level,
  // strictly on the architect's obligation list. L3 is a reviewer of a different model family.
  reviewers: {
    1: ['design_review_l1'],
    2: ['design_review_l2'],
    3: ['design_review_l3'],
  },
  parent: null,
  checks: [
    'obligation-ledger',
    'claims',
    'architect.requirement-coverage',
    'design.locator-resolve',
    'design.requirement-verification',
    'architect.area-placement',
    // Advisory (design-levels-adoption 5.1, principle 9): recorded for the reviewer, never a refusal.
    'architect.interfaces',
  ],
  noteDownTo: 'detailed_design',
  stage: 'architect',
};
