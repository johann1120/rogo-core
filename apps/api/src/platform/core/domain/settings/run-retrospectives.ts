// Settings owned by the `run-retrospectives` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const RUN_RETROSPECTIVE_RECONCILE_MS = defineSetting({
  key: 'run-retrospectives.reconcileMs',
  owner: 'run-retrospectives',
  formerly: ['looking-back-on-runs.reconcileMs'],
  kind: 'integer',
  description:
    'How often, in milliseconds, the retrospective reconciler starts queued retrospectives ' +
    '(automatic ones one at a time) and announces ended ones. 0 turns it off.',
  default: 15_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'RUN_RETROSPECTIVE_RECONCILE_MS',
});
