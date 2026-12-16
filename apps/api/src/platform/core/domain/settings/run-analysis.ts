// Settings owned by the `run-analysis` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const RUN_ANALYSIS_READ_BUDGET = defineSetting({
  key: 'run-analysis.readBudget',
  owner: 'run-analysis',
  formerly: ['analysing-runs.readBudget'],
  kind: 'integer',
  description:
    'How many characters of run record one model analysis or run conversation may read through ' +
    'its tools before further reads are refused.',
  default: 400_000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'RUN_ANALYSIS_READ_BUDGET',
});

export const RUN_ASK_TOOL = defineSetting({
  key: 'run-analysis.askTool',
  owner: 'run-analysis',
  formerly: ['analysing-runs.askTool'],
  kind: 'enum',
  description:
    'Whether a pipeline step whose contract asks for it is offered the ask_about_runs tool, to ' +
    'ask about earlier runs.',
  default: 'off',
  options: ['on', 'off'],
  scopes: ['global'],
  effect: 'restart',
  env: 'RUN_ASK_TOOL',
});

// The run-analysis workflow's activity (_plans/settings-registry/step-execution-limits.md, 1.3):
// read by its launcher when it starts an analysis and handed to the workflow in its input.
export const RUN_ANALYSIS_START_TO_CLOSE_TIMEOUT_MS = defineSetting({
  key: 'run-analysis.activity.startToCloseTimeoutMs',
  owner: 'run-analysis',
  kind: 'integer',
  description:
    'How long, in milliseconds, one attempt of a model run analysis may run before Temporal ' +
    'stops it (default 3 600 000 = 60 minutes; 5 minutes to 24 hours). Read when an analysis ' +
    'starts.',
  default: 3_600_000,
  min: 300_000,
  max: 86_400_000,
  scopes: ['global'],
  effect: 'live',
});

export const RUN_ANALYSIS_HEARTBEAT_TIMEOUT_MS = defineSetting({
  key: 'run-analysis.activity.heartbeatTimeoutMs',
  owner: 'run-analysis',
  kind: 'integer',
  description:
    'How long, in milliseconds, a model run analysis may go without a heartbeat before Temporal ' +
    'counts its worker dead (default 90 000 = 90 seconds; 30 seconds to 10 minutes). Read when ' +
    'an analysis starts.',
  default: 90_000,
  min: 30_000,
  max: 600_000,
  scopes: ['global'],
  effect: 'live',
});

// Execution bounds are captured when a change request starts; feature runs resolve them at launch.

export const RUN_ANALYSIS_MAXIMUM_ATTEMPTS = defineSetting({
  key: 'run-analysis.activity.maximumAttempts',
  owner: 'run-analysis',
  kind: 'integer',
  description:
    'Temporal attempts allowed for a run analysis, including waits for subscription availability. Frozen when a change request starts.',
  default: 12,
  min: 1,
  max: 100,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const RUN_ANALYSIS_FAILURE_MAXIMUM_ATTEMPTS = defineSetting({
  key: 'run-analysis.failure.maximumAttempts',
  owner: 'run-analysis',
  kind: 'integer',
  description:
    'Temporal attempts to record a run analysis as failed after its analysis attempts are exhausted. Frozen when a change request starts.',
  default: 5,
  min: 1,
  max: 100,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const RUN_ANALYSIS_RETRY_INITIAL_INTERVAL_MS = defineSetting({
  key: 'run-analysis.activity.retryInitialIntervalMs',
  owner: 'run-analysis',
  kind: 'integer',
  description:
    'Initial delay, in milliseconds, before retrying a busy run analysis. Captured when the run starts.',
  default: 30_000,
  min: 1,
  max: 600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const RUN_ANALYSIS_RETRY_BACKOFF_COEFFICIENT = defineSetting({
  key: 'run-analysis.activity.retryBackoffCoefficient',
  owner: 'run-analysis',
  kind: 'number',
  description:
    'Multiplier applied to each run-analysis retry delay, up to its maximum. Captured when the run starts.',
  default: 2,
  min: 1,
  max: 10,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

export const RUN_ANALYSIS_RETRY_MAXIMUM_INTERVAL_MS = defineSetting({
  key: 'run-analysis.activity.retryMaximumIntervalMs',
  owner: 'run-analysis',
  kind: 'integer',
  description:
    'Maximum delay, in milliseconds, between run-analysis attempts. Captured when the run starts.',
  default: 600_000,
  min: 1,
  max: 3_600_000,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});
