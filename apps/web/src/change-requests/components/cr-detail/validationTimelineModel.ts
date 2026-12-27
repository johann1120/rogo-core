// The checks a doer's run went through before it delivered (in-session-doer-validation 11.4) —
// the data behind `<ValidationTimeline>`, read off the one record, never fetched: each refused
// submit with the codes its refusal named (`submitRejections`, the last one's text in
// `lastRejection`), each ready-for-review turn with its questions (the validation record) and the
// doer's answers (the payload's `readyCheck`), each round of the independent judge with its calls
// and the doer's replies, every follow-up a bound dropped, then the accepted submit.
//
// Generic: any record carrying these fields has a timeline; nothing here reads an activity type.
// A record with none of them has no timeline (null), so its card shows no empty section.
//
// The order is the run's: a refusal carries no time, so the refusals come first, in the order the
// gate refused them (the run's checks start once a submit is accepted, and every refusal there is
// then counted with them); the ready turns, the judge's rounds and the drops follow by their own
// times; the accepted submit closes it.
//
// The accepted submit's number is the run's own count of its submits (`submitAttempts`), never
// the refusals + 1: a ready-for-review turn or the judge's follow-up leads to a resubmit that is
// no refusal. Where the count was not recorded the number is shown only when nothing but
// refusals can have led to a resubmit; otherwise the submit is "accepted" with no number.
//
// A revise (obligation-list-review-and-scoped-revision 3.3) starts from its base's judge calls,
// each marked `carriedFrom`: they open the timeline as what the run started from, one entry per
// record they came from, and are never one of this run's rounds or counted as its calls.

import { joinReadyAnswers, type Obligation, type ReadyCheckItem } from '@rogo/api-schemas';

import type {
  ActivityRecordRow,
  DeliveredValidationWire,
  DroppedFollowUpWire,
  IssuedQuestionWire,
  JudgedEntryWire,
  JudgeRoundWire,
  ValidationRecordWire,
} from '../../lib/snapshotTypes';
import {
  deliveredValidationOf,
  lastRejectionOf,
  readyCheckAnswersOf,
  type SubmitRefusal,
  submitRefusalsOf,
  validationRecordOf,
} from '../../lib/validationRecord';
import { doerOf, isProblemCall } from './obligationLedgerModel';
import { contractPayload } from './stepPanelKit';

// One question of a ready-for-review turn, with the doer's answer to it.
export interface ReadyQuestion {
  readonly ref: string;
  readonly obligationId?: string | undefined;
  readonly level?: IssuedQuestionWire['level'];
  // The risk or guess a step's own question is about, as it read when the question was asked.
  readonly subject?: string | undefined;
  readonly answer: ReadyCheckItem | null;
}

// What became of one contradicts / unsupported call: the doer fixed the work (a later round
// supports it), replied and kept the answer, was never told (a bound dropped it), or none yet.
export type CallAftermath = 'fixed' | 'replied' | 'never_told' | 'open';

export interface RoundCall {
  readonly entry: JudgedEntryWire;
  // The obligation as the doer's list states it; null when the record carries no list.
  readonly obligation: Obligation | null;
  // The doer's reply to this round's call on it.
  readonly reply: string | null;
  // Only on a contradicts / unsupported call.
  readonly aftermath: CallAftermath | null;
}

export type TimelineEntry =
  | {
      readonly kind: 'refused';
      readonly refusal: SubmitRefusal;
      // The text the model was shown — kept for the last refusal only.
      readonly text: string | null;
    }
  | {
      readonly kind: 'ready_check';
      readonly at: string;
      readonly questions: readonly ReadyQuestion[];
      // False: the record keeps no issued questions (stored before 5.6) — the questions are the
      // doer's answers.
      readonly asked: boolean;
    }
  | {
      readonly kind: 'judge_round';
      readonly at: string;
      readonly round: JudgeRoundWire;
      readonly calls: readonly RoundCall[];
    }
  | {
      // The judge's calls a revise carried from its base: made in that record's run.
      readonly kind: 'judge_carried';
      readonly from: string;
      readonly calls: readonly RoundCall[];
    }
  | { readonly kind: 'dropped'; readonly at: string; readonly dropped: DroppedFollowUpWire }
  | { readonly kind: 'self_review'; readonly at: string }
  | { readonly kind: 'accepted'; readonly submits: SubmitCount };

/** How many submits a run made, and which of them the gate accepted. */
export interface SubmitCount {
  // A submit was accepted.
  readonly delivered: boolean;
  // The accepted submit's number; null when none was accepted, or when the number is not known.
  readonly accepted: number | null;
  // Every submit the run made (`submitAttempts`); null when not recorded.
  readonly attempts: number | null;
  readonly refused: number;
  // Submits made after an in-session check (a ready-for-review turn, a judge's follow-up) rather
  // than after a refusal; null when the attempts are not known or nothing was accepted.
  readonly afterCheck: number | null;
}

