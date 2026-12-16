// The planning_triage activity type, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.

import type { ActivityTypeDefinition } from '../definition.js';

export const planningTriage: ActivityTypeDefinition = {
  type: 'planning_triage',
  displayName: 'Planning Triage',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'structured',
  structuredContract: 'planning_triage@1',
  stage: 'planning',
  live: true,
  // A short structured verdict — length is the only shared rule it needs.
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: ['deliverable-length.md', 'lists-not-paragraphs.md'],
  contextRequirements: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'design_docs' },
    { kind: 'prior_output', activity_type: 'request_intake' },
    // No `design_triage`: neither the gate, the prompt nor any reader of the
    // planning triage used it — 15.7 KB of every prompt on CR-3 for nothing
    // (pipeline-efficiency #11). Its rendered `design/triage.md` is still
    // listed with the design documents.
    // Absent on the skip path, which is exactly why these two are optional.
    { kind: 'prior_output', activity_type: 'solution_architect', required: false },
    { kind: 'prior_output', activity_type: 'design_review_l1', required: false },
    // The detailed design's file list (_plans/mvp-rework/07-design-split.md). Optional: a CR on a
    // definition from before the split has none.
    { kind: 'prior_output', activity_type: 'detailed_design', required: false },
    { kind: 'decision_memory' },
  ],
  // What the prompt shows of those records (pipeline-efficiency #11): the ids
  // the gate checks against — requirements, the design's derived
  // requirements and risks, the review's planning conditions — and the open
  // questions `carriedQuestions` carries. The design itself is read from its
  // documents; its alternatives, analyses and mustCoverEcho (~24 KB on CR-3)
  // are read by nothing here.
  priorOutputPrompt: {
    request_intake: { payload: ['requirements'], hoisted: [] },
    solution_architect: {
      payload: ['derivedRequirements', 'risks', 'openQuestions'],
      hoisted: ['summary', 'depth', 'oneWayDoor'],
    },
    design_review_l1: { payload: ['conditions'], hoisted: [] },
    // The files, hoisted: what the phases place. The detail itself is `detailed-design.md`.
    detailed_design: { payload: [], hoisted: ['summary', 'files'] },
  },
  // The triage decides how much planning process the change needs.
  concerns: ['process'],
};
