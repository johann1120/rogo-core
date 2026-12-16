// Why a step's attempt runs (_plans/cr-retro/detailed-design.md §4, 1.3, revised): the rule
// `step.attempt_started` carries as `trigger`, in one place so the executor and its tests
// agree. Send-backs and redos are attempts, not retries; a retry is `resume`, or a Temporal
// attempt above 1 on the same record.
//
// Two rules (_plans/activity-data-model.md, 3.5):
//   - `roundAttemptTrigger`, for a record placed in a round: the round's first attempt of a seat
//     says why the ROUND opened — stored once on the round by the workflow (`opened_by`,
//     `redo_request_id`), never guessed; a later attempt of the seat in the same round is a
//     `resume`, `answer` or `carry_on`.
//   - `stepTrigger`, the fallback for a record with no round (a CR from before run history, or a
//     placement that could not be read): today's guess from the step's previous record and the
//     change request's applied redos.

import type { StepTrigger } from '@rogo/audit-events';

// An earlier record of the same step id (any cycle).
export interface PriorStepRecord {
  readonly id: string;
  readonly status: string;
  readonly startedAt: Date | null;
}

export interface AppliedRedo {
  readonly number: number;
  readonly appliedAt: Date;
}

export interface StepTriggerInput {
  // The latest earlier record of this step id, null on the first.
  readonly previous: PriorStepRecord | null;
  readonly cycle: number;
  // The change request's applied redos.
  readonly redos: readonly AppliedRedo[];
  // The attempt claimed a carried-on step-in (04-join-any-session): it carries on that session.
  readonly carriedOn?: boolean;
  // The attempt carries the person's answers to this ask (05-asking-the-person).
  readonly answerTo?: string;
}

const ENDED_BADLY = new Set(['failed', 'cancelled']);

/**
 * A carried-on step-in → `carry_on`; the person's answers to an ask → `answer`; the previous record failed or was cancelled → `resume`; a redo applied after the previous
 * record started → `redo` (the latest such); cycle > 1 → `send_back`; otherwise `first`. A
 * redo with no instructions and every later step a redo runs again are `redo` too — they
 * find an earlier record that ended well, older than the redo.
 */
export function stepTrigger(input: StepTriggerInput): {
  trigger: StepTrigger;
  redoNumber?: number;
} {
  const { previous } = input;
  if (input.carriedOn === true) return { trigger: 'carry_on' };
  if (input.answerTo !== undefined) return { trigger: 'answer' };
  if (previous !== null && ENDED_BADLY.has(previous.status)) return { trigger: 'resume' };
  if (previous !== null) {
    const since = previous.startedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    const redo = input.redos
      .filter((r) => r.appliedAt.getTime() > since)
      .reduce<AppliedRedo | null>(
        (latest, r) => (latest === null || r.number > latest.number ? r : latest),
        null,
      );
    if (redo !== null) return { trigger: 'redo', redoNumber: redo.number };
  }
  return { trigger: input.cycle > 1 ? 'send_back' : 'first' };
}

// Why the record's round opened, as the round row stores it; `redoNumber` is the stored redo
// request's number, when the reader could find it.
export interface RoundOpeningFact {
  readonly openedBy: 'first' | 'send_back' | 'redo';
  readonly redoNumber?: number;
}

export interface RoundAttemptTriggerInput {
  readonly opening: RoundOpeningFact;
  // The latest earlier record of the same seat in the same round; null on the seat's first.
  readonly previous: PriorStepRecord | null;
  readonly carriedOn?: boolean;
  readonly answerTo?: string;
}

/**
 * A carried-on step-in → `carry_on`; the person's answers to an ask → `answer`; an earlier attempt
 * of the seat in this round → `resume`; else the seat's first attempt in the round: why the round
 * opened (`first`, `send_back`, or `redo` with its number). No redo is read off timestamps.
 */
export function roundAttemptTrigger(input: RoundAttemptTriggerInput): {
  trigger: StepTrigger;
  redoNumber?: number;
} {
  if (input.carriedOn === true) return { trigger: 'carry_on' };
  if (input.answerTo !== undefined) return { trigger: 'answer' };
  if (input.previous !== null) return { trigger: 'resume' };
  const { openedBy, redoNumber } = input.opening;
  if (openedBy === 'redo')
    return redoNumber === undefined ? { trigger: 'redo' } : { trigger: 'redo', redoNumber };
  return { trigger: openedBy };
}
