// The Dispatcher's baseline with two or more change requests (_plans/functional-areas/
// functional-area-hierarchy.md, Phase 0, step 0.3). Pinned before Phase 5 makes overlapping work
// wait, so each later phase can tell the changes it meant from the ones it did not. Every
// `dispatch-act.spec.ts` case of `mayStartAlone` has a single change request; these have two or
// more, over fixed facts, with the Dispatcher's switch off and on where it matters:
// - the report: where two meet (the same functional area, one under the other at any depth,
//   siblings that do not, cross-cutting ones dropped, one work item's left out, two repositories
//   joined by a capability), two drafts that overlap each other, the overlap key a dismissal is
//   stored under;
// - `runningOverlap` (in `next`) names one running change request, the first;
// - `mayStartAlone` and `actOn` start a draft that overlaps started work, and both of two drafts
//   that overlap each other in one pass;
// - DispatchService over the rig: the same with the switch off and on, exactly-once starts across
//   evaluations and with two at once, a done change request counting for nothing, a draft that
//   waits on a running one;
// - out of date after the first of two overlapping change requests landed.
//
// A pin Phase 5 changes on purpose says so in a comment starting "Phase 5 changes this". Change
// it only with that phase, and say why in the plan. Phase 5 has: each such pin now holds what
// overlapping work waiting does, its reason in a line starting "Phase 5:" (the hold itself is
// pinned rule by rule in `dispatch-hold.spec.ts`).

