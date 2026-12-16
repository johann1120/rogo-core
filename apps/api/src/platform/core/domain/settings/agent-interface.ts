// Settings owned by the `agent-interface` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const AGENT_SIGNAL_SWEEP_MS = defineSetting({
  key: 'agent-interface.signalSweepIntervalMs',
  owner: 'agent-interface',
  kind: 'integer',
  description:
    'How often, in milliseconds, the agent signal sweep looks over every change request in flight ' +
    'and every one that ended since its last pass, writes the signals no event announced, and ' +
    'publishes the unpublished ones, one publisher at a time across processes. 0 turns the sweep ' +
    'off.',
  default: 60_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
});
