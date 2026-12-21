// The Dispatcher's findings (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c, "The
// findings"), each rule a pure function of hand-built facts:
// - out of date: `landed` across the basis kinds (base, brief, time), `basis_unknown`, a
//   predecessor's merge left out, parent, child and unrelated functional areas, `plan_moved`
//   for a started change request only, `functional_area_gone` only on a tree with a code map;
//   the redo a started one is proposed names its judgement's step, design when none, and
//   carries `from` (its judgement, else the landed head) so it updates from main (5.5);
// - overlaps: left out inside a work item, along a chain (direct and transitive), on
//   cross-cutting functional areas, and for a work item with an open change request; the
//   strength order; the order proposal's pre-pick;
// - next: its tiers in order, an out-of-date draft among those that may start (5.5);
// - the report: a dismissed finding hidden and counted, back when its key changes.

import { describe, expect, it } from 'vitest';

import { basisOf, sinceKeyOf, sinceOf } from '../../../src/dispatch/core/facts/facts.js';
import { meet } from '../../../src/dispatch/core/facts/meet.js';
import { reportOf } from '../../../src/dispatch/core/report.js';
import { next } from '../../../src/dispatch/core/rules/next.js';
import { outOfDate } from '../../../src/dispatch/core/rules/out-of-date.js';
import { overlaps } from '../../../src/dispatch/core/rules/overlaps.js';
import {
  areaTree,
  CUSTOMER,
  crId,
  dcr,
  dispatchFacts,
  dwi,
  landedCommit,
  landedSince,
  NOW,
  REPO,
  REPO_B,
  sha,
  stored,
  TREE,
  wiId,
} from '../../_helpers/dispatch.js';

const noEpic = () => null;
const displayOf = (id: string | null) => (id === null ? null : `E-${id.slice(-1)}`);
const repoName = () => 'shop';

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
const twoRepositories = new Map([
  [REPO, TREE],
  [REPO_B, TREE_B],
]);
const nameOf = (id: string) => (id === REPO ? 'shop' : 'books');

describe('the basis', () => {
  it('is base_sha once started, else brief_sha, else the creation time', () => {
    const both = dcr(1, { basis: { baseSha: 'b'.repeat(40), briefSha: 'a'.repeat(40) } });
    expect(basisOf(both)).toEqual({ kind: 'base', sha: 'b'.repeat(40), at: null });
    const brief = dcr(2, { basis: { briefSha: 'a'.repeat(40) } });
    expect(basisOf(brief)).toEqual({ kind: 'brief', sha: 'a'.repeat(40), at: null });
    const time = dcr(3);
    expect(basisOf(time)).toEqual({
      kind: 'time',
      sha: null,
      at: '2026-09-29T08:00:00.000Z',
    });
    // What BaseMoves is asked, and the key a judgement is stored under.
    expect(sinceOf(basisOf(both))).toEqual({ sha: 'b'.repeat(40) });
    expect(sinceOf(basisOf(time))).toEqual({ at: '2026-09-29T08:00:00.000Z' });
    expect(sinceKeyOf(basisOf(brief))).toBe('a'.repeat(40));
    expect(sinceKeyOf(basisOf(time))).toBe('at:2026-09-29T08:00:00.000Z');
  });

  it('meets the same functional area, one under it and one above it, never a sibling', () => {
    expect(meet(TREE, 'payments', 'payments')).toBe(true);
    expect(meet(TREE, 'payments', 'refunds')).toBe(true);
    expect(meet(TREE, 'refunds', 'payments')).toBe(true);
    expect(meet(TREE, 'payments', 'ledger')).toBe(false);
    // With no tree, only the same one.
    expect(meet(undefined, 'payments', 'refunds')).toBe(false);
  });
});

