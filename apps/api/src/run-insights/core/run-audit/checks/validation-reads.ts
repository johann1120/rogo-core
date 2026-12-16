// What the audit checks read of a doer's in-session validation (in-session-doer-validation 5.6,
// 10.4), off a stored output: the delivery's summary (`outputData.validation.judge` — per `must`
// answered holds, the judge's latest result on THAT answer, its work digest matched by the
// server, and the doer's reply beside it) and the full record the draft kept
// (`outputData.validationRecord.judge` — every round, every result, every reply). The summary
// says what stood when the work was delivered; the record says what happened on the way. Both
// are server-owned (`validation-record.ts`); a record from before 5.6 carries neither. Both are
// the record's `run` part, read through the contract reader (`reads.ts` `runPartOf`); the record
// through its one stored schema (`readValidationRecord`). Pure.
//
// A doer's revise (obligation-list-review-and-scoped-revision 3.3) starts its record from its
// base's calls, each marked `carriedFrom`: the base's run made them, not this one. The record's
// `results` are this run's own; the carried ones are kept apart (`carried`), so no check counts a
// carried call as the run's. Only records written since 3.3 carry the mark — on every earlier
// record `carried` is empty and `results` is every result, as before.

import { readValidationRecord } from '@rogo/api-schemas';

import type { AttemptView } from '../../run-analysis/checks/record-view.js';
import { childOf, childrenOf, numberOf, type Row, rowOf, runPartOf, textOf } from './reads.js';

// The judge's own calls; `not_checked` and `dropped` are results, not calls.
const JUDGE_CALLS = new Set(['supports', 'contradicts', 'unsupported']);

export interface JudgedResultView {
  obligationId: string;
  // `supports` | `contradicts` | `unsupported` | `not_checked` | `dropped`.
  result: string;
  // A `dropped` result's call — what the judge said and the doer was never told.
  call: string | null;
  workDigest: string | null;
  round: number | null;
  // A `not_checked` result's reason; a `dropped` one's bound.
  reason: string | null;
  sentence: string | null;
  // The delivery whose run made the call, when a revise carried it (3.3); null: this run's own.
  carriedFrom: string | null;
}

// The judge's call on an entry: the result itself, or what a `dropped` result's call was; null
// when there was no call (`not_checked`).
export function callOf(entry: Pick<JudgedResultView, 'result' | 'call'>): string | null {
  if (JUDGE_CALLS.has(entry.result)) return entry.result;
  if (entry.result === 'dropped' && entry.call !== null && JUDGE_CALLS.has(entry.call)) {
    return entry.call;
  }
  return null;
}

// A call against the answer: `contradicts` or `unsupported`.
export function isProblem(call: string | null): boolean {
  return call === 'contradicts' || call === 'unsupported';
}

// A call against the answer that the doer was told about (`dropped` ones never were).
export function wasTold(entry: Pick<JudgedResultView, 'result'>): boolean {
  return entry.result === 'contradicts' || entry.result === 'unsupported';
}

function resultOf(row: Row): JudgedResultView | null {
  const obligationId = textOf(row, 'obligationId');
  const result = textOf(row, 'result');
  if (obligationId === null || result === null) return null;
  return {
    obligationId,
    result,
    call: textOf(row, 'call'),
    workDigest: textOf(row, 'workDigest'),
    round: numberOf(row, 'round'),
    reason: textOf(row, 'reason'),
    sentence: textOf(row, 'sentence'),
    carriedFrom: textOf(row, 'carriedFrom'),
  };
}

export interface DeliveredJudgementView extends JudgedResultView {
  // The doer's `judgeReply` on the delivered item.
  reply: string | null;
}

export interface JudgeSummaryView {
  rounds: number | null;
  calls: number | null;
  // By obligation id: the judge's latest result on the delivered answer.
  answers: ReadonlyMap<string, DeliveredJudgementView>;
}

/** The delivery's judge summary; null when the output carries none (no judge, or before 5.6). */
export function judgeSummaryOf(attempt: AttemptView): JudgeSummaryView | null {
  const judge = childOf(rowOf(runPartOf(attempt).validation), 'judge');
  if (judge === null) return null;
  const answers = new Map<string, DeliveredJudgementView>();
  for (const row of childrenOf(judge, 'answers')) {
    const result = resultOf(row);
    if (result !== null)
      answers.set(result.obligationId, { ...result, reply: textOf(row, 'reply') });
  }
  return { rounds: numberOf(judge, 'rounds'), calls: numberOf(judge, 'calls'), answers };
}

export interface JudgeRecordView {
  // Rounds that asked the judge at least once, and the calls they made.
  rounds: number;
  calls: number;
  // Every result of every round of THIS run, in the order they were written.
  results: JudgedResultView[];
  // The calls a revise carried from its base (3.3), in the order they were written; `[]` on a
  // run that carried none.
  carried: JudgedResultView[];
}

/**
 * The full judge record the draft kept; null when the output carries none. Read through the one
 * stored schema (`readValidationRecord`, which the api writes it by and the web reads it by): an
 * entry that does not parse is left out.
 */
export function judgeRecordOf(attempt: AttemptView): JudgeRecordView | null {
  const record = readValidationRecord(runPartOf(attempt).validationRecord);
  if (record === null) return null;
  const rounds = record.judge.rounds.map((round) => round.calls);
  const all = record.judge.results.flatMap((row) => {
    const result = resultOf(row);
    return result === null ? [] : [result];
  });
  return {
    rounds: rounds.filter((calls) => calls > 0).length,
    calls: rounds.reduce((sum, calls) => sum + calls, 0),
    results: all.filter((result) => !isCarried(result)),
    carried: all.filter((result) => isCarried(result)),
  };
}

/** A call a revise carried from its base (3.3) — not one its own run made. */
export function isCarried(entry: Pick<JudgedResultView, 'carriedFrom'>): boolean {
  return entry.carriedFrom !== null;
}

/** Whether a text field says something: present and not blank. */
export function said(text: string | null): text is string {
  return text !== null && text.trim() !== '';
}
