// The question judge (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The tools" → `ask_owner`; principle 2: every question carries
// its case). Rules only, no model. A batch is refused whole, with every
// problem named at once, so the analyst repairs it in one call: a question
// without why it matters, without what it affects, without exactly one
// recommended option and that option's reason, or one already answered or
// decided. Null when the batch may be asked.

import type { IntakeQuestionInput } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

import { blank, normalise, recommendationProblem } from '../human-loop/asks/ask-rules.js';

// The person is the product owner (cr_intake_session.md, "Who you are talking to"): the shape is
// never theirs to answer, and nothing they read names the code.
const SHAPE_WORDS = /\bepics?\b|\bchange requests\b|\bhow many change requests?\b/i;
const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'py',
  'sql',
  'prisma',
  'json',
  'yaml',
  'yml',
  'go',
  'rs',
  'java',
  'kt',
  'rb',
  'php',
  'cs',
  'css',
  'scss',
  'sh',
]);

const TRAILING = new Set([')', ',', '.', ':', ';', '!', '?', "'", '"']);

// One word of a question that names the code: a backtick, a file (`a/b.ts`, `invoice.tsx`), a call
// (`renderInvoice(`) or a snake_case identifier of three parts or more.
function isCodeWord(raw: string): boolean {
  if (raw.includes('`')) return true;
  let word = raw;
  while (word.length > 0 && TRAILING.has(word.slice(-1))) word = word.slice(0, -1);
  const dot = word.lastIndexOf('.');
  if (dot > 0 && CODE_EXTENSIONS.has(word.slice(dot + 1).toLowerCase())) return true;
  if (/^[a-z]+[A-Z]/.test(word) && word.includes('(')) return true;
  return /^\w+$/.test(word) && word.split('_').filter((part) => part !== '').length >= 3;
}

// Words only an engineer uses: how it is built, never what a user sees. Words a product owner
// also uses ("table", "field", "page", "button") are not here.
const TECHNICAL_WORDS = new Set([
  'api',
  'apis',
  'endpoint',
  'endpoints',
  'database',
  'db',
  'schema',
  'schemas',
  'migration',
  'migrations',
  'backend',
  'back-end',
  'frontend',
  'front-end',
  'server-side',
  'client-side',
  'payload',
  'payloads',
  'enum',
  'enums',
  'boolean',
  'booleans',
  'null',
  'nullable',
  'sql',
  'json',
  'http',
  'graphql',
  'refactor',
  'refactoring',
]);
const TECHNICAL_PHRASES = /\bforeign keys?\b|\bstatus codes?\b|\b(?:server|client) side\b/i;

function namesTechnicalWord(text: string): boolean {
  if (TECHNICAL_PHRASES.test(text)) return true;
  return text
    .toLowerCase()
    .split(/[^a-z-]+/)
    .some((word) => TECHNICAL_WORDS.has(word));
}

function namesCode(text: string): boolean {
  return namesTechnicalWord(text) || text.split(/\s+/).some((word) => isCodeWord(word));
}

function textsOf(question: IntakeQuestionInput): string[] {
  return [
    question.question,
    question.why,
    ...question.options.flatMap((option) => [option.label, option.detail]),
  ];
}

function asksShape(question: IntakeQuestionInput): boolean {
  return [question.question, ...question.options.map((o) => o.label)].some((text) =>
    SHAPE_WORDS.test(text),
  );
}

function isTechnical(question: IntakeQuestionInput): boolean {
  return (
    (question.location !== undefined && question.location.trim() !== '') ||
    textsOf(question).some((text) => namesCode(text))
  );
}

function problemsOf(
  question: IntakeQuestionInput,
  known: { answered: ReadonlySet<string>; decided: ReadonlySet<string>; batch: Set<string> },
): string[] {
  const problems: string[] = [];
  const text = normalise(question.question);
  // Asking again what was settled re-litigates it; drop it instead.
  if (known.answered.has(text)) problems.push('it was answered already: use that answer');
  else if (known.decided.has(text)) problems.push('it is decided already: see the decisions');
  else if (known.batch.has(text)) problems.push('it is in this batch twice');
  known.batch.add(text);

  if (asksShape(question)) {
    problems.push(
      'it asks about the shape (Request or Epic, how many change requests): never ask that — it is yours to decide, and a Request, a Bug or a Tech debt item is one change request',
    );
  }
  if (isTechnical(question)) {
    problems.push(
      'it is technical (code, files, paths, identifiers or how it is built — an API, a database, a schema): the person is the product owner, not an engineer — ask what a user sees or does, in plain words, or decide it yourself and record it as a decision',
    );
  }
  if (blank(question.why)) problems.push('say why it matters (why)');
  if (question.affects.every((part) => blank(part))) {
    problems.push("name what the answer changes (affects: 'C1.R2', 'C1.scope', 'understood')");
  }
  const recommendation = recommendationProblem(question.options);
  if (recommendation !== null) problems.push(recommendation);
  return problems;
}

export function judgeQuestions(
  batch: IntakeQuestionInput[],
  ctx: { answered: { question: string }[]; decided: { decision: string }[] },
): string | null {
  const known = {
    answered: new Set(ctx.answered.map((q) => normalise(q.question))),
    decided: new Set(ctx.decided.map((d) => normalise(d.decision))),
    batch: new Set<string>(),
  };
  const refused = batch.flatMap((question, index) => {
    const problems = problemsOf(question, known);
    return problems.length === 0
      ? []
      : [
          `Question ${String(index + 1)} ("${truncate(question.question, 80)}"): ${problems.join('; ')}.`,
        ];
  });
  if (refused.length === 0) return null;
  return [
    'The questions were not asked.',
    ...refused,
    'Drop what was answered or decided, fix the rest, then call ask_owner again.',
  ].join('\n');
}
