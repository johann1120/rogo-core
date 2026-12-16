// Settings owned by the `run-audit` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const RUN_AUDIT_SWEEP_INTERVAL_MS = defineSetting({
  key: 'run-audit.sweepIntervalMs',
  owner: 'run-audit',
  formerly: ['auditing-runs.sweepIntervalMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, the run audit sweeper audits sealed records the consumer missed ' +
    "and finishes a crashed caller's claim, at most 20 records a pass. 0 turns it off.",
  default: 120_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'RUN_AUDIT_SWEEP_INTERVAL_MS',
});
