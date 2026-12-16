// The design-review activity types, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.
//
// THREE activity types, ONE contract (`design_review@1`) and one prompt each.
// The level is not a different deliverable — it is a different reviewer and a
// different evidence bar, and the gate TELLS each run its level
// (`stepParameters.assuranceLevel`) rather than any of them sniffing it from
// their own type string. The three concern lenses that once ran beside L2 and
// L3 are retired (`dead-levels/definitions.ts`).

import type { ActivityTypeDefinition } from '../definition.js';

const CONTEXT: ActivityTypeDefinition['contextRequirements'] = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'assessment_docs' },
  // The whole design set, not just design.md: traceability.md is where the
  // uncovered requirements are named, and a reviewer who never opens it is
  // re-deriving coverage the code already computed. The high-level design's set: a detailed design
  // on the branch from an earlier round is not what this review judges
  // (_plans/mvp-rework/07-design-split.md).
  { kind: 'design_docs', exclude: ['detailed-design.md', 'detailed-review.md'] },
  { kind: 'prior_output', activity_type: 'design_triage' },
  { kind: 'prior_output', activity_type: 'solution_architect' },
];

// What those two records show in the prompt (pipeline-efficiency #11). A
// reviewer reads the design in its rendered documents — the form its comments
// anchor to — so the architect's payload (73 KB on CR-3, the same content
// again as JSON) is not inlined, apart from the two parts no document renders.
// The gate context, and the anchors and must-answer questions (`submit_ids`),
// still come from the whole record.
const PRIOR_OUTPUT_PROMPT: NonNullable<ActivityTypeDefinition['priorOutputPrompt']> = {
  // The depth demanded and the points the design was obliged to cover; the
  // rest of the verdict is `design/triage.md`.
  design_triage: {
    payload: ['mustCover', 'requiredAnalyses'],
    hoisted: ['summary', 'depth', 'rigorFloor', 'assuranceLevel', 'oneWayDoor'],
  },
  // Rendered nowhere else: `mustCoverEcho`, the section the architect says
  // answers each mustCover point, and the stamped `documentConformance` rows,
  // the claims this reviewer attests in `upstreamConformance`.
  solution_architect: {
    payload: ['mustCoverEcho'],
    hoisted: ['summary', 'depth', 'oneWayDoor', 'documentConformance'],
  },
};

// The reviewer judges what the designer committed to, so it reads the same
// subjects the designer does — the solution_architect list, verbatim.
const CONCERNS: string[] = [
  'architecture',
  'boundaries',
  'api-contract',
  'data-model',
  'persistence',
  'integration',
  'concurrency',
  'state',
  'security',
  'authn-authz',
  'secrets',
  'privacy',
  'compliance',
  'performance',
  'reliability',
  'resilience',
  'observability',
  'dependencies',
];

// The detailed design's reviewers (_plans/mvp-rework/07-design-split.md) read the triage and the
// detail; the approved high-level design they read through its documents (`design_docs`) — they
// do not attest the architect's list, which its own reviewer already vetted, so they are not shown
// the architect's record (an attesting reviewer attests every prior output that carries a list).
const DETAILED_CONTEXT: ActivityTypeDefinition['contextRequirements'] = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'assessment_docs' },
  { kind: 'design_docs' },
  { kind: 'prior_output', activity_type: 'design_triage' },
  { kind: 'prior_output', activity_type: 'detailed_design' },
];

const DETAILED_PRIOR_OUTPUT_PROMPT: NonNullable<ActivityTypeDefinition['priorOutputPrompt']> = {
  design_triage: {
    payload: ['requiredAnalyses'],
    hoisted: ['summary', 'depth', 'rigorFloor', 'assuranceLevel', 'oneWayDoor'],
  },
  // The stamped `documentConformance` rows: the claims this reviewer attests. The detail itself
  // is `design/detailed-design.md`.
  detailed_design: { payload: [], hoisted: ['summary', 'depth', 'documentConformance'] },
};

// What each family of design reviewers reads, by the design it reviews.
interface ReviewedDesign {
  structuredContract: string;
  contextRequirements: ActivityTypeDefinition['contextRequirements'];
  priorOutputPrompt: NonNullable<ActivityTypeDefinition['priorOutputPrompt']>;
  // Blocks only this family's reviewers are given, after the shared ones.
  extraBlocks?: string[];
}

const HIGH_LEVEL: ReviewedDesign = {
  structuredContract: 'design_review@1',
  contextRequirements: CONTEXT,
  priorOutputPrompt: PRIOR_OUTPUT_PROMPT,
  // The high-level design states claims too (verified-review-cycle 11.1): its reviewers read the
  // verifier's verdicts and challenge a verified claim with evidence, as the detail's do (3.5).
  extraBlocks: ['claim-challenges.md'],
};

const DETAILED: ReviewedDesign = {
  structuredContract: 'detailed_design_review@1',
  contextRequirements: DETAILED_CONTEXT,
  priorOutputPrompt: DETAILED_PRIOR_OUTPUT_PROMPT,
  // The detail states claims (verified-review-cycle 1.3); its reviewers read the verifier's
  // verdicts and challenge a verified claim with evidence instead of re-deriving it (3.5).
  extraBlocks: ['claim-challenges.md'],
};

// Every design reviewer of a family reads the same set and judges the same subjects.
// Written once so a level cannot quietly lose a document.
function designReviewer(
  type: string,
  displayName: string,
  reviewed: ReviewedDesign = HIGH_LEVEL,
): ActivityTypeDefinition {
  return {
    type,
    displayName,
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    structuredContract: reviewed.structuredContract,
    stage: 'design',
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
      ...(reviewed.extraBlocks ?? []),
    ],
    contextRequirements: reviewed.contextRequirements,
    priorOutputPrompt: reviewed.priorOutputPrompt,
    concerns: CONCERNS,
  };
}

export const designReviewL1 = designReviewer('design_review_l1', 'Design Review L1');
export const designReviewL2 = designReviewer('design_review_l2', 'Design Review L2');
export const designReviewL3 = designReviewer('design_review_l3', 'Design Review L3');

export const detailedDesignReviewL1 = designReviewer(
  'detailed_design_review_l1',
  'Detailed Design Review L1',
  DETAILED,
);
export const detailedDesignReviewL2 = designReviewer(
  'detailed_design_review_l2',
  'Detailed Design Review L2',
  DETAILED,
);
export const detailedDesignReviewL3 = designReviewer(
  'detailed_design_review_l3',
  'Detailed Design Review L3',
  DETAILED,
);
