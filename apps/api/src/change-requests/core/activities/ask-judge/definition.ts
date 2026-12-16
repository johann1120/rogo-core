import type { ActivityTypeDefinition } from '../definition.js';

// The judge of a run's ask of the person (_plans/mvp-rework/05-asking-the-person.md, "The judges"):
// is each item an honest question worth a person's time, or something the run should decide
// itself? Never a step of the workflow: it runs inside the asking run's `ask_person` call, on the
// agent assigned here (on the rig the GPT chain; off it the Null agent, so every ask goes through
// "not checked"). An activity type so its assignment is one row like every other, and
// `assignments.global` sees it.
export const askJudge: ActivityTypeDefinition = {
  type: 'ask_judge',
  displayName: 'Ask Judge',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  // Asked during any step; listed with the design steps, where asking is expected first.
  stage: 'design',
  live: true,
  // None: the ask's items are its whole prompt.
  contextRequirements: [],
  concerns: ['communication', 'process'],
  // Run headless by Rogo inside a tool call: never a person's editor.
  hostedOnly: true,
};
