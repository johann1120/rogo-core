// Settings owned by the `code-map` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { defineSetting } from './setting.js';

export const FUNCTIONAL_AREA_REFRESH_INTERVAL_MS = defineSetting({
  key: 'code-map.functionalAreaRefreshIntervalMs',
  owner: 'code-map',
  formerly: ['the-code-map.functionalAreaRefreshIntervalMs'],
  kind: 'integer',
  description:
    "How often, in milliseconds, every repository's code map is re-read from its default " +
    'branch. A push to a default branch refreshes that repository at once either way. 0 turns ' +
    'the timer off.',
  default: 600_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'FUNCTIONAL_AREA_REFRESH_INTERVAL_MS',
});