/**
 * The run's submits: the accepted one is the last attempt. With `submitAttempts` not recorded (or
 * fewer than the refusals it must include), the refusals + 1 only while the run went through no
 * in-session check — a check may have led to a resubmit, so the number is then unknown (null).
 */
export function submitCountOf(
  record: Pick<ActivityRecordRow, 'submitAttempts'> | null,
  run: { readonly refused: number; readonly accepted: boolean; readonly checked: boolean },
): SubmitCount {
  const { refused, accepted, checked } = run;
  const raw = record?.submitAttempts;
  const least = refused + (accepted ? 1 : 0);
  const attempts =
    typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && raw >= least ? raw : null;
  if (!accepted) return { delivered: false, accepted: null, attempts, refused, afterCheck: null };
  if (attempts !== null) {
    const afterCheck = attempts - 1 - refused;
    return { delivered: true, accepted: attempts, attempts, refused, afterCheck };
  }
  const known = checked ? null : refused + 1;
  return { delivered: true, accepted: known, attempts: null, refused, afterCheck: null };
}

/** "3 submits: 0 refused, 2 after a check" — null when no submit followed a check. */
export function submitTallyLine(submits: SubmitCount): string | null {
  if (submits.attempts === null || submits.afterCheck === null || submits.afterCheck === 0) {
    return null;
  }
  return `${String(submits.attempts)} submits: ${String(submits.refused)} refused, ${String(
    submits.afterCheck,
  )} after a check`;
}

export interface TimelineCounts {
  readonly refused: number;
  // Ready-check answers that changed the work or the claim.
  readonly changed: number;
  // Obligations the judge called contradicts / unsupported, and of those the ones fixed in the
  // work and the ones the doer answered instead.
  readonly judged: number;
  readonly fixed: number;
  readonly replied: number;
  // Calls a revise carried from its base — none of them this run's.
  readonly carried: number;
}

export interface ValidationTimelineModel {
  readonly entries: readonly TimelineEntry[];
  readonly counts: TimelineCounts;
}

function readyEntries(
  validationRecord: ValidationRecordWire | null,
  delivered: DeliveredValidationWire | null,
  answers: readonly ReadyCheckItem[],
): TimelineEntry[] {
  const turns = validationRecord?.readyCheck ?? delivered?.readyCheck ?? [];
  if (turns.length === 0) {
    if (answers.length === 0) return [];
    return [
      {
        kind: 'ready_check',
        at: '',
        asked: false,
        questions: answers.map((answer) => ({ ref: answer.ref, answer })),
      },
    ];
  }
  const joined = joinReadyAnswers(turns, answers);
  return turns.map((turn, at) => ({
    kind: 'ready_check',
    at: turn.issuedAt,
    asked: true,
    questions: turn.questions.map((question, index) => ({
      ref: question.ref,
      obligationId: question.obligationId,
      level: question.level,
      subject: question.subject,
      answer: joined.at(at)?.at(index) ?? null,
    })),
  }));
}

// A later round's call on the same obligation supports it, or the delivery's does.
function fixedLater(
  entry: JudgedEntryWire,
  results: readonly JudgedEntryWire[],
  delivered: DeliveredValidationWire | null,
): boolean {
  const later = results.some(
    (other) =>
      other.obligationId === entry.obligationId &&
      other.round > entry.round &&
      other.result === 'supports',
  );
  if (later) return true;
  const final = delivered?.judge?.answers.find((a) => a.obligationId === entry.obligationId);
  return final?.result === 'supports' && (final.round ?? 0) > entry.round;
}

function aftermathOf(
  entry: JudgedEntryWire,
  reply: string | null,
  results: readonly JudgedEntryWire[],
  delivered: DeliveredValidationWire | null,
): CallAftermath | null {
  if (!isProblemCall(entry)) return null;
  if (entry.result === 'dropped') return 'never_told';
  if (fixedLater(entry, results, delivered)) return 'fixed';
  return reply === null ? 'open' : 'replied';
}

function roundEntries(
  validationRecord: ValidationRecordWire | null,
  delivered: DeliveredValidationWire | null,
  obligations: ReadonlyMap<string, Obligation>,
): Extract<TimelineEntry, { kind: 'judge_round' }>[] {
  if (validationRecord === null) return [];
  const { rounds, results, replies } = validationRecord.judge;
  return rounds.map((round) => ({
    kind: 'judge_round',
    at: round.startedAt,
    round,
    calls: results
      .filter((entry) => entry.round === round.round && entry.carriedFrom === undefined)
      .map((entry) => {
        const reply =
          replies.find((r) => r.obligationId === entry.obligationId && r.round === round.round)
            ?.reply ?? null;
        return {
          entry,
          obligation: obligations.get(entry.obligationId) ?? null,
          reply,
          aftermath: aftermathOf(entry, reply, results, delivered),
        };
      }),
  }));
}