import type { DispatchReport } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { type ActDeps, actOn, mayStartAlone } from '../../../src/dispatch/core/act.js';
import { DispatchService } from '../../../src/dispatch/core/DispatchService.js';
import { basisOf, type DispatchFacts, sinceKeyOf } from '../../../src/dispatch/core/facts/facts.js';
import { FakeDispatchStore } from '../../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import { reportOf } from '../../../src/dispatch/core/report.js';
import {
  type AreaTree,
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { DISPATCHER } from '../../../src/shared/core/domain/actor.js';
import {
  areaStoreOf,
  areaTree,
  CUSTOMER,
  codeMap,
  crId,
  dcr,
  dispatchFacts,
  dispatchRig,
  landedCommit,
  landedSince,
  NOW,
  REPO,
  REPO_B,
  type Rig,
  sha,
  stored,
  wiId,
} from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

// ── fixed facts ─────────────────────────────────────────────────────────────

function node(
  id: string,
  parent: string | null = null,
  depth = 0,
  crossCutting = false,
): AreaTree['areas'][number] {
  return { id, name: id, parent, depth, crossCutting, formerly: [] };
}

// payments ⊃ refunds ⊃ chargebacks, and payments ⊃ payouts; ledger beside it; shared cuts across,
// with config under it.
const DEEP: AreaTree = {
  areas: [
    node('payments'),
    node('refunds', 'payments', 1),
    node('chargebacks', 'refunds', 2),
    node('payouts', 'payments', 1),
    node('ledger'),
    node('shared', null, 0, true),
    node('config', 'shared', 1),
  ],
  hasCodeMap: true,
  invalid: false,
  hubs: [],
  refreshedAt: NOW.toISOString(),
};

// Payments in the shop and Billing in the books count as one capability (chunk 10).
const MONEY = {
  id: '00000000-0000-4000-8000-00000000ca01',
  name: 'Money',
  members: [
    { repositoryId: REPO, functionalAreaId: 'payments' },
    { repositoryId: REPO_B, functionalAreaId: 'billing' },
  ],
};
const TREE_B = areaTree([{ id: 'billing' }, { id: 'tax' }]);

const byText = (x: string, y: string) => x.localeCompare(y);
const displayOf = (id: string | null) => (id === null ? null : `E-${id.slice(-1)}`);
const nameOf = (id: string) => (id === REPO_B ? 'books' : 'shop');

function facts(over: Partial<DispatchFacts>): DispatchFacts {
  return dispatchFacts({ trees: new Map([[REPO, DEEP]]), ...over });
}

// The report as DispatchService reads it: switched off, every ready draft is held `switched_off`.
function reportFor(f: DispatchFacts, acts: boolean): DispatchReport {
  return reportOf({
    facts: f,
    acts,
    acted: [],
    workItemDisplayOf: displayOf,
    epicDisplayOf: () => null,
    repositoryNameOf: nameOf,
    held: () => (acts ? null : 'switched_off'),
  });
}

// Next, each item as [kind, change request, the running one it overlaps, where]; a held one as
// ['held', change request, [each one it waits for, where]].
function nextOf(report: DispatchReport): unknown[] {
  return report.next.map((item) => {
    if (item.kind === 'start_intake') return [item.kind, item.workItem.displayNumber];
    if (item.kind === 'ready_overlaps') {
      return [
        item.kind,
        item.changeRequest.displayNumber,
        item.with.displayNumber,
        item.functionalAreas,
      ];
    }
    if (item.kind === 'ready' && item.held === 'overlap') {
      return [
        'held',
        item.changeRequest.displayNumber,
        item.waitsFor.map((w) => [w.ref.displayNumber, w.functionalAreas]),
      ];
    }
    return [item.kind, item.changeRequest.displayNumber];
  });
}

// The permission that lets `later` run beside `earlier`, as an overlap or a held item names it
// (8.1: the finding's own fact; its Allow together is an offer built from it).
const allowAfter = (earlier: number, later: number, declared: string[]) => ({
  earlierChangeRequestId: crId(earlier),
  laterChangeRequestId: crId(later),
  declared,
});

// Each overlap as [a, b, where they met, strength].
function pairsOf(report: DispatchReport): unknown[] {
  return report.overlaps.map((o) => [
    o.a.displayNumber,
    o.b.displayNumber,
    o.functionalAreas,
    o.strength,
  ]);
}

// The order on the later one's work item (`E-<n>` for `wiId(n)`), as the overlap proposes it.
const orderAfter = (later: number, earlier: number, workItem = later) => ({
  kind: 'order',
  workItemDisplay: `E-${String(workItem)}`,
  laterChangeRequestId: crId(later),
  earlierChangeRequestId: crId(earlier),
});

// ── the report ──────────────────────────────────────────────────────────────

// Where a running change request (CR-1, its own work item) and a draft (CR-2, another) meet, in
// one repository, and whether the meeting holds the draft. False: they do not.
const MEETINGS = [
  ['the same functional area', 'payments', 'payments', true, true],
  ['one under it', 'payments', 'refunds', true, true],
  ['two levels under it', 'payments', 'chargebacks', true, true],
  ['two levels above it', 'chargebacks', 'payments', true, true],
  ['siblings under one parent', 'refunds', 'payouts', false, false],
  ['siblings at the top', 'payments', 'ledger', false, false],
  ['a child of its sibling', 'payouts', 'chargebacks', false, false],
  ['both cross-cutting', 'shared', 'shared', false, false],
  // Under a cross-cutting functional area is cross-cutting too (`isCrossCutting`): never reported,
  // never holding — the overlaps and the hold ask one rule (`collide`).
  ['the child of a cross-cutting one, on both', 'config', 'config', false, false],
  ['a cross-cutting one and its own child', 'shared', 'config', false, false],
] as const;

describe.each([
  ['off', false],
  ['on', true],
] as const)('the report, switched %s — two or more change requests', (_switch, acts) => {
  const held = acts ? null : 'switched_off';

  it.each(MEETINGS)('%s: running %s, a draft %s', (_label, running, drafted, meets, holds) => {
    const a = dcr(1, { started: true, declared: [running], workItemId: wiId(1) });
    const b = dcr(2, { declared: [drafted], workItemId: wiId(2) });
    const f = facts({ changeRequests: [a, b] });
    const report = reportFor(f, acts);
    expect(report.acts).toBe(acts);
    const start = { kind: 'start', changeRequestId: crId(2), workItemId: wiId(2) };
    if (meets) {
      expect(report.overlaps).toEqual([
        {
          key: `overlap:${crId(1)}:${crId(2)}:${running}~${drafted}`,
          a: a.ref,
          b: b.ref,
          repositoryId: REPO,
          repositoryName: 'shop',
          functionalAreas: [{ a: running, b: drafted }],
          strength: 'declared',
          capability: null,
          proposes: orderAfter(2, 1),
          // Phase 5: the overlap names the permission when it holds the draft.
          permission: holds ? allowAfter(1, 2, [drafted]) : null,
        },
      ]);
    } else {
      expect(report.overlaps).toEqual([]);
    }
    if (holds) {
      // Phase 5 changes this: an overlap holds a start, whatever the switch. Switched off a
      // person may still start it (warned); on, the permission is the way on.
      expect(report.next).toEqual([
        {
          kind: 'ready',
          changeRequest: b.ref,
          since: '2026-09-29T10:00:00.000Z',
          held: 'overlap',
          waitsFor: [
            {
              changeRequestId: crId(1),
              ref: a.ref,
              functionalAreas: [drafted],
              permission: allowAfter(1, 2, [drafted]),
            },
          ],
          proposes: acts ? null : start,
        },
      ]);
    } else if (meets) {
      // Reported, never holding: the second tier of Next, whatever the switch.
      expect(report.next).toEqual([
        {
          kind: 'ready_overlaps',
          changeRequest: b.ref,
          since: '2026-09-29T10:00:00.000Z',
          with: a.ref,
          functionalAreas: [drafted],
          proposes: start,
        },
      ]);
    } else {
      expect(report.next).toMatchObject([{ kind: 'ready', changeRequest: b.ref, held }]);
    }
    // Phase 5: an overlap that holds stops the Dispatcher starting the draft.
    expect(mayStartAlone(b, f)).toBe(!holds);
  });

  it('leaves cross-cutting functional areas out of what met and out of the strength', () => {
    const a = dcr(1, {
      started: true,
      declared: ['shared', 'payments'],
      changed: { shared: 4 },
      workItemId: wiId(1),
    });
    const b = dcr(2, { declared: ['shared', 'refunds'], workItemId: wiId(2) });
    const report = reportFor(facts({ changeRequests: [a, b] }), acts);
    // `shared` changed on one side: still only declared, and keyed without it.
    expect(report.overlaps).toMatchObject([
      {
        key: `overlap:${crId(1)}:${crId(2)}:payments~refunds`,
        functionalAreas: [{ a: 'payments', b: 'refunds' }],
        strength: 'declared',
      },
    ]);
    // Phase 5: it holds; `shared` is not among where.
    expect(nextOf(report)).toEqual([['held', 'CR-2', [['CR-1', ['refunds']]]]]);
  });

  it('leaves out two change requests of one work item, and reports each with a third', () => {
    const running = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const sameItem = dcr(2, { declared: ['payments'], workItemId: wiId(1) });
    const other = dcr(3, { declared: ['refunds'], workItemId: wiId(3) });
    const f = facts({ changeRequests: [running, sameItem, other] });
    const report = reportFor(f, acts);
    expect(pairsOf(report)).toEqual([
      ['CR-1', 'CR-3', [{ a: 'payments', b: 'refunds' }], 'declared'],
      ['CR-2', 'CR-3', [{ a: 'payments', b: 'refunds' }], 'declared'],
    ]);
    // Two drafts at the same station: the one listed first is ordered after the other.
    expect(report.overlaps[1]?.proposes).toEqual(orderAfter(2, 3, 1));
    // Phase 5 changes this: one work item is no exemption from the hold (1.8), so CR-2 waits for
    // running CR-1 of its own work item, though the report leaves the pair out of its overlaps;
    // CR-3 waits for CR-1 too.
    expect(nextOf(report)).toEqual([
      ['held', 'CR-2', [['CR-1', ['payments']]]],
      ['held', 'CR-3', [['CR-1', ['refunds']]]],
    ]);
    expect(report.next[0]).toMatchObject({ held: 'overlap' });
    expect(mayStartAlone(sameItem, f)).toBe(false);
    expect(mayStartAlone(other, f)).toBe(false);
  });

  it('keeps repositories apart for overlap even when a capability links them', () => {
    const shop = dcr(1, { started: true, declared: ['refunds'], workItemId: wiId(1) });
    const books = dcr(2, { declared: ['billing'], workItemId: wiId(2), repositoryId: REPO_B });
    const tax = dcr(3, { declared: ['tax'], workItemId: wiId(3), repositoryId: REPO_B });
    const f = facts({
      changeRequests: [shop, books, tax],
      trees: new Map([
        [REPO, DEEP],
        [REPO_B, TREE_B],
      ]),
      capabilities: [MONEY],
    });
    const report = reportFor(f, acts);
    expect(report.overlaps).toEqual([]);
    expect(nextOf(report)).toEqual([
      ['ready', 'CR-2'],
      ['ready', 'CR-3'],
    ]);
    expect(mayStartAlone(books, f)).toBe(true);
    expect(reportFor({ ...f, capabilities: [] }, acts).overlaps).toEqual([]);
  });

  it('reports two drafts that overlap each other, and lists both as plainly ready', () => {
    const a = dcr(1, {
      declared: ['payments'],
      workItemId: wiId(1),
      readySince: '2026-09-29T09:00:00.000Z',
    });
    const b = dcr(2, { declared: ['refunds'], workItemId: wiId(2) });
    const f = facts({ changeRequests: [a, b] });
    const report = reportFor(f, acts);
    expect(report.overlaps).toMatchObject([
      {
        key: `overlap:${crId(1)}:${crId(2)}:payments~refunds`,
        strength: 'declared',
        // Equally far along: the one listed first is ordered after the other, whichever has
        // waited longer.
        proposes: orderAfter(1, 2),
      },
    ]);
    expect(report.next).toMatchObject([
      { kind: 'ready', changeRequest: { id: crId(1) }, held },
      { kind: 'ready', changeRequest: { id: crId(2) }, held },
    ]);
    // Phase 5: neither is started work, so either may start alone; once one of them starts the
    // other waits for it — in the same pass too (`actOn`, below).
    expect(mayStartAlone(a, f)).toBe(true);
    expect(mayStartAlone(b, f)).toBe(true);
    expect(
      mayStartAlone(
        b,
        facts({
          changeRequests: [
            {
              ...a,
              ref: { ...a.ref, started: true, station: 'build', state: 'moving' },
              readiness: null,
            },
            b,
          ],
        }),
      ),
    ).toBe(false);
  });

  it('keys an overlap by every pair that met: one more pair is a new key, and a dismissal lapses', () => {
    const a = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const b = dcr(2, { declared: ['refunds'], workItemId: wiId(2) });
    const first = reportFor(facts({ changeRequests: [a, b] }), acts);
    const key = `overlap:${crId(1)}:${crId(2)}:payments~refunds`;
    expect(first.overlaps.map((o) => o.key)).toEqual([key]);

    const dismissed = reportFor(facts({ changeRequests: [a, b], dismissed: new Set([key]) }), acts);
    expect(dismissed.overlaps).toEqual([]);
    expect(dismissed.dismissed).toBe(1);
    // Next is never dismissed, nor is the hold.
    expect(nextOf(dismissed)).toEqual([['held', 'CR-2', [['CR-1', ['refunds']]]]]);

    // The running one changes chargebacks too: two pairs met, a new key, shown again.
    const moved = dcr(1, {
      started: true,
      declared: ['payments'],
      changed: { chargebacks: 2 },
      workItemId: wiId(1),
    });
    const back = reportFor(facts({ changeRequests: [moved, b], dismissed: new Set([key]) }), acts);
    expect(back.overlaps).toMatchObject([
      {
        key: `overlap:${crId(1)}:${crId(2)}:chargebacks~refunds,payments~refunds`,
        // In the functional area index's order: what it changed before what it declared.
        functionalAreas: [
          { a: 'chargebacks', b: 'refunds' },
          { a: 'payments', b: 'refunds' },
        ],
        strength: 'one_changed',
      },
    ]);
    expect(back.dismissed).toBe(0);
    // Where the draft meets it, once per functional area of its own.
    expect(nextOf(back)).toEqual([['held', 'CR-2', [['CR-1', ['refunds']]]]]);
  });
});

// ── every blocker ───────────────────────────────────────────────────────────

describe('next — a draft overlapping two running change requests names both', () => {
  // Phase 5 changes this: every current blocker, not the first.
  it('waits for each running one it meets, strongest or not', () => {
    const declared = dcr(1, { started: true, declared: ['refunds'], workItemId: wiId(1) });
    const changed = dcr(2, { started: true, changed: { payments: 1 }, workItemId: wiId(2) });
    const draft = dcr(3, { declared: ['payments'], workItemId: wiId(3) });
    const report = reportFor(facts({ changeRequests: [declared, changed, draft] }), false);
    expect(pairsOf(report)).toEqual([
      ['CR-1', 'CR-2', [{ a: 'refunds', b: 'payments' }], 'one_changed'],
      ['CR-2', 'CR-3', [{ a: 'payments', b: 'payments' }], 'one_changed'],
      ['CR-1', 'CR-3', [{ a: 'refunds', b: 'payments' }], 'declared'],
    ]);
    // Phase 5: two running ones are ordered by nobody, but they came to overlap with no
    // permission: switched off, the later-started (equal times: the id that sorts last) is to
    // pause.
    expect(report.overlaps[0]?.proposes).toEqual({ kind: 'pause', changeRequestId: crId(2) });
    expect(nextOf(report)).toEqual([
      [
        'held',
        'CR-3',
        [
          ['CR-1', ['payments']],
          ['CR-2', ['payments']],
        ],
      ],
    ]);
  });

  it('names every one whatever the order of the facts', () => {
    const one = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const two = dcr(2, { started: true, declared: ['refunds'], workItemId: wiId(2) });
    const draft = dcr(3, { declared: ['payments'], workItemId: wiId(3) });
    const inOrder = reportFor(facts({ changeRequests: [one, two, draft] }), false);
    expect(inOrder.overlaps).toHaveLength(3);
    expect(nextOf(inOrder)).toEqual([
      [
        'held',
        'CR-3',
        [
          ['CR-1', ['payments']],
          ['CR-2', ['payments']],
        ],
      ],
    ]);
    const swapped = reportFor(facts({ changeRequests: [two, one, draft] }), false);
    expect(nextOf(swapped)).toEqual([
      [
        'held',
        'CR-3',
        [
          ['CR-2', ['payments']],
          ['CR-1', ['payments']],
        ],
      ],
    ]);
  });
});

// ── mayStartAlone ───────────────────────────────────────────────────────────

describe('mayStartAlone — two or more change requests', () => {
  it('never starts a draft whose predecessor is open or ended, whatever else runs', () => {
    const running = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const waits = dcr(2, {
      declared: ['ledger'],
      workItemId: wiId(2),
      readiness: 'waits',
      predecessors: [crId(1)],
    });
    const ended = dcr(3, {
      declared: ['ledger'],
      workItemId: wiId(3),
      readiness: 'ended',
      predecessors: [crId(9)],
    });
    const ready = dcr(4, { declared: ['ledger'], workItemId: wiId(4) });
    const f = facts({ changeRequests: [running, waits, ended, ready] });
    expect(mayStartAlone(waits, f)).toBe(false);
    expect(mayStartAlone(ended, f)).toBe(false);
    expect(mayStartAlone(ready, f)).toBe(true);
    // Next lists only the one whose turn has come; the waiting ones are not Next's.
    expect(nextOf(reportFor(f, true))).toEqual([['ready', 'CR-4']]);
  });
});

// ── actOn ───────────────────────────────────────────────────────────────────

describe('actOn — one pass over two or more drafts', () => {
  let store: FakeDispatchStore;
  let startLinked: Mock<ActDeps['starter']['startLinked']>;

  const deps = (): ActDeps => ({
    store,
    starter: { startLinked },
    by: DISPATCHER,
    byId: 'system:dispatcher',
    maxStartsPerHour: 10,
  });

  beforeEach(() => {
    store = new FakeDispatchStore();
    startLinked = vi.fn<ActDeps['starter']['startLinked']>((id) =>
      Promise.resolve({ workflowId: `cr-${id}`, correlationId: 'corr' }),
    );
  });

  it('starts the first of two drafts that overlap each other, and none that overlaps running work', async () => {
    // Phase 5 changes this: a start made earlier in the pass counts as started work, so the
    // second of two overlapping drafts is not started, and neither is one overlapping running
    // work. Neither is tried: the pass logs no refusal.
    const running = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const first = dcr(2, {
      declared: ['ledger'],
      workItemId: wiId(2),
      readySince: '2026-09-29T08:00:00.000Z',
    });
    const second = dcr(3, {
      declared: ['ledger'],
      workItemId: wiId(3),
      readySince: '2026-09-29T09:00:00.000Z',
    });
    const overlapsRunning = dcr(4, { declared: ['chargebacks'], workItemId: wiId(4) });
    const outcomes = await actOn(
      facts({ changeRequests: [running, overlapsRunning, second, first] }),
      null,
      deps(),
      EVERYONE,
    );
    expect(startLinked.mock.calls.map(([id]) => id)).toEqual([crId(2)]);
    expect(outcomes.map((o) => [o.changeRequestId, o.outcome])).toEqual([[crId(2), 'done']]);
    expect(store.actions.map((a) => [a.changeRequestId, a.kind, a.outcome])).toEqual([
      [crId(2), 'start', 'done'],
    ]);
  });

  it('reads its list once: a start made in the pass does not make a draft after it ready', async () => {
    const before = dcr(1, { declared: ['payments'], workItemId: wiId(1) });
    const after = dcr(2, {
      declared: ['payments'],
      workItemId: wiId(1),
      readiness: 'waits',
      predecessors: [crId(1)],
    });
    const outcomes = await actOn(
      facts({ changeRequests: [before, after] }),
      null,
      deps(),
      EVERYONE,
    );
    expect(outcomes.map((o) => o.changeRequestId)).toEqual([crId(1)]);
    expect(startLinked).toHaveBeenCalledTimes(1);
  });
});

// ── DispatchService over the rig ────────────────────────────────────────────

// Two processes' evaluations of one customer, each reaching the lock once both have read the
// drafts as ready. `passThrough` removes the lock (as `dispatch-act.spec.ts` does it).
function twoAtOnce(rig: Rig, passThrough: boolean) {
  let arrived = 0;
  let holding = false;
  let release: (() => void) | undefined;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  const lock = async <T>(_customerId: string, act: () => Promise<T>): Promise<T | null> => {
    arrived += 1;
    if (arrived === 2) release?.();
    if (!passThrough && holding) return null;
    holding = true;
    try {
      await both;
      return await act();
    } finally {
      holding = false;
    }
  };
  return {
    a: new DispatchService({ ...rig.deps, withActingLock: lock }),
    b: new DispatchService({ ...rig.deps, withActingLock: lock }),
    arrived: () => arrived,
  };
}

describe('DispatchService — two or more change requests, switched off and on', () => {
  let rig: Rig;

  const reportNow = async () => {
    rig.service.invalidate(CUSTOMER);
    return rig.service.report(CUSTOMER, EVERYONE);
  };
  const starts = () => rig.store.actions.filter((a) => a.kind === 'start');

  beforeEach(async () => {
    registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
    // Nothing lands here, so nothing is judged: no model is asked.
    rig = await dispatchRig({});
  });

  afterEach(() => {
    resetFunctionalAreaStore();
  });

  it('switched off, starts nothing and lists each held draft; switched on, starts none until a permission lets one', async () => {
    const running = rig.cr(1, {
      status: 'implementation',
      workItemId: wiId(1),
      declared: ['payments'],
    });
    rig.cr(2, { workItemId: wiId(2), declared: ['refunds'] });
    const same = rig.cr(3, {
      workItemId: wiId(3),
      declared: ['payments'],
      readiness: { kind: 'ready', since: '2026-09-29T09:00:00.000Z' },
    });

    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([]);
    const off = await reportNow();
    expect(off.acts).toBe(false);
    expect(pairsOf(off)).toEqual([
      ['CR-1', 'CR-2', [{ a: 'payments', b: 'refunds' }], 'declared'],
      ['CR-1', 'CR-3', [{ a: 'payments', b: 'payments' }], 'declared'],
      // The two drafts meet each other too.
      ['CR-2', 'CR-3', [{ a: 'refunds', b: 'payments' }], 'declared'],
    ]);
    // Longest waiting first. Phase 5: each waits for running CR-1.
    expect(nextOf(off)).toEqual([
      ['held', 'CR-3', [['CR-1', ['payments']]]],
      ['held', 'CR-2', [['CR-1', ['refunds']]]],
    ]);

    // Phase 5 changes this: an overlap holds a start. Switched on, neither starts, and nothing
    // is tried.
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([]);
    expect(starts()).toEqual([]);
    const on = await reportNow();
    expect(on.acts).toBe(true);
    expect(nextOf(on)).toEqual(nextOf(off));

    // A person lets CR-3 run beside CR-1: the next evaluation starts it, and CR-2 now waits for
    // both.
    await rig.store.grantPermission({
      customerId: CUSTOMER,
      repositoryId: REPO,
      earlierChangeRequestId: running.id,
      laterChangeRequestId: same.id,
      declaredAtGrant: ['payments'],
      earlierDeclaredAtGrant: ['payments'],
      metAtGrant: ['payments'],
      grantedBy: 'auth0|ops',
    });
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([same.id]);
    expect(rig.gateway.starts.get(same.id)?.by).toEqual(DISPATCHER);
    // It has advanced into implementation, so its code window holds the next draft.
    rig.gateway.setStatus(same.id, 'implementation');
    expect(nextOf(await reportNow())).toEqual([
      [
        'held',
        'CR-2',
        [
          ['CR-1', ['refunds']],
          ['CR-3', ['refunds']],
        ],
      ],
    ]);

    // Exactly once: a second evaluation starts nothing again.
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([same.id]);
    expect(starts().map((a) => [a.changeRequestId, a.outcome])).toEqual([[same.id, 'done']]);
  });

  it('two evaluations at once start each of two drafts once: with the lock one acts, without it the claim refuses the other', async () => {
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    // Phase 5: apart, so that starting one does not hold the other.
    const one = rig.cr(1, { workItemId: wiId(1), declared: ['payments'] });
    const two = rig.cr(2, { workItemId: wiId(2), declared: ['ledger'] });
    const locked = twoAtOnce(rig, false);
    await Promise.all([locked.a.evaluate(CUSTOMER), locked.b.evaluate(CUSTOMER)]);
    expect(locked.arrived()).toBe(2);
    expect(rig.gateway.started.toSorted(byText)).toEqual([one.id, two.id].toSorted(byText));
    expect(starts().map((a) => a.outcome)).toEqual(['done', 'done']);

    const open = await dispatchRig({});
    await open.store.setActs(CUSTOMER, true, 'auth0|ops');
    const three = open.cr(3, { workItemId: wiId(3), declared: ['payments'] });
    const four = open.cr(4, { workItemId: wiId(4), declared: ['ledger'] });
    const unlocked = twoAtOnce(open, true);
    await Promise.all([unlocked.a.evaluate(CUSTOMER), unlocked.b.evaluate(CUSTOMER)]);
    expect(unlocked.arrived()).toBe(2);
    expect(open.gateway.started.toSorted(byText)).toEqual([three.id, four.id].toSorted(byText));
    for (const id of [three.id, four.id]) {
      expect(
        open.store.actions
          .filter((a) => a.kind === 'start' && a.changeRequestId === id)
          .map((a) => a.outcome)
          .toSorted(byText),
      ).toEqual(['done', 'refused']);
    }
  });

  it('counts a done change request with its PR open as started work until its merge is seen; a merged one as nothing', async () => {
    const finished = rig.cr(1, {
      status: 'completed',
      workItemId: wiId(1),
      declared: ['payments'],
      done: { merged: false, prUrl: 'https://example.com/pull/1', mergeSha: null },
    });
    rig.cr(3, {
      status: 'completed',
      workItemId: wiId(3),
      declared: ['ledger'],
      done: { merged: true, prUrl: 'https://example.com/pull/3', mergeSha: sha(3) },
    });
    const draft = rig.cr(2, { workItemId: wiId(2), declared: ['payments'] });
    const other = rig.cr(4, { workItemId: wiId(4), declared: ['ledger'] });
    // Phase 5 changes this: a completed change request not yet merged counts as started work
    // until its merge is seen. No overlap is reported for it — done work is no finding of its
    // own — but the draft waits for it. One its closer merged holds nothing.
    const off = await reportNow();
    expect(off.overlaps).toEqual([]);
    expect(nextOf(off)).toEqual([
      ['ready', 'CR-4'],
      ['held', 'CR-2', [['CR-1', ['payments']]]],
    ]);
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([other.id]);

    // Its PR is merged on the host: the merge lands, the next fetch sees it, the evaluation
    // records it, and the draft starts.
    const mergeSha = rig.baseMoves.merge(REPO, [['README.md']], undefined, finished.id);
    await rig.baseMoves.refresh(REPO);
    await rig.service.evaluate(CUSTOMER);
    expect(rig.store.merges).toMatchObject([
      { changeRequestId: finished.id, customerId: CUSTOMER, sha: mergeSha },
    ]);
    expect(rig.gateway.started).toEqual([other.id, draft.id]);
  });

  // Phase 5 (5.5): what a released hold leads to — a pin of its own, there was no hold before.
  it('starts a draft its hold released on the next pass, out of date and unjudged; the next one it meets waits for it', async () => {
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    const finished = rig.cr(1, {
      status: 'completed',
      workItemId: wiId(1),
      declared: ['payments'],
      done: { merged: false, prUrl: 'https://example.com/pull/1', mergeSha: null },
    });
    const refunds = rig.cr(2, {
      workItemId: wiId(2),
      declared: ['refunds'],
      readiness: { kind: 'ready', since: '2026-09-29T09:00:00.000Z' },
    });
    rig.cr(3, {
      workItemId: wiId(3),
      declared: ['payments'],
      readiness: { kind: 'ready', since: '2026-09-29T10:00:00.000Z' },
    });
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([]);
    expect(nextOf(await reportNow())).toEqual([
      ['held', 'CR-2', [['CR-1', ['refunds']]]],
      ['held', 'CR-3', [['CR-1', ['payments']]]],
    ]);

    // CR-1's PR is merged on the host, in refunds: the hold is released, and both drafts are
    // out of date, with no model to judge them.
    rig.baseMoves.merge(REPO, [['payments/refunds/refund.ts']], undefined, finished.id);
    await rig.baseMoves.refresh(REPO);
    await rig.service.evaluate(CUSTOMER);
    // Phase 5: a released draft starts fresh (1.7) — the longest waiting, though out of date
    // and not judged; CR-3 meets it, so it waits for it now.
    expect(rig.gateway.started).toEqual([refunds.id]);
    expect(starts().map((a) => [a.changeRequestId, a.outcome])).toEqual([[refunds.id, 'done']]);
    rig.gateway.setStatus(refunds.id, 'implementation');
    const after = await reportNow();
    expect(nextOf(after)).toEqual([['held', 'CR-3', [['CR-2', ['payments']]]]]);
    // What landed is still reported for each.
    expect(after.outOfDate.map((f) => [f.kind, f.changeRequest.displayNumber])).toEqual(
      expect.arrayContaining([
        ['landed', 'CR-2'],
        ['landed', 'CR-3'],
      ]),
    );
  });

  it('starts work in another repository without a permission even through a capability', async () => {
    rig.capabilities.push(MONEY);
    rig.cr(1, { status: 'implementation', workItemId: wiId(1), declared: ['refunds'] });
    const books = rig.cr(2, { workItemId: wiId(2), declared: ['billing'], repositoryId: REPO_B });
    const off = await reportNow();
    expect(off.overlaps).toEqual([]);
    expect(nextOf(off)).toEqual([['ready', 'CR-2']]);
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([books.id]);
    expect(rig.store.permissions).toEqual([]);
  });

  // _plans/mvp-rework/10-cr-orchestration.md, "Designed areas" — an intended change at the setting's
  // default (`dispatcher.stopAfter` = none): once a running change request has a detailed design,
  // where it lands holds like what it declared. Before, only its declared and changed areas held.
  it('holds a draft that meets where a running change request’s detailed design lands', async () => {
    rig.cr(1, {
      status: 'implementation',
      workItemId: wiId(1),
      declared: ['ledger'],
      designed: ['ledger', 'refunds'],
    });
    rig.cr(2, { workItemId: wiId(2), declared: ['payments'] });
    const off = await reportNow();
    expect(nextOf(off)).toEqual([['held', 'CR-2', [['CR-1', ['payments']]]]]);
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([]);
  });

  it('never starts a draft that waits on a running change request; starts it once its turn has come', async () => {
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    const first = rig.cr(1, {
      status: 'implementation',
      workItemId: wiId(1),
      declared: ['payments'],
    });
    const after = rig.cr(2, {
      workItemId: wiId(1),
      declared: ['payments'],
      predecessors: [first.id],
      readiness: {
        kind: 'waits',
        on: [
          { kind: 'change_request', id: first.id, displayNumber: 'CR-1', status: 'implementation' },
        ],
      },
    });
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([]);
    expect(starts()).toEqual([]);
    // One work item's, and along the chain: never an overlap.
    expect((await reportNow()).overlaps).toEqual([]);

    // The first completes; work items says the second's turn has come.
    rig.gateway.setStatus(first.id, 'completed');
    after.readiness = { kind: 'ready', since: '2026-09-29T11:00:00.000Z' };
    await rig.service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toEqual([after.id]);
  });
});

// ── out of date after the first of two lands ────────────────────────────────

// CR-1 (payments) merged and is done; `cr` (under it) is still open.
function afterFirstMerged(cr: ReturnType<typeof dcr>): DispatchFacts {
  return facts({
    changeRequests: [cr],
    names: new Map([[crId(1), 'CR-1']]),
    landed: new Map([
      [
        cr.ref.id,
        landedSince(cr, [landedCommit(1, { payments: 2 }, { changeRequestId: crId(1) })]),
      ],
    ]),
  });
}

describe('out of date — after the first of two overlapping change requests landed', () => {
  // Phase 5 changes this (5.5): what follows the first landing.
  it('flags the draft with what landed and suggests editing its brief; starts it whatever its judgement', () => {
    const draft = dcr(2, { declared: ['refunds'], workItemId: wiId(2) });
    const f = afterFirstMerged(draft);
    const report = reportFor(f, true);
    expect(report.overlaps).toEqual([]);
    expect(report.outOfDate).toMatchObject([
      {
        kind: 'landed',
        key: `landed:${crId(2)}:${sha(1)}`,
        landed: [
          {
            changeRequest: { id: crId(1), displayNumber: 'CR-1' },
            functionalAreas: [{ functionalAreaId: 'payments', files: 2 }],
          },
        ],
        judgement: { status: 'pending' },
        proposes: { kind: 'edit_brief' },
      },
    ]);
    expect(nextOf(report)).toEqual([['ready_out_of_date', 'CR-2']]);
    // Phase 5: listed with what may start — its Start, and its brief's edit as advice (5.5).
    // Before, its only suggestion was the edit.
    expect(report.next[0]).toMatchObject({
      held: null,
      proposes: { kind: 'start' },
      advice: { kind: 'edit_brief' },
    });
    const judged = (verdict: 'affects' | 'unaffected' | 'unsure') => ({
      ...f,
      judgements: new Map([
        [draft.ref.id, [stored(draft, sha(1), verdict, sinceKeyOf(basisOf(draft)))]],
      ]),
    });
    // Phase 5: a released draft starts fresh (1.7, Decided (operator)) — it has no branch yet,
    // its branch is cut at start and its design reads the new code — so being out of date never
    // holds its start. Before, it waited for a judgement of `unaffected`.
    expect(mayStartAlone(draft, f)).toBe(true);
    expect(mayStartAlone(draft, judged('affects'))).toBe(true);
    expect(mayStartAlone(draft, judged('unsure'))).toBe(true);
    expect(mayStartAlone(draft, judged('unaffected'))).toBe(true);
  });

  it('suggests a redo of a started one: its design until judged, then the step the judgement names', () => {
    const started = dcr(2, {
      started: true,
      declared: ['refunds'],
      workItemId: wiId(2),
      basis: { baseSha: sha(90) },
    });
    const f = afterFirstMerged(started);
    const [finding] = reportFor(f, true).outOfDate;
    // Phase 5: the redo of the step the judgement names, its detailed design when it names none
    // (10, step 2: the design is two steps since 07), from the
    // landed head until judged — `from` ticks the dialog's update from main (5.5). Before, the
    // dialog opened on no step and left main out.
    expect(finding).toMatchObject({
      kind: 'landed',
      judgement: { status: 'pending', redo: null },
      proposes: {
        kind: 'redo',
        changeRequestId: crId(2),
        step: 'detailed_design',
        from: sha(1),
        note: null,
      },
    });
    const sinceKey = sinceKeyOf(basisOf(started));
    const plan = stored(started, sha(1), 'affects', sinceKey, { redo: 'plan' });
    const [named] = reportFor(
      { ...f, judgements: new Map([[started.ref.id, [plan]]]) },
      true,
    ).outOfDate;
    expect(named?.proposes).toEqual({
      kind: 'redo',
      changeRequestId: crId(2),
      step: 'plan',
      from: plan.id,
      note: null,
    });
  });
});
