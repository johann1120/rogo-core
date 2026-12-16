// What the executor does about a run's asks of the person around one attempt
// (_plans/mvp-rework/05-asking-the-person.md, "Engine, host and executor edits"):
//
//   - a `drafted` ask of the step key with no ticket (a worker died between the ask and its
//     ticket) is withdrawn
//   - every run is told what the person answered anywhere in the change request
//     (`AgentContext.personAnswers`, B-23) — every answered ask of every step and run, the re-run
//     carrying an answer told its own step key's through its continuation instead
//   - a run whose type the frozen settings list may ask: `AgentContext.askPerson` — the cap, the
//     step key's asks so far in the attempt's round (a redo's round starts a fresh budget; an
//     unplaced record counts the step key's, as before rounds), what the person answered in the
//     change request (the repeat-question check)
//   - a re-run that carries the answers (`answerTo`): the asking session carried on through 04's
//     `continueRun` (trigger `answer`) — resumed with the answers, or, when 01 refuses the resume,
//     fresh with `## Answers from the person` for every answered ask of the step key — the draft
//     picked up from the asking record (`hydrateFrom`), and the ask stamped delivered
//
// Only for a change request's run whose store is wired.

import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import type { ExecuteActivityInput } from '../../../core/domain/inputs.js';
import { askPersonFor, askPersonRunOf } from '../../../core/human-loop/asks/ask-person-for.js';
import { askRoundsOf } from '../../../core/human-loop/asks/ask-rounds.js';
import {
  answersSection,
  crAnswersSection,
  renderAnswers,
} from '../../../core/human-loop/asks/render-answers.js';
import { findPersonAskStore, type PersonAskRow } from '../../../core/ports/PersonAsks.port.js';
import { continueRun } from './session-continuation.js';

export interface PersonAskAttemptInput {
  readonly input: ExecuteActivityInput;
  readonly context: AgentContext;
  // `<stepId>--<activityType>` and its key with the cycle.
  readonly stepId: string;
  readonly stepKey: string;
}

// The ask a re-run answers is not one it can read.
export class AskNotAnsweredError extends Error {
  constructor(askId: string, why: string) {
    super(`answerTo ${askId}: ${why}`);
    this.name = 'AskNotAnsweredError';
  }
}

export async function beginPersonAskAttempt(args: PersonAskAttemptInput): Promise<void> {
  const store = findPersonAskStore();
  if (store === undefined) return;
  const { input, context, stepKey } = args;
  await store.withdrawDrafted(input.changeRequestId, stepKey);
  const asks = await store.listForChangeRequest(input.changeRequestId);
  // A re-run carrying an answer is told its own step key's answers by its continuation (the resumed
  // session's message, or a fresh start's section), so they are not listed twice.
  const personAnswers = crAnswersSection(
    input.answerTo === undefined ? asks : asks.filter((ask) => ask.stepKey !== stepKey),
  );
  if (personAnswers !== '') context.personAnswers = personAnswers;
  const settings = askPersonFor(
    await getFrozenSettings().read(input.changeRequestId),
    input.activityType,
    { member: input.panel?.role === 'member' },
  );
  const rounds =
    settings === null
      ? undefined
      : await askRoundsOf(input.changeRequestId, context.activityRecordId);
  const askPerson = askPersonRunOf(settings, asks, stepKey, rounds);
  if (askPerson !== undefined) context.askPerson = askPerson;
  if (input.answerTo !== undefined) {
    await carryAnswers(context, input.answerTo, stepKey, asks);
    await store.markDelivered(input.answerTo, new Date());
  }
}

function carryAnswers(
  context: AgentContext,
  askId: string,
  stepKey: string,
  asks: readonly PersonAskRow[],
): Promise<void> {
  const ask = asks.find((a) => a.id === askId);
  if (ask === undefined) throw new AskNotAnsweredError(askId, 'no such ask');
  if (ask.stepKey !== stepKey) {
    throw new AskNotAnsweredError(askId, `it was asked at ${ask.stepKey}, not ${stepKey}`);
  }
  if (ask.answers === null) throw new AskNotAnsweredError(askId, 'it holds no answers');
  context.hydrateFrom = ask.activityRecordId;
  if (context.seat !== undefined) {
    continueRun(context, {
      anchorSeat: context.seat,
      message: renderAnswers(ask),
      freshSection: answersSection(asks.filter((a) => a.stepKey === stepKey)),
      trigger: 'answer',
    });
  }
  return Promise.resolve();
}
