// Settings owned by the `intake` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.
//
// The headless intake workflow's activity (_plans/settings-registry/step-execution-limits.md,
// 1.2): read by its launcher when it starts a run and handed to the workflow in its input. Global
// only — a headless intake run has no repository to resolve at.

import { defineSetting } from './setting.js';

export const INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS = defineSetting({
  key: 'intake.headless.startToCloseTimeoutMs',
  owner: 'intake',
  kind: 'integer',
  description:
    'How long, in milliseconds, one attempt of a headless intake run may take before Temporal ' +
    'stops it (default 2 700 000 = 45 minutes; 5 minutes to 24 hours). Read when the run starts.',
  default: 2_700_000,
  min: 300_000,
  max: 86_400_000,
  scopes: ['global'],
  effect: 'live',
});

export const INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS = defineSetting({
  key: 'intake.headless.heartbeatTimeoutMs',
  owner: 'intake',
  kind: 'integer',
  description:
    'How long, in milliseconds, a headless intake run may go without a heartbeat before Temporal ' +
    'counts its worker dead (default 90 000 = 90 seconds; 30 seconds to 10 minutes). Read when ' +
    'the run starts.',
  default: 90_000,
  min: 30_000,
  max: 600_000,
  scopes: ['global'],
  effect: 'live',
});

// Execution bounds are captured when a change request starts; feature runs resolve them at launch.

export const INTAKE_HEADLESS_MAXIMUM_ATTEMPTS = defineSetting({
  key: 'intake.headless.maximumAttempts',
  owner: 'intake',
  kind: 'integer',
  description:
    'Temporal attempts allowed for a headless intake before it ends failed. Frozen when a change request starts.',
  default: 1,
  min: 1,
  max: 20,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});
