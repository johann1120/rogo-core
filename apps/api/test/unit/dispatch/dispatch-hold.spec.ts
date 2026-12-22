// The overlap hold (_plans/functional-areas/functional-area-hierarchy.md, Phase 5: 1.7–1.10,
// 5.1–5.2), rule by rule: `hold.ts` decides it once, and the Dispatcher's start (`mayStartAlone`,
// `actOn`), its pause (`pauseOn`) and its report read it. `dispatch-baseline.spec.ts` pins what
// the hold changed in the Phase 0 baseline.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  nameHostMerges,
  pullRequestOf,
} from '../../../src/change-requests/core/pipeline/in-flight/host-merges.js';
import { pullRequestNamedBy } from '../../../src/change-requests/infrastructure/git/GitBaseMoves.js';
import { type ActDeps, actOn, mayStartAlone, pauseOn } from '../../../src/dispatch/core/act.js';
import { personMayStart } from '../../../src/dispatch/core/admission.js';
import type { StartedWork } from '../../../src/dispatch/core/facts/facts.js';
import { isCrossCutting } from '../../../src/dispatch/core/facts/meet.js';
import {
  declaredKeyOf,
  holdIn,
  holdOf,
  metOf,
  pausesOf,
  startedLater,
} from '../../../src/dispatch/core/overlap/hold.js';
import { runningWork } from '../../../src/dispatch/core/overlap/work.js';
import { FakeDispatchStore } from '../../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import type { ControlSent } from '../../../src/dispatch/core/ports/DispatcherControl.port.js';
import type { StoredPermission } from '../../../src/dispatch/core/ports/DispatchStore.port.js';
import { reportOf } from '../../../src/dispatch/core/report.js';
import type { AreaTree } from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { DISPATCHER } from '../../../src/shared/core/domain/actor.js';
import { AlreadyStartedError } from '../../../src/shared/core/domain/errors.js';
import {
  areaTree,
  CUSTOMER,
  crId,
  dcr,
  dispatchFacts,
  NOW,
  REPO,
  REPO_B,
  wiId,
} from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

// payments ⊃ refunds ⊃ chargebacks, payments ⊃ payouts; ledger beside it; shared cuts across with
// config under it; `returns` was split into refunds and payouts (`formerly`).
const TREE: AreaTree = {
  ...areaTree([
    { id: 'payments' },
    { id: 'refunds', parent: 'payments', formerly: ['returns'] },
    { id: 'chargebacks', parent: 'refunds' },
    { id: 'payouts', parent: 'payments', formerly: ['returns'] },
    { id: 'ledger', formerly: ['books'] },
    { id: 'shared', crossCutting: true },
    { id: 'config', parent: 'shared' },
  ]),
};
const TREE_B = areaTree([{ id: 'billing' }, { id: 'tax' }]);
const TREES = new Map([
  [REPO, TREE],
  [REPO_B, TREE_B],
]);
const MONEY = {
  id: '00000000-0000-4000-8000-00000000ca01',
  name: 'Money',
  members: [
    { repositoryId: REPO, functionalAreaId: 'payments' },
    { repositoryId: REPO_B, functionalAreaId: 'billing' },
  ],
};

function started(n: number, over: Partial<StartedWork> = {}): StartedWork {
  return {
    id: crId(n),
    repositoryId: REPO,
    declared: [],
    changed: [],
    startedAt: `2026-09-29T0${String(n % 10)}:00:00.000Z`,
    claimed: false,
    ...over,
  };
}

// A permission as granted: the later one's declared functional areas, the earlier one's, and
// where the two met then (the later one's ids).
function permission(
  earlier: number,
  later: number,
  declared: string[],
  earlierDeclared: string[],
  met: string[],
): StoredPermission {
  return {
    id: `00000000-0000-4000-8000-00000000b${String(earlier).padStart(2, '0')}${String(later).padStart(1, '0')}`,
    customerId: CUSTOMER,
    repositoryId: REPO,
    earlierChangeRequestId: crId(earlier),
    laterChangeRequestId: crId(later),
    declaredAtGrant: declared,
    earlierDeclaredAtGrant: earlierDeclared,
    metAtGrant: met,
    grantedBy: 'auth0|ops',
    grantedAt: NOW,
    revokedBy: null,
    revokedAt: null,
  };
}

// Started work that changed files in one functional area, beyond the hub files.
function changedIn(n: number, functionalAreaId: string): StartedWork {
  return started(n, { changed: [{ functionalAreaId, viaHubsOnly: false }] });
}

const world = { trees: TREES, capabilities: [MONEY], permissions: [] as StoredPermission[] };

function holdFor(declared: string[], work: StartedWork[], over: Partial<typeof world> = {}) {
  return holdOf({
    ...world,
    ...over,
    candidate: { id: crId(99), repositoryId: REPO, declared },
    started: work,
  });
}

