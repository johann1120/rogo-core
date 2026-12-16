// The design review's high-level design (_plans/high-level-design/plan.md, 8.1):
// `highLevelDesignOf` picks, from the revision under review, `highLevel` and the
// parent fields its views draw from — never `highLevel` alone, because views name
// components only by key. A design recorded before the high-level design existed
// has none, and the surface shows no button. The picked shape and the null are
// test/integration/design-review.int.spec.ts's (GET state); this file holds the loose rows.

import { describe, expect, it } from 'vitest';

import { highLevelDesignOf } from '../../../src/change-requests/core/design-review/review-state.js';

describe('highLevelDesignOf', () => {
  it('omits optional fields an old or loose component lacks, and skips unnamed ones', () => {
    const picked = highLevelDesignOf({
      highLevel: { headline: 'x' },
      components: [{ name: 'Old card', change: 'new' }, { change: 'new' }, 'junk'],
      decisions: [{ title: 'Only a title' }, {}],
      risks: [{ risk: 'With a mitigation', mitigation: 'Watch it' }, { mitigation: 'orphan' }],
    });
    expect(picked).toEqual({
      highLevel: { headline: 'x' },
      components: [{ name: 'Old card', change: 'new' }],
      goals: [],
      nonGoals: [],
      decisions: [{ title: 'Only a title', decision: '' }],
      risks: [{ risk: 'With a mitigation', mitigation: 'Watch it' }],
    });
  });
});