describe('out of date — landed', () => {
  it('lists what landed in its functional areas since its basis, keyed by the newest head', () => {
    const cr = dcr(1, {
      started: true,
      declared: ['payments'],
      basis: { baseSha: sha(90), startedAt: '2026-09-29T08:30:00.000Z' },
    });
    const facts = dispatchFacts({
      changeRequests: [cr],
      landed: new Map([
        [
          cr.ref.id,
          landedSince(cr, [
            landedCommit(1, { payments: 2, ledger: 1 }),
            landedCommit(2, { ledger: 4 }),
          ]),
        ],
      ]),
    });
    const [finding, ...rest] = outOfDate(facts, noEpic);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      kind: 'landed',
      // The commit in ledger only is not its business: the head is the newest that is.
      key: `landed:${cr.ref.id}:${sha(1)}`,
      basis: { kind: 'base', sha: sha(90) },
      landed: [
        {
          sha: sha(1),
          changeRequest: null,
          // Only the functional areas that meet its own.
          functionalAreas: [{ functionalAreaId: 'payments', files: 2 }],
        },
      ],
      judgement: { status: 'pending', id: null },
      proposes: { kind: 'redo' },
    });
  });

  it.each([
    ['base', { baseSha: sha(80), briefSha: sha(81) }, sha(80)],
    ['brief', { briefSha: sha(81) }, sha(81)],
    ['time', {}, 'at:2026-09-29T08:00:00.000Z'],
  ] as const)('reads a %s basis, and the judgement stored under it', (kind, basis, sinceKey) => {
    const cr = dcr(1, { declared: ['payments'], basis });
    const facts = dispatchFacts({
      changeRequests: [cr],
      landed: new Map([[cr.ref.id, landedSince(cr, [landedCommit(3, { payments: 1 })])]]),
      judgements: new Map([
        [
          cr.ref.id,
          [
            // One judged from another basis is not this one's.
            stored(cr, sha(3), 'affects', 'at:1999-01-01T00:00:00.000Z', { id: crId(900) }),
            stored(cr, sha(3), 'unaffected', sinceKey),
          ],
        ],
      ]),
    });
    const [finding] = outOfDate(facts, noEpic);
    expect(finding).toMatchObject({
      kind: 'landed',
      basis: { kind },
      judgement: { status: 'unaffected', reason: 'Judged unaffected.' },
    });
  });

  it.each([
    'no_such_commit',
    'no_checkout',
  ] as const)('says the basis is unknown when BaseMoves answers %s, never guessing', (why) => {
    const cr = dcr(1, { started: true, declared: ['payments'], basis: { baseSha: sha(70) } });
    const facts = dispatchFacts({
      changeRequests: [cr],
      landed: new Map([[cr.ref.id, { basis: basisOf(cr), result: { unknown: why } }]]),
    });
    expect(outOfDate(facts, noEpic)).toEqual([
      {
        kind: 'basis_unknown',
        key: `basis_unknown:${cr.ref.id}:${sha(70)}`,
        changeRequest: cr.ref,
        basis: { kind: 'base', sha: sha(70), at: null },
        why,
        proposes: null,
      },
    ]);
  });

  it("leaves a predecessor's merge out, and names another change request's merge", () => {
    const cr = dcr(3, { declared: ['payments'], predecessors: [crId(1)] });
    const onlyPredecessor = dispatchFacts({
      changeRequests: [cr],
      landed: new Map([
        [
          cr.ref.id,
          landedSince(cr, [landedCommit(1, { payments: 5 }, { changeRequestId: crId(1) })]),
        ],
      ]),
    });
    // What it came after landing is the point of the chain: nothing is out of date.
    expect(outOfDate(onlyPredecessor, noEpic)).toEqual([]);

    const facts = dispatchFacts({
      changeRequests: [cr],
      names: new Map([[crId(9), 'CR-9']]),
      landed: new Map([
        [
          cr.ref.id,
          landedSince(cr, [
            landedCommit(1, { payments: 5 }, { changeRequestId: crId(1) }),
            landedCommit(2, { payments: 1 }, { changeRequestId: crId(9) }),
            landedCommit(3, { refunds: 1 }),
          ]),
        ],
      ]),
    });
    const [finding] = outOfDate(facts, noEpic);
    expect(finding?.kind === 'landed' && finding.landed).toEqual([
      expect.objectContaining({
        sha: sha(2),
        changeRequest: { id: crId(9), displayNumber: 'CR-9' },
      }),
      expect.objectContaining({ sha: sha(3), changeRequest: null }),
    ]);
  });

  it('counts a child and a parent functional area, never an unrelated one', () => {
    const parent = dcr(1, { declared: ['payments'] });
    const child = dcr(2, { declared: ['refunds'] });
    const beside = dcr(3, { declared: ['ledger'] });
    // Changed, not declared, counts too.
    const changedOnly = dcr(4, { started: true, changed: { refunds: 2 } });
    const commits = [landedCommit(1, { refunds: 1 }), landedCommit(2, { payments: 1 })];
    const facts = dispatchFacts({
      changeRequests: [parent, child, beside, changedOnly],
      landed: new Map(
        [parent, child, beside, changedOnly].map((cr) => [cr.ref.id, landedSince(cr, commits)]),
      ),
    });
    const byCr = new Map(
      outOfDate(facts, noEpic).flatMap((f) =>
        f.kind === 'landed' ? [[f.changeRequest.id, f.landed.map((c) => c.sha)]] : [],
      ),
    );
    // A commit under it (refunds) and one above it (payments) both land on each.
    expect(byCr.get(parent.ref.id)).toEqual([sha(1), sha(2)]);
    expect(byCr.get(child.ref.id)).toEqual([sha(1), sha(2)]);
    expect(byCr.get(changedOnly.ref.id)).toEqual([sha(1), sha(2)]);
    expect(byCr.has(beside.ref.id)).toBe(false);
  });

  it('never counts a commit in a cross-cutting functional area', () => {
    const cr = dcr(1, { declared: ['shared', 'payments'] });
    const facts = dispatchFacts({
      changeRequests: [cr],
      landed: new Map([[cr.ref.id, landedSince(cr, [landedCommit(1, { shared: 3 })])]]),
    });
    expect(outOfDate(facts, noEpic).filter((f) => f.kind === 'landed')).toEqual([]);
  });

  it('lists a waiting draft without judging it, and says when the day’s budget is spent', () => {
    const waiting = dcr(1, { declared: ['payments'], readiness: 'waits' });
    const ready = dcr(2, { declared: ['payments'] });
    const facts = dispatchFacts({
      changeRequests: [waiting, ready],
      judged: { today: 50, max: 50 },
      landed: new Map(
        [waiting, ready].map((cr) => [
          cr.ref.id,
          landedSince(cr, [landedCommit(1, { payments: 1 })]),
        ]),
      ),
    });
    const statuses = outOfDate(facts, noEpic).map((f) =>
      f.kind === 'landed' ? [f.changeRequest.displayNumber, f.judgement.status] : null,
    );
    expect(statuses).toEqual([
      ['CR-1', 'waits'],
      ['CR-2', 'over_budget'],
    ]);
  });

  it("suggests an edit of a draft's brief, or its Epic's plan rework when the brief itself moved", () => {
    const cr = dcr(1, { declared: ['payments'], workItemId: wiId(4) });
    const base = {
      changeRequests: [cr],
      landed: new Map([[cr.ref.id, landedSince(cr, [landedCommit(1, { payments: 1 })])]]),
    };
    const [edit] = outOfDate(dispatchFacts(base), () => 'E-4');
    expect(edit?.proposes).toEqual({ kind: 'edit_brief', changeRequestId: cr.ref.id });
    const judged = stored(cr, sha(1), 'affects', sinceKeyOf(basisOf(cr)), { redo: 'brief' });
    const [rework] = outOfDate(
      dispatchFacts({ ...base, judgements: new Map([[cr.ref.id, [judged]]]) }),
      () => 'E-4',
    );
    expect(rework?.proposes).toEqual({
      kind: 'rework_plan',
      epicDisplay: 'E-4',
      judgementId: judged.id,
    });
  });

  // 5.5: a started one is asked to redo the step its judgement names, its detailed design when it
  // names none (pending, unsure, no model, or `affects` naming nothing); the Dispatcher never
  // sends it. One frozen before the design split (07) has no detailed design: its high-level one
  // (10, step 2).
  it.each([
    ['pending', null, 'detailed_design', false],
    ['affects', 'implementation', 'implementation', false],
    ['affects', null, 'detailed_design', false],
    ['unsure', null, 'detailed_design', false],
    ['no_model', null, 'detailed_design', false],
    ['affects', 'high_level_design', 'high_level_design', false],
    ['pending', null, 'high_level_design', true],
    ['affects', 'detailed_design', 'high_level_design', true],
    ['affects', 'plan', 'plan', true],
    // A minimal one whose triage skipped the detailed design (design-levels-adoption 9.4): as one
    // frozen before the split, its design is the high-level one.
    ['pending', null, 'high_level_design', 'skipped'],
    ['affects', 'detailed_design', 'high_level_design', 'skipped'],
    ['unsure', null, 'high_level_design', 'skipped'],
  ] as const)('suggests a started one judged %s (naming %s) the redo of %s (frozen before the split, or skipped: %s)', (status, redo, step, highLevelOnly) => {
    const cr = dcr(1, {
      started: true,
      declared: ['payments'],
      basis: { baseSha: sha(90) },
      preDesignSplit: highLevelOnly === true,
      detailedDesignSkipped: highLevelOnly === 'skipped',
    });
    const judgement =
      status === 'pending' ? null : stored(cr, sha(1), status, sinceKeyOf(basisOf(cr)), { redo });
    const [finding] = outOfDate(
      dispatchFacts({
        changeRequests: [cr],
        landed: new Map([[cr.ref.id, landedSince(cr, [landedCommit(1, { payments: 1 })])]]),
        judgements: new Map([[cr.ref.id, judgement === null ? [] : [judgement]]]),
      }),
      noEpic,
    );
    // `from` — the judgement, or the landed head while none is stored — ticks the dialog's
    // update from main, so the redo moves its basis past what landed.
    const from = judgement === null ? sha(1) : judgement.id;
    expect(finding?.proposes).toEqual({
      kind: 'redo',
      changeRequestId: cr.ref.id,
      step,
      from,
      note: null,
    });
  });
});

