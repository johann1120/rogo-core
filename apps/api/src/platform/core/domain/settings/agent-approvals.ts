// Settings owned by the `agent-approvals` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const AGENT_APPROVAL_SWEEP_MS = defineSetting({
  key: 'agent-approvals.sweepIntervalMs',
  owner: 'agent-approvals',
  kind: 'integer',
  description:
    'How often, in milliseconds, pending agent approval requests past their expiry are expired ' +
    'and interrupted approved calls are recovered, one pass at a time across processes. 0 turns ' +
    'the sweep off.',
  default: 60_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
});

export const AGENT_APPROVAL_TTL_MINUTES = defineSetting({
  key: 'agent-approvals.ttlMinutes',
  owner: 'agent-approvals',
  kind: 'integer',
  description:
    'How many minutes an agent approval request waits for a person before it expires and can ' +
    'no longer be approved.',
  default: 1440,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
});
