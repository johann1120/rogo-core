import { describe, expect, it, vi } from 'vitest';
import { mayStartAlone, pauseOn, releaseOn } from '../../../src/dispatch/core/act.js';
import type {
  DispatchChangeRequest,
  DispatchFacts,
} from '../../../src/dispatch/core/facts/facts.js';
import { codeMapVersionOf } from '../../../src/dispatch/core/overlap-score/evidence.js';
import { FakeDispatchStore } from '../../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import { releaseHold } from '../../../src/dispatch/core/release-hold.js';
import { FakeDispatcherControl } from '../../../src/shared/core/ports/__fakes__/FakeDispatcherControl.js';
import { CUSTOMER, dcr, dispatchFacts, NOW, REPO, TREE } from '../../_helpers/dispatch.js';

function candidate(n: number) {
  const cr = dcr(n, {
    started: true,
    station: 'plan_review',
    declared: ['payments'],
    stop: { after: 'release_planner', stoppedAt: NOW.toISOString(), releasedAt: null },
  });
  cr.overlapIdentity = {
    changeRequestId: cr.ref.id,
    designVersion: 'v1',
    baseSha: 'base',
    headSha: `head-${String(n)}`,
  };
  cr.codeMapVersion = codeMapVersionOf(TREE);
  return cr;
}
function facts(crs: DispatchChangeRequest[]): DispatchFacts {
  return dispatchFacts({
    changeRequests: crs,
    repositorySettings: new Map([
      [REPO, { decision: 'degree', stopAfter: 'release_planner', maxImplementing: 3 }],
    ]),
  });
}

describe('degree-mode dispatch acts', () => {
  // prod nexus CR-9: at its stop with its position on the Build step, degree mode never took it.
  it('releases a change request waiting at its stop whose position is on the Build step', async () => {
    const nine = candidate(9);
    nine.ref.station = 'build';
    const input = facts([nine]);
    expect(releaseHold(nine, input)).toBeNull();
    const control = new FakeDispatcherControl();
    const out = await releaseOn(input, null, {
      store: new FakeDispatchStore(() => NOW),
      control,
      byId: 'system:dispatcher',
    });
    expect(out).toMatchObject([{ kind: 'release', outcome: 'done' }]);
  });

  it('starts design despite waiting predecessors and overlap, but never an ended predecessor', () => {
    const draft = dcr(22, { readiness: 'waits', declared: ['payments'] });
    const input = facts([draft, dcr(18, { started: true, declared: ['payments'] })]);
    expect(mayStartAlone(draft, input)).toBe(true);
    draft.readiness = 'ended';
    expect(mayStartAlone(draft, input)).toBe(false);
  });
  it('selects releases one at a time and never starts both conflicting candidates', async () => {
    const a = candidate(18);
    const b = candidate(21);
    // One running elsewhere in the repository: after a's release two run, allowance 1, and b shares
    // a's functional area (a 2) — it waits.
    const running = dcr(30, { started: true, station: 'build', declared: ['catalog'] });
    const input = facts([a, b, running]);
    const control = new FakeDispatcherControl();
    const reread = vi.fn(() => Promise.resolve(input));
    const out = await releaseOn(input, null, {
      store: new FakeDispatchStore(() => NOW),
      control,
      byId: 'system:dispatcher',
      facts: reread,
    });
    expect(out).toHaveLength(1);
    expect(control.releases.map((release) => release.changeRequestId)).toEqual([a.ref.id]);
    expect(reread).toHaveBeenCalledTimes(1);
  });
  it('uses fresh running capacity after each release', async () => {
    const a = candidate(18);
    const b = candidate(21);
    const initial = facts([a, b]);
    const crowded = facts([a, b, ...[30, 31, 32].map((n) => dcr(n, { started: true }))]);
    const control = new FakeDispatcherControl();
    const out = await releaseOn(initial, null, {
      store: new FakeDispatchStore(() => NOW),
      control,
      byId: 'system:dispatcher',
      facts: () => Promise.resolve(crowded),
    });
    expect(out).toHaveLength(1);
  });
  it('resumes its existing pause and creates no new overlap pause', async () => {
    const a = dcr(18, { started: true, declared: ['payments'] });
    const b = dcr(21, { started: true, declared: ['payments'] });
    b.ref.state = 'paused';
    const input = facts([a, b]);
    const store = new FakeDispatchStore(() => NOW);
    await store.recordDispatcherPause({
      customerId: CUSTOMER,
      changeRequestId: b.ref.id,
      waitsFor: [a.ref.id],
    });
    const control = new FakeDispatcherControl();
    await pauseOn(input, null, { store, control, byId: 'system:dispatcher' });
    expect(control.sent).toEqual([
      { signal: 'resume', changeRequestId: b.ref.id, by: 'system:dispatcher' },
    ]);
    expect(await store.dispatcherPauses(CUSTOMER)).toEqual([]);
  });
  it('never waits for a score; shows failed-predecessor waits rather than a release', () => {
    const a = candidate(18);
    const b = candidate(21);
    b.ref.station = 'build';
    expect(releaseHold(a, facts([a, b]))).toBeNull();
    a.predecessorEnded = true;
    expect(releaseHold(a, facts([a]))?.held).toBe('predecessor_ended');
  });
});
