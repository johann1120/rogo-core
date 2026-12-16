// The detailed_design activity type, declared in code (_plans/mvp-rework/07-design-split.md): the
// second half of the design. The architect's high-level design says what changes, component by
// component, and where in the code map; this step takes that approved design and lists, file by
// file and artifact by artifact, the change — never planning or ordering it.

import type { ActivityTypeDefinition } from '../definition.js';

export const detailedDesign: ActivityTypeDefinition = {
  type: 'detailed_design',
  displayName: 'Detailed Design',
  mode: 'agent',
  role: 'designer',
  outputShape: 'structured',
  structuredContract: 'detailed_design@1',
  stage: 'design',
  takesTargetFirst: true,
  live: true,
  leadBlocks: ['deliver-by-submitting.md'],
  // `grounding.md`: the detail cites the files it changes, and the symbols in them.
  promptBlocks: [
    'rogo-files.md',
    'grounding.md',
    'deliverable-length.md',
    'lists-not-paragraphs.md',
    'parallel-tools.md',
    'review-handover.md',
  ],
  contextRequirements: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    // The high-level design's documents: what this step details.
    { kind: 'design_docs' },
    { kind: 'prior_output', activity_type: 'design_triage' },
    // The approved high-level design, whole: its component keys, areas, risks and D-ids are what
    // the detail is judged against.
    { kind: 'prior_output', activity_type: 'solution_architect' },
    { kind: 'area_map' },
    { kind: 'decision_memory' },
  ],
  // The architect's subjects: both halves are role `designer`, and the documents that answer at
  // file level are keyed to this type (`_rogo/checklists`).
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