describe('holdOf — when a change request waits for started work', () => {
  it.each([
    ['the same functional area', 'payments', 'payments', true],
    ['one under it', 'payments', 'refunds', true],
    ['two levels under it', 'chargebacks', 'payments', true],
    ['two levels above it', 'payments', 'chargebacks', true],
    ['siblings', 'refunds', 'payouts', false],
    ['top-level siblings', 'payments', 'ledger', false],
  ] as const)('meets %s', (_label, mine, theirs, holds) => {
    const hold = holdFor([mine], [started(1, { declared: [theirs] })]);
    expect(hold).toEqual(
      holds
        ? {
            held: true,
            reason: 'overlap',
            waitsFor: [{ changeRequestId: crId(1), functionalAreas: [mine] }],
          }
        : { held: false, reason: null, waitsFor: [] },
    );
  });

  it('lists every blocker, each with where it meets, in the order of the started work', () => {
    const hold = holdFor(
      ['refunds', 'ledger'],
      [
        started(1, { declared: ['payments'] }),
        started(2, { declared: ['tax'] }),
        started(3, { changed: [{ functionalAreaId: 'ledger', viaHubsOnly: false }] }),
        started(4, { declared: ['chargebacks', 'ledger'] }),
      ],
    );
    expect(hold.waitsFor).toEqual([
      { changeRequestId: crId(1), functionalAreas: ['refunds'] },
      { changeRequestId: crId(3), functionalAreas: ['ledger'] },
      { changeRequestId: crId(4), functionalAreas: ['refunds', 'ledger'] },
    ]);
  });

  it('different repositories remain apart even when a capability joins their areas', () => {
    const books = started(1, { repositoryId: REPO_B, declared: ['billing'] });
    expect(holdFor(['refunds'], [books]).waitsFor).toEqual([]);
    expect(holdFor(['refunds'], [books], { capabilities: [] }).held).toBe(false);
    expect(holdFor(['ledger'], [books]).held).toBe(false);
  });

  it('holds nothing through a cross-cutting functional area or one under it: report-only', () => {
    expect(isCrossCutting(TREE, 'shared')).toBe(true);
    expect(isCrossCutting(TREE, 'config')).toBe(true);
    expect(isCrossCutting(TREE, 'payments')).toBe(false);
    expect(holdFor(['shared'], [started(1, { declared: ['shared'] })]).held).toBe(false);
    expect(holdFor(['config'], [started(1, { declared: ['config'] })]).held).toBe(false);
    expect(
      holdFor(['config', 'refunds'], [started(1, { declared: ['config', 'payments'] })]).waitsFor,
    ).toEqual([{ changeRequestId: crId(1), functionalAreas: ['refunds'] }]);
  });

  it('meets two changes in a parent and its child, never in two siblings', () => {
    const parentFiles = changedIn(1, 'payments');
    const refundFiles = changedIn(2, 'refunds');
    const payoutFiles = changedIn(3, 'payouts');
    expect(metOf(world, parentFiles, refundFiles)).toEqual(['refunds']);
    expect(metOf(world, refundFiles, payoutFiles)).toEqual([]);
    expect(metOf(world, changedIn(4, 'config'), changedIn(5, 'config'))).toEqual([]);
  });

  it('holds nothing through a functional area that started work reached only through hub files', () => {
    const hubs = started(1, { changed: [{ functionalAreaId: 'payments', viaHubsOnly: true }] });
    expect(holdFor(['refunds'], [hubs]).held).toBe(false);
    const beyond = started(1, { changed: [{ functionalAreaId: 'payments', viaHubsOnly: false }] });
    expect(holdFor(['refunds'], [beyond]).held).toBe(true);
  });

  it('reads a former id as what it became, on either side, a split as all of its parts', () => {
    // `returns` became refunds and payouts.
    expect(holdFor(['returns'], [started(1, { declared: ['chargebacks'] })]).waitsFor).toEqual([
      { changeRequestId: crId(1), functionalAreas: ['returns'] },
    ]);
    expect(holdFor(['payouts'], [started(1, { declared: ['returns'] })]).held).toBe(true);
    expect(holdFor(['books'], [started(1, { declared: ['ledger'] })]).held).toBe(true);
    expect(holdFor(['books'], [started(1, { declared: ['payments'] })]).held).toBe(false);
  });

  it('is removed by a live permission for the pair while the later one keeps the scope it was granted on', () => {
    const blocker = started(1, { declared: ['payments'] });
    const allowed = [permission(1, 99, ['refunds'], ['payments'], ['refunds'])];
    expect(holdFor(['refunds'], [blocker], { permissions: allowed }).held).toBe(false);
    // Lapsed: the later one's declared functional areas changed since.
    expect(holdFor(['refunds', 'ledger'], [blocker], { permissions: allowed }).held).toBe(true);
    // The other way round is another pair.
    expect(
      holdFor(['refunds'], [blocker], {
        permissions: [permission(99, 1, ['payments'], ['refunds'], ['payments'])],
      }).held,
    ).toBe(true);
    // It frees only its pair: another blocker still holds.
    const other = started(2, { declared: ['refunds'] });
    expect(holdFor(['refunds'], [blocker, other], { permissions: allowed }).waitsFor).toEqual([
      { changeRequestId: crId(2), functionalAreas: ['refunds'] },
    ]);
  });

  it('keys a permission on the declared functional areas as they are now: resolved, each once, sorted', () => {
    expect(declaredKeyOf(TREE, ['returns', 'ledger', 'refunds'])).toEqual([
      'ledger',
      'payouts',
      'refunds',
    ]);
    // A former id the permission was granted on resolves to the same key.
    const blocker = started(1, { declared: ['payments'] });
    expect(
      holdFor(['returns'], [blocker], {
        permissions: [permission(1, 99, ['payouts', 'refunds'], ['payments'], ['returns'])],
      }).held,
    ).toBe(false);
  });

  it('lapses when the earlier one’s declared functional areas change since the grant', () => {
    const allowed = [permission(1, 99, ['refunds'], ['payments'], ['refunds'])];
    expect(
      holdFor(['refunds'], [started(1, { declared: ['payments'] })], { permissions: allowed }).held,
    ).toBe(false);
    // The earlier one now declares more: what the person saw no longer holds.
    expect(
      holdFor(['refunds'], [started(1, { declared: ['payments', 'ledger'] })], {
        permissions: allowed,
      }),
    ).toEqual({
      held: true,
      reason: 'overlap',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['refunds'] }],
    });
    // Read as they are now: a former id the earlier one recorded is the same scope.
    expect(
      holdFor(['refunds'], [started(1, { declared: ['books', 'payments'] })], {
        permissions: [permission(1, 99, ['refunds'], ['ledger', 'payments'], ['refunds'])],
      }).held,
    ).toBe(false);
  });

  it('lapses when a hierarchy change makes new pairs meet, and stands while they meet only where they met', () => {
    // Granted while CR-99's ledger was beside CR-1's payments: they met at refunds alone.
    const allowed = [permission(1, 99, ['ledger', 'refunds'], ['payments'], ['refunds'])];
    const blocker = started(1, { declared: ['payments'] });
    expect(holdFor(['refunds', 'ledger'], [blocker], { permissions: allowed }).held).toBe(false);
    // Ledger moves under payments: the two meet at ledger too, which the person never saw.
    const moved: AreaTree = {
      ...areaTree([
        { id: 'payments' },
        { id: 'refunds', parent: 'payments' },
        { id: 'ledger', parent: 'payments' },
      ]),
    };
    expect(
      holdFor(['refunds', 'ledger'], [blocker], {
        permissions: allowed,
        trees: new Map([[REPO, moved]]),
      }),
    ).toEqual({
      held: true,
      reason: 'overlap',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['refunds', 'ledger'] }],
    });
    // Further work by the earlier one that reaches a new pair lapses it the same way.
    const reached = started(1, {
      declared: ['payments'],
      changed: [{ functionalAreaId: 'ledger', viaHubsOnly: false }],
    });
    expect(holdFor(['refunds', 'ledger'], [reached], { permissions: allowed }).held).toBe(true);
    // Meeting at fewer places than at the grant is still inside it.
    const narrower = [permission(1, 99, ['refunds'], ['payments'], ['refunds', 'payouts'])];
    expect(holdFor(['refunds'], [blocker], { permissions: narrower }).held).toBe(false);
  });

  it('stands across a renaming of the code map: the ids the grant recorded are read as they are now', () => {
    // Granted under the old map, every id as it was then.
    const allowed = [permission(1, 99, ['ledger', 'returns'], ['books'], ['returns'])];
    const blocker = started(1, { declared: ['books'] });
    const before: AreaTree = {
      ...areaTree([{ id: 'books' }, { id: 'returns', parent: 'books' }, { id: 'ledger' }]),
    };
    expect(
      holdFor(['returns', 'ledger'], [blocker], {
        permissions: allowed,
        trees: new Map([[REPO, before]]),
      }).held,
    ).toBe(false);
    // The map renames books to accounts and splits returns into refunds and payouts, under it:
    // both sides' stored ids resolve through `formerly`, the pair meets where it met, and the
    // grant stands.
    const renamed: AreaTree = {
      ...areaTree([
        { id: 'accounts', formerly: ['books'] },
        { id: 'refunds', parent: 'accounts', formerly: ['returns'] },
        { id: 'payouts', parent: 'accounts', formerly: ['returns'] },
        { id: 'ledger' },
      ]),
    };
    const after = { permissions: allowed, trees: new Map([[REPO, renamed]]) };
    expect(holdFor(['returns', 'ledger'], [blocker], after).held).toBe(false);
    // The same declared areas written with the new ids are the same scope.
    expect(
      holdFor(['refunds', 'payouts', 'ledger'], [started(1, { declared: ['accounts'] })], after)
        .held,
    ).toBe(false);
    // A real change of scope still lapses it: the later one reaches no further, but declares less.
    expect(holdFor(['refunds', 'ledger'], [blocker], after).held).toBe(true);
  });

  it('holds every start against a code map that cannot be trusted, and still lists its blockers', () => {
    const broken = new Map([[REPO, { ...TREE, invalid: true }]]);
    expect(holdFor(['ledger'], [], { trees: broken })).toEqual({
      held: true,
      reason: 'code_map_invalid',
      waitsFor: [],
    });
    expect(
      holdFor(['refunds'], [started(1, { declared: ['payments'] })], { trees: broken }),
    ).toEqual({
      held: true,
      reason: 'code_map_invalid',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['refunds'] }],
    });
  });

  it('never waits for itself', () => {
    expect(holdFor(['payments'], [started(99, { declared: ['payments'] })]).held).toBe(false);
  });

  // _plans/mvp-rework/10-cr-orchestration.md, "Designed areas": where a detailed design lands
  // holds like a declaration, on either side.
  it('holds by where a detailed design lands, on either side', () => {
    // Started work whose design lands in refunds holds a draft declaring payments.
    expect(
      holdFor(['payments'], [started(1, { declared: ['ledger'], designed: ['refunds'] })]),
    ).toEqual({
      held: true,
      reason: 'overlap',
      waitsFor: [{ changeRequestId: crId(1), functionalAreas: ['payments'] }],
    });
    // A candidate whose own design lands in chargebacks waits for started work in refunds.
    const hold = holdOf({
      ...world,
      candidate: {
        id: crId(99),
        repositoryId: REPO,
        declared: ['ledger'],
        designed: ['chargebacks'],
      },
      started: [started(1, { declared: ['refunds'] })],
    });
    expect(hold.waitsFor).toEqual([{ changeRequestId: crId(1), functionalAreas: ['chargebacks'] }]);
    // A designed area that is cross-cutting holds nothing.
    expect(holdFor(['payments'], [started(1, { declared: [], designed: ['config'] })]).held).toBe(
      false,
    );
  });

  it('a permission granted before the design lapses once the design widens where the pair meets', () => {
    // Granted when the two met in refunds only.
    const granted = permission(1, 99, ['refunds'], ['refunds'], ['refunds']);
    const earlier = started(1, { declared: ['refunds'] });
    expect(
      holdOf({
        ...world,
        permissions: [granted],
        candidate: { id: crId(99), repositoryId: REPO, declared: ['refunds'] },
        started: [earlier],
      }).held,
    ).toBe(false);
    // The later one's detailed design lands in payouts as well — the earlier one's design too:
    // they meet there now, which the person never saw.
    const widened = holdOf({
      ...world,
      permissions: [granted],
      candidate: { id: crId(99), repositoryId: REPO, declared: ['refunds'], designed: ['payouts'] },
      started: [{ ...earlier, designed: ['payouts'] }],
    });
    expect(widened.held).toBe(true);
    expect(widened.waitsFor).toEqual([
      { changeRequestId: crId(1), functionalAreas: ['refunds', 'payouts'] },
    ]);
  });

  it('a permission granted on a meet only a design made stands while the meet does not widen', () => {
    const earlier = started(1, { declared: ['ledger'], designed: ['refunds'] });
    const candidate = { id: crId(99), repositoryId: REPO, declared: ['payments'] };
    // Where they meet is the later one's payments against the earlier one's designed refunds.
    expect(metOf(world, earlier, candidate)).toEqual(['payments']);
    const granted = permission(1, 99, ['payments'], ['ledger'], metOf(world, earlier, candidate));
    expect(holdOf({ ...world, permissions: [granted], candidate, started: [earlier] }).held).toBe(
      false,
    );
  });
});

