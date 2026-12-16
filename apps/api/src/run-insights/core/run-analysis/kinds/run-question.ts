// `run_question@1` (_plans/cr-retro/run-analysis-service.md, 6.4): a free question about one or
// more runs, answered with the citations that hold it up.

import { z } from 'zod';

import { RECORD_TOOL_IDS } from '../model/record-tools.js';
import { type AnalysisKind, citationSchema, TARGET_CODE } from './kind.js';

export const RUN_QUESTION_KIND = 'run_question@1';

const shape = {
  answer: z.string().min(1).max(20_000),
  citations: z.array(citationSchema).max(50),
  confidence: z.enum(['high', 'medium', 'low']),
};
const schema = z.object(shape).strict();
type RunQuestionPayload = z.infer<typeof schema>;

export const runQuestionKind: AnalysisKind<RunQuestionPayload> = {
  id: RUN_QUESTION_KIND,
  title: 'A question about runs',
  instructions: [
    'Answer the question about the run(s) from their run records and their code, nothing else.',
    'Read with the run_record tools first: run_overview, then run_timeline, then what the question needs.',
    'Every claim you make cites where it is: a record part, an attempt, a session line, or a path at a commit the record names.',
    'Say plainly what the record does not hold (its gaps) when the answer depends on it. Never guess.',
  ].join('\n'),
  schema,
  shape,
  tools: RECORD_TOOL_IDS,
  code: TARGET_CODE,
  answerOf: (payload) => ({
    text: payload.answer,
    answer: { answer: payload.answer, confidence: payload.confidence },
    citations: payload.citations,
  }),
  nullPayload: (question) => ({
    answer: `The Null analyst read no record. The question was: ${question}`,
    citations: [],
    confidence: 'low',
  }),
};
