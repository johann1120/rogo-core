// The `system_one` wire (https://docs.typesafe.ai/api, read 2026-10-08): Decide's questions as
// the request body of `POST <url>/systemone`, and its response checked and read back as answers.
// Pure: the adapter (Phase 2) sends the body and hands the parsed JSON here, so what the model is
// sent and what an answer may look like are decided in one place, and tested without a server.
//
//   request   { model, state, questions: { <id>: { type, instructions, criteria } } }
//               choice  criteria: { <option key>: <criterion> }, in the order sent
//               score   criteria: [<level 0>, <level 1>, …]
//               noul    criteria: { true: <yes>, false: <no> }, optional
//   response  { model, answers: { <id>: … }, usage: { input_tokens, output_tokens, cost? } }
//               choice  { type, choice, probabilities: { <key>: p }, confidence }
//               score   { type, score, legend: { "<i>": <level> }, probabilities: { "<i>": p }, confidence }
//               noul    { type, noul }
//
// OpenRouter's `/api/v1/systemone` answers the same shape, with `id` and `provider` added (read and
// dropped) and `usage.cost`, what it billed in USD (_plans/jev/jev-openrouter-and-fallback.md 1.3;
// https://openrouter.ai/docs/guides/community/typesafe-sdk, read 2026-10-09). Its `model` is the
// dated snapshot that answered (`typesafe/jev-1.13-20260917`).
//
// An answer is accepted only when it names exactly the questions asked, each of its own type, the
// keys and levels asked, and finite probabilities in [0, 1] that sum to 1.

import { schemaIssuePath } from '@rogo/api-schemas';
import { z } from 'zod';

import type {
  Answer,
  ChoiceAnswer,
  ChoiceQuestion,
  DecisionQuestion,
  DecisionState,
  NoulQuestion,
  ScoreAnswer,
  ScoreQuestion,
} from './types.js';

interface WireChoice {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}
interface WireScore {
  type: 'score';
  instructions: string;
  criteria: string[];
}
interface WireNoul {
  type: 'noul';
  instructions: string;
  criteria?: { true: string; false?: string };
}
export type WireQuestion = WireChoice | WireScore | WireNoul;

export interface WireRequest {
  model: string;
  state: Record<string, string>;
  questions: Record<string, WireQuestion>;
}

function wireChoice(q: ChoiceQuestion): WireChoice {
  return {
    type: 'choice',
    instructions: q.instructions,
    criteria: Object.fromEntries(q.options.map((o) => [o.key, o.criterion])),
  };
}

function wireScore(q: ScoreQuestion): WireScore {
  return { type: 'score', instructions: q.instructions, criteria: [...q.levels] };
}

function wireNoul(q: NoulQuestion): WireNoul {
  if (q.criteria === undefined) return { type: 'noul', instructions: q.instructions };
  return {
    type: 'noul',
    instructions: q.instructions,
    criteria: {
      true: q.criteria.yes,
      ...(q.criteria.no !== undefined && { false: q.criteria.no }),
    },
  };
}

export function toWireQuestion(question: DecisionQuestion): WireQuestion {
  switch (question.kind) {
    case 'choice': {
      return wireChoice(question);
    }
    case 'score': {
      return wireScore(question);
    }
    case 'noul': {
      return wireNoul(question);
    }
  }
}

// `model` is the name the provider serves the model as (the entry's served name).
export function toWireRequest(
  model: string,
  state: DecisionState,
  questions: readonly DecisionQuestion[],
): WireRequest {
  return {
    model,
    state: { ...state },
    questions: Object.fromEntries(questions.map((q) => [q.id, toWireQuestion(q)])),
  };
}

// z.number() refuses Infinity and NaN in zod 4.
const probability = z.number().min(0).max(1);

const wireAnswerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('choice'),
    choice: z.string(),
    probabilities: z.record(z.string(), probability),
    confidence: z.number(),
  }),
  z.object({
    type: z.literal('score'),
    score: z.number(),
    legend: z.record(z.string(), z.string()),
    probabilities: z.record(z.string(), probability),
    confidence: z.number(),
  }),
  z.object({ type: z.literal('noul'), noul: probability }),
]);

const wireResponseSchema = z.object({
  model: z.string().min(1),
  answers: z.record(z.string(), wireAnswerSchema),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
      cost: z.number().nonnegative().optional(),
    })
    .optional(),
});

type WireAnswer = z.infer<typeof wireAnswerSchema>;
type WireChoiceAnswer = Extract<WireAnswer, { type: 'choice' }>;
type WireScoreAnswer = Extract<WireAnswer, { type: 'score' }>;

