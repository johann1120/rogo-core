// `prisma/seed.ts` writes `activitySeedRows()` into the Activity table (its `ACTIVITIES`); the
// integration harness seeds its fake store from its own `SEEDED_ACTIVITIES`. Nothing else ties the
// two together, so a type the seed gains and the harness never hears of would go unnoticed by every
// int spec. This pins the seed's count (the e2e `activities` spec's literal 43, read off the live
// database) and the exact set of seeded types the harness lacks.
import { describe, expect, it } from 'vitest';

import { activitySeedRows } from '../../../src/change-requests/core/activities/activity-types.js';
import { SEEDED_ACTIVITIES } from '../../integration/_setup.js';

const byName = (a: string, b: string) => a.localeCompare(b);

describe("prisma/seed.ts's activities against the integration harness's", () => {
  const seeded = activitySeedRows().map((row) => row.activityType);

  it('seeds 48 activity rows, each type once', () => {
    expect(seeded).toHaveLength(48);
    expect(new Set(seeded).size).toBe(48);
  });

  it('the harness carries every seeded type but the seven named here', () => {
    const harness = new Set<string>(SEEDED_ACTIVITIES);
    // Seeded types no int spec reaches through the harness's store. A new seeded type lands in
    // this list (and fails here) until the harness's `SEEDED_ACTIVITIES` gains it too.
    expect(seeded.filter((type) => !harness.has(type)).toSorted(byName)).toEqual(
      [
        'ask',
        'claim_verifier',
        'cr_assist',
        'development_resolver_l1',
        'intake_needs',
        'refutation',
        'repository_question',
      ].toSorted(byName),
    );
  });

  it('every live seeded type is in the harness, apart from `ask`, `claim_verifier` , `intake_needs` and `repository_question`', () => {
    const harness = new Set<string>(SEEDED_ACTIVITIES);
    const liveMissing = activitySeedRows()
      .filter((row) => row.live && !harness.has(row.activityType))
      .map((row) => row.activityType)
      .toSorted(byName);
    expect(liveMissing).toEqual(['ask', 'claim_verifier', 'intake_needs', 'repository_question']);
  });
});
