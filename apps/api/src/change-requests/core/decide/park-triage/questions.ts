// The questions a park is asked (_plans/jev/jev-pilots-implementation.md 4.1), at
// `park_triage`'s questionVersion 1 — any change to a wording, a criterion or an option set here
// bumps it in purposes.ts, so a report never pools two different questions:
//
//   cause               — a Choice: what caused the park.
//   next_action         — a Choice over the legal actions, `ask_requester` and `unknown`: what a
//                         person should do (#22 at a gate park, #26). Labelled by the person's
//                         action at the park (4.3).
//   error_class         — a Choice over the provider error classes, on a park that is not a
//                         gate's (#28).
//   resume_alone_passes — a Noul, its own experiment: whether Resume alone gets past the park.
//                         Measured only by what happened after a Resume (4.3, source `outcome`).
//
// No question asks about a provider's cooldown: that is a fact read from provider state where an
// action needs it (7.2), never a guess.

import type { ErrorClass } from '../../../../models/core/domain/providers/errors.js';
import type { ChoiceOption, ChoiceQuestion, DecisionQuestion, NoulQuestion } from '../types.js';
import { UNKNOWN_OPTION } from '../types.js';

import { ASK_REQUESTER, type ParkAction, stepWords } from './actions.js';

export const CAUSE = 'cause';
export const NEXT_ACTION = 'next_action';
export const ERROR_CLASS = 'error_class';
export const RESUME_ALONE_PASSES = 'resume_alone_passes';

const CAUSE_QUESTION: ChoiceQuestion = {
  id: CAUSE,
  kind: 'choice',
  instructions:
    'A change request stopped at one of its steps and waits for a person. From the reason it ' +
    'stopped, the step, what its reviewers said and the brief, what caused it to stop?',
  options: [
    {
      key: 'provider_or_transient',
      criterion:
        'A model provider or the network failed — a rate limit, an outage, a timeout, a dropped ' +
        'connection — not the work itself.',
    },
    {
      key: 'environment',
      criterion:
        'The machine, the repository or a tool the step needs is broken or missing (an install, ' +
        'git, a disk, a missing secret), not the agent’s work.',
    },
    {
      key: 'requirements_unclear',
      criterion:
        'The brief is unclear, incomplete or contradicts itself, so the step cannot do what it ' +
        'asks.',
    },
    {
      key: 'agent_quality',
      criterion:
        'The agent did the work badly or not at all: it ran out of turns, never submitted, or its ' +
        'reviewers rejected what it made.',
    },
    {
      key: 'rogo_bug',
      criterion:
        'The system running the change request failed in its own code or workflow, not in the ' +
        'agent’s work or the environment.',
    },
    { key: UNKNOWN_OPTION, criterion: 'The state does not show what caused it.' },
  ],
};

function actionOption(action: ParkAction): ChoiceOption {
  switch (action.kind) {
    case 'resume': {
      return {
        key: action.key,
        criterion:
          'Resume: run the stopped step again as it is, nothing changed. Right when the failure ' +
          'was transient or external.',
      };
    }
    case 'override': {
      return {
        key: action.key,
        criterion:
          'Override the review: pass the review gate as it stands and move on. Right only when ' +
          'the reviewers’ rejection is wrong.',
      };
    }
    case 'redo': {
      const words = action.step === null ? 'a step' : stepWords(action.step);
      return {
        key: action.key,
        criterion:
          `Redo step ${String(action.step?.stepIndex ?? '?')}, ${words}: run it again from its ` +
          'start, and everything after it. Right when what that step made is the problem.',
      };
    }
  }
}

export function nextActionQuestion(actions: readonly ParkAction[]): ChoiceQuestion {
  return {
    id: NEXT_ACTION,
    kind: 'choice',
    instructions:
      'A change request stopped at one of its steps and waits for a person. Which one action ' +
      'is most likely to get it moving again?',
    options: [
      ...actions.map((a) => actionOption(a)),
      {
        key: ASK_REQUESTER,
        criterion:
          'Ask the requester: the brief is unclear or contradicts what the step needs, and only ' +
          'the person who asked can settle it.',
      },
      { key: UNKNOWN_OPTION, criterion: 'The state does not show what would get it moving.' },
    ],
  };
}

// Every provider error class (`core/domain/providers/errors.ts`), with what it looks like.
const ERROR_CLASS_CRITERIA: Readonly<Record<ErrorClass, string>> = {
  exhausted: 'A subscription’s usage is used up until its window resets.',
  rate_limited: 'The provider refused for too many requests (a 429, "rate limit").',
  unreachable:
    'The provider could not be reached: connection refused or reset, DNS, the network down.',
  server_error:
    'The provider answered with a server error (a 5xx, "internal error", "overloaded").',
  timeout: 'The request to the provider ran out of time.',
  bad_request: 'The provider refused the request itself as malformed or too large (a 400).',
  auth: 'The provider refused the credentials (a 401 or 403, an expired login).',
  unknown: 'None of these: no provider error, or one that fits no other option.',
};

const ERROR_CLASS_QUESTION: ChoiceQuestion = {
  id: ERROR_CLASS,
  kind: 'choice',
  instructions:
    'If the reason the step stopped is an error from a model provider, which kind of error is ' +
    'it? Read the reason as written.',
  options: Object.entries(ERROR_CLASS_CRITERIA).map(([key, criterion]) => ({ key, criterion })),
};

const RESUME_QUESTION: NoulQuestion = {
  id: RESUME_ALONE_PASSES,
  kind: 'noul',
  instructions:
    'If the stopped step is resumed now, with nothing changed, will it get past where it ' +
    'stopped?',
  criteria: {
    yes: 'The failure looks transient or external, so running the same step again is likely to pass.',
    no: 'The failure will repeat on a re-run: the work, the brief or the environment must change first.',
  },
};

// The questions for one park: `error_class` only when no review gate parked it.
export function parkQuestions(
  actions: readonly ParkAction[],
  gatePark: boolean,
): DecisionQuestion[] {
  return [
    CAUSE_QUESTION,
    nextActionQuestion(actions),
    ...(gatePark ? [] : [ERROR_CLASS_QUESTION]),
    RESUME_QUESTION,
  ];
}