// The calls a revise carried, one entry per record they came from, in the record's order.
function carriedEntries(
  validationRecord: ValidationRecordWire | null,
  delivered: DeliveredValidationWire | null,
  obligations: ReadonlyMap<string, Obligation>,
): Extract<TimelineEntry, { kind: 'judge_carried' }>[] {
  if (validationRecord === null) return [];
  const { results, replies } = validationRecord.judge;
  const bySource = new Map<string, RoundCall[]>();
  for (const entry of results) {
    const from = entry.carriedFrom;
    if (from === undefined) continue;
    const reply =
      replies.find((r) => r.obligationId === entry.obligationId && r.round === entry.round)
        ?.reply ?? null;
    bySource.set(from, [
      ...(bySource.get(from) ?? []),
      {
        entry,
        obligation: obligations.get(entry.obligationId) ?? null,
        reply,
        aftermath: aftermathOf(entry, reply, results, delivered),
      },
    ]);
  }
  return [...bySource].map(([from, calls]) => ({ kind: 'judge_carried', from, calls }));
}

function countsOf(
  refusals: number,
  answers: readonly ReadyCheckItem[],
  rounds: readonly Extract<TimelineEntry, { kind: 'judge_round' }>[],
  carried: readonly Extract<TimelineEntry, { kind: 'judge_carried' }>[],
): TimelineCounts {
  // Per obligation the judge called, its last aftermath: a fix in a later round wins.
  const last = new Map<string, CallAftermath>();
  for (const round of rounds) {
    for (const call of round.calls) {
      if (call.aftermath === null) continue;
      const before = last.get(call.entry.obligationId);
      if (before !== 'fixed') last.set(call.entry.obligationId, call.aftermath);
    }
  }
  const after = [...last.values()];
  return {
    refused: refusals,
    changed: answers.filter((answer) => answer.outcome === 'changed').length,
    judged: last.size,
    fixed: after.filter((a) => a === 'fixed').length,
    replied: after.filter((a) => a === 'replied').length,
    carried: carried.reduce((n, entry) => n + entry.calls.length, 0),
  };
}

/**
 * The run's checks before it delivered, in order, with their counts — or null when the record
 * went through none: no refused submit, no ready-for-review turn, no judge round, no drop.
 */
export function validationTimelineOf(
  record: ActivityRecordRow | null,
): ValidationTimelineModel | null {
  if (record === null) return null;
  const refusals = submitRefusalsOf(record);
  const validationRecord = validationRecordOf(record);
  const delivered = deliveredValidationOf(record);
  const answers = readyCheckAnswersOf(record);
  const obligations = new Map(
    (doerOf(record)?.ledger?.obligations ?? []).map((obligation) => [obligation.id, obligation]),
  );
  const ready = readyEntries(validationRecord, delivered, answers);
  const rounds = roundEntries(validationRecord, delivered, obligations);
  const carried = carriedEntries(validationRecord, delivered, obligations);
  const dropped: TimelineEntry[] = (
    validationRecord?.droppedFollowUps ??
    delivered?.droppedFollowUps ??
    []
  ).map((d) => ({ kind: 'dropped', at: d.at, dropped: d }));
  const selfReview: TimelineEntry[] =
    validationRecord?.selfReview === undefined
      ? []
      : [{ kind: 'self_review', at: validationRecord.selfReview.askedAt }];
  if (
    refusals.length === 0 &&
    ready.length === 0 &&
    selfReview.length === 0 &&
    rounds.length === 0 &&
    dropped.length === 0 &&
    carried.length === 0
  ) {
    return null;
  }
  const lastText = lastRejectionOf(record);
  const accepted = contractPayload(record) !== null;
  const timed = [...ready, ...selfReview, ...rounds, ...dropped]
    .map((entry, i) => ({ entry, i }))
    .toSorted((a, b) => timeOf(a.entry).localeCompare(timeOf(b.entry)) || a.i - b.i)
    .map(({ entry }) => entry);
  const entries: TimelineEntry[] = [
    // What the run started from comes first.
    ...carried,
    ...refusals.map(
      (refusal, i): TimelineEntry => ({
        kind: 'refused',
        refusal,
        text: i === refusals.length - 1 ? lastText : null,
      }),
    ),
    ...timed,
    ...(accepted
      ? [
          {
            kind: 'accepted',
            submits: submitCountOf(record, {
              refused: refusals.length,
              accepted,
              checked: ready.length > 0 || rounds.length > 0 || selfReview.length > 0,
            }),
          } as const,
        ]
      : []),
  ];
  return { entries, counts: countsOf(refusals.length, answers, rounds, carried) };
}

function timeOf(entry: TimelineEntry): string {
  return 'at' in entry ? entry.at : '';
}
