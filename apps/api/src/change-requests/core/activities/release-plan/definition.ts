// The release_planner activity type, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.

import type { ActivityTypeDefinition } from '../definition.js';

export const releasePlanner: ActivityTypeDefinition = {
  type: 'release_planner',
  displayName: 'Planner',
  mode: 'agent',
  role: 'planner',
  outputShape: 'structured',
  structuredContract: 'release_plan@1',
  stage: 'planning',
  takesTargetFirst: true,
  live: true,
  // A document producer: length is the failure mode, not grounding.
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: [
    'rogo-files.md',
    'deliverable-length.md',
    'lists-not-paragraphs.md',
    // What a doer hands its review (design-review-convergence 8.2); the review threads' replies went
    // with the threads (obligation-list-review-and-scoped-revision 5.4).
    'review-handover.md',
  ],
  contextRequirements: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'design_docs' },
    // The requirement universe the gate checks `satisfies` against — R ids
    // from the intake, D ids from the design.
    { kind: 'prior_output', activity_type: 'request_intake' },
    // The planning triage, until it is retired (_plans/mvp-rework/08-planner.md, sub-step 9): a
    // change request on a frozen pre-08 table still runs it, and its planner — not told a detailed
    // design ran — takes the triage's work beyond code. Context requirements come from the live
    // activity row, not the CR's snapshot, so the directive stays while any such CR can plan.
    // Never shown in the prompt (its view below is empty).
    { kind: 'prior_output', activity_type: 'planning_triage', required: false },
    { kind: 'prior_output', activity_type: 'solution_architect', required: false },
    // The detailed design (_plans/mvp-rework/07-design-split.md): its files are what the phases
    // place, its non-file work the phases' work beyond code. Optional: a CR on a definition from
    // before the split has none.
    { kind: 'prior_output', activity_type: 'detailed_design', required: false },
    { kind: 'prior_output', activity_type: 'test_determination', required: false },
    // The planning conditions the level's design reviewer and detailed-design reviewer raised —
    // one runs per level, so each is optional.
    { kind: 'prior_output', activity_type: 'design_review_l1', required: false },
    { kind: 'prior_output', activity_type: 'design_review_l2', required: false },
    { kind: 'prior_output', activity_type: 'design_review_l3', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design_review_l1', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design_review_l2', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design_review_l3', required: false },
    { kind: 'decision_memory' },
    // No `base_checks`: a red base parks the change request before its plan
    // (base-verification-runs-the-developer-gate-checks 2.5) — the Planner never plans its fix.
  ],
  // What the prompt shows of those records (pipeline-efficiency #11): of the intake and the
  // design the ids the gate checks against — requirements, and the risk register
  // `revisitsRisks` names. The design itself is read from its documents,
  // traceability.md first; the detailed design's file list, its work beyond code and the
  // planning conditions reach the prompt once, through the brief (`brief.ts`) — each fact
  // reaches a step once.
  priorOutputPrompt: {
    request_intake: { payload: ['requirements'], hoisted: [] },
    solution_architect: {
      payload: ['derivedRequirements', 'risks'],
      hoisted: ['summary', 'depth', 'oneWayDoor'],
    },
    detailed_design: { payload: [], hoisted: ['summary'] },
    test_determination: { payload: [], hoisted: [] },
    // Read only by code (the untold planner's work beyond code); an empty view drops its block.
    planning_triage: { payload: [], hoisted: [] },
    // The conditions reach the prompt through the brief, by their qualified ids.
    design_review_l1: { payload: [], hoisted: [] },
    design_review_l2: { payload: [], hoisted: [] },
    design_review_l3: { payload: [], hoisted: [] },
    detailed_design_review_l1: { payload: [], hoisted: [] },
    detailed_design_review_l2: { payload: [], hoisted: [] },
    detailed_design_review_l3: { payload: [], hoisted: [] },
  },
  // The planner slices work into phases: sequencing and what depends on what.
  concerns: ['process', 'dependencies'],
};
