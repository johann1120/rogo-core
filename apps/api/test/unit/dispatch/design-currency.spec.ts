// Is a waiting design up to date (_plans/mvp-rework/10-cr-orchestration.md, "currencyOf"): every row
// of the table, for a change request waiting at its stop point after its detailed design — a gone
// design area first, then what landed in its declared and designed areas, judged for this arrival
// only; and what landed from its predecessor after its design counts, as it never does for a draft.

import { describe, expect, it } from 'vitest';

import { currencyOf } from '../../../src/dispatch/core/design-currency/currency.js';
import { judgementKeyOf, landedFor } from '../../../src/dispatch/core/design-currency/landed.js';
import type {
  DispatchChangeRequest,
  DispatchFacts,
} from '../../../src/dispatch/core/facts/facts.js';
import type { StoredVerdict } from '../../../src/dispatch/core/ports/DispatchStore.port.js';
import {
  crId,
  dcr,
  dispatchFacts,
  landedCommit,
  landedSince,
  REPO,
  sha,
  stored,
  TREE,
} from '../../_helpers/dispatch.js';

const ARRIVED = '2026-10-18T10:00:00.000Z';

// Waiting at its stop point: declared payments, its detailed design landing in ledger too.
function waiting(over: Parameters<typeof dcr>[1] = {}): DispatchChangeRequest {
  return dcr(1, {
    started: true,
    declared: ['payments'],
    designed: ['ledger'],
    basis: { baseSha: sha(90) },
    stop: { after: 'detailed_design', stoppedAt: ARRIVED, releasedAt: null },
    ...over,
  });
}

function factsWith(
  cr: DispatchChangeRequest,
  commits: ReturnType<typeof landedCommit>[],
  judgements: ReturnType<typeof stored>[] = [],
  over: Partial<DispatchFacts> = {},
): DispatchFacts {
  return dispatchFacts({
    changeRequests: [cr],
    landed: new Map([[cr.ref.id, landedSince(cr, commits)]]),
    judgements: new Map([[cr.ref.id, judgements]]),
    ...over,
  });
}

function judged(cr: DispatchChangeRequest, verdict: StoredVerdict, over = {}) {
  return stored(cr, sha(1), verdict, judgementKeyOf(cr), over);
}

