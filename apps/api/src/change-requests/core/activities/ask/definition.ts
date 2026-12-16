import type { ActivityTypeDefinition } from '../definition.js';

// Ask: the one-shot questions Rogo puts to a model directly — the Dispatcher's change impact
// judgement, "Already in the list?" and the suggested functional areas
// (_plans/dispatcher-keeps-work-moving.md 1.2). Never a step of the workflow: it runs on the agent
// assigned here, headless with no tools, like `ask_judge`. An activity type so its model is one
// assignment row like every other — no model in code — and `assignments.global` sees it.
export const ask: ActivityTypeDefinition = {
  type: 'ask',
  displayName: 'Ask',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  stage: 'design',
  live: true,
  // None: the question is its whole prompt.
  contextRequirements: [],
  concerns: ['communication', 'process'],
  // Run headless by Rogo inside a call: never a person's editor.
  hostedOnly: true,
};
