// The operator labels a purpose's answered decisions (_plans/jev/jev-pilots-implementation.md 3.2):
// each row no person has labelled yet, newest first — its state summary (and its whole state when
// content was captured), every question with the model's answer — and a label per question, written
// as a `person` label (`labelDecision`). `decide:try`'s sample rows are never offered. Run where the
// api runs — normally the api container, through the root script:
//
//   pnpm decide:label park_triage
//   pnpm decide:label -- park_triage --n 5 --by auth0|ada
//
// At each question: an option key (or its number), `y`/`n` for a yes/no, a level number; Enter or
// `s` skips it, `q` stops. Interactive: the prompting sits behind `LabelIO`, so a spec drives it
// with scripted answers and no gate ever waits on a person.

import { userInfo } from 'node:os';
import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { labelDecision } from '../src/change-requests/core/decide/labels.js';
import {
  type DecisionRow,
  getDecisionLog,
} from '../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  type DecidePurposeName,
  isDecidePurposeName,
} from '../src/change-requests/core/decide/purposes.js';
import {
  type Answer,
  type ChoiceQuestion,
  type DecisionQuestion,
  type ScoreQuestion,
  TRY_SUBJECT_KIND,
} from '../src/change-requests/core/decide/types.js';

const USAGE = 'usage: pnpm decide:label -- <purpose> [--n 20] [--by <who>]';

export class UsageError extends Error {
  constructor(message: string) {
    super(`${message}\n${USAGE}`);
    this.name = 'UsageError';
  }
}

export interface DecideLabelArgs {
  readonly purpose: DecidePurposeName;
  readonly limit: number;
  readonly by: string | null;
}

export function parseDecideLabelArgs(argv: readonly string[]): DecideLabelArgs {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  let values: { n?: string | undefined; by?: string | undefined };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args,
      options: { n: { type: 'string' }, by: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  const [purpose, ...rest] = positionals;
  if (purpose === undefined || !isDecidePurposeName(purpose)) {
    throw new UsageError(
      `name a purpose: park_triage, gate_comment_addressed, tool_call_guard or provider_error_text.`,
    );
  }
  if (rest.length > 0) throw new UsageError(`unexpected: ${rest.join(' ')}`);
  const limit = values.n === undefined ? 20 : Number(values.n);
  if (!Number.isInteger(limit) || limit < 1) throw new UsageError('--n is a whole number above 0.');
  return { purpose, limit, by: values.by ?? null };
}

// Where the session prints and asks. `ask` answers null when the input has ended.
export interface LabelIO {
  print(line: string): void;
  ask(prompt: string): Promise<string | null>;
}

export type Reading =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'skip' }
  | { readonly kind: 'quit' }
  | { readonly kind: 'invalid'; readonly why: string };

function readNoul(text: string): Reading {
  if (['y', 'yes', 'true'].includes(text)) return { kind: 'value', value: true };
  if (['n', 'no', 'false'].includes(text)) return { kind: 'value', value: false };
  return { kind: 'invalid', why: 'y or n' };
}

function readChoice(question: ChoiceQuestion, text: string): Reading {
  const byKey = question.options.find((o) => o.key === text);
  if (byKey !== undefined) return { kind: 'value', value: byKey.key };
  const byNumber = /^\d+$/.test(text) ? question.options.at(Number(text) - 1) : undefined;
  if (byNumber !== undefined) return { kind: 'value', value: byNumber.key };
  return { kind: 'invalid', why: `one of ${question.options.map((o) => o.key).join(', ')}` };
}

function readScore(question: ScoreQuestion, text: string): Reading {
  const level = Number(text);
  if (/^\d+$/.test(text) && level < question.levels.length) return { kind: 'value', value: level };
  return { kind: 'invalid', why: `a level from 0 to ${String(question.levels.length - 1)}` };
}

// What the operator typed, as a label of this question.
export function readAnswer(question: DecisionQuestion, typed: string | null): Reading {
  if (typed === null) return { kind: 'quit' };
  const text = typed.trim();
  if (text === '' || text === 's' || text === 'skip') return { kind: 'skip' };
  if (text === 'q' || text === 'quit') return { kind: 'quit' };
  switch (question.kind) {
    case 'noul': {
      return readNoul(text);
    }
    case 'choice': {
      return readChoice(question, text);
    }
    case 'score': {
      return readScore(question, text);
    }
  }
}

