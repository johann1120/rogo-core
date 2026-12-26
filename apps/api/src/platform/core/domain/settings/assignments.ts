// Settings owned by the `assignments` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.
//
// Both are declared for the page only (_plans/settings-registry/settings-registry.md, 1.6): the
// seed reads them from env before the database is reachable, so an override could never reach it.

import { defineSetting } from './setting.js';

// Read by the seed and by the Execution page's "apply the default policy" action; an override read
// by the route alone would split the two, the CR-3 class.
export const DEFAULT_HARNESS = defineSetting({
  key: 'assignments.defaultHarness',
  owner: 'assignments',
  formerly: ['who-does-each-step.defaultHarness'],
  kind: 'string',
  description:
    'The default headless harness every step with no global assignment gets, from the seed and ' +
    'from the Execution page\'s "apply the default policy" action. Unset runs the hermetic Null ' +
    'pipeline. Read from the env variable alone: a database override is refused.',
  default: null,
  scopes: [],
  effect: 'restart',
  env: 'ROGO_DEFAULT_HARNESS',
  envOnly: true,
});

// Not in `env.ts`: the seed reads it from `process.env` (`readSubscriptionAssignments`,
// core/assignments/subscription-chain-policy.ts), which takes `true`, or unset, blank or `false`.
export const SEED_SUBSCRIPTION_ASSIGNMENTS = defineSetting({
  key: 'assignments.seedSubscriptionAssignments',
  owner: 'assignments',
  formerly: ['who-does-each-step.seedSubscriptionAssignments'],
  kind: 'boolean',
  description:
    "Whether the seed fills in the subscription table's missing assignments on every governed " +
    'repository at every start. Read from the env variable alone: a database override is refused.',
  default: false,
  scopes: [],
  effect: 'restart',
  env: 'ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS',
  envOnly: true,
});
