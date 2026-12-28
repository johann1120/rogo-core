import { needsAreDue, type Proposal, type RecordDecisionInput } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import { doneWhenIdsIn } from './gate/proposal.js';

import { SHAPE_DECISION_ID } from './shape.js';
import type { IntakeDecision, IntakeQuestion, QuestionOption } from './types.js';

interface OwnerWords {
  readonly questions: readonly IntakeQuestion[];
  readonly decisions: readonly IntakeDecision[];
}

type Chosen = Pick<QuestionOption, 'label' | 'detail'>;

function chosenOf(question: IntakeQuestion): Chosen | undefined {
  const { answer } = question;
  if (answer === null) return undefined;
  if ('text' in answer) return { label: answer.text, detail: '' };
  return 'optionId' in answer
    ? question.options.find((option) => option.id === answer.optionId)
    : question.options.find((option) => option.recommended === true);
}

function answersOf(
  questions: readonly IntakeQuestion[],
): { id: string; question: string; chosen: string; detail: string }[] {
  return questions.flatMap((question) => {
    const chosen = chosenOf(question);
    return chosen === undefined
      ? []
      : [
          {
            id: question.id,
            question: question.question,
            chosen: chosen.label,
            detail: chosen.detail,
          },
        ];
  });
}

function carriedOf(decisions: readonly IntakeDecision[]): IntakeDecision[] {
  return decisions.filter(
    (decision) => decision.source === 'carried' && decision.id !== SHAPE_DECISION_ID,
  );
}

export function ownerDecisions(words: OwnerWords): RecordDecisionInput[] {
  const answered = answersOf(words.questions).map(({ id, question, chosen, detail }) => ({
    id: `D-${id}`,
    decision: truncate(question, 200),
    chosen: truncate(chosen, 200),
    reason: truncate(`The owner answered. ${detail}`.trim(), 400),
    source: 'owner' as const,
    questionId: id,
  }));
  const carried = carriedOf(words.decisions).map(({ id, decision, chosen, reason }) => ({
    id,
    decision,
    chosen,
    reason,
    source: 'carried' as const,
  }));
  return [...answered, ...carried];
}

export function withNeeds(intake: Parameters<typeof needsAreDue>[0], proposal: Proposal): Proposal {
  const [cr] = proposal.changeRequests;
  if (!cr || !needsAreDue(intake, proposal)) return proposal;
  const needs = cr.requirements.map(
    ({ id, title, type, nfrCategory, statement, acceptanceCriteria, derivedFrom }) => {
      const links = doneWhenIdsIn(derivedFrom);
      return {
        id,
        title,
        type,
        statement,
        acceptanceCriteria,
        ...(nfrCategory !== undefined && { nfrCategory }),
        ...(links.length > 0 && { derivedFrom: links.join(' ') }),
      };
    },
  );
  return { ...proposal, needs };
}