function answerLines(question: DecisionQuestion, answer: Answer | undefined): string[] {
  if (answer === undefined) return ['      (no answer)'];
  if (question.kind === 'noul' && answer.kind === 'noul') {
    return [`      model: P(yes) ${answer.pYes.toFixed(3)}`];
  }
  if (question.kind === 'choice' && answer.kind === 'choice') {
    const probabilities = new Map(Object.entries(answer.probabilities));
    return question.options.map((o, i) => {
      const mark = o.key === answer.choice ? '  ← model' : '';
      return `      ${String(i + 1)}. ${o.key} ${(probabilities.get(o.key) ?? 0).toFixed(3)} — ${o.criterion}${mark}`;
    });
  }
  if (question.kind === 'score' && answer.kind === 'score') {
    return question.levels.map((level, i) => {
      const p = answer.probabilities.at(i) ?? 0;
      return `      ${String(i)}. ${p.toFixed(3)} — ${level}`;
    });
  }
  return ['      (an answer of another kind)'];
}

function rowLines(row: DecisionRow, index: number, total: number): string[] {
  return [
    '',
    `── ${String(index + 1)} of ${String(total)} · ${row.id} · ${row.createdAt.toISOString()} · ${row.model ?? '-'} (${row.modelVersion ?? 'no version'}) · ${row.subject.kind}`,
    ...row.stateSummary.split('\n').map((line) => `  ${line}`),
    ...(row.state === null
      ? []
      : ['  whole state:', ...row.state.split('\n').map((line) => `    ${line}`)]),
  ];
}

const ASKS = 3;

// One question asked until it reads, at most three times; then it is skipped.
async function askFor(question: DecisionQuestion, io: LabelIO): Promise<Reading> {
  for (let tries = 0; tries < ASKS; tries += 1) {
    const reading = readAnswer(
      question,
      await io.ask(`    label ${question.id} (Enter skips, q stops): `),
    );
    if (reading.kind !== 'invalid') return reading;
    io.print(`    not a label: ${reading.why}`);
  }
  return { kind: 'skip' };
}

export interface LabelSessionResult {
  readonly rows: number;
  readonly labelled: number;
  readonly skipped: number;
  readonly stopped: boolean;
}

interface Tally {
  labelled: number;
  skipped: number;
}

// One row's questions, each shown with the model's answer and asked; false when the operator stops.
async function labelRow(row: DecisionRow, by: string, io: LabelIO, tally: Tally): Promise<boolean> {
  const answers = new Map(Object.entries(row.answers ?? {}));
  for (const question of row.questions) {
    io.print(`  ${question.id} (${question.kind}): ${question.instructions}`);
    for (const line of answerLines(question, answers.get(question.id))) io.print(line);
    const reading = await askFor(question, io);
    if (reading.kind === 'quit') return false;
    if (reading.kind !== 'value') {
      tally.skipped += 1;
      continue;
    }
    const outcome = await labelDecision(
      { decisionId: row.id },
      question.id,
      reading.value,
      'person',
      by,
    );
    if (outcome.written) tally.labelled += 1;
    else tally.skipped += 1;
    io.print(outcome.written ? '    labelled' : `    not labelled: ${outcome.reason}`);
  }
  return true;
}

export async function labelSession(
  args: { readonly purpose: DecidePurposeName; readonly limit: number; readonly by: string },
  io: LabelIO,
): Promise<LabelSessionResult> {
  const rows = await getDecisionLog().unlabelled(args.purpose, {
    limit: args.limit,
    exceptSubjectKinds: [TRY_SUBJECT_KIND],
  });
  io.print(
    `decide:label ${args.purpose} — ${String(rows.length)} rows no person has labelled; labels by ${args.by}`,
  );
  const tally: Tally = { labelled: 0, skipped: 0 };
  for (const [index, row] of rows.entries()) {
    for (const line of rowLines(row, index, rows.length)) io.print(line);
    if (!(await labelRow(row, args.by, io, tally))) {
      io.print(`stopped — ${String(tally.labelled)} labelled, ${String(tally.skipped)} skipped`);
      return { rows: rows.length, ...tally, stopped: true };
    }
  }
  io.print(`done — ${String(tally.labelled)} labelled, ${String(tally.skipped)} skipped`);
  return { rows: rows.length, ...tally, stopped: false };
}

const invokedDirectly = process.argv[1]?.endsWith('decide-label.ts') === true;

if (invokedDirectly) {
  let args: DecideLabelArgs;
  try {
    args = parseDecideLabelArgs(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    process.exit(2);
  }
  const { createInterface } = await import('node:readline/promises');
  const { wireSharedPorts } = await import('../src/infrastructure/wiring.js');
  const handles = await wireSharedPorts();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let ended = false;
  rl.on('close', () => {
    ended = true;
  });
  const io: LabelIO = {
    print: (line) => {
      console.log(line);
    },
    ask: async (prompt) => (ended ? null : await rl.question(prompt).catch(() => null)),
  };
  try {
    await labelSession({ ...args, by: args.by ?? `cli:${userInfo().username}` }, io);
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  } finally {
    rl.close();
    await handles.stopEventDelivery();
    await handles.database.close();
    handles.redisClient.disconnect();
    await handles.temporalConnection.close();
    await handles.sessionToolHost.close();
  }
}
