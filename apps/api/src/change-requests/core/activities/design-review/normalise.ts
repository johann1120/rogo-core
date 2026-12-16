// The design review's lossless repairs (`StructuredContract.normalise`,
// pipeline-efficiency #1a, #1f) — what a reviewer wrote in a form that converts
// to the right one without a guess. Each rule below was a refused submit on
// CR-2 or CR-3, and each refusal cost a full regeneration of the verdict.
//
// What it returns is what the gate judges and the draft stores, so a stored
// anchor is the canonical id, not the reviewer's spelling. Anything it cannot
// repair it leaves exactly as sent, for the schema or the gate to refuse with
// the reason (and, since #1a, the valid set) the reviewer needs.
//
// One thing it drops rather than repairs (#13): an answer to a requester
// question Rogo already answered with the triage's assumption. The review was
// not asked it, so the gate would refuse the whole verdict over it ("a question
// the design never asked"), and an approval would file it as a decision, the
// twelve decision files of CR-3. Only an id that names an adopted question and
// no must-answer one is dropped; an objection to an assumption belongs in a
// comment, which is untouched.

import { isRecord } from '@rogo/api-schemas/primitives';

import { normaliseAnchor } from '../../design-review/redline.js';
import { namesAdoptedQuestion, normaliseQuestionId } from '../../design-review/review-state.js';

import type { DesignReviewGateContext } from './gate.js';

// A comment's kind is never repaired (obligation-list-review 1.2). A `note`, `nit`, `comment` or
// `info` was relabelled `suggestion` until the review became the obligation list's alone; now a
// suggestion is only a concern outside this change, and a remark about this one is neither — so
// the schema refuses the word, naming the kinds there are, and the reviewer disputes the
// obligation the remark is about, or drops it — or, for a defect below its level, files it as a
// `note_down` (design-levels-adoption 8.1).

export function normaliseDesignReviewVerdict(
  raw: Record<string, unknown>,
  ctx: Pick<
    DesignReviewGateContext,
    'knownSections' | 'mustAnswerQuestionIds' | 'adoptedQuestionIds'
  >,
): Record<string, unknown> {
  const comments = raw['comments'];
  const mustAnswer = raw['mustAnswer'];
  return {
    ...raw,
    ...(Array.isArray(comments) && {
      comments: comments.map((entry: unknown) => normaliseComment(entry, ctx.knownSections)),
    }),
    ...(Array.isArray(mustAnswer) && {
      mustAnswer: mustAnswer
        .map((entry: unknown) => normaliseAnswer(entry, ctx.mustAnswerQuestionIds))
        .filter((entry: unknown) => !answersAdoptedQuestion(entry, ctx)),
    }),
  };
}

function normaliseComment(entry: unknown, knownSections: readonly string[]): unknown {
  if (!isRecord(entry)) return entry;
  const { sectionId } = entry;
  return {
    ...entry,
    ...(typeof sectionId === 'string' && { sectionId: normaliseAnchor(sectionId, knownSections) }),
  };
}

function normaliseAnswer(entry: unknown, mustAnswerIds: readonly string[]): unknown {
  if (!isRecord(entry)) return entry;
  const { questionId } = entry;
  return typeof questionId === 'string'
    ? { ...entry, questionId: normaliseQuestionId(questionId, mustAnswerIds) }
    : entry;
}

function answersAdoptedQuestion(
  entry: unknown,
  ctx: Pick<DesignReviewGateContext, 'mustAnswerQuestionIds' | 'adoptedQuestionIds'>,
): boolean {
  if (!isRecord(entry)) return false;
  const { questionId } = entry;
  return (
    typeof questionId === 'string' &&
    !ctx.mustAnswerQuestionIds.includes(questionId) &&
    namesAdoptedQuestion(questionId, ctx.adoptedQuestionIds)
  );
}