describe('holdIn — the started work in the Dispatcher’s facts', () => {
  it('counts implementation and completed-unmerged work, while a claimed design holds nothing; one work item is no exemption', () => {
    const draft = dcr(1, { declared: ['refunds'], workItemId: wiId(1) });
    const sameItem = dcr(2, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const claimed = dcr(3, { claimed: true, declared: ['refunds'], workItemId: wiId(3) });
    const otherDraft = dcr(4, { declared: ['payments'], workItemId: wiId(4) });
    const completed = dcr(5, { started: true, declared: ['chargebacks'], workItemId: wiId(5) });
    const facts = dispatchFacts({
      trees: TREES,
      changeRequests: [draft, sameItem, claimed, otherDraft],
      unmerged: [completed],
    });
    expect(holdIn(facts, draft).waitsFor.map((w) => w.changeRequestId)).toEqual([crId(2), crId(5)]);
    // A claimed draft is started work and has no turn: the Dispatcher never tries it.
    expect(claimed.readiness).toBeNull();
    expect(mayStartAlone(claimed, facts)).toBe(false);
    expect(mayStartAlone(draft, facts)).toBe(false);
  });

  // _plans/mvp-rework/10-cr-orchestration.md, "Implementing work": one started with a stop point
  // and not released designs — it holds nothing and pauses nothing; released, it implements.
  it('designing work holds nothing and is never paused; released, it is implementing work', () => {
    const draft = dcr(1, { declared: ['refunds'] });
    const stop = { after: 'detailed_design' as const, stoppedAt: null, releasedAt: null };
    const designing = dcr(2, { started: true, station: 'design', declared: ['payments'], stop });
    const waiting = dcr(3, {
      started: true,
      station: 'design_review',
      declared: ['refunds'],
      stop: { ...stop, stoppedAt: '2026-10-18T10:00:00.000Z' },
    });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [draft, designing, waiting] });
    expect(holdIn(facts, draft).held).toBe(false);
    expect(runningWork(facts)).toEqual([]);
    expect(pausesOf(facts, runningWork(facts))).toEqual([]);
    const released = dcr(2, {
      started: true,
      declared: ['payments'],
      stop: { ...stop, releasedAt: '2026-10-18T11:00:00.000Z' },
    });
    const after = dispatchFacts({ trees: TREES, changeRequests: [draft, released] });
    expect(holdIn(after, draft).waitsFor.map((w) => w.changeRequestId)).toEqual([crId(2)]);
    expect(runningWork(after).map((w) => [w.id, w.releasedAt])).toEqual([
      [crId(2), '2026-10-18T11:00:00.000Z'],
    ]);
  });

  it('a start made earlier in the pass is started work too', () => {
    const a = dcr(1, { declared: ['payments'] });
    const b = dcr(2, { declared: ['refunds'] });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [a, b] });
    expect(holdIn(facts, b).held).toBe(false);
    expect(
      holdIn(facts, b, [{ ...started(1, { declared: ['payments'] }), claimed: true }]).held,
    ).toBe(true);
  });
});