export type WireParse =
  | {
      ok: true;
      // The model that answered, as the API names it (`jev-1.13.0`): the row's model version.
      model: string;
      answers: Record<string, Answer>;
      inputTokens: number;
      outputTokens: number;
      // What the provider billed in USD (OpenRouter's `usage.cost`); null when it did not say.
      cost: number | null;
    }
  | { ok: false; error: string };

type Read<T> = { ok: true; answer: T } | { ok: false; error: string };

// How far a distribution may stray from 1 and still be read as one.
const SUM_TOLERANCE = 1e-3;

function sumsToOne(values: readonly number[]): boolean {
  const sum = values.reduce((a, b) => a + b, 0);
  return Math.abs(sum - 1) <= SUM_TOLERANCE;
}

function sameKeys(got: readonly string[], want: readonly string[]): boolean {
  if (got.length !== want.length) return false;
  const set = new Set(want);
  return got.every((key) => set.has(key));
}

function readChoice(question: ChoiceQuestion, wire: WireChoiceAnswer): Read<ChoiceAnswer> {
  const keys = question.options.map((o) => o.key);
  const probabilities = new Map(Object.entries(wire.probabilities));
  if (!sameKeys([...probabilities.keys()], keys)) {
    return { ok: false, error: `answer "${question.id}" names options other than those asked` };
  }
  if (!keys.includes(wire.choice)) {
    return {
      ok: false,
      error: `answer "${question.id}" chose "${wire.choice}", which was not offered`,
    };
  }
  if (!sumsToOne([...probabilities.values()])) {
    return { ok: false, error: `answer "${question.id}" has probabilities that do not sum to 1` };
  }
  return {
    ok: true,
    answer: {
      kind: 'choice',
      choice: wire.choice,
      probabilities: Object.fromEntries(probabilities),
      confidence: wire.confidence,
    },
  };
}

function readScore(question: ScoreQuestion, wire: WireScoreAnswer): Read<ScoreAnswer> {
  const indices = question.levels.map((_, i) => String(i));
  const byLevel = new Map(Object.entries(wire.probabilities));
  if (!sameKeys([...byLevel.keys()], indices)) {
    return { ok: false, error: `answer "${question.id}" names levels other than those asked` };
  }
  const probabilities = indices.map((i) => byLevel.get(i) ?? Number.NaN);
  if (!sumsToOne(probabilities)) {
    return { ok: false, error: `answer "${question.id}" has probabilities that do not sum to 1` };
  }
  const legend = new Map(Object.entries(wire.legend));
  return {
    ok: true,
    answer: {
      kind: 'score',
      score: wire.score,
      probabilities,
      legend: question.levels.map((level, i) => legend.get(String(i)) ?? level),
      confidence: wire.confidence,
    },
  };
}

// One answer read against its question.
function readAnswer(question: DecisionQuestion, wire: WireAnswer): Read<Answer> {
  if (question.kind === 'choice' && wire.type === 'choice') return readChoice(question, wire);
  if (question.kind === 'score' && wire.type === 'score') return readScore(question, wire);
  if (question.kind === 'noul' && wire.type === 'noul') {
    return { ok: true, answer: { kind: 'noul', pYes: wire.noul } };
  }
  return {
    ok: false,
    error: `answer "${question.id}" is a ${wire.type}, the question a ${question.kind}`,
  };
}

// The response body checked against the questions asked.
export function parseWireResponse(
  questions: readonly DecisionQuestion[],
  body: unknown,
): WireParse {
  const parsed = wireResponseSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined ? '' : schemaIssuePath(issue, { root: '' });
    return { ok: false, error: `malformed response: ${where} ${issue?.message ?? ''}`.trim() };
  }
  const wireAnswers = new Map(Object.entries(parsed.data.answers));
  if (
    !sameKeys(
      [...wireAnswers.keys()],
      questions.map((q) => q.id),
    )
  ) {
    return { ok: false, error: 'the answers name questions other than those asked' };
  }
  const answers = new Map<string, Answer>();
  for (const question of questions) {
    const wire = wireAnswers.get(question.id);
    if (wire === undefined) return { ok: false, error: `no answer to "${question.id}"` };
    const read = readAnswer(question, wire);
    if (!read.ok) return read;
    answers.set(question.id, read.answer);
  }
  return {
    ok: true,
    model: parsed.data.model,
    answers: Object.fromEntries(answers),
    inputTokens: parsed.data.usage?.input_tokens ?? 0,
    outputTokens: parsed.data.usage?.output_tokens ?? 0,
    cost: parsed.data.usage?.cost ?? null,
  };
}