describe('out of date — plan_moved and functional_area_gone', () => {
  it('raises plan_moved for a started change request, never for a draft', () => {
    const moved = [{ version: 2, what: 'The refund amount now comes from Ledger.' }];
    const started = dcr(1, { started: true, planMoved: moved });
    const draft = dcr(2, { planMoved: moved });
    const facts = dispatchFacts({ changeRequests: [started, draft] });
    expect(outOfDate(facts, noEpic)).toEqual([
      {
        kind: 'plan_moved',
        key: `plan_moved:${started.ref.id}:2`,
        changeRequest: started.ref,
        version: 2,
        what: 'The refund amount now comes from Ledger.',
        proposes: {
          kind: 'redo',
          changeRequestId: started.ref.id,
          step: null,
          from: null,
          // The `affected` line is the redo's note (9b).
          note: 'The refund amount now comes from Ledger.',
        },
      },
    ]);
  });

  it('raises functional_area_gone only when its repository has a code map', () => {
    const cr = dcr(1, { declared: ['payments', 'billing'] });
    const withMap = dispatchFacts({ changeRequests: [cr] });
    expect(outOfDate(withMap, noEpic)).toEqual([
      {
        kind: 'functional_area_gone',
        key: `functional_area_gone:${cr.ref.id}:billing`,
        changeRequest: cr.ref,
        functionalAreaId: 'billing',
        proposes: { kind: 'edit_functional_areas', changeRequestId: cr.ref.id },
      },
    ]);
    const noMap = dispatchFacts({
      changeRequests: [cr],
      trees: new Map([[REPO, areaTree([], false)]]),
    });
    expect(outOfDate(noMap, noEpic)).toEqual([]);
    expect(outOfDate(dispatchFacts({ changeRequests: [cr], trees: new Map() }), noEpic)).toEqual(
      [],
    );
  });

  // Step 2.4 (_plans/functional-areas/functional-area-hierarchy.md): `formerly` is read first —
  // a renamed id is not gone, and a split one counts as every part. A map that cannot be trusted
  // (unreadable or broken) cannot say an id is gone, so it raises none (step 2.2).
  it('raises no functional_area_gone for a former id, nor on an invalid map', () => {
    const cr = dcr(1, { declared: ['payments', 'billing'] });
    const renamed = dispatchFacts({
      changeRequests: [cr],
      trees: new Map([
        [REPO, areaTree([{ id: 'payments' }, { id: 'invoices', formerly: ['billing'] }])],
      ]),
    });
    expect(outOfDate(renamed, noEpic)).toEqual([]);
    const invalid = dispatchFacts({
      changeRequests: [cr],
      trees: new Map([[REPO, areaTree([], true, { invalid: true })]]),
    });
    expect(outOfDate(invalid, noEpic)).toEqual([]);
  });

  it('a former id meets what it became, and what is above and under that', () => {
    const tree = areaTree([
      { id: 'payments' },
      { id: 'refunds', parent: 'payments', formerly: ['returns'] },
      { id: 'ledger' },
    ]);
    expect(meet(tree, 'returns', 'refunds')).toBe(true);
    expect(meet(tree, 'returns', 'payments')).toBe(true);
    expect(meet(tree, 'payments', 'returns')).toBe(true);
    expect(meet(tree, 'returns', 'ledger')).toBe(false);
  });
});

