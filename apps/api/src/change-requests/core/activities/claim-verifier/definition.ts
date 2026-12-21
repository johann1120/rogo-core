import type { ActivityTypeDefinition } from '../definition.js';

export const claimVerifier: ActivityTypeDefinition = {
  type: 'claim_verifier',
  displayName: 'Claim Verifier',
  mode: 'agent',
  role: 'verifier',
  outputShape: 'document',
  stage: 'implementation',
  live: true,
  contextRequirements: [],
  concerns: ['process'],
  hostedOnly: true,
};
