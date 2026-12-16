// The fixture level (design-levels-adoption 1.4): a test-only doer/reviewer pair added to the
// framework by declaration, two adapters and one check — and nothing else. Its doer is
// `fixture_doer`, one `fixture_review_l<n>` per assurance level reviews it, its items trace to the
// architect's ids, and its delivery is held to `fixture.trace` (`check.ts`).

import { DOCUMENT_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import type { LevelDefinition } from '../../../src/change-requests/core/doer-reviewer/level.js';

export const fixtureLevel: LevelDefinition = {
  completion: DOCUMENT_COMPLETION,
  id: 'fixture',
  doer: 'fixture_doer',
  reviewers: {
    1: ['fixture_review_l1'],
    2: ['fixture_review_l2'],
    3: ['fixture_review_l3'],
  },
  parent: 'architect',
  checks: ['fixture.trace'],
  noteDownTo: null,
  stage: 'design',
};
