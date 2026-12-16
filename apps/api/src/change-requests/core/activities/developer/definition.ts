// The developer activity type, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.

import type { ActivityTypeDefinition } from '../definition.js';
import { developerLevel } from './level.js';

export const developer: ActivityTypeDefinition = {
  // The level's doer, read from its declaration (`level.ts`; plan-review-on-the-shared-doer-
  // reviewer-base 6.3).
  type: developerLevel.doer,
  displayName: 'Developer',
  mode: 'agent',
  role: 'coder',
  outputShape: 'structured',
  // The submit call is the deliverable (claude-5-prompt-alignment Phase 4.1).
  // The coder still WRITES the code with its file tools — this contract is
  // the only writing one — but what it REPORTS is a validated payload, not a
  // fenced json block a parser scrapes out of its last message.
  structuredContract: 'developer@1',
  stage: 'implementation',
  live: true,
  // Current steps, obligations and corrections have their own mandatory sections. Accepted
  // designs/plan detail is read through the source index, never copied with completion metadata.
  priorOutputPromptDefault: { payload: [], hoisted: [] },
  completionPresentation: 'concise',
  promptSourceIndex: true,
  // The coder is the activity most prone to widening a change, to writing the
  // implementation that passes the test rather than the one the requirement
  // describes, and to fanning out subagents over a repo it can read directly.
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: [
    'rogo-files.md',
    'developer-environment.md',
    'scope-discipline.md',
    'general-solution.md',
    'delegation.md',
    'parallel-tools.md',
    // What a doer hands its review (design-review-convergence 8.2); the review threads' replies went
    // with the threads (obligation-list-review-and-scoped-revision 5.4).
    'review-handover.md',
    'lists-not-paragraphs.md',
  ],
  contextRequirements: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'design_doc' },
    { kind: 'plan_doc' },
    { kind: 'phase_plan_doc' },
    { kind: 'source_files_in_phase' },
    // The CR's functional area list: what the change involves, and the new functional areas this
    // phase creates with `write_functional_area` (15-functional-domain-gates).
    { kind: 'functional_area_list' },
  ],
  // The phase's files in the plan file are the files this run is about to
  // change, so a path-scoped document reaches it when they touch its paths
  // (pipeline-efficiency #12a).
  documentPaths: 'plan',
  // Subjects this activity reads documents about (`doc.concerns ∩
  // activity.concerns` routing). The coder owns how code is written — the
  // craft subjects, not the structural commitments the designer made.
  concerns: [
    'style',
    'naming',
    'conventions',
    'testing',
    'error-handling',
    'logging',
    'state',
    'persistence',
    'security',
    'performance',
    'ui',
    'accessibility',
    'i18n',
    'documentation',
    'dependencies',
  ],
};
