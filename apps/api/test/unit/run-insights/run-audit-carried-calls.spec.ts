// A revise's carried judge calls in the audit (obligation-list-review-and-scoped-revision 3.3): a
// revise's validation record starts from its base's calls, each marked `carriedFrom` — the base's
// run made them. `judgeRecordOf` keeps them apart from the run's own results, and no check counts
// one as this run's: `doer.claims@1`'s judge row and called-out claims, `review.ready_check@2`'s
// judge catches. A claim whose delivered answer carries a carried call is still `judged`.
//
// The check sets are immutable (`check-sets.ts`): only records written since 3.3 carry the mark,
// so every record before it reads exactly as it did — the same fixture with no mark gives the
// same rows as the registered checks' own specs pin.

import { describe, expect, it } from 'vitest';

import type {
  AttemptView,
  RecordView,
} from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { doerClaims } from '../../../src/run-insights/core/run-audit/checks/doer-claims.js';
import { reviewReadyCheckV2 } from '../../../src/run-insights/core/run-audit/checks/review-ready-check-v2.js';
import {
  isCarried,
  judgeRecordOf,
  judgeSummaryOf,
} from '../../../src/run-insights/core/run-audit/checks/validation-reads.js';
import { architect, gateView, reviewer } from '../../fixtures/run-records/doer-validation.js';
import { viewOf } from '../../fixtures/run-records/views.js';

type Row = Record<string, unknown>;

const BASE = 'sa-0';

function asRow(value: unknown): Row {
  return typeof value === 'object' && value !== null ? (value as Row) : {};
}

function rowsIn(value: unknown): Row[] {
  return Array.isArray(value) ? value.map((entry) => asRow(entry)) : [];
}

// Round 1's entries were the base's: carried.
function carry(entry: Row): Row {
  return entry['round'] === 1 ? { ...entry, carriedFrom: BASE } : entry;
}

// The fixture's design doer as a revise wrote it: round 1's calls (and the reply to one) were its
// base's, carried — only round 2 (`chk.retry#2` supports) is the run's own. The delivered
// summary's answers judged in round 1 say so too.
function revisedArchitect(): AttemptView {
  const doer = architect();
  const output = asRow(doer.outputData);
  const record = asRow(output['validationRecord']);
  const judge = asRow(record['judge']);
  const summary = asRow(output['validation']);
  const summaryJudge = asRow(summary['judge']);
  doer.outputData = {
    ...output,
    validationRecord: {
      ...record,
      judge: {
        rounds: rowsIn(judge['rounds']).filter((round) => round['round'] !== 1),
        results: rowsIn(judge['results']).map((entry) => carry(entry)),
        replies: rowsIn(judge['replies']).map((entry) => carry(entry)),
      },
    },
    validation: {
      ...summary,
      judge: {
        rounds: 1,
        calls: 1,
        answers: rowsIn(summaryJudge['answers']).map((entry) => carry(entry)),
      },
    },
  };
  return doer;
}

function revisedView(): RecordView {
  return viewOf({ attempts: [revisedArchitect(), reviewer()] });
}

const judgeRow = (view: RecordView): Row | undefined =>
  (doerClaims.run(view).rows ?? []).find((row) => row['kind'] === 'judge');
const claimRows = (view: RecordView): Row[] =>
  (doerClaims.run(view).rows ?? []).filter((row) => row['kind'] === 'claim');

