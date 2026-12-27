// The judge of a run's ask (_plans/mvp-rework/05-asking-the-person.md, "The judges"): is each item
// an honest question worth a person's time — a real choice the run cannot settle from what it has —
// or a task only the person can do? One call per ask, every item.
//
// A port because the judge is a model call and every test states the calls it wants. Unlike the
// obligation judge it never fails the step: a judge that is not assigned, busy, too slow or out of
// shape lets the items through marked "not checked". Never throws.

import type { AskJudgeVerdict, PersonAskItem } from '@rogo/api-schemas';

export interface AskJudgeRequest {
  readonly openQuestions?: readonly unknown[];
  readonly changeRequestId: string;
  // Where `ask_judge` is resolved; the change request's own repository when absent.
  readonly repositoryId?: string;
  readonly activityType: string;
  readonly stepKey: string;
  readonly items: readonly PersonAskItem[];
  // The judge's whole bound, every try included (`workflow.askPerson.judgeDeadlineMs`); past it
  // the items go through `not_checked` (`failed`).
  readonly deadlineMs: number;
  // Frozen ask-judge bounds; absent on callers created before the settings were added.
  readonly maxAttempts?: number;
  readonly maxUpstreamRetries?: number;
  // The turn caps in each unit (_plans/agent-run-caps-as-settings.md 2.3).
  readonly turnCaps?: { readonly maxTurns?: number; readonly maxToolCalls?: number };
  readonly maxFallbacks?: number;
  readonly slotWaitMs?: number;
  readonly correlationId?: string;
  readonly signal?: AbortSignal;
}

export interface AskJudgeItemVerdict {
  readonly itemId: string;
  readonly verdict: AskJudgeVerdict;
  // One sentence: why. Handed back to the run for `decide` / `unclear`.
  readonly reason: string;
}

// Why no judge answered:
//   no_judge     the `ask_judge` assignment is not a model (the Null agent, a person, a system)
//   unavailable  every link of its chain was busy at once
//   failed       the runs failed, timed out or answered out of shape, every try
export type AskJudgeUnavailable = 'no_judge' | 'unavailable' | 'failed';

export type AskJudgeResult =
  | {
      readonly status: 'judged';
      // One per item asked; an item the model left out is not here (it goes through unchecked).
      readonly verdicts: readonly AskJudgeItemVerdict[];
      // `<harness>/<model>` of the link that judged.
      readonly model: string;
      readonly tries: number;
    }
  | {
      readonly status: 'not_checked';
      readonly reason: AskJudgeUnavailable;
      readonly model?: string;
      readonly tries: number;
      // What went wrong, for the audit and the log.
      readonly detail?: string;
      // What it was decided on — the judge's reply, scrubbed and at most 4 KB
      // (`failureEvidence`, run-logging 2.5) — for the log. Absent when there was none.
      readonly evidence?: string;
    };

export interface IAskJudge {
  // Never throws.
  judge(request: AskJudgeRequest): Promise<AskJudgeResult>;
}

let _impl: IAskJudge | undefined;

export function registerAskJudge(impl: IAskJudge): void {
  _impl = impl;
}

// Undefined where none is wired: every ask then goes through "not checked" (`no_judge`).
export function findAskJudge(): IAskJudge | undefined {
  return _impl;
}

export function resetAskJudge(): void {
  _impl = undefined;
}
