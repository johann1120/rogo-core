// Decide: typed questions put to a decision model (a System One model such as TypeSafe's Jev),
// answered with a probability per option, never with text (_plans/jev/jev-pilots-implementation.md,
// Phase 1; the ideas behind it in _plans/jev/usage-ideas.md).
//
// The shapes map one to one onto the `system_one` wire (https://docs.typesafe.ai/api; the mapping
// itself is wire.ts):
//
//   Choice — one of up to 255 options, each with its criterion. Answered with a probability per
//            option, the option picked and the API's normalised confidence.
//   Score  — 2–10 ordered levels, each judged on its own. Answered with a probability per level,
//            the probability-weighted score, the legend and the API's spread confidence.
//   Noul   — yes or no, with optional criteria for each. Answered with P(yes) and nothing else.
//
// A question that could not be answered is `Abstained`, its own arm and never a probability, so a
// failure can never land in a band. The API's confidence is stored, never treated as an accuracy:
// the statistic a purpose calibrates, shows and acts on is named per question (`statisticOf`).

// The option code adds to every Choice that leaves it out: a Choice without one picks the
// stereotype (usage-ideas, "Known failure modes").
export const UNKNOWN_OPTION = 'unknown';

export const CHOICE_MAX_OPTIONS = 255;
const ARRAY_INDEX = /^(0|[1-9]\d*)$/;
export const SCORE_MIN_LEVELS = 2;
export const SCORE_MAX_LEVELS = 10;

export interface ChoiceOption {
  // The answer's key: what code reads, and what the model returns. Code's own words, never text
  // from the state.
  readonly key: string;
  // When this option is the answer, in words.
  readonly criterion: string;
}

interface QuestionBase {
  // A lookup key, unique in its request; never shown to the model.
  readonly id: string;
  // What to decide, for this question alone: questions in one request are answered
  // independently and share only the state.
  readonly instructions: string;
}

export interface ChoiceQuestion extends QuestionBase {
  readonly kind: 'choice';
  readonly options: readonly ChoiceOption[];
}

export interface ScoreQuestion extends QuestionBase {
  readonly kind: 'score';
  // Lowest first. A level's index is its value; the model never sees the number.
  readonly levels: readonly string[];
}

export interface NoulQuestion extends QuestionBase {
  readonly kind: 'noul';
  // What counts as yes, and (optionally) as no.
  readonly criteria?: { readonly yes: string; readonly no?: string };
}

export type DecisionQuestion = ChoiceQuestion | ScoreQuestion | NoulQuestion;

export interface ChoiceAnswer {
  readonly kind: 'choice';
  // The option with the highest probability, as the API names it.
  readonly choice: string;
  // Every option's probability, by key.
  readonly probabilities: Readonly<Record<string, number>>;
  // The API's `(p_max − 1/n) / (1 − 1/n)`; stored, never read as an accuracy.
  readonly confidence: number;
}

export interface ScoreAnswer {
  readonly kind: 'score';
  // The probability-weighted level, 0 … levels − 1.
  readonly score: number;
  // Each level's probability, by index.
  readonly probabilities: readonly number[];
  // The levels as the API echoed them, by index.
  readonly legend: readonly string[];
  // The API's spread confidence; stored, never read as an accuracy.
  readonly confidence: number;
}

export interface NoulAnswer {
  readonly kind: 'noul';
  // P(yes). A Noul has no confidence of its own.
  readonly pYes: number;
}

export type Answer = ChoiceAnswer | ScoreAnswer | NoulAnswer;

// Why a question has no answer:
//   timeout  — the model, the registry or the log did not answer in time;
//   failed   — the call failed (a 429, a 5xx, a network error, a malformed answer) or the
//              request was refused before it was sent (over the cap, invalid questions);
//   no_route — no model is set for the purpose, or none set can be reached from this box;
//   off      — the purpose is switched off, or this process is at its in-flight bound.
export type AbstainReason = 'timeout' | 'failed' | 'no_route' | 'off';

export interface Abstained {
  readonly kind: 'abstained';
  readonly reason: AbstainReason;
}

// The statistic a question is calibrated, shown and acted on by: the top option's (or level's)
// probability, or P(yes).
export type DecisionStatistic = 'top_p' | 'p_yes';