describe('overlaps', () => {
  it('reports two pieces meeting in one functional area, the same, under or above it', () => {
    const a = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const b = dcr(2, { declared: ['refunds'], workItemId: wiId(2) });
    const c = dcr(3, { declared: ['ledger'], workItemId: wiId(3) });
    const found = overlaps(dispatchFacts({ changeRequests: [a, b, c] }), displayOf, repoName);
    expect(found).toEqual([
      {
        key: `overlap:${crId(1)}:${crId(2)}:payments~refunds`,
        a: a.ref,
        b: b.ref,
        repositoryId: REPO,
        repositoryName: 'shop',
        functionalAreas: [{ a: 'payments', b: 'refunds' }],
        strength: 'declared',
        // Within one repository: no capability joined them.
        capability: null,
        // The draft is the one less far along: ordered after the running one.
        proposes: {
          kind: 'order',
          workItemDisplay: 'E-2',
          laterChangeRequestId: crId(2),
          earlierChangeRequestId: crId(1),
        },
        // Phase 5: the running one holds the draft; this lets the two run together.
        permission: {
          earlierChangeRequestId: crId(1),
          laterChangeRequestId: crId(2),
          declared: ['refunds'],
        },
      },
    ]);
  });

  it('keeps different repositories apart for overlap even through a capability', () => {
    const shop = dcr(1, { started: true, declared: ['refunds'], workItemId: wiId(1) });
    const books = dcr(2, { declared: ['billing'], workItemId: wiId(2), repositoryId: REPO_B });
    const tax = dcr(3, { declared: ['tax'], workItemId: wiId(3), repositoryId: REPO_B });
    const facts = dispatchFacts({
      changeRequests: [shop, books, tax],
      trees: twoRepositories,
      capabilities: [MONEY],
    });
    expect(overlaps(facts, displayOf, nameOf)).toEqual([]);
    expect(overlaps({ ...facts, capabilities: [] }, displayOf, nameOf)).toEqual([]);
  });

  it('leaves out two change requests of one work item', () => {
    const a = dcr(1, { declared: ['payments'], workItemId: wiId(1) });
    const b = dcr(2, { declared: ['payments'], workItemId: wiId(1) });
    expect(overlaps(dispatchFacts({ changeRequests: [a, b] }), displayOf, repoName)).toEqual([]);
  });

  it('leaves out two pieces along a chain, directly and through another', () => {
    const a = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const b = dcr(2, { declared: ['ledger'], workItemId: wiId(2), predecessors: [crId(1)] });
    const c = dcr(3, { declared: ['payments'], workItemId: wiId(3), predecessors: [crId(2)] });
    const direct = dcr(4, { declared: ['refunds'], workItemId: wiId(4), predecessors: [crId(1)] });
    expect(
      overlaps(dispatchFacts({ changeRequests: [a, b, c, direct] }), displayOf, repoName).map(
        (o) => [o.a.id, o.b.id],
      ),
    ).toEqual([
      // c and direct are not chained to each other.
      [crId(3), crId(4)],
    ]);
  });

  it('meets two changes in a parent and its child, never in two siblings', () => {
    // Each file counts in the lowest functional area it is in; the parent's own files meet its
    // child's, siblings' files never (`collide`).
    const tree = areaTree([
      { id: 'payments' },
      { id: 'refunds', parent: 'payments' },
      { id: 'payouts', parent: 'payments' },
    ]);
    const parentFiles = dcr(1, { started: true, changed: { payments: 2 }, workItemId: wiId(1) });
    const refundFiles = dcr(2, { started: true, changed: { refunds: 1 }, workItemId: wiId(2) });
    const payoutFiles = dcr(3, { started: true, changed: { payouts: 1 }, workItemId: wiId(3) });
    const found = overlaps(
      dispatchFacts({
        changeRequests: [parentFiles, refundFiles, payoutFiles],
        trees: new Map([[REPO, tree]]),
      }),
      displayOf,
      repoName,
    );
    expect(found.map((o) => [o.a.id, o.b.id, o.functionalAreas])).toEqual([
      [crId(1), crId(2), [{ a: 'payments', b: 'refunds' }]],
      [crId(1), crId(3), [{ a: 'payments', b: 'payouts' }]],
    ]);
  });

  it('leaves out a functional area under a cross-cutting one', () => {
    const tree = areaTree([
      { id: 'shared', crossCutting: true },
      { id: 'config', parent: 'shared' },
    ]);
    const a = dcr(1, { started: true, changed: { config: 3 }, workItemId: wiId(1) });
    const b = dcr(2, { declared: ['config'], workItemId: wiId(2) });
    expect(
      overlaps(
        dispatchFacts({ changeRequests: [a, b], trees: new Map([[REPO, tree]]) }),
        displayOf,
        repoName,
      ),
    ).toEqual([]);
  });

  it('leaves out cross-cutting functional areas', () => {
    const a = dcr(1, { started: true, changed: { shared: 3 }, workItemId: wiId(1) });
    const b = dcr(2, { started: true, changed: { shared: 1 }, workItemId: wiId(2) });
    expect(overlaps(dispatchFacts({ changeRequests: [a, b] }), displayOf, repoName)).toEqual([]);
  });

  it('counts a work item only while it has no open change request', () => {
    // W1's change requests speak for it; W3 has none and targets payments itself.
    const w1 = dwi(1, { targets: ['payments'], hasOpenChangeRequest: true, status: 'in_progress' });
    const w3 = dwi(3, { targets: ['payments'] });
    const own = dcr(1, { declared: ['ledger'], workItemId: wiId(1) });
    const other = dcr(2, { declared: ['payments'], workItemId: wiId(2) });
    const found = overlaps(
      dispatchFacts({ changeRequests: [own, other], workItems: [w1, w3] }),
      displayOf,
      repoName,
    );
    expect(found.map((o) => [o.a.id, o.b.id, o.strength])).toEqual([
      [crId(2), wiId(3), 'declared'],
    ]);
    // The draft is the one to order: a work item with no change request cannot be.
    expect(found[0]?.proposes).toEqual({
      kind: 'order',
      workItemDisplay: 'E-2',
      laterChangeRequestId: crId(2),
      earlierChangeRequestId: wiId(3),
    });
  });

  it('orders by strength: both changed, one changed, declared or targeted only', () => {
    const pieces = [
      dcr(1, { declared: ['catalog'] }),
      dcr(2, { declared: ['catalog'] }),
      dcr(3, { started: true, changed: { ledger: 1 } }),
      dcr(4, { declared: ['ledger'] }),
      dcr(5, { started: true, changed: { payments: 2 } }),
      dcr(6, { started: true, changed: { refunds: 1 } }),
    ];
    const found = overlaps(dispatchFacts({ changeRequests: pieces }), displayOf, repoName);
    expect(found.map((o) => [o.strength, o.a.displayNumber, o.b.displayNumber])).toEqual([
      ['both_changed', 'CR-5', 'CR-6'],
      ['one_changed', 'CR-3', 'CR-4'],
      ['declared', 'CR-1', 'CR-2'],
    ]);
    // Both started: nothing to order. They came to overlap with no permission (Phase 5, 1.10):
    // the later-started one (equal times: the id that sorts last) is to pause, and may be let run.
    expect(found[0]?.proposes).toEqual({ kind: 'pause', changeRequestId: crId(6) });
    expect(found[0]?.permission).toEqual({
      earlierChangeRequestId: crId(5),
      laterChangeRequestId: crId(6),
      declared: [],
    });
    // The Dispatcher pauses it itself: no pause to suggest.
    expect(
      overlaps(dispatchFacts({ changeRequests: pieces }), displayOf, repoName, {
        suggestPause: false,
      })[0]?.proposes,
    ).toBeNull();
    // A change beats a declaration of the same functional area by the same change request.
    const both = dcr(7, { started: true, declared: ['ledger'], changed: { ledger: 1 } });
    const found2 = overlaps(
      dispatchFacts({ changeRequests: [both, dcr(8, { started: true, changed: { ledger: 2 } })] }),
      displayOf,
      repoName,
    );
    expect(found2.map((o) => o.strength)).toEqual(['both_changed']);
  });
});

