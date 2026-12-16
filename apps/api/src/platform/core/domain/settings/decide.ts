// Settings owned by the `decide` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const DECIDE_TIMEOUT_MS = defineSetting({
  key: 'decide.timeoutMs',
  owner: 'decide',
  formerly: ['deciding-with-a-model.timeoutMs'],
  kind: 'integer',
  description:
    'How long, in milliseconds, one call to a decision model may take, and each lookup, claim ' +
    'and completion around it, before it gives up without an answer.',
  default: 2000,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'DECIDE_TIMEOUT_MS',
});

export const DECIDE_MAX_IN_FLIGHT = defineSetting({
  key: 'decide.maxInFlight',
  owner: 'decide',
  formerly: ['deciding-with-a-model.maxInFlight'],
  kind: 'integer',
  description:
    'How many decision-model calls one process may have open at once; past it a call abstains ' +
    'and writes no row.',
  default: 8,
  min: 1,
  scopes: ['global'],
  effect: 'restart',
  env: 'DECIDE_MAX_IN_FLIGHT',
});

// Formerly the `decision-model-pilots` file: the act switch for decision-model answers.
export const DECIDE_ACT = defineSetting({
  key: 'decide.act',
  owner: 'decide',
  formerly: ['decision-model-pilots.act'],
  kind: 'string_list',
  description:
    'The decision-model purposes that may act on an answer by themselves, and only once ' +
    'purposes.ts holds a threshold for the model that answered. Empty: none acts. The env ' +
    'variable is comma-separated.',
  default: [],
  scopes: ['global'],
  effect: 'restart',
  env: 'ROGO_DECIDE_ACT',
});
