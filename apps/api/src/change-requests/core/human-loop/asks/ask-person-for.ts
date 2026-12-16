// Whether a run may ask the person (_plans/mvp-rework/05-asking-the-person.md, "Turning it on"):
// the change request's frozen `workflow.askPerson.*` settings — its type listed, a cap above 0 —
// and never a panel member's seat (members run in parallel inside the panel's scope; the
// consolidator does ask). Pure: the executor reads the snapshot and the step's asks.

import type { AskPersonRun } from '../../../../agent-execution/core/domain/agent.js';
import {
  type FrozenSettings,
  frozenValue,
} from '../../../../platform/core/domain/settings/frozen.js';
import {
  ASK_PERSON_ACTIVITIES,
  ASK_PERSON_JUDGE_DEADLINE_MS,
  ASK_PERSON_JUDGE_MAX_FALLBACKS,
  ASK_PERSON_JUDGE_SLOT_WAIT_MS,
  ASK_PERSON_JUDGE_TRIES,
  ASK_PERSON_MAX_PER_STEP,
} from '../../../../platform/core/domain/settings/workflow.js';
import type { PersonAskRow } from '../../ports/PersonAsks.port.js';
import { itemText } from './rules.js';

export interface AskPersonSettings {
  readonly maxPerStep: number;
  readonly judgeDeadlineMs: number;
  readonly judgeMaxAttempts: number;
  readonly judgeMaxFallbacks: number;
  readonly judgeSlotWaitMs: number;
}

export function askPersonFor(
  frozen: FrozenSettings | null,
  activityType: string,
  seat: { readonly member: boolean },
): AskPersonSettings | null {
  if (seat.member) return null;
  const listed = frozenValue(frozen, ASK_PERSON_ACTIVITIES);
  if (!listed.includes(activityType)) return null;
  const maxPerStep = frozenValue(frozen, ASK_PERSON_MAX_PER_STEP);
  if (maxPerStep <= 0) return null;
  return {
    maxPerStep,
    judgeDeadlineMs: frozenValue(frozen, ASK_PERSON_JUDGE_DEADLINE_MS),
    judgeMaxAttempts: frozenValue(frozen, ASK_PERSON_JUDGE_TRIES),
    judgeMaxFallbacks: frozenValue(frozen, ASK_PERSON_JUDGE_MAX_FALLBACKS),
    judgeSlotWaitMs: frozenValue(frozen, ASK_PERSON_JUDGE_SLOT_WAIT_MS),
  };
}

// Where a step's asks sit in run history (_plans/activity-data-model.md 1.4): the round the asking
// attempt's record is placed in, and the round of each ask's record. Read by `askRoundsOf`.
export interface AskRounds {
  // Null when the attempt's record is unplaced (from before run history): the budget is the step
  // key's, as before rounds.
  readonly roundId: string | null;
  roundOf(activityRecordId: string): string | null;
}

// What one run of a step may ask, for the executor and a hosted session alike: the frozen settings,
// the asks so far (those asked) of its step key in its ROUND — a redo opens a new round of the same
// step key, and its budget starts fresh — and what the person answered anywhere in the change
// request (`priorItemsOf`, B-23: an answer is a fact about the change request, not about the step
// that asked). Without a placed round (`rounds` absent, or the attempt's record unplaced), every ask
// of the step key counts, as before rounds. Undefined when the run may not ask.
export function askPersonRunOf(
  settings: AskPersonSettings | null,
  asks: readonly PersonAskRow[],
  stepKey: string,
  rounds?: AskRounds,
): AskPersonRun | undefined {
  if (settings === null) return undefined;
  const roundId = rounds?.roundId ?? null;
  const inRound = (ask: PersonAskRow): boolean =>
    roundId === null || rounds?.roundOf(ask.activityRecordId) === roundId;
  return {
    ...settings,
    askedSoFar: asks.filter((a) => a.stepKey === stepKey && a.state === 'asked' && inRound(a))
      .length,
    priorItems: priorItemsOf(asks),
  };
}

// What the person answered in the change request, whichever step, cycle, round or run asked: the
// text of each answered item of every answered ask — what a repeat of an answered question is
// refused against (`askProblems`). Built from the asks alone, with or without the run's settings.
export function priorItemsOf(asks: readonly PersonAskRow[]): string[] {
  return asks.flatMap((ask) =>
    ask.answers === null
      ? []
      : ask.items
          .filter((shown) => ask.answers?.some((a) => a.itemId === shown.item.id) === true)
          .map((shown) => itemText(shown.item)),
  );
}