const noneHeld = () => null;

describe('next', () => {
  it('lists a draft the product owner holds among the held, on hold by the product owner, with no Start', () => {
    const free = dcr(1, { workItemId: wiId(1), readySince: '2026-09-29T10:00:00.000Z' });
    const held = dcr(2, { workItemId: wiId(2), readySince: '2026-09-29T09:00:00.000Z' });
    const found = next(
      dispatchFacts({ changeRequests: [free, held], ownerHeld: new Set([wiId(2)]) }),
      [],
      [],
      noneHeld,
    );
    expect(found).toEqual([
      expect.objectContaining({ kind: 'ready', changeRequest: free.ref, held: null }),
      {
        kind: 'ready',
        changeRequest: held.ref,
        since: '2026-09-29T09:00:00.000Z',
        held: 'owner_hold',
        waitsFor: [],
        proposes: null,
      },
    ]);
  });

  it('lists ready drafts (the out of date among them), then those overlapping running work, then the held, then intakes', () => {
    const running = dcr(9, { started: true, changed: { payments: 3 }, workItemId: wiId(9) });
    const readyLate = dcr(1, { declared: ['catalog'], readySince: '2026-09-29T10:00:00.000Z' });
    const readyEarly = dcr(2, { declared: ['catalog'], readySince: '2026-09-29T09:00:00.000Z' });
    const overlapping = dcr(3, { declared: ['refunds'], workItemId: wiId(3) });
    const stale = dcr(4, { declared: ['ledger'] });
    const judgedFine = dcr(5, { declared: ['ledger'], readySince: '2026-09-29T11:00:00.000Z' });
    const waiting = dcr(6, { declared: ['ledger'], readiness: 'waits' });
    const ended = dcr(7, { declared: ['ledger'], readiness: 'ended' });
    const landed = [landedCommit(1, { ledger: 2 })];
    const crs = [running, readyLate, readyEarly, overlapping, stale, judgedFine, waiting, ended];
    const items = [
      dwi(20, { kind: 'bug', number: 17 }),
      dwi(21, { kind: 'epic', number: 3 }),
      dwi(22, { number: 30, after: [wiId(20)] }),
      dwi(23, { number: 31, hasIntake: true }),
      dwi(24, { number: 32, status: 'in_progress' }),
      dwi(25, { number: 33, hasOpenChangeRequest: true }),
    ];
    const facts = dispatchFacts({
      changeRequests: crs,
      workItems: items,
      landed: new Map([stale, judgedFine].map((cr) => [cr.ref.id, landedSince(cr, landed)])),
      judgements: new Map([
        [
          judgedFine.ref.id,
          [stored(judgedFine, sha(1), 'unaffected', sinceKeyOf(basisOf(judgedFine)))],
        ],
      ]),
    });
    const found = next(
      facts,
      outOfDate(facts, noEpic),
      overlaps(facts, displayOf, repoName),
      noneHeld,
    );
    expect(
      found.map((item) =>
        item.kind === 'start_intake'
          ? [item.kind, item.workItem.displayNumber]
          : [item.kind, item.changeRequest.displayNumber],
      ),
    ).toEqual([
      // Longest waiting first within a tier; judged unaffected is plainly ready. Phase 5 (5.5):
      // out of date, it starts fresh all the same, so it is listed with what may start.
      ['ready', 'CR-2'],
      ['ready', 'CR-1'],
      ['ready_out_of_date', 'CR-4'],
      ['ready', 'CR-5'],
      // Phase 5: meeting running work holds it (it is no longer only reported).
      ['ready', 'CR-3'],
      // Oldest first: one sequence per customer, whatever the kind's prefix.
      ['start_intake', 'E-3'],
      ['start_intake', 'B-17'],
    ]);
    expect(found[4]).toMatchObject({
      kind: 'ready',
      held: 'overlap',
      waitsFor: [
        {
          changeRequestId: running.ref.id,
          ref: { id: running.ref.id, started: true },
          functionalAreas: ['refunds'],
          permission: {
            earlierChangeRequestId: running.ref.id,
            laterChangeRequestId: overlapping.ref.id,
            declared: ['refunds'],
          },
        },
      ],
      // Switched on, a person's start of it is refused: the permission is the way on.
      proposes: null,
    });
    // 5.5: its Start, with what landed as advice beside it.
    expect(found[2]).toEqual({
      kind: 'ready_out_of_date',
      changeRequest: stale.ref,
      since: '2026-09-29T10:00:00.000Z',
      held: null,
      judgement: expect.objectContaining({ status: 'pending' }),
      proposes: { kind: 'start', changeRequestId: stale.ref.id, workItemId: null },
      advice: { kind: 'edit_brief', changeRequestId: stale.ref.id },
    });
    // A draft with no work item: its Start names none (the start goes on the change request
    // route; Phase 5, 5.6).
    expect(found[0]).toMatchObject({
      proposes: { kind: 'start', changeRequestId: readyEarly.ref.id, workItemId: null },
      held: null,
    });
    // One with a work item names it: it starts through the chain.
    expect(
      next(
        dispatchFacts({ changeRequests: [dcr(1, { workItemId: wiId(1) })] }),
        [],
        [],
        noneHeld,
      )[0]?.proposes,
    ).toEqual({
      kind: 'start',
      changeRequestId: crId(1),
      workItemId: wiId(1),
    });
  });

  it('does not count an overlap with another draft as running work, and says why one is held', () => {
    const a = dcr(1, { declared: ['payments'], workItemId: wiId(1) });
    const b = dcr(2, { declared: ['payments'], workItemId: wiId(2) });
    const facts = dispatchFacts({ changeRequests: [a, b] });
    const found = next(facts, [], overlaps(facts, displayOf, repoName), () => 'hourly_cap');
    expect(found.map((item) => [item.kind, 'held' in item ? item.held : null])).toEqual([
      ['ready', 'hourly_cap'],
      ['ready', 'hourly_cap'],
    ]);
  });

  // _plans/mvp-rework/10-cr-orchestration.md, "Report and web": what waits at its stop point comes
  // first, `ready_to_build`, with why the Dispatcher has not released it and Release for a person;
  // a draft of a repository with a stop point is never held.
  it('lists what waits at its stop point first: ready to build, why it waits, Release; drafts there are not held', () => {
    const stop = { after: 'detailed_design' as const, releasedAt: null };
    const repositorySettings = new Map([
      [REPO, { stopAfter: 'detailed_design' as const, maxImplementing: 1 }],
    ]);
    const running = dcr(9, { started: true, declared: ['payments'], basis: { baseSha: sha(90) } });
    const free = dcr(1, {
      started: true,
      declared: ['catalog'],
      basis: { baseSha: sha(90) },
      stop: { ...stop, stoppedAt: '2026-10-18T10:00:00.000Z' },
    });
    const meets = dcr(2, {
      started: true,
      declared: ['refunds'],
      basis: { baseSha: sha(90) },
      stop: { ...stop, stoppedAt: '2026-10-18T09:00:00.000Z' },
    });
    const draft = dcr(3, { declared: ['refunds'] });
    const crs = [running, free, meets, draft];
    const facts = dispatchFacts({
      changeRequests: crs,
      landed: new Map(crs.map((cr) => [cr.ref.id, landedSince(cr, [])])),
      repositorySettings,
    });
    const switchedOn = next(facts, [], [], noneHeld);
    expect(
      switchedOn.map((i) => [
        i.kind,
        i.kind === 'start_intake' ? '' : i.changeRequest.displayNumber,
      ]),
    ).toEqual([
      ['ready_to_build', 'CR-2'],
      ['ready_to_build', 'CR-1'],
      ['ready', 'CR-3'],
    ]);
    const [held, ready] = switchedOn;
    expect(held).toMatchObject({
      kind: 'ready_to_build',
      since: '2026-10-18T09:00:00.000Z',
      held: 'overlap',
      waitsFor: [{ changeRequestId: crId(9), functionalAreas: ['refunds'] }],
      judgement: null,
      // The Dispatcher acts and an overlap holds it: no Release for a person.
      proposes: null,
      redo: null,
    });
    // CR-1 is held by the cap: CR-9 implements in its repository.
    expect(ready).toMatchObject({
      held: 'implementation_cap',
      proposes: { kind: 'release', changeRequestId: crId(1) },
    });
    // The draft meets CR-9, but with a stop point nothing holds its start.
    expect(switchedOn[2]).toMatchObject({ kind: 'ready', held: null, waitsFor: [] });
    // Switched off: Release for a person, warned, whatever overlaps.
    const off = next(facts, [], [], () => 'switched_off');
    expect(off[0]).toMatchObject({
      held: 'overlap',
      proposes: { kind: 'release' },
    });
  });

  it('starts no intake for a work item whose predecessor is still open, and one once it is not', () => {
    const before = dwi(1, { status: 'in_progress' });
    const after = dwi(2, { after: [wiId(1)] });
    expect(next(dispatchFacts({ workItems: [before, after] }), [], [], noneHeld)).toEqual([]);
    expect(
      next(dispatchFacts({ workItems: [after] }), [], [], noneHeld).map((i) => i.kind),
    ).toEqual(['start_intake']);
  });
});

