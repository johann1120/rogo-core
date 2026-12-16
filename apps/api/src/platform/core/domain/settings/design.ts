// Settings owned by the `design` functional area (decision 8: one file per level-2
// functional area, named by its id). Collected by `index.ts`.

import { DESIGN_NARRATIVE_CEILING, SOLUTION_DESIGN_SUBMIT_CAPS } from '@rogo/api-schemas';

import { defineSetting } from './setting.js';

// The design's `approach.narrative` was held to a fixed 12 000 characters, and a big design was
// refused for it and cut down to fit. The setting drives what is submitted; every stored-data
// reader keeps the fixed ceiling `storedCeiling` (decision 5).
export const MAX_NARRATIVE_CHARS = defineSetting({
  key: 'design.maxNarrativeChars',
  owner: 'design',
  kind: 'integer',
  description:
    "The most characters a solution design's `approach.narrative` may have (default 240 000). " +
    'Drives the submit_design schema, its advertised tool schema and the prompt; stored designs ' +
    'are read up to the fixed ceiling. Frozen when a change request starts.',
  default: SOLUTION_DESIGN_SUBMIT_CAPS.maxNarrativeChars,
  min: 1000,
  max: DESIGN_NARRATIVE_CEILING,
  storedCeiling: DESIGN_NARRATIVE_CEILING,
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});