describe('judgeRecordOf: the run’s own results, the carried apart', () => {
  it('splits a revise’s record by the mark', () => {
    const record = judgeRecordOf(revisedArchitect());
    expect(record?.results.map((entry) => [entry.obligationId, entry.round])).toEqual([
      ['chk.retry#2', 2],
    ]);
    expect(record?.carried.map((entry) => entry.obligationId)).toEqual([
      'chk.retry#1',
      'chk.retry#2',
      'chk.retry#3',
      'chk.retry#4',
      'chk.retry#5',
      'std.api#1',
      'doc.x#1',
    ]);
    expect(record?.carried.every((entry) => entry.carriedFrom === BASE)).toBe(true);
    expect(record?.rounds).toBe(1);
    expect(record?.calls).toBe(1);
  });

  it('a record without the mark — every record before 3.3 — reads as before: nothing carried', () => {
    const record = judgeRecordOf(architect());
    expect(record?.carried).toEqual([]);
    expect(record?.results).toHaveLength(8);
    expect(record?.results.every((entry) => !isCarried(entry))).toBe(true);
  });

  it('the summary keeps the mark on each delivered answer', () => {
    const answers = judgeSummaryOf(revisedArchitect())?.answers;
    expect(answers?.get('chk.retry#4')?.carriedFrom).toBe(BASE);
    expect(answers?.get('chk.retry#2')?.carriedFrom).toBeNull();
  });
});

describe('doer.claims@1 on a revise', () => {
  it('the judge row counts the run’s own calls only; no carried call is one the doer was told of', () => {
    const row = judgeRow(revisedView());
    expect(row).toMatchObject({
      rounds: 1,
      calls: 1,
      supports: 1,
      contradicts: 0,
      unsupported: 0,
      notChecked: 0,
      dropped: 0,
      calledOut: 0,
      fixed: 0,
      answered: 0,
      notRejudged: 0,
      unresolved: 0,
    });
  });

  it('a claim whose delivered answer carries its base’s call is still judged; its fix is the base’s, not this run’s', () => {
    const rows = claimRows(revisedView());
    expect(
      rows.map((row) => [row['obligationId'], row['judged'], row['claimClass'], row['judgeFix']]),
    ).toEqual([
      ['chk.retry#1', true, 'code_checked', null],
      ['chk.retry#2', true, 'judged', null],
      ['chk.retry#3', true, 'judged', null],
      ['chk.retry#4', true, 'judged', null],
      ['chk.retry#5', false, 'claim_only', null],
      ['std.api#1', true, 'judged', null],
      ['std.api#2', false, 'reviewer_attested', null],
      ['std.api#3', false, 'reviewer_attested', null],
      ['doc.x#1', false, 'claim_only', null],
    ]);
  });

  it('without the record, the summary’s carried answers are not counted as the run’s either', () => {
    const doer = revisedArchitect();
    const output = { ...asRow(doer.outputData) };
    delete output['validationRecord'];
    doer.outputData = output;
    const row = judgeRow(viewOf({ attempts: [doer, reviewer()] }));
    expect(row).toMatchObject({ supports: 1, contradicts: 0, unsupported: 0, calledOut: 0 });
  });

  it('the same record unmarked gives the counts the registered check always gave', () => {
    expect(judgeRow(gateView())).toMatchObject({
      rounds: 2,
      calls: 4,
      supports: 2,
      contradicts: 3,
      unsupported: 1,
      notChecked: 1,
      dropped: 1,
      calledOut: 4,
    });
  });
});

function judgeCaught(view: RecordView): unknown[] {
  return (reviewReadyCheckV2.run(view).rows ?? [])
    .filter((row) => row['role'] === 'doer' && row['caughtByJudge'] === true)
    .map((row) => row['ref']);
}

describe('review.ready_check@2 on a revise', () => {
  it('a carried call is never this run’s judge catch', () => {
    expect(judgeCaught(revisedView())).toEqual([]);
    const dropped = (reviewReadyCheckV2.run(revisedView()).rows ?? []).filter(
      (row) => row['judgeDropped'] === true,
    );
    expect(dropped).toEqual([]);
  });

  it('the same record unmarked: the judge’s catches as before', () => {
    expect(judgeCaught(gateView())).toEqual(
      expect.arrayContaining(['chk.retry#2', 'chk.retry#3', 'chk.retry#4', 'chk.retry#5']),
    );
  });
});
