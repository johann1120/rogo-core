// The solution_architect activity type, declared in code (doc-catalog
// decision 2026-09-01): what an activity IS — its role, its context needs,
// the subjects it cares about — is Rogo's code, not database data. The DB
// keeps only the knobs (agent assignment, config) and records.

import type { ActivityTypeDefinition } from '../definition.js';

export const solutionArchitect: ActivityTypeDefinition = {
  type: 'solution_architect',
  displayName: 'Solution Architect',
  mode: 'agent',
  role: 'designer',
  outputShape: 'structured',
  structuredContract: 'solution_design@1',
  stage: 'design',
  takesTargetFirst: true,
  live: true,
  // Its documents run long by default. It cites no files since the design split
  // (_plans/mvp-rework/07-design-split.md): `grounding.md`, which asks for cited paths, is the
  // detailed design's.
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: [
    'rogo-files.md',
    'deliverable-length.md',
    'lists-not-paragraphs.md',
    // What `highLevel` shows and how to choose it (_plans/high-level-design/plan.md, 3.3).
    'high-level-design.md',
    'parallel-tools.md',
    // What a doer hands its review (design-review-convergence 8.2); the review threads' replies went
    // with the threads (obligation-list-review-and-scoped-revision 5.4).
    'review-handover.md',
  ],
  contextRequirements: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'prior_output', activity_type: 'design_triage' },
    { kind: 'decision_memory' },
    // The whole code map: the architect is the step that decides where new
    // code lives, so it is the step that places every component in an area
    // — or proposes one (architect-grooms-the-code-map).
    { kind: 'area_map' },
  ],
  // Subjects this activity reads documents about (`doc.concerns ∩
  // activity.concerns` routing). The designer owns structure and the
  // qualities a design commits to.
  concerns: [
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
  ],
};
