import type { ActivityTypeDefinition } from '../../../../change-requests/core/activities/definition.js';

// A conversation about a target (_plans/target-chat-and-attachments.md, 3.3): a person talks to a
// model about a form draft — later a document, a change request, a run — and the model reads the
// target and proposes changes a person accepts. A hosted session on the agent assigned here; its
// prompt and tools are the target chat engine's, and it writes nothing.
export const targetChat: ActivityTypeDefinition = {
  type: 'target_chat',
  displayName: 'Target Chat',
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