describe('pausesOf — overlap that appears mid-run (1.10)', () => {
  it('pauses the later-started of two running ones that meet, naming each earlier one', () => {
    const early = started(1, { declared: ['payments'] });
    const middle = started(2, { declared: ['ledger'] });
    const late = started(3, {
      declared: ['ledger'],
      changed: [{ functionalAreaId: 'refunds', viaHubsOnly: false }],
    });
    expect(pausesOf(world, [early, middle, late])).toEqual([
      {
        changeRequestId: crId(3),
        waitsFor: [
          { changeRequestId: crId(1), functionalAreas: ['refunds'] },
          { changeRequestId: crId(2), functionalAreas: ['ledger'] },
        ],
      },
    ]);
  });

  it('pauses nothing through hub files, cross-cutting ones, or a pair let run together either way round', () => {
    const early = started(1, { declared: ['payments'] });
    const hub = started(2, { changed: [{ functionalAreaId: 'refunds', viaHubsOnly: true }] });
    const shared = started(3, { declared: ['config'] });
    const sharedToo = started(4, { declared: ['config'] });
    expect(pausesOf(world, [early, hub, shared, sharedToo])).toEqual([]);
    const late = started(5, { declared: ['refunds'] });
    expect(
      pausesOf(
        { ...world, permissions: [permission(1, 5, ['refunds'], ['payments'], ['refunds'])] },
        [early, late],
      ),
    ).toEqual([]);
    expect(
      pausesOf(
        { ...world, permissions: [permission(5, 1, ['payments'], ['refunds'], ['payments'])] },
        [early, late],
      ),
    ).toEqual([]);
    // Lapsed: the later one of the grant declares more now.
    expect(
      pausesOf(
        { ...world, permissions: [permission(1, 5, ['ledger'], ['payments'], ['refunds'])] },
        [early, late],
      ),
    ).toHaveLength(1);
  });

  it('reads a claimed start as the latest, an unrecorded start as the earliest, and breaks a tie by id', () => {
    const recorded = started(1);
    expect(startedLater({ ...started(2), claimed: true }, recorded)).toBe(true);
    expect(startedLater({ ...started(2), startedAt: null }, recorded)).toBe(false);
    expect(startedLater(started(2, { startedAt: null }), started(3, { startedAt: null }))).toBe(
      false,
    );
    expect(startedLater(started(3, { startedAt: null }), started(2, { startedAt: null }))).toBe(
      true,
    );
  });

  it('only running work can be paused: not a claimed draft', () => {
    const facts = dispatchFacts({
      changeRequests: [
        dcr(1, { started: true }),
        dcr(2, { claimed: true }),
        dcr(3, { declared: ['payments'] }),
      ],
    });
    expect(runningWork(facts).map((w) => w.id)).toEqual([crId(1)]);
  });
});

