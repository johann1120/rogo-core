// The two system verification activity types, declared in code (doc-catalog
// decision 2026-09-01) — see `activity-types.ts` for the registry contract.

import type { ActivityTypeDefinition } from '../definition.js';

export const localVerification: ActivityTypeDefinition = {
  type: 'local_verification',
  displayName: 'Local Verification',
  mode: 'system',
  role: 'verifier',
  outputShape: 'system_result',
  stage: 'implementation',
  live: true,
  contextRequirements: [],
  // Deterministic check runner — its only subject is the tests it runs.
  concerns: ['testing'],
  needsMergeableBase: 'outside_phase',
};

// The repository's checks on the change request's base (_plans/early-lint-and-lint-limits.md
// Phases 3–4): the developer's own checks (_plans/base-verification-runs-the-developer-gate-
// checks.md) once, beside the design steps, before any code is written. Not a step row: the
// workflow dispatches it alongside the design and waits for it before the Planner. Its result is a
// CR fact; a red base stops the change request until the target is fixed and it is restarted.
export const baseVerification: ActivityTypeDefinition = {
  type: 'base_verification',
  displayName: 'Base Verification',
  mode: 'system',
  role: 'verifier',
  outputShape: 'system_result',
  stage: 'design',
  live: true,
  contextRequirements: [],
  concerns: ['testing'],
};

export const remoteCi: ActivityTypeDefinition = {
  type: 'remote_ci',
  displayName: 'Remote CI',
  mode: 'system',
  role: 'verifier',
  outputShape: 'system_result',
  stage: 'implementation',
  live: true,
  contextRequirements: [],
  concerns: ['testing'],
};
