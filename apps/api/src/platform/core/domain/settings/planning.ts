// Settings owned by the `planning` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { PLAN_STEP_DOES_CEILING, RELEASE_PLAN_SUBMIT_CAPS } from '@rogo/api-schemas';

import { DEFAULT_JUDGE_MODEL } from '../../../../models/core/domain/models.js';
import { defineSetting } from './setting.js';

// CR-3 (_plans/settings-registry/settings-registry.md, 5.1): the planner's submit schema allowed 4
// `does` entries while the plan file allowed 3. The setting drives what is submitted; every
// stored-data reader keeps the fixed ceiling `storedCeiling` (decision 5).
export const MAX_DOES_ENTRIES = defineSetting({
  key: 'planning.step.maxDoesEntries',
  owner: 'planning',
  formerly: ['planning-the-work.step.maxDoesEntries'],
  kind: 'integer',
  description:
    "The most entries a release plan step's `does` list may have, the summary included: a " +
    'summary plus 1-3 actions by default. Drives the planner submit schema, its advertised tool ' +
    'schema and the prompt; stored plans are read up to the fixed ceiling.',
  default: RELEASE_PLAN_SUBMIT_CAPS.maxDoesEntries,
  min: 2,
  max: 8,
  storedCeiling: PLAN_STEP_DOES_CEILING,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

// The cross-phase consistency oracle's LLM judge (6.2). Both are read per call
// (`infrastructure/agents/system/plan-adherence-judge.ts`), so a change applies at once.
export const CONSISTENCY_ORACLE_LLM = defineSetting({
  key: 'planning.consistencyOracleLlm',
  owner: 'planning',
  formerly: ['planning-the-work.consistencyOracleLlm'],
  kind: 'boolean',
  description:
    'Whether committing a phase also asks a sampled LLM judge whether the committed diff does ' +
    'what the phase plan said; the deterministic checks run either way. The judge runs Claude ' +
    'Code on the subscription.',
  default: false,
  scopes: ['global'],
  effect: 'live',
  env: 'CONSISTENCY_ORACLE_LLM',
});

export const CONSISTENCY_ORACLE_MODEL = defineSetting({
  key: 'planning.consistencyOracleModel',
  owner: 'planning',
  formerly: ['planning-the-work.consistencyOracleModel'],
  kind: 'string',
  // A model id lands in fixed-width `model` columns (the narrowest is VarChar(100)).
  maxLength: 100,
  description: "The model the consistency oracle's LLM judge runs on.",
  default: DEFAULT_JUDGE_MODEL,
  scopes: ['global'],
  effect: 'live',
  env: 'CONSISTENCY_ORACLE_MODEL',
});
