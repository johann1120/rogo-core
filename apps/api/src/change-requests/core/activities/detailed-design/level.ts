// The detailed design's level (design-levels-adoption 1.1): the detailed design delivers the
// approved high-level design file by file, one detailed design reviewer per assurance level judges
// it, and its delivery is held to the registered checks below. Its ids trace to the architect's
// (components by key); a reviewer's below-level note goes to the developer (design-levels-adoption
// 7.1: what a detailed design reviewer sees below its level is code the developer must not write).
//
// Pure data: the step tables are built from it (`pipeline/step-tables.ts`).

import { DOCUMENT_COMPLETION } from '../../doer-reviewer/completion-sources.js';
import type { LevelDefinition } from '../../doer-reviewer/level.js';

export const detailedDesignLevel: LevelDefinition = {
  completion: DOCUMENT_COMPLETION,
  id: 'detailed_design',
  doer: 'detailed_design',
  reviewers: {
    1: ['detailed_design_review_l1'],
    2: ['detailed_design_review_l2'],
    3: ['detailed_design_review_l3'],
  },
  parent: 'architect',
  checks: [
    'obligation-ledger',
    'claims',
    'detailed-design.area-placement',
    'design.locator-resolve',
    'design.requirement-verification',
    'detailed-design.test-list',
    'detailed-design.functional-area-list',
    // Advisory (design-levels-adoption 6.1, principle 9): files → P-ids, interface and data-model
    // changes → I-ids; recorded for the reviewer, never a refusal.
    'design.trace',
  ],
  noteDownTo: 'developer',
  stage: 'design',
  flow: 'doer-review-and-do',
  reviewAndFix: {
    revisedWork: 'design',
    sourceViews: {
      solution_architect: {
        hoisted: ['summary'],
        payload: [
          'goals',
          'nonGoals',
          'risks',
          'derivedRequirements',
          'interfaces',
          'assumptions',
          'openQuestions',
        ],
      },
      detailed_design: { hoisted: ['summary', 'documentConformance'], payload: 'all' },
    },
    independentEvidence: true,
  },
};