export function statisticOf(question: DecisionQuestion): DecisionStatistic {
  return question.kind === 'noul' ? 'p_yes' : 'top_p';
}

// The value of that statistic on an answer; undefined on an abstention, which has none.
export function statisticValue(answer: Answer | Abstained): number | undefined {
  switch (answer.kind) {
    case 'noul': {
      return answer.pYes;
    }
    case 'choice': {
      return Math.max(...Object.values(answer.probabilities));
    }
    case 'score': {
      return Math.max(...answer.probabilities);
    }
    case 'abstained': {
      return undefined;
    }
  }
}

// What a call is about: a request is asked once per (purpose, subject), whoever asks.
export interface DecisionSubject {
  // `park`, `ledger`, `tool`, `provider_error`, …
  readonly kind: string;
  // Unique within the kind: `park:<eventId>`'s event id, a ledger item's full key, …
  readonly key: string;
}

// The subject kind of `pnpm decide:try`'s sample calls (2.8): rows written to see the model answer,
// never traffic. Labelling, evaluation and the report leave them out.
export const TRY_SUBJECT_KIND = 'try';

export function isTrySubject(subject: DecisionSubject): boolean {
  return subject.kind === TRY_SUBJECT_KIND;
}

// Whom the call is for, on its row.
export interface DecisionScope {
  readonly clientId?: string | null;
  readonly customerId?: string | null;
  readonly repositoryId?: string | null;
  readonly changeRequestId?: string | null;
}

// The state the questions are asked about: named text fields, filtered by the caller to what the
// questions need. Each field is scrubbed of secrets and truncated in code before it is sent.
export type DecisionState = Readonly<Record<string, string>>;

// A Choice with `unknown` among its options: the one given when it already has it, else a copy
// with `unknown` last.
export function withUnknownOption(question: ChoiceQuestion): ChoiceQuestion {
  if (question.options.some((o) => o.key === UNKNOWN_OPTION)) return question;
  return {
    ...question,
    options: [
      ...question.options,
      {
        key: UNKNOWN_OPTION,
        criterion: 'The state does not give enough to choose any other option.',
      },
    ],
  };
}

function choiceProblems(q: ChoiceQuestion): string[] {
  const problems: string[] = [];
  if (q.options.length > CHOICE_MAX_OPTIONS) {
    problems.push(
      `question "${q.id}" has ${String(q.options.length)} options, over ${String(CHOICE_MAX_OPTIONS)}`,
    );
  }
  const keys = new Set(q.options.map((o) => o.key));
  if (keys.size !== q.options.length) problems.push(`question "${q.id}" repeats an option key`);
  if (q.options.some((o) => o.key.trim() === '')) {
    problems.push(`question "${q.id}" has an empty option key`);
  }
  // The wire sends the options as a JSON object, whose integer-like keys sort first: the order
  // sent (and shuffled) would not be the order the model reads.
  const indexLike = q.options.find((o) => ARRAY_INDEX.test(o.key));
  if (indexLike !== undefined) {
    problems.push(`question "${q.id}" has the integer-like option key "${indexLike.key}"`);
  }
  return problems;
}

function scoreProblems(q: ScoreQuestion): string[] {
  if (q.levels.length >= SCORE_MIN_LEVELS && q.levels.length <= SCORE_MAX_LEVELS) return [];
  return [
    `question "${q.id}" has ${String(q.levels.length)} levels, not ${String(SCORE_MIN_LEVELS)}–${String(SCORE_MAX_LEVELS)}`,
  ];
}

// What is wrong with a set of questions, in words; empty when nothing is. Run on the questions as
// they will be sent (`unknown` added).
export function questionProblems(questions: readonly DecisionQuestion[]): string[] {
  const problems: string[] = [];
  if (questions.length === 0) problems.push('no questions');
  const ids = new Set<string>();
  for (const q of questions) {
    if (q.id.trim() === '') problems.push('a question has an empty id');
    if (ids.has(q.id)) problems.push(`question id "${q.id}" is used twice`);
    ids.add(q.id);
    if (q.instructions.trim() === '') problems.push(`question "${q.id}" has no instructions`);
    if (q.kind === 'choice') problems.push(...choiceProblems(q));
    if (q.kind === 'score') problems.push(...scoreProblems(q));
  }
  return problems;
}
