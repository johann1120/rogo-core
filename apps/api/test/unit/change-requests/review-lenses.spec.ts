// The design review's concern lenses as past records name them
// (obligation-list-review-and-scoped-revision 5.1). No gate runs a lens now; a reader of a past CR
// still asks which lens a record's activity type reviewed for (`run-audit/checks/coverage.ts`).

import { describe, expect, it } from 'vitest';

import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { CONCERN_LENSES, lensOf } from '../../../src/change-requests/core/domain/review-lenses.js';

describe('lensOf', () => {
  it('names the lens each retired lens type reviewed for', () => {
    expect(lensOf('design_review_cost')).toBe('cost');
    expect(lensOf('design_review_security')).toBe('security');
    expect(lensOf('design_review_ops')).toBe('ops');
  });

  it('is null for every other validator, the level reviewers included', () => {
    for (const type of ['design_review_l1', 'design_review_l2', 'design_review_l3']) {
      expect(lensOf(type)).toBeNull();
    }
    expect(lensOf('code_review_l3')).toBeNull();
    expect(lensOf('')).toBeNull();
  });

  it('every lens names a dead activity type its past records still read through design review', () => {
    expect(CONCERN_LENSES).toEqual(['cost', 'security', 'ops']);
    for (const type of ['design_review_cost', 'design_review_security', 'design_review_ops']) {
      const definition = activityTypeDefinition(type);
      expect(definition?.live, type).toBe(false);
      expect(definition?.structuredContract, type).toBe('design_review@1');
    }
  });
});
