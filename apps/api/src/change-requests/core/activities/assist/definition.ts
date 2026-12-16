import type { ActivityTypeDefinition } from '../definition.js';

// An Ask (_plans/intake-reruns-and-ask-about-intake.md, 4.4): a person opens it — about a change
// request, an intake, or nothing in particular — and asks; the model reads through the Rogo
// toolsets and asks to act, every act a card the person approves. A hosted session on the agent
// assigned here; its prompt is the Ask framework's, its tools every one the person's grants offer.
// It delivers into no step. It replaced `cr_assist` (now dead), whose assignments a migration moved
// here.
export const assist: ActivityTypeDefinition = {
  type: 'assist',
  displayName: 'Ask',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  stage: 'close',
  live: true,
  contextRequirements: [],
  concerns: ['process', 'communication'],
  // Never worked from a person's own editor: it delivers into no CR step folder.
  hostedOnly: true,
};
