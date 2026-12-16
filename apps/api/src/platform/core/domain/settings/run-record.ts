// Settings owned by the `run-record` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const RUN_RECORD_SWEEP_INTERVAL_MS = defineSetting({
  key: 'run-record.sweepIntervalMs',
  owner: 'run-record',
  formerly: ['recording-runs.sweepIntervalMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, the run record sweeper captures attempts the consumer missed, ' +
    'seals the records of ended change requests and relays the sealed outbox. 0 turns it off.',
  default: 120_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'RUN_RECORD_SWEEP_INTERVAL_MS',
});

// Matches the stack's Loki retention (`LOKI_RETENTION_PERIOD`, docker-compose.yml): 720 h on
// production, 72 h on local, develop and e2e (_plans/box-disk-maintenance.md, 6.5). A sealed
// record marks the lines older than this as an expected `retention` gap instead of asking Loki.
export const RUN_RECORD_LOG_RETENTION_HOURS = defineSetting({
  key: 'run-record.logRetentionHours',
  owner: 'run-record',
  kind: 'integer',
  description:
    "How many hours of logs a run record reaches back for — the stack's Loki retention. Lines " +
    'older than this are recorded as gone.',
  default: 720,
  min: 1,
  scopes: ['global'],
  effect: 'live',
  env: 'RUN_RECORD_LOG_RETENTION_HOURS',
});
