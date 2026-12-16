import { describe, expect, it } from 'vitest';
import { shadowOf } from '../../../src/dispatch/core/decide/shadow.js';
import { codeMapVersionOf } from '../../../src/dispatch/core/overlap-score/evidence.js';
import { dcr, dispatchFacts, NOW, REPO, TREE } from '../../_helpers/dispatch.js';

function incident() {
  const done = dcr(16, { started: true, station: 'final_review' });
  done.ref.state = 'yours';
  const stop = {
    after: 'release_planner' as const,
    stoppedAt: NOW.toISOString(),
    releasedAt: null,
  };
  const a = dcr(21, { started: true, station: 'plan_review', stop });
  const b = dcr(18, { started: true, station: 'plan_review', stop });
  const work = [done, a, b];
  for (const cr of work) {
    cr.overlapIdentity = {
      changeRequestId: cr.ref.id,
      designVersion: 'v1',
      headSha: 'head',
      baseSha: 'base',
    };
    cr.codeMapVersion = codeMapVersionOf(TREE);
  }
  return {
    a,
    b,
    facts: dispatchFacts({
      changeRequests: work,
      repositorySettings: new Map([
        [REPO, { decision: 'shadow', stopAfter: 'release_planner', maxImplementing: 3 }],
      ]),
    }),
  };
}

// Change request ids in text order.
const byId = (x: string, y: string) => x.localeCompare(y);

describe('shadow release comparison', () => {
  it('records the incident as two proposed releases while legacy releases none', () => {
    const { facts, a, b } = incident();
    const comparison = shadowOf(facts, []);
    expect(comparison.proposed.map((release) => release.changeRequestId).toSorted(byId)).toEqual(
      [a.ref.id, b.ref.id].toSorted(byId),
    );
    expect(comparison.actual).toEqual([]);
    expect(comparison.differences).toHaveLength(2);
  });
  it('never mutates facts or calls a control while simulating', () => {
    const { facts } = incident();
    const before = structuredClone(facts);
    shadowOf(facts, []);
    expect(facts).toEqual(before);
  });
});
