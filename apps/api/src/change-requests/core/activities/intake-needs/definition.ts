import type { ActivityTypeDefinition } from '../definition.js';

export const intakeNeeds: ActivityTypeDefinition = {
  type: 'intake_needs',
  displayName: 'Intake Needs Writer',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  stage: 'intake',
  live: true,
  contextRequirements: [],
  concerns: ['process'],
  hostedOnly: true,
};
