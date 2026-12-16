// Requester questions Rogo answers itself (_plans/pipeline-efficiency.md #13).
//
// The design triage splits its questions: what the design can settle, and what
// only the requester knows (`questions.forRequester`). A requester question the
// triage marks non-blocking states the assumption the design proceeds on if
// nobody answers (gate G5 demands one). Until this module every such question
// became a must-answer question for every design reviewer. On CR-3 all four
// reviewers answered the triage's three (12 answers, 12 decision files), two
// were refused for skipping them, and the release planner carried them into a
// closeout phase. The questions had five owners, and none of them was the
// requester.
//
// Now each question has one owner. Rogo adopts the stated assumption once, when
// the triage is accepted: the triage's `toOutput` records the list beside its
// payload under `adoptedAssumptions`, and every reader takes it from there:
//
//   - the design lists it under its Assumptions section, where a reviewer who
//     thinks one is wrong comments;
//   - the design reviewer's brief shows it as answered, and it is no longer a
//     must-answer question (`selectMustAnswer`);
//   - the final review and the pull request list it for the requester.
//
// A blocking question is never adopted. It stays a must-answer question.
//
// Pure: no ports, no zod. The stored triage output is read as plain JSON, so a
// triage recorded before the list existed goes through the same rule.

import { collapseWhitespace, isRecord } from '@rogo/api-schemas/primitives';

export const ADOPTED_ASSUMPTIONS_KEY = 'adoptedAssumptions';

// The only activity that raises requester questions with an assumption today.
const DESIGN_TRIAGE = 'design_triage';

export interface AdoptedAssumption {
  // The id the question was raised under: the triage's own (`fr1`), without
  // the `tq-` stamp a must-answer question carries.
  questionId: string;
  question: string;
  // What the design proceeds on, in the raiser's words.
  assumption: string;
  // The activity type that raised the question and stated the assumption.
  raisedBy: string;
}

// The rule: a requester question that is not blocking and states an
// assumption is adopted. Entries that do not read as one are skipped, never
// thrown on.
export function adoptRequesterQuestions(
  forRequester: readonly unknown[],
  raisedBy: string = DESIGN_TRIAGE,
): AdoptedAssumption[] {
  return forRequester.flatMap((entry) => {
    if (!isRecord(entry) || entry['blocking'] === true) return [];
    const questionId = text(entry['id']);
    const question = text(entry['question']);
    const assumption = text(entry['assumptionIfUnanswered']);
    if (questionId === null || question === null || assumption === null) return [];
    return [{ questionId, question, assumption, raisedBy }];
  });
}

// The adopted assumptions of a design_triage output: the list its `toOutput`
// recorded. A triage recorded before #13 has no list, so the same rule runs
// over its stored questions.
export function adoptedAssumptionsOf(
  triageOutput: Readonly<Record<string, unknown>> | null | undefined,
): AdoptedAssumption[] {
  // eslint-disable-next-line security/detect-object-injection -- module-constant key
  const recorded = triageOutput?.[ADOPTED_ASSUMPTIONS_KEY];
  if (Array.isArray(recorded)) return recorded.flatMap((entry: unknown) => readRecorded(entry));
  const payload = triageOutput?.['payload'];
  const questions = isRecord(payload) ? payload['questions'] : undefined;
  const forRequester = isRecord(questions) ? questions['forRequester'] : undefined;
  return Array.isArray(forRequester) ? adoptRequesterQuestions(forRequester) : [];
}

// One list item per assumption: the question, then what Rogo adopted. Each
// is kept on one line, because a model-written question may carry its own
// line breaks, and a wrapped list item reads as two.
export function adoptedAssumptionList(adopted: readonly AdoptedAssumption[]): string {
  return adopted
    .map(
      (entry) =>
        `- \`${entry.questionId}\` ${collapseWhitespace(entry.question)}\n  - adopted: ${collapseWhitespace(entry.assumption)}`,
    )
    .join('\n');
}

// What the requester is told wherever the list reaches them: the final review
// and the pull request.
export const ADOPTED_ASSUMPTIONS_HEADING = 'Assumptions Rogo adopted';
export const ADOPTED_ASSUMPTIONS_FOR_REQUESTER =
  'The design triage asked you these questions and marked them non-blocking. Rogo did not ' +
  'wait for an answer: it adopted the assumption stated with each, and the change is built on ' +
  'it. If one is wrong, say so before this change merges.';

// The pull request body with the adopted assumptions appended as their own
// section. Unchanged when there are none.
export function withAdoptedAssumptions(
  body: string,
  adopted: readonly AdoptedAssumption[],
): string {
  if (adopted.length === 0) return body;
  return [
    body.trimEnd(),
    `## ${ADOPTED_ASSUMPTIONS_HEADING}`,
    ADOPTED_ASSUMPTIONS_FOR_REQUESTER,
    adoptedAssumptionList(adopted),
  ].join('\n\n');
}

function readRecorded(entry: unknown): AdoptedAssumption[] {
  if (!isRecord(entry)) return [];
  const questionId = text(entry['questionId']);
  const question = text(entry['question']);
  const assumption = text(entry['assumption']);
  if (questionId === null || question === null || assumption === null) return [];
  return [{ questionId, question, assumption, raisedBy: text(entry['raisedBy']) ?? DESIGN_TRIAGE }];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}
