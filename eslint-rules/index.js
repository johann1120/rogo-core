import databaseThroughRuntime from './database-through-runtime.js';
// The repo's own ESLint rules, registered in eslint.config.js as the `rogo` plugin. Each rule's
// RuleTester cases sit beside it (`<rule>.test.js`) and run under `node --test` as
// `pnpm test:eslint-rules`, a `pnpm check` stage (scripts/gate-stages.json).

import askThroughPolicy from './ask-through-policy.js';
import completionThroughPolicy from './completion-through-policy.js';
import crFactsThroughTheStore from './cr-facts-through-the-store.js';
import gitThroughExecution from './git-through-execution.js';
import levelRecordPartsThroughReader from './level-record-parts-through-reader.js';
import nextActionsThroughTheFeature from './next-actions-through-the-feature.js';
import noAmbientAccess from './no-ambient-access.js';
import noClientCallInServer from './no-client-call-in-server.js';
import noLevelActivityLiteral from './no-level-activity-literal.js';
import noSilentCatch from './no-silent-catch.js';
import planFileNamedByItsOwners from './plan-file-named-by-its-owners.js';
import sweepsThroughRunner from './sweeps-through-runner.js';
import useSharedPrimitives from './use-shared-primitives.js';

const plugin = {
  meta: { name: 'rogo' },
  rules: {
    'database-through-runtime': databaseThroughRuntime,
    'ask-through-policy': askThroughPolicy,
    'completion-through-policy': completionThroughPolicy,
    'git-through-execution': gitThroughExecution,
    'sweeps-through-runner': sweepsThroughRunner,
    'cr-facts-through-the-store': crFactsThroughTheStore,
    'level-record-parts-through-reader': levelRecordPartsThroughReader,
    'next-actions-through-the-feature': nextActionsThroughTheFeature,
    'no-ambient-access': noAmbientAccess,
    'no-client-call-in-server': noClientCallInServer,
    'no-level-activity-literal': noLevelActivityLiteral,
    'no-silent-catch': noSilentCatch,
    'plan-file-named-by-its-owners': planFileNamedByItsOwners,
    'use-shared-primitives': useSharedPrimitives,
  },
};

export default plugin;
