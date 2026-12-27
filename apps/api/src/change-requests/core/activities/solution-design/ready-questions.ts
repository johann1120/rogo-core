import { oneLine } from '@rogo/api-schemas/primitives';

import type {
  StepReadyQuestion,
  StepSeat,
} from '../../structured-contract/completion/step-questions.js';
import type { SubmitDesignInput } from './schema.js';

const QUOTE_MAX = 200;

const CANNOT_ASK =
  'You cannot ask the owner from this seat: keep the question in `insteadOfAsking` of an ' +
  'assumption in your delivery, and whoever takes your delivery on asks it — on a panel, the ' +
  'consolidator.';

function riskNext(seat: StepSeat): string {
  return seat.canAsk
    ? 'If customers would see something wrong, change the design ' +
        'or ask the owner now with `ask_person`; do not accept it yourself.'
    : `If customers would see something wrong, change the design; do not accept it yourself. ${CANNOT_ASK}`;
}

function guessNext(seat: StepSeat): string {
  return seat.canAsk
    ? 'If it decides what customers will see, ask the owner now with `ask_person`, every such question in one call. If not, say why.'
    : `If it decides what customers will see, say so. ${CANNOT_ASK} If not, say why.`;
}

export function designReadyQuestions(
  payload: SubmitDesignInput,
  seat: StepSeat,
): readonly StepReadyQuestion[] {
  const { risks, assumptions } = payload as Partial<SubmitDesignInput>;
  const guesses = assumptions?.none === false ? assumptions.items : [];
  return [
    ...(risks ?? []).map((risk) => {
      const subject = oneLine(risk.risk, QUOTE_MAX);
      return {
        ref: `risk:${risk.id}`,
        subject,
        text:
          `the risk "${subject}". What did you try, and what happened? ` +
          `If you have not tried it, try it now. ${riskNext(seat)} If it cannot be tried here, say why.`,
      };
    }),
    ...guesses.flatMap((guess, index) => {
      if (guess.insteadOfAsking === undefined) return [];
      const subject = oneLine(guess.insteadOfAsking, QUOTE_MAX);
      return [
        {
          ref: `guess:${String(index + 1)}`,
          subject,
          text: `you assumed an answer to "${subject}". ${guessNext(seat)}`,
        },
      ];
    }),
  ];
}