const input = (facts: ReturnType<typeof dispatchFacts>) => ({
  facts,
  acts: false,
  acted: [],
  workItemDisplayOf: displayOf,
  epicDisplayOf: noEpic,
  repositoryNameOf: repoName,
  held: () => 'switched_off' as const,
});

describe('the report', () => {
  it('hides a dismissed finding and counts it, until its key changes', () => {
    const cr = dcr(1, { started: true, declared: ['payments'], workItemId: wiId(1) });
    const other = dcr(2, { started: true, declared: ['payments'], workItemId: wiId(2) });
    const draft = dcr(3, { declared: ['ledger'], workItemId: wiId(3) });
    const first = [landedCommit(1, { payments: 1 })];
    const base = {
      changeRequests: [cr, other, draft],
      landed: new Map([
        [cr.ref.id, landedSince(cr, first)],
        [draft.ref.id, landedSince(draft, [landedCommit(5, { ledger: 1 })])],
      ]),
    };
    const shown = reportOf(input(dispatchFacts(base)));
    expect(shown.outOfDate.map((f) => f.key)).toEqual([
      `landed:${cr.ref.id}:${sha(1)}`,
      `landed:${draft.ref.id}:${sha(5)}`,
    ]);
    expect(shown.overlaps).toHaveLength(1);
    expect(shown.dismissed).toBe(0);
    expect(shown).toMatchObject({
      customerId: CUSTOMER,
      acts: false,
      evaluatedAt: NOW.toISOString(),
      judged: { today: 0, max: 50 },
    });

    const overlapKey = shown.overlaps[0]?.key ?? '';
    const dismissed = new Set([
      `landed:${cr.ref.id}:${sha(1)}`,
      `landed:${draft.ref.id}:${sha(5)}`,
      overlapKey,
    ]);
    const hidden = reportOf(input(dispatchFacts({ ...base, dismissed })));
    expect(hidden.outOfDate).toEqual([]);
    expect(hidden.overlaps).toEqual([]);
    expect(hidden.dismissed).toBe(3);
    // Next is never dismissed: the draft is still out of date there.
    expect(hidden.next.map((item) => item.kind)).toEqual(['ready_out_of_date']);

    // A new commit is a new head: the finding is back.
    const moved = reportOf(
      input(
        dispatchFacts({
          ...base,
          dismissed,
          landed: new Map([
            [cr.ref.id, landedSince(cr, [...first, landedCommit(2, { refunds: 1 })])],
            [draft.ref.id, landedSince(draft, [landedCommit(5, { ledger: 1 })])],
          ]),
        }),
      ),
    );
    expect(moved.outOfDate.map((f) => f.key)).toEqual([`landed:${cr.ref.id}:${sha(2)}`]);
    expect(moved.dismissed).toBe(2);
  });
});
