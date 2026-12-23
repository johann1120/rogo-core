// The code-review activity types, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.
//
// THREE activity types, ONE contract (`code_review@1`) and one prompt each.
// What the level changes is the reviewer's DISTANCE and its evidence bar —
// L2 demands a different agent row and refuses an unverified minor, L3
// demands a different model family — and the gate tells each run its level
// rather than any of them reading it off their own type string.

import type { ActivityTypeDefinition } from '../definition.js';

const CONTEXT: ActivityTypeDefinition['contextRequirements'] = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'design_doc' },
  { kind: 'plan_doc' },
  { kind: 'phase_plan_doc' },
  { kind: 'source_files_in_phase' },
  // The delivery under review — the developer's record: its answers to its obligation list and
  // the list itself, which this review attests (design-review-convergence 7.2). Optional: a lone
  // review has no developer. Named by its side of the gate, never by its activity type
  // (plan-review-on-the-shared-doer-reviewer-base 5.2): the gate's producer, off the run's frozen
  // row — its accepted delivery by the `reviewed` id where the run was told one.
  { kind: 'prior_output', of: 'reviewed', required: false },
  // The records of every level the developer's builds on — the designs and the plan — whose claims
  // this review re-attests against the diff (in-session-doer-validation 9.1): a design `holds` the
  // phase's code breaks is disputed here, and the phase goes back. What is owed of their lists is
  // what this review's document slice — the phase's diff — reaches (9.2). Optional: a CR whose
  // stage never ran has no list from it. Off the frozen row's upstream, by the `upstream` ids where
  // the run was told them.
  { kind: 'prior_output', of: 'upstream', required: false },
  { kind: 'prior_output', activity_type: 'test_determination', required: false },
];

// The doers' records read in the prompt as their answers only: the code under review is the
// working tree, the design and the plan are the CR's documents, and the lists to attest are in
// the documents block (pipeline-efficiency #11). The gate context, the brief and every code
// reader still get each record whole — its stamped list included.
const PRIOR_OUTPUT_PROMPT: NonNullable<ActivityTypeDefinition['priorOutputPromptBySide']> = {
  reviewed: { payload: [], hoisted: ['summary', 'documentConformance'] },
  upstream: { payload: [], hoisted: ['documentConformance'] },
};

// The code reviewer checks the craft subjects the coder owns, plus whether
// the change respects the structure the design committed to.
const CONCERNS: string[] = [
  'style',
  'naming',
  'conventions',
  'testing',
  'error-handling',
  'logging',
  'security',
  'performance',
  'boundaries',
  'architecture',
  'accessibility',
  'ui',
];

function codeReviewer(type: string, displayName: string): ActivityTypeDefinition {
  return {
    type,
    displayName,
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    structuredContract: 'code_review@1',
    stage: 'implementation',
    live: true,
    // The developer's edits are not committed until `phase_committer`, which
    // this review gates. See `reviewsWorkingTree`.
    reviewsWorkingTree: true,
    // So a path-scoped document reaches it when the diff under review touches
    // its paths (pipeline-efficiency #12a).
    documentPaths: 'working_tree',
    // Every reviewer gets the same two: the severity contract (written once,
    // not re-derived per prompt) and grounding, because a review finding that
    // cites code nobody read is worse than no finding. `parallel-tools`
    // because a reviewer's whole job is reading.
    // `delegation` rides along because L3 runs at raised effort, and raised
    // effort is exactly where an unchecked reviewer fans out over the repo.
    leadBlocks: ['deliver-by-submitting.md'],
    promptBlocks: [
      'severity.md',
      // The review protocol's finding rules (design-review-convergence 8.3); its threads went
      // (obligation-list-review-and-scoped-revision 5.4).
      'review-findings.md',
      'grounding.md',
      'rogo-files.md',
      'delegation.md',
      'parallel-tools.md',
      'deliverable-length.md',
      'lists-not-paragraphs.md',
    ],
    contextRequirements: CONTEXT,
    priorOutputPromptBySide: PRIOR_OUTPUT_PROMPT,
    priorOutputPrompt: { test_determination: { payload: ['cases'], hoisted: [] } },
    concerns: CONCERNS,
  };
}

export const codeReviewL1 = codeReviewer('code_review_l1', 'Code Review L1');
export const codeReviewL2 = codeReviewer('code_review_l2', 'Code Review L2');
export const codeReviewL3 = codeReviewer('code_review_l3', 'Code Review L3');
