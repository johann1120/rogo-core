import { z } from 'zod';
import { ask } from '../../../models/core/ask/ask.js';
import type {
  SimilarCandidate,
  SimilarPick,
  SimilarQuestion,
  SimilarRequestJudge,
} from '../../core/ports/SimilarRequestJudge.port.js';

export const SIMILAR_REQUESTS_PURPOSE = 'similar_work';
const MAX_PICKS = 5;

const answerSchema = z.object({
  items: z
    .array(z.object({ request: z.string().min(1).max(20), reason: z.string().min(1).max(300) }))
    .max(MAX_PICKS),
});

function lineOf(candidate: SimilarCandidate): string {
  const state = candidate.doneAt === null ? 'open' : `done ${candidate.doneAt.slice(0, 10)}`;
  return `- ${candidate.key} (${candidate.kind}, ${state}): ${candidate.title}`;
}

function promptOf(question: SimilarQuestion): string {
  return [
    "Someone is reading or writing a request on a product's site. Which of the product's other requests ask for the same thing, or are the same problem? Open and finished ones both count.",
    '',
    'The request:',
    question.text,
    '',
    'Other requests:',
    ...question.candidates.map((candidate) => lineOf(candidate)),
    '',
    `Name at most ${String(MAX_PICKS)}, by the number each line starts with, only where one would be a duplicate or should be read first; each with one sentence saying why. Name none when nothing fits: an empty list is a good answer.`,
  ].join('\n');
}

export class AskSimilarRequestJudge implements SimilarRequestJudge {
  async pick(question: SimilarQuestion, signal?: AbortSignal): Promise<SimilarPick[] | null> {
    const answer = await ask({
      purpose: SIMILAR_REQUESTS_PURPOSE,
      prompt: promptOf(question),
      output: {
        description:
          'The other requests that look like this one: each by the number its line starts with, with one sentence of reason. An empty list when none does.',
        schema: answerSchema,
        example: { items: [{ request: '3', reason: 'The same export, asked for last spring.' }] },
      },
      scope: { customerId: question.customerId },
      ...(signal !== undefined && { signal }),
    });
    if (!answer.ok) return null;
    return answer.value.items.map((item) => ({ key: item.request.trim(), reason: item.reason }));
  }
}