describe('actOn and pauseOn — what the Dispatcher does about the hold', () => {
  let store: FakeDispatchStore;
  let startLinked: ReturnType<typeof vi.fn<ActDeps['starter']['startLinked']>>;
  const deps = (): ActDeps => ({
    store,
    starter: { startLinked },
    by: DISPATCHER,
    byId: 'system:dispatcher',
    maxStartsPerHour: 10,
  });

  beforeEach(() => {
    store = new FakeDispatchStore(() => NOW);
    startLinked = vi.fn<ActDeps['starter']['startLinked']>((id) =>
      Promise.resolve({ workflowId: `cr-${id}`, correlationId: 'corr' }),
    );
  });

  it('starts one of two drafts that overlap each other in one pass, and logs no refusal for the other', async () => {
    const first = dcr(1, { declared: ['payments'], readySince: '2026-09-29T08:00:00.000Z' });
    const second = dcr(2, { declared: ['refunds'], readySince: '2026-09-29T09:00:00.000Z' });
    const outcomes = await actOn(
      dispatchFacts({ trees: TREES, changeRequests: [second, first] }),
      null,
      deps(),
      EVERYONE,
    );
    expect(outcomes.map((o) => [o.kind, o.changeRequestId, o.outcome])).toEqual([
      ['start', crId(1), 'done'],
    ]);
    expect(store.actions).toHaveLength(1);
  });

  it('a start someone else made first holds the next draft that meets it; one that failed does not', async () => {
    const first = dcr(1, { declared: ['payments'], readySince: '2026-09-29T07:00:00.000Z' });
    const second = dcr(2, { declared: ['refunds'], readySince: '2026-09-29T08:00:00.000Z' });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [first, second] });
    startLinked.mockImplementationOnce((id) => Promise.reject(new AlreadyStartedError(id)));
    expect(
      (await actOn(facts, null, deps(), EVERYONE)).map((o) => [o.changeRequestId, o.outcome]),
    ).toEqual([[crId(1), 'refused']]);
    startLinked.mockImplementationOnce(() => Promise.reject(new Error('Temporal is down')));
    expect(
      (await actOn(facts, null, deps(), EVERYONE)).map((o) => [o.changeRequestId, o.outcome]),
    ).toEqual([
      [crId(1), 'failed'],
      [crId(2), 'done'],
    ]);
  });

  it('never starts a draft blocked by two running change requests, until neither holds it', async () => {
    const one = dcr(1, { started: true, declared: ['payments'] });
    const two = dcr(2, { started: true, changed: { chargebacks: 2 } });
    const draft = dcr(3, { declared: ['refunds'] });
    const blocked = dispatchFacts({ trees: TREES, changeRequests: [one, two, draft] });
    expect(holdIn(blocked, draft).waitsFor.map((w) => w.changeRequestId)).toEqual([
      crId(1),
      crId(2),
    ]);
    expect(await actOn(blocked, null, deps(), EVERYONE)).toEqual([]);
    // One lets it run beside it: the other still holds it.
    const halfway = {
      ...blocked,
      permissions: [permission(1, 3, ['refunds'], ['payments'], ['refunds'])],
    };
    expect(await actOn(halfway, null, deps(), EVERYONE)).toEqual([]);
    const both = {
      ...blocked,
      permissions: [
        permission(1, 3, ['refunds'], ['payments'], ['refunds']),
        permission(2, 3, ['refunds'], [], ['refunds']),
      ],
    };
    expect((await actOn(both, null, deps(), EVERYONE)).map((o) => o.changeRequestId)).toEqual([
      crId(3),
    ]);
  });

  it('a completed predecessor whose merge is not seen still holds the draft after it', async () => {
    const predecessor = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const after = dcr(2, { declared: ['payments'], workItemId: wiId(1), predecessors: [crId(1)] });
    const waiting = dispatchFacts({
      trees: TREES,
      changeRequests: [after],
      unmerged: [predecessor],
    });
    expect(mayStartAlone(after, waiting)).toBe(false);
    expect(await actOn(waiting, null, deps(), EVERYONE)).toEqual([]);
    // Its merge seen, it is no longer started work: the draft starts.
    const released = dispatchFacts({ trees: TREES, changeRequests: [after] });
    expect((await actOn(released, null, deps(), EVERYONE)).map((o) => o.changeRequestId)).toEqual([
      crId(2),
    ]);
  });

  it('pauses the later-started of two that came to overlap, records it, and resumes only its own once the other is not started work', async () => {
    const sent: [string, string][] = [];
    let answer: ControlSent = { sent: true };
    const control = {
      pause: (id: string) => {
        sent.push(['pause', id]);
        return Promise.resolve(answer);
      },
      resume: (id: string) => {
        sent.push(['resume', id]);
        return Promise.resolve(answer);
      },
    };
    const pauseDeps = { store, control, byId: 'system:dispatcher' };
    const early = dcr(1, {
      started: true,
      declared: ['payments'],
      basis: { startedAt: '2026-09-29T08:00:00.000Z' },
    });
    const late = dcr(2, {
      started: true,
      declared: ['refunds'],
      basis: { startedAt: '2026-09-29T09:00:00.000Z' },
    });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [early, late] });

    // Switched off, it does nothing: the report suggests it.
    expect(await pauseOn(facts, 'switched_off', pauseDeps)).toEqual([]);
    expect(await pauseOn(facts, null, pauseDeps)).toEqual([
      { kind: 'pause', changeRequestId: crId(2), outcome: 'done', reason: null },
    ]);
    expect(await store.dispatcherPauses(CUSTOMER)).toMatchObject([
      { changeRequestId: crId(2), waitsFor: [crId(1)] },
    ]);
    // Paused already: not again.
    expect(await pauseOn(facts, null, pauseDeps)).toEqual([]);

    // The earlier one completes, its merge not seen: still started work, still paused.
    const completed = dispatchFacts({ trees: TREES, changeRequests: [late], unmerged: [early] });
    expect(await pauseOn(completed, null, pauseDeps)).toEqual([]);
    // Its merge is seen: resumed, and the record says so.
    const merged = dispatchFacts({ trees: TREES, changeRequests: [late] });
    expect(await pauseOn(merged, null, pauseDeps)).toEqual([
      { kind: 'resume', changeRequestId: crId(2), outcome: 'done', reason: null },
    ]);
    expect(await store.dispatcherPauses(CUSTOMER)).toEqual([]);
    expect(sent).toEqual([
      ['pause', crId(2)],
      ['resume', crId(2)],
    ]);

    // A pause the control refuses (it parked) is logged once, not on every pass.
    answer = { sent: false, refused: 'It is parked.' };
    expect(await pauseOn(facts, null, pauseDeps)).toEqual([
      { kind: 'pause', changeRequestId: crId(2), outcome: 'refused', reason: 'It is parked.' },
    ]);
    expect(await pauseOn(facts, null, pauseDeps)).toEqual([]);
    expect(await store.dispatcherPauses(CUSTOMER)).toEqual([]);
  });

  it('does nothing while new work may not start, as while switched off', async () => {
    const sent: string[] = [];
    const control = {
      pause: (id: string) => {
        sent.push(id);
        return Promise.resolve({ sent: true } as const);
      },
      resume: (id: string) => {
        sent.push(id);
        return Promise.resolve({ sent: true } as const);
      },
    };
    const early = dcr(1, {
      started: true,
      declared: ['payments'],
      basis: { startedAt: '2026-09-29T08:00:00.000Z' },
    });
    const late = dcr(2, {
      started: true,
      declared: ['refunds'],
      basis: { startedAt: '2026-09-29T09:00:00.000Z' },
    });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [early, late] });
    expect(
      await pauseOn(facts, 'no_new_work', { store, control, byId: 'system:dispatcher' }),
    ).toEqual([]);
    expect(sent).toEqual([]);
    expect(store.actions).toEqual([]);
    expect(await store.dispatcherPauses(CUSTOMER)).toEqual([]);
  });

  describe('a pause whose record would never close', () => {
    let answer: ControlSent;
    let sent: [string, string][];
    const early = dcr(1, {
      started: true,
      declared: ['payments'],
      basis: { startedAt: '2026-09-29T08:00:00.000Z' },
    });
    const late = dcr(2, {
      started: true,
      declared: ['refunds'],
      basis: { startedAt: '2026-09-29T09:00:00.000Z' },
    });
    const both = () => dispatchFacts({ trees: TREES, changeRequests: [early, late] });
    const pauseDeps = () => ({
      store,
      control: {
        pause: (id: string) => {
          sent.push(['pause', id]);
          return Promise.resolve(answer);
        },
        resume: (id: string) => {
          sent.push(['resume', id]);
          return Promise.resolve(answer);
        },
      },
      byId: 'system:dispatcher',
    });

    beforeEach(async () => {
      answer = { sent: true };
      sent = [];
      await pauseOn(both(), null, pauseDeps());
      expect(await store.dispatcherPauses(CUSTOMER)).toMatchObject([{ changeRequestId: crId(2) }]);
    });

    it('closes once the change request ended: it left the facts, and nothing is sent', async () => {
      const ended = dispatchFacts({ trees: TREES, changeRequests: [early] });
      expect(await pauseOn(ended, null, pauseDeps())).toEqual([]);
      expect(await store.dispatcherPauses(CUSTOMER)).toEqual([]);
      expect(sent).toEqual([['pause', crId(2)]]);
    });

    it('closes once the control finds it not paused (a person resumed it), so it may be paused again', async () => {
      answer = { sent: false, refused: 'the workflow is not paused', notPaused: true };
      const released = dispatchFacts({ trees: TREES, changeRequests: [late] });
      expect(await pauseOn(released, null, pauseDeps())).toEqual([
        {
          kind: 'resume',
          changeRequestId: crId(2),
          outcome: 'refused',
          reason: 'the workflow is not paused',
        },
      ]);
      expect(await store.dispatcherPauses(CUSTOMER)).toEqual([]);

      // It comes to overlap again: paused again, recorded again.
      answer = { sent: true };
      expect(await pauseOn(both(), null, pauseDeps())).toEqual([
        { kind: 'pause', changeRequestId: crId(2), outcome: 'done', reason: null },
      ]);
      expect(await store.dispatcherPauses(CUSTOMER)).toMatchObject([{ changeRequestId: crId(2) }]);
    });

    it('keeps the record when a resume is refused for any other reason (it parked)', async () => {
      answer = { sent: false, refused: 'the workflow is parked: a Resume would release its park' };
      const released = dispatchFacts({ trees: TREES, changeRequests: [late] });
      await pauseOn(released, null, pauseDeps());
      expect(await store.dispatcherPauses(CUSTOMER)).toMatchObject([{ changeRequestId: crId(2) }]);
    });
  });

  it('resumes a pause once a permission lets the pair run together', async () => {
    const control = {
      pause: () => Promise.resolve({ sent: true } as const),
      resume: () => Promise.resolve({ sent: true } as const),
    };
    const pauseDeps = { store, control, byId: 'system:dispatcher' };
    const early = dcr(1, {
      started: true,
      declared: ['payments'],
      basis: { startedAt: '2026-09-29T08:00:00.000Z' },
    });
    const late = dcr(2, {
      started: true,
      declared: ['refunds'],
      basis: { startedAt: '2026-09-29T09:00:00.000Z' },
    });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [early, late] });
    await pauseOn(facts, null, pauseDeps);
    const allowed = {
      ...facts,
      permissions: [permission(1, 2, ['refunds'], ['payments'], ['refunds'])],
    };
    expect(
      (await pauseOn(allowed, null, pauseDeps)).map((o) => [o.kind, o.changeRequestId]),
    ).toEqual([['resume', crId(2)]]);
  });
});

