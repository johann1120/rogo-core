// `review.ready_check@2` (`audit@6`, in-session-doer-validation 10.4) on fixture records: `@1`'s
// items split by which of the doer's checks caught each — the gate, from the obligation ids on its
// refusals; the ready-for-review turn's `changed`; the judge's calls the doer was told of — with
// the items only the gate or the judge caught added after the ready turn's. A refusal stored
// without its obligation ids leaves the gate's catches unknown, and the check says so; `@1` gives
// the same result as before on the same records.

import { describe, expect, it } from 'vitest';

import { reviewReadyCheck } from '../../../src/run-insights/core/run-audit/checks/review-ready-check.js';
import { reviewReadyCheckV2 } from '../../../src/run-insights/core/run-audit/checks/review-ready-check-v2.js';
import {
  architect,
  gateView,
  L1,
  olderView,
  REJECTIONS,
} from '../../fixtures/run-records/doer-validation.js';
import { viewOf } from '../../fixtures/run-records/views.js';

const columns = (rows: readonly Record<string, unknown>[]) =>
  rows.map((row) => [
    row['ref'],
    row['kind'],
    row['outcome'],
    row['caughtByGate'],
    row['caughtByReadyCheck'],
    row['caughtByJudge'],
    row['judgeDropped'],
    row['caughtBy'],
    row['disputedLater'],
  ]);

describe('review.ready_check@2', () => {
  it('names which check caught each item: the gate, the ready turn or the judge', () => {
    const result = reviewReadyCheckV2.run(gateView());
    expect(reviewReadyCheckV2.severity).toBe('advisory');
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    const doer = (result.rows ?? []).filter((row) => row['role'] === 'doer');
    expect(columns(doer)).toEqual([
      // The gate refused a submit naming it; the ready turn then confirmed it.
      ['chk.retry#1', 'obligation', 'confirmed', true, false, false, false, 'gate', false],
      ['chk.retry#3', 'obligation', 'changed', false, true, true, false, 'ready_check', false],
      ['T1', 'thread', 'changed', null, true, null, null, 'ready_check', false],
      ['weakest-1', 'other', 'confirmed', null, false, null, null, 'none', null],
      // Only the judge caught these; the review still disputed #4.
      ['chk.retry#2', 'obligation', null, false, false, true, false, 'judge', false],
      ['chk.retry#4', 'obligation', null, false, false, true, false, 'judge', true],
      ['chk.retry#5', 'obligation', null, false, false, true, false, 'judge', false],
      // A call a bound dropped is not a catch: the doer never heard it.
      ['std.api#1', 'obligation', null, false, false, false, true, 'none', false],
    ]);
    expect(doer.find((row) => row['ref'] === 'chk.retry#4')).toMatchObject({ disputedBy: L1 });
    expect(result.metrics).toEqual({
      runs: 1,
      items: 8,
      confirmed: 2,
      changed: 2,
      gate: 1,
      readyCheck: 2,
      judge: 4,
      judgeDropped: 1,
      firstGate: 1,
      firstReadyCheck: 2,
      firstJudge: 3,
      none: 2,
      unknown: 0,
      gateUnknownItems: 0,
      gateUnknownRuns: 0,
      caughtHeld: 5,
      caughtDisputedLater: 1,
      missedDisputedLater: 0,
      changedDisputedLater: 0,
      changedHeld: 2,
      confirmedDisputedLater: 0,
    });
  });

  it('a schema refusal names no obligation and leaves the gate known', () => {
    const view = viewOf({ attempts: [architect({ submitRejections: [REJECTIONS[1]] })] });
    const rows = reviewReadyCheckV2.run(view).rows ?? [];
    expect(rows.find((row) => row['ref'] === 'chk.retry#1')).toMatchObject({
      caughtByGate: false,
      caughtBy: 'none',
    });
    expect(reviewReadyCheckV2.run(view).metrics).toMatchObject({ gateUnknownRuns: 0, unknown: 0 });
  });

  it('leaves a gate catch unknown on a refusal stored without its obligation ids, and says so', () => {
    const result = reviewReadyCheckV2.run(olderView());
    expect(columns(result.rows ?? [])).toEqual([
      ['chk.retry#1', 'obligation', 'confirmed', null, false, false, false, 'unknown', false],
      ['chk.retry#3', 'obligation', 'changed', null, true, false, false, 'unknown', false],
      // A thread is no obligation: the gate never reads it.
      ['T1', 'thread', 'changed', null, true, null, null, 'ready_check', false],
      ['weakest-1', 'other', 'confirmed', null, false, null, null, 'none', null],
    ]);
    expect(result.metrics).toMatchObject({
      gateUnknownRuns: 1,
      gateUnknownItems: 2,
      unknown: 2,
      gate: 0,
      readyCheck: 2,
      judge: 0,
    });
  });

  it('a run whose refusals carry no ids and that nothing else caught is still counted unknown', () => {
    const doer = architect({
      submitRejections: [{ kind: 'gate', issues: [], codes: ['unknown_section'] }],
      outputData: { documentConformance: [] },
    });
    const result = reviewReadyCheckV2.run(viewOf({ attempts: [doer] }));
    expect(result.rows).toEqual([]);
    expect(result.status).toBe('pass');
    expect(result.metrics).toMatchObject({ runs: 0, items: 0, gateUnknownRuns: 1 });
  });

  it('is not applicable to a record no check caught anything in', () => {
    const result = reviewReadyCheckV2.run(
      viewOf({ attempts: [architect({ submitRejections: null, outputData: {} })] }),
    );
    expect(result.status).toBe('not_applicable');
    expect(result.rows).toEqual([]);
  });

  it('leaves review.ready_check@1 as it was on the same records', () => {
    const result = reviewReadyCheck.run(gateView());
    expect(result.rows?.map((row) => [row['ref'], row['outcome'], row['disputedLater']])).toEqual([
      ['chk.retry#1', 'confirmed', false],
      ['chk.retry#3', 'changed', false],
      ['T1', 'changed', false],
      ['weakest-1', 'confirmed', null],
    ]);
    expect(Object.keys(result.metrics ?? {})).toEqual([
      'runs',
      'items',
      'confirmed',
      'changed',
      'changedDisputedLater',
      'changedHeld',
      'confirmedDisputedLater',
    ]);
  });
});
