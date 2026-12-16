// Settings owned by the `cr-test-rig` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const SEED_JUDGE_MODEL = defineSetting({
  key: 'cr-test-rig.seedJudgeModel',
  owner: 'cr-test-rig',
  formerly: ['the-cr-test-rig.seedJudgeModel'],
  kind: 'string',
  // A model id lands in fixed-width `model` columns (the narrowest is VarChar(100)).
  maxLength: 100,
  description:
    "The model that judges a cr:test checkpoint's documents before a seed is written. It runs " +
    'Claude Code on the subscription.',
  default: 'opus',
  scopes: ['global'],
  effect: 'restart',
  env: 'SEED_JUDGE_MODEL',
});