// The report as DispatchService reads it; switched on, it pauses itself unless told otherwise.
const reportFor = (facts: ReturnType<typeof dispatchFacts>, acts: boolean, pausesItself = acts) =>
  reportOf({
    facts,
    acts,
    acted: [],
    workItemDisplayOf: (id) => (id === null ? null : `E-${id.slice(-1)}`),
    epicDisplayOf: () => null,
    repositoryNameOf: () => 'shop',
    held: () => (acts ? null : 'switched_off'),
    pausesItself,
  });

describe('the report — held drafts and overlaps that came mid-run', () => {
  it('says a ready draft is held, every piece of work it waits for, and the permission for each', () => {
    const one = dcr(1, { started: true, declared: ['payments'] });
    const two = dcr(2, { started: true, declared: ['chargebacks'] });
    const draft = dcr(3, { declared: ['refunds'], workItemId: wiId(3) });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [one, two, draft] });
    const [item] = reportFor(facts, false).next;
    expect(item).toEqual({
      kind: 'ready',
      changeRequest: draft.ref,
      since: '2026-09-29T10:00:00.000Z',
      held: 'overlap',
      waitsFor: [1, 2].map((n) => ({
        changeRequestId: crId(n),
        ref: n === 1 ? one.ref : two.ref,
        functionalAreas: ['refunds'],
        permission: {
          earlierChangeRequestId: crId(n),
          laterChangeRequestId: crId(3),
          declared: ['refunds'],
        },
      })),
      // Switched off, a person may start it, warned.
      proposes: { kind: 'start', changeRequestId: crId(3), workItemId: wiId(3) },
    });
    // Switched on, the start would be refused: no start to propose.
    expect(reportFor(facts, true).next[0]).toMatchObject({ held: 'overlap', proposes: null });
  });

  it('holds every ready draft of a repository whose code map cannot be trusted', () => {
    const draft = dcr(1, { declared: ['ledger'] });
    const facts = dispatchFacts({
      trees: new Map([[REPO, { ...TREE, invalid: true }]]),
      changeRequests: [draft],
    });
    expect(reportFor(facts, true).next).toMatchObject([
      {
        kind: 'ready',
        held: 'code_map_invalid',
        waitsFor: [],
        // A person may still start it.
        proposes: { kind: 'start', changeRequestId: crId(1), workItemId: null },
      },
    ]);
    expect(mayStartAlone(draft, facts)).toBe(false);
  });

  // One rule with the admission (`personMayStart`): Start is offered exactly when the admission
  // would let a person through, warned or not.
  it('offers Start on an untrusted code map with blockers only while switched off, as the admission admits', () => {
    const running = dcr(1, { started: true, declared: ['payments'] });
    const draft = dcr(2, { declared: ['refunds'] });
    const facts = dispatchFacts({
      trees: new Map([[REPO, { ...TREE, invalid: true }]]),
      changeRequests: [running, draft],
    });
    const hold = holdIn(facts, draft);
    expect(hold).toMatchObject({
      reason: 'code_map_invalid',
      waitsFor: [{ changeRequestId: crId(1) }],
    });
    // Switched on: the admission refuses it (`OVERLAP_HELD`), so no Start.
    expect(personMayStart(hold, true)).toBe(false);
    expect(reportFor(facts, true).next).toMatchObject([
      { kind: 'ready', held: 'code_map_invalid', proposes: null },
    ]);
    // Switched off: warned (`OVERLAP_WARNING`), a person may start it anyway.
    expect(personMayStart(hold, false)).toBe(true);
    expect(reportFor(facts, false).next).toMatchObject([
      { kind: 'ready', held: 'code_map_invalid', proposes: { kind: 'start' } },
    ]);
  });

  it('lists a draft that meets running work through hub files only as overlapping, not held', () => {
    const running = dcr(1, { started: true, changed: { payments: 2 }, viaHubsOnly: ['payments'] });
    const draft = dcr(2, { declared: ['refunds'] });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [running, draft] });
    expect(reportFor(facts, false).next).toMatchObject([
      { kind: 'ready_overlaps', changeRequest: { id: crId(2) }, with: { id: crId(1) } },
    ]);
    expect(reportFor(facts, false).overlaps).toMatchObject([{ permission: null }]);
    expect(mayStartAlone(draft, facts)).toBe(true);
  });

  it('suggests pausing the later-started of two running ones while the Dispatcher does not, and offers the permission', () => {
    const early = dcr(1, {
      started: true,
      declared: ['payments'],
      workItemId: wiId(1),
      basis: { startedAt: '2026-09-29T08:00:00.000Z' },
    });
    const late = dcr(2, {
      started: true,
      declared: ['refunds'],
      workItemId: wiId(1),
      basis: { startedAt: '2026-09-29T09:00:00.000Z' },
    });
    const facts = dispatchFacts({ trees: TREES, changeRequests: [early, late] });
    // One work item's pair is left out of the overlaps — unless it is a pair to pause.
    const off = reportFor(facts, false);
    expect(off.overlaps).toMatchObject([
      {
        a: { id: crId(1) },
        b: { id: crId(2) },
        proposes: { kind: 'pause', changeRequestId: crId(2) },
        permission: {
          earlierChangeRequestId: crId(1),
          laterChangeRequestId: crId(2),
          declared: ['refunds'],
        },
      },
    ]);
    // Switched on with its pause wired, the Dispatcher pauses it itself.
    expect(reportFor(facts, true).overlaps[0]?.proposes).toBeNull();
    // Switched on without it, a person is still asked.
    expect(reportFor(facts, true, false).overlaps[0]?.proposes).toMatchObject({ kind: 'pause' });
    // Let run together: no pause, no permission to offer.
    const allowed = reportFor(
      { ...facts, permissions: [permission(1, 2, ['refunds'], ['payments'], ['refunds'])] },
      false,
    );
    expect(allowed.overlaps).toEqual([]);
  });
});

