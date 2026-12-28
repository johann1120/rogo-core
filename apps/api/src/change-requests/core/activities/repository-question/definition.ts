import type { ActivityTypeDefinition } from '../definition.js';

export const repositoryQuestion: ActivityTypeDefinition = {
  type: 'repository_question',
  displayName: 'Repository Question',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'structured',
  stage: 'close',
  structuredContract: 'repository_question@1',
  live: true,
  hostedOnly: true,
  leadBlocks: ['deliver-by-submitting.md'],
  contextRequirements: [],
  concerns: ['reliability', 'communication'],
};
