// Park triage's answer about a change request's current park, as `unblock_cr` reads it
// (_plans/dispatcher-keeps-work-moving.md 3.4, 3.6):
//
//   - An error of no known class is classified by a model into the table's classes only — through
//     `decide('park_triage', …)`, the question every error park is asked already (its stored row,
//     by the park's subject; asked here only when none is). Its `error_class` and `cause` answers
//     map onto `transient` or `provider_down`; anything else is no class. A model's class never
//     acts alone: the service makes it a suggestion a person approves. Never a free-form action.
//   - The `park_resume` row: the same answer, as `DecideResult`, with `parkResumeRefusal` (steps
//     1–3 of `park-resume.ts`) saying whether that row would act. The act itself is
//     `considerParkResume` with this result, so the row has one implementation.
//
// Never throws: what cannot be read is no answer, and no answer never acts.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { bounded } from '../decide/act/bounded.js';
import { parkResumeRefusal } from '../decide/act/park-resume.js';
import type { DecideResult } from '../decide/decide.js';
import { decide, effectiveModeOf } from '../decide/decide.js';
import { CAUSE, ERROR_CLASS } from '../decide/park-triage/questions.js';
import { parkRequest, parkToTriage, type TriagedPark } from '../decide/park-triage/state.js';
import { parkSubject } from '../decide/park-triage/subject.js';
import type { IDecisionLog } from '../decide/ports/DecisionLog.port.js';
import type { IParkFacts } from '../decide/ports/ParkFacts.port.js';
import type { Answer } from '../decide/types.js';
import type { UnblockClass } from '../ports/Unblock.port.js';

export const PARK_TRIAGE = 'park_triage';

export interface ParkAnswer {
  readonly decisionId: string | null;
  readonly model: string | null;
  // Each answer in a word: a choice's option, a Noul's P(yes).
  readonly answers: Readonly<Record<string, string>>;
  // The table class the answer names; null: none of them.
  readonly class: UnblockClass | null;
  // The park and the answer, for the `park_resume` row's act; null when the park is not one park
  // triage asks about (an interrupted park, a person's wait, a merge conflict).
  readonly triaged: TriagedPark | null;
  readonly result: DecideResult | null;
  // Why the `park_resume` row would not act; null when it would (steps 1–3 pass).
  readonly parkResumeRefused: string | null;
}

export interface ParkAnswerDeps {
  readonly parks: Pick<IParkFacts, 'of'>;
  readonly log: Pick<IDecisionLog, 'bySubject'>;
  readonly timeoutMs: number;
  // Ask when no row is stored yet (`decide`); a spec's stub.
  readonly ask?: typeof decide;
}

const TRANSIENT_ERRORS = new Set(['rate_limited', 'unreachable', 'server_error', 'timeout']);
const DOWN_ERRORS = new Set(['exhausted', 'auth']);

function word(answer: Answer): string {
  switch (answer.kind) {
    case 'choice': {
      return answer.choice;
    }
    case 'noul': {
      return answer.pYes.toFixed(2);
    }
    case 'score': {
      return answer.score.toFixed(2);
    }
  }
}

// The table class the answers name, from the provider error first, then the cause.
export function classOfAnswers(answers: Readonly<Record<string, string>>): UnblockClass | null {
  const byId = new Map(Object.entries(answers));
  const error = byId.get(ERROR_CLASS);
  if (error !== undefined && TRANSIENT_ERRORS.has(error)) return 'transient';
  if (error !== undefined && DOWN_ERRORS.has(error)) return 'provider_down';
  if (byId.get(CAUSE) === 'provider_or_transient') return 'transient';
  return null;
}

// The stored row as the answer `decide` gives: answered, pending or abstained.
function resultOfRow(row: Awaited<ReturnType<IDecisionLog['bySubject']>>): DecideResult | null {
  if (row === null) return null;
  if (row.outcome === 'pending') return { status: 'pending', decisionId: row.id };
  if (row.outcome !== 'ok' || row.answers === null || row.model === null) {
    return { status: 'abstained', decisionId: row.id, reason: 'failed', answers: {} };
  }
  return {
    status: 'answered',
    decisionId: row.id,
    model: row.model,
    modelVersion: row.modelVersion,
    mode: effectiveModeOf(PARK_TRIAGE, row.model),
    answers: row.answers,
  };
}

export async function readParkAnswer(
  changeRequestId: string,
  deps: ParkAnswerDeps,
): Promise<ParkAnswer | { readonly unread: string }> {
  try {
    const facts = await bounded(deps.parks.of(changeRequestId), deps.timeoutMs);
    if (facts === null) return { unread: 'the change request is gone' };
    const found = parkToTriage(facts);
    if ('skip' in found) return { unread: `park triage does not ask about it (${found.skip})` };
    const subject = parkSubject(found.park.eventId);
    let result = resultOfRow(
      await bounded(deps.log.bySubject(PARK_TRIAGE, subject), deps.timeoutMs),
    );
    if (result === null) {
      const request = parkRequest(facts, found, []);
      result = await (deps.ask ?? decide)(PARK_TRIAGE, {
        state: request.state,
        questions: request.questions,
        subject,
        scope: { ...facts.scope, changeRequestId },
        signal: AbortSignal.timeout(deps.timeoutMs),
      });
    }
    const answers =
      result.status === 'answered'
        ? Object.fromEntries(Object.entries(result.answers).map(([id, a]) => [id, word(a)]))
        : {};
    return {
      decisionId: result.decisionId,
      model: result.status === 'answered' ? result.model : null,
      answers,
      class: classOfAnswers(answers),
      triaged: found,
      result,
      parkResumeRefused: parkResumeRefusal(result, found),
    };
  } catch (error) {
    return { unread: errorMessage(error) };
  }
}
