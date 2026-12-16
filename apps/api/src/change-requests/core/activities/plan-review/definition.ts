// The plan-review activity types, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.
//
// THREE activity types, ONE contract (`plan_review@1`) and one prompt each.
// The level widens the verdict set — `defer` at L2, `hold` and `kill` at L3 —
// and the GATE tells each run which level it is at; the gate rule
// `verdictLevelRule` is what refuses a verdict the level has not earned.

import type { ActivityTypeDefinition } from '../definition.js';

const CONTEXT: ActivityTypeDefinition['contextRequirements'] = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'assessment_docs' },
  { kind: 'design_docs' },
  { kind: 'plan_doc' },
  // A plan from before the planner sliced (_plans/mvp-rework/08-planner.md): the triage computed
  // its `uncoveredRequirementIds`. Optional — a plan since computes its own.
  { kind: 'prior_output', activity_type: 'planning_triage', required: false },
  // The plan itself: comments anchor to ITS phase ids, and it hoists the
  // computed `uncoveredRequirementIds` the coverage gate reads (req §13).
  { kind: 'prior_output', activity_type: 'release_planner' },
  { kind: 'prior_output', activity_type: 'request_intake' },
  { kind: 'prior_output', activity_type: 'solution_architect', required: false },
  // The detailed design's stamped list, attested as the architect's is
  // (_plans/mvp-rework/07-design-split.md). Optional: a CR from before the split has none.
  { kind: 'prior_output', activity_type: 'detailed_design', required: false },
];

// What those records show in the prompt (pipeline-efficiency #11). The
// release plan's payload whole: the plan file is rendered from it but leaves
// out phase-level `after`, `delivers`, `splitReason` and `noTestReason`, which
// the reviewer reads — and its computed `uncoveredRequirementIds`, which the
// prompt starts from (a declared view shows only the fields it names). A plan
// from before 08: the planning triage whole, where its uncovered ids were. Of the intake and the design, only the
// requirement ids an out-of-scope acceptance is checked against. And the
// stamped `documentConformance` rows of both producers: the claims this
// reviewer attests, rendered nowhere else.
const PRIOR_OUTPUT_PROMPT: NonNullable<ActivityTypeDefinition['priorOutputPrompt']> = {
  release_planner: { payload: 'all', hoisted: ['documentConformance', 'uncoveredRequirementIds'] },
  request_intake: { payload: ['requirements'], hoisted: [] },
  solution_architect: {
    payload: ['derivedRequirements'],
    hoisted: ['summary', 'depth', 'oneWayDoor', 'documentConformance'],
  },
  detailed_design: { payload: [], hoisted: ['summary', 'documentConformance'] },
};

function planReviewer(type: string, displayName: string): ActivityTypeDefinition {
  return {
    type,
    displayName,
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    structuredContract: 'plan_review@1',
    stage: 'planning',
    live: true,
    // Every reviewer gets the same two: the severity contract (written once,
    // not re-derived per prompt) and grounding, because a review finding that
    // cites code nobody read is worse than no finding. `parallel-tools`
    // because a reviewer's whole job is reading.
    leadBlocks: ['deliver-by-submitting.md'],
    promptBlocks: [
      'severity.md',
      // The review protocol's finding rules (design-review-convergence 8.3); its threads went
      // (obligation-list-review-and-scoped-revision 5.4).
      'review-findings.md',
      'grounding.md',
      'rogo-files.md',
      'parallel-tools.md',
      'deliverable-length.md',
      'lists-not-paragraphs.md',
    ],
    contextRequirements: CONTEXT,
    priorOutputPrompt: PRIOR_OUTPUT_PROMPT,
    // The plan under review names the files the change will touch, so a
    // path-scoped document reaches the reviewer only when the plan touches
    // its paths (pipeline-efficiency #12a).
    documentPaths: 'plan',
    // The plan reviewer judges the slicing and sequencing, not the code.
    concerns: ['process'],
  };
}

export const planReviewL1 = planReviewer('plan_review_l1', 'Plan Review L1');
export const planReviewL2 = planReviewer('plan_review_l2', 'Plan Review L2');
export const planReviewL3 = planReviewer('plan_review_l3', 'Plan Review L3');