describe('currencyOf — a design waiting at its stop point', () => {
  it('nothing landed in its areas: current', () => {
    const cr = waiting();
    expect(currencyOf(cr, factsWith(cr, []))).toEqual({ kind: 'current' });
    // Something landed, but in an area it neither declared nor designed.
    expect(currencyOf(cr, factsWith(cr, [landedCommit(1, { catalog: 2 })]))).toEqual({
      kind: 'current',
    });
  });

  it('its basis cannot be read: a person', () => {
    const cr = waiting();
    const facts = dispatchFacts({
      changeRequests: [cr],
      landed: new Map([
        [
          cr.ref.id,
          {
            basis: { kind: 'base' as const, sha: sha(90), at: null },
            result: { unknown: 'no_such_commit' as const },
          },
        ],
      ]),
    });
    expect(currencyOf(cr, facts)).toEqual({
      kind: 'person',
      why: 'its basis cannot be read: no_such_commit',
    });
  });

  it('judged unaffected for this arrival: current', () => {
    const cr = waiting();
    const commits = [landedCommit(1, { payments: 1 })];
    expect(currencyOf(cr, factsWith(cr, commits, [judged(cr, 'unaffected')]))).toEqual({
      kind: 'current',
    });
  });

  it.each([
    ['high_level_design', 'high_level_design'],
    ['detailed_design', 'detailed_design'],
    ['plan', 'detailed_design'],
    ['implementation', 'detailed_design'],
  ] as const)('judged affects, naming %s: redo the %s', (redo, step) => {
    const cr = waiting();
    const judgement = judged(cr, 'affects', { redo, note: 'Read Ledger.refundable().' });
    expect(currencyOf(cr, factsWith(cr, [landedCommit(1, { payments: 1 })], [judgement]))).toEqual({
      kind: 'redo',
      step,
      why: 'Judged affects.',
      note: 'Read Ledger.refundable().',
      head: sha(1),
      judgement: 'affects',
    });
  });

  it('judged affects, naming the brief: a person', () => {
    const cr = waiting();
    const judgement = judged(cr, 'affects', { redo: 'brief' });
    expect(currencyOf(cr, factsWith(cr, [landedCommit(1, { payments: 1 })], [judgement]))).toEqual({
      kind: 'person',
      why: 'its brief is out of date',
    });
  });

  it('not judged yet within the budget: pending; a failure once: pending', () => {
    const cr = waiting();
    const commits = [landedCommit(1, { payments: 1 })];
    expect(currencyOf(cr, factsWith(cr, commits))).toEqual({ kind: 'pending' });
    expect(currencyOf(cr, factsWith(cr, commits, [judged(cr, 'failed', { attempts: 1 })]))).toEqual(
      {
        kind: 'pending',
      },
    );
  });

  it.each([
    ['unsure', { verdict: 'unsure' as const }, 'unsure'],
    ['failed twice', { verdict: 'failed' as const, attempts: 2 }, 'failed'],
    ['no model', { verdict: 'no_model' as const }, 'no_model'],
  ])('no usable judgement (%s): its detailed design, taking main in', (_, j, status) => {
    const cr = waiting();
    const judgement = judged(cr, j.verdict, 'attempts' in j ? { attempts: j.attempts } : {});
    expect(
      currencyOf(cr, factsWith(cr, [landedCommit(1, { payments: 1 })], [judgement])),
    ).toMatchObject({ kind: 'redo', step: 'detailed_design', head: sha(1), judgement: status });
  });

  it('over the day’s budget, not judged: its detailed design', () => {
    const cr = waiting();
    const facts = factsWith(cr, [landedCommit(1, { payments: 1 })], [], {
      judged: { today: 50, max: 50 },
    });
    expect(currencyOf(cr, facts)).toMatchObject({
      kind: 'redo',
      step: 'detailed_design',
      judgement: 'over_budget',
    });
  });

  it('a design area gone from the code map is checked first: the high-level design, before the empty and the unaffected rows', () => {
    const cr = waiting({ designed: ['ledger', 'wallet'] });
    const expected = {
      kind: 'redo',
      step: 'high_level_design',
      head: null,
      judgement: null,
    };
    // Nothing landed at all: still a redo.
    expect(currencyOf(cr, factsWith(cr, []))).toMatchObject(expected);
    // Judged unaffected: still a redo.
    const unaffected = judged(cr, 'unaffected');
    expect(
      currencyOf(cr, factsWith(cr, [landedCommit(1, { payments: 1 })], [unaffected])),
    ).toMatchObject(expected);
    expect(currencyOf(cr, factsWith(cr, []))).toMatchObject({
      why: 'a functional area of its design is gone from the code map: wallet',
    });
    // A code map that cannot be trusted says no id is gone.
    const untrusted = factsWith(cr, [], [], {
      trees: new Map([[REPO, { ...TREE, invalid: true }]]),
    });
    expect(currencyOf(cr, untrusted)).toEqual({ kind: 'current' });
  });

  it('intake declared payments, the design added ledger, a commit lands only in ledger: judged, not read current', () => {
    const cr = waiting();
    const commits = [landedCommit(1, { ledger: 3 })];
    expect(landedFor(cr, factsWith(cr, commits))?.map((c) => c.sha)).toEqual([sha(1)]);
    expect(currencyOf(cr, factsWith(cr, commits))).toEqual({ kind: 'pending' });
    // Without the designed area it would have read current.
    const declaredOnly = waiting({ designed: [] });
    expect(currencyOf(declaredOnly, factsWith(declaredOnly, commits))).toEqual({ kind: 'current' });
  });

  it('its predecessor’s merge after its design basis counts for a waiting one, never for a draft', () => {
    const predecessor = crId(7);
    const cr = waiting({ predecessors: [predecessor] });
    const merge = landedCommit(1, { payments: 2 }, { changeRequestId: predecessor });
    expect(landedFor(cr, factsWith(cr, [merge]))?.map((c) => c.sha)).toEqual([sha(1)]);
    expect(currencyOf(cr, factsWith(cr, [merge]))).toEqual({ kind: 'pending' });
    const draft = dcr(2, { declared: ['payments'], predecessors: [predecessor] });
    expect(landedFor(draft, factsWith(draft, [merge]))).toEqual([]);
  });

  it('a judgement from before this arrival — or for an earlier one — is not trusted, base and head unmoved', () => {
    const cr = waiting();
    const commits = [landedCommit(1, { payments: 1 })];
    // Made while the design still ran: keyed on the basis alone.
    const before = stored(cr, sha(1), 'unaffected', judgementKeyOf({ ...cr, stop: null }));
    expect(currencyOf(cr, factsWith(cr, commits, [before]))).toEqual({ kind: 'pending' });
    // Made at an earlier arrival of the same base and head.
    const earlier = stored(
      cr,
      sha(1),
      'unaffected',
      judgementKeyOf({
        ...cr,
        stop: { after: 'detailed_design', releasedAt: null, stoppedAt: '2026-10-17T10:00:00.000Z' },
      }),
    );
    expect(currencyOf(cr, factsWith(cr, commits, [earlier]))).toEqual({ kind: 'pending' });
    // This arrival's: trusted.
    expect(currencyOf(cr, factsWith(cr, commits, [judged(cr, 'unaffected')]))).toEqual({
      kind: 'current',
    });
  });

  it('a minimal change request, whose triage skipped the detailed design, is redone at its high-level design (9.4)', () => {
    const cr = waiting({ detailedDesignSkipped: true });
    // Unjudged over the day's budget falls back to the detailed design: here, the high-level one.
    for (const judgement of [
      judged(cr, 'affects', { redo: 'plan' }),
      judged(cr, 'affects', { redo: 'detailed_design' }),
      judged(cr, 'unsure'),
    ]) {
      expect(
        currencyOf(cr, factsWith(cr, [landedCommit(1, { payments: 1 })], [judgement])),
      ).toMatchObject({ kind: 'redo', step: 'high_level_design' });
    }
    // A full one still redoes its detailed design.
    const full = waiting();
    expect(
      currencyOf(
        full,
        factsWith(
          full,
          [landedCommit(1, { payments: 1 })],
          [judged(full, 'affects', { redo: 'plan' })],
        ),
      ),
    ).toMatchObject({ kind: 'redo', step: 'detailed_design' });
  });

  it('a change request frozen before the design split is redone at its high-level design', () => {
    const cr = waiting({ preDesignSplit: true });
    const judgement = judged(cr, 'affects', { redo: 'plan' });
    expect(
      currencyOf(cr, factsWith(cr, [landedCommit(1, { payments: 1 })], [judgement])),
    ).toMatchObject({ kind: 'redo', step: 'high_level_design' });
  });
});