describe('a merge made on the host — how it names itself', () => {
  it('reads the pull request a merge commit or a squash names', () => {
    expect(pullRequestNamedBy('Merge pull request #12 from johann1120/feature/cr-2-x')).toBe(12);
    expect(pullRequestNamedBy('Declutter the step card (#7)')).toBe(7);
    expect(pullRequestNamedBy('Declutter the step card (#7) ')).toBe(7);
    expect(pullRequestNamedBy('Merge branch feature/cr-2')).toBeNull();
    expect(pullRequestNamedBy('Fix #7 properly')).toBeNull();
    expect(pullRequestOf('https://github.com/o/r/pull/41')).toBe(41);
    expect(pullRequestOf('https://github.com/o/r/pull/41/')).toBe(41);
    expect(pullRequestOf(null)).toBeNull();
    expect(pullRequestOf('https://example.com/merge_requests/41')).toBeNull();
  });

  it('names a merge by its pull request first, else by a branch a change request is on', () => {
    const crs = [
      { id: 'cr-a', prUrl: 'https://github.com/o/r/pull/41', featureBranchName: 'feature/cr-1-a' },
      { id: 'cr-b', prUrl: null, featureBranchName: 'feature/cr-2-b' },
      { id: 'cr-c', prUrl: 'https://github.com/o/r/pull/411', featureBranchName: null },
    ];
    expect(
      nameHostMerges(
        [
          { sha: 's1', pullRequest: 41, branches: ['feature/cr-2-b'] },
          { sha: 's2', pullRequest: null, branches: ['other', 'feature/cr-2-b'] },
          { sha: 's3', pullRequest: 4, branches: [] },
          { sha: 's4', pullRequest: 411, branches: [] },
        ],
        crs,
      ),
    ).toEqual(
      new Map([
        ['s1', 'cr-a'],
        ['s2', 'cr-b'],
        ['s4', 'cr-c'],
      ]),
    );
  });
});
