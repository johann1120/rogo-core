// Settings owned by the `work-agent-interface` functional area (decision 8: one file per level-2
// functional area, named by its id): the work signal watch's reconciliation sweep and the stale
// window (_plans/work-tracking-agent-interface.md, 4.2). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const WORK_SIGNAL_SWEEP_MS = defineSetting({
  key: 'work-agent-interface.signalSweepIntervalMs',
  owner: 'work-agent-interface',
  kind: 'integer',
  description:
    'How often, in milliseconds, the work signal sweep recomputes every open work item of every ' +
    'customer, writes the work.signal.* no event announced (stale work among them), and publishes ' +
    'the unpublished ones; one pass at a time across processes, under a lease. 0 turns the sweep ' +
    'off.',
  default: 300_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
});

export const WORK_SIGNAL_STALE_DAYS = defineSetting({
  key: 'work-agent-interface.staleDays',
  owner: 'work-agent-interface',
  kind: 'integer',
  description:
    'How many whole days an In Progress work item goes with nothing moving before ' +
    'work.signal.stale is sent for it, once per quiet spell. 0 sends no stale signal.',
  default: 7,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
});
