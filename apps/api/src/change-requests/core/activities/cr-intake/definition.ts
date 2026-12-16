// The cr_intake activity type (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): change request intake's analyst, which turns a work item into
// the change requests that do it. Declared here like every activity so it is
// assigned, instructed and checked the same way; data only — it imports
// nothing of the feature, whose contract `cr_intake@1` is registered from
// `wiring.ts`.

import type { ActivityTypeDefinition } from '../definition.js';

export const crIntake: ActivityTypeDefinition = {
  type: 'cr_intake',
  displayName: 'Change Request Intake',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  stage: 'intake',
  live: true,
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: ['rogo-files.md', 'deliverable-length.md', 'lists-not-paragraphs.md'],
  // Its deliverable is the `submit_proposal` tool call, whichever host runs it.
  structuredContract: 'cr_intake@1',
  // None: its prompt is built by the feature (`core/cr-intake/prompt.ts`) from
  // the work item and the code of its repositories, not gathered for a CR.
  contextRequirements: [],
  // It talks to the person, shapes the process, and — reading the code of
  // several repositories to propose the change requests, and an Epic's plan —
  // the architecture.
  concerns: ['communication', 'process', 'architecture'],
  // Worked only as a hosted session or headless: `/rogo-verdict` delivers into
  // a CR's step folder, pushes its branch and signals its workflow, and an
  // intake has none of them.
  hostedOnly: true,
};
