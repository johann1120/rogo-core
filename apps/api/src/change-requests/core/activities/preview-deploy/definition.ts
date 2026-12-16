// The preview_deploy system activity type, declared in code (doc-catalog
// decision 2026-09-01) — see `activity-types.ts` for the registry contract.
// Runs the repo's configured deploy command and records the preview URL
// (preview-deploy plan, Phase 1).

import type { ActivityTypeDefinition } from '../definition.js';

export const previewDeploy: ActivityTypeDefinition = {
  type: 'preview_deploy',
  displayName: 'Preview Deploy',
  mode: 'system',
  role: 'verifier',
  outputShape: 'system_result',
  stage: 'close',
  live: true,
  contextRequirements: [],
  // Deterministic deploy runner — its only subject is the process it runs.
  concerns: ['process'],
};
