// One sample decision, end to end (_plans/jev/jev-pilots-implementation.md 2.8): a park's state
// and two questions put through `decide()` exactly as a pilot would, the answer's probabilities,
// every attempt and the answering model printed, and the row written. Run where the api runs —
// normally the api container, through the root script:
//
//   pnpm decide:try                                   the model park triage's use names
//   pnpm decide:try -- --model openrouter/typesafe/jev-1.13   one entry directly, no fallback
//
// Probes (_plans/jev/jev-openrouter-and-fallback.md 1.6), each changing only this run, never a
// stored use; with none of them it is the run above:
//
//   --fallback <model>   the use's fallbacks, in order (repeatable, at most two, as a use takes);
//                        with --model, after it — the broken-primary check
//   --state-chars <n>    the sample state padded with a `log` field to n characters of JSON, so
//                        Decide's own trim cuts the request to its cap
//   --nouls <n>          n Nouls in place of the sample's questions, asked as the review comment
//                        ledger asks them: its purpose and its use, up to its 40 questions
//   --score              one Score question, its legend of levels, added
//
// Without the model's route on this box (its provider's URL and key) it prints `no_route` and
// writes no row. Its rows carry the subject kind `try`, so a report and the labelling CLI can
// leave them out. Exits 0 when answered, 1 when not, 2 on a usage error.

import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';

import {
  type DecideInput,
  type DecideResult,
  decide,
} from '../src/change-requests/core/decide/decide.js';
import {
  type DecisionRow,
  getDecisionLog,
} from '../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  type DecidePurposeName,
  decidePurpose,
  decideUseId,
} from '../src/change-requests/core/decide/purposes.js';
import {
  type DecisionQuestion,
  type DecisionState,
  type ScoreQuestion,
  statisticValue,
  TRY_SUBJECT_KIND,
} from '../src/change-requests/core/decide/types.js';
import { getLogger } from '../src/logger.js';
import { type ModelEntryRecord, modelRefOf } from '../src/models/core/domain/providers/provider.js';
import {
  getModelUses,
  type IModelUses,
  registerModelUses,
} from '../src/models/core/ports/ModelUses.port.js';
import { getProviderRegistry } from '../src/models/core/ports/ProviderRegistry.port.js';

const USAGE =
  'usage: pnpm decide:try [-- --model <provider>/<served name>] [--fallback <provider>/<served name>]… [--state-chars <n>] [--nouls <n>] [--score]';
// The sample's purpose, and the one whose requests are Nouls, up to 40 of them.
const PURPOSE: DecidePurposeName = 'park_triage';
const NOUL_PURPOSE: DecidePurposeName = 'gate_comment_addressed';
// As many as a model use takes (the Model uses page and its column cap it at two).
const MAX_FALLBACKS = 2;

export class UsageError extends Error {
  constructor(message: string) {
    super(`${message}\n${USAGE}`);
    this.name = 'UsageError';
  }
}

// A park as a pilot would see it: a push that failed on a TLS drop.
export const SAMPLE_STATE = {
  reason:
    'post-run: push failed: gnutls_handshake() failed: The TLS connection was non-properly terminated.',
  step: 'design_review_l2 (Design review)',
  level: 'change request',
};

export const SAMPLE_QUESTIONS: readonly DecisionQuestion[] = [
  {
    id: 'cause',
    kind: 'choice',
    instructions: 'What caused this change request to park?',
    options: [
      { key: 'provider', criterion: 'A model provider or the network failed, not the work.' },
      { key: 'environment', criterion: 'The box, the repository or a tool, not the agent.' },
      { key: 'requirements', criterion: 'The requirements are unclear or contradict each other.' },
      { key: 'agent', criterion: "The agent's work fell short." },
    ],
  },
  {
    id: 'resume_alone_passes',
    kind: 'noul',
    instructions: 'Would resuming the step, unchanged, get past this park?',
    criteria: { yes: 'The failure is transient: the same step run again would pass.' },
  },
];

// `--score`'s question: how far the park is from clearing, its levels lowest first.
export const SAMPLE_SCORE: ScoreQuestion = {
  id: 'clearing_effort',
  kind: 'score',
  instructions: 'How much work would clear this park?',
  levels: [
    'None: resuming the step clears it.',
    'A small fix to the box, the repository or a setting.',
    'A change to the work itself.',
    'A person must rethink the change request.',
  ],
};

// `--state-chars`' padding: one log line, repeated, needing no JSON escape, so the state's JSON is
// exactly the length asked.
const LOG_LINE =
  'git push origin: fatal: unable to access the remote: gnutls_handshake() failed: The TLS connection was non-properly terminated; retrying. ';
const MIN_STATE_CHARS = JSON.stringify({ ...SAMPLE_STATE, log: '' }).length;

// The sample state with a `log` field, `chars` characters of JSON in all.
export function paddedState(chars: number): DecisionState {
  const length = Math.max(0, chars - MIN_STATE_CHARS);
  return {
    ...SAMPLE_STATE,
    log: LOG_LINE.repeat(Math.ceil(length / LOG_LINE.length)).slice(0, length),
  };
}

// `--nouls`' questions: the sample's Noul, n times, each id its own.
export function sampleNouls(n: number): DecisionQuestion[] {
  const [, noul] = SAMPLE_QUESTIONS;
  if (noul?.kind !== 'noul') throw new Error("the sample's second question is its Noul");
  return Array.from({ length: n }, (_, i) => ({ ...noul, id: `${noul.id}_${String(i + 1)}` }));
}

// What a run sends and to whom. With none of the probes (`fallbacks` empty, the rest null or
// false), the sample as it has always been.
export interface DecideTryArgs {
  readonly model: string | null;
  readonly fallbacks: readonly string[];
  readonly stateChars: number | null;
  readonly nouls: number | null;
  readonly score: boolean;
}

export type TryProbe = Pick<DecideTryArgs, 'stateChars' | 'nouls' | 'score'>;

const NO_PROBE: TryProbe = { stateChars: null, nouls: null, score: false };

const WHOLE = /^[1-9]\d*$/;

function wholeNumber(flag: string, value: string | undefined): number | null {
  if (value === undefined) return null;
  if (!WHOLE.test(value)) {
    throw new UsageError(`${flag} takes a whole number over 0, not '${value}'.`);
  }
  return Number(value);
}

function flags(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        model: { type: 'string' },
        fallback: { type: 'string', multiple: true },
        'state-chars': { type: 'string' },
        nouls: { type: 'string' },
        score: { type: 'boolean' },
      },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
}

// pnpm forwards the `--` separator; parseArgs would read every flag after it as a positional.
export function parseDecideTryArgs(argv: readonly string[]): DecideTryArgs {
  const values = flags(argv[0] === '--' ? argv.slice(1) : [...argv]);
  const model = values.model ?? null;
  const fallbacks = values.fallback ?? [];
  if (fallbacks.length > MAX_FALLBACKS) {
    throw new UsageError(
      `at most ${String(MAX_FALLBACKS)} --fallback, as a model use takes; ${String(fallbacks.length)} were given.`,
    );
  }
  for (const [i, fallback] of fallbacks.entries()) {
    if (fallback === model) throw new UsageError(`--fallback '${fallback}' is the --model itself.`);
    if (fallbacks.indexOf(fallback) !== i) {
      throw new UsageError(`--fallback '${fallback}' is given twice.`);
    }
  }
  const stateChars = wholeNumber('--state-chars', values['state-chars']);
  if (stateChars !== null && stateChars < MIN_STATE_CHARS) {
    throw new UsageError(
      `--state-chars ${String(stateChars)} is under the sample state's own ${String(MIN_STATE_CHARS)} characters.`,
    );
  }
  const score = values.score ?? false;
  const nouls = wholeNumber('--nouls', values.nouls);
  const room = decidePurpose(NOUL_PURPOSE).maxQuestions - (score ? 1 : 0);
  if (nouls !== null && nouls > room) {
    throw new UsageError(
      `--nouls ${String(nouls)} is over the ${String(room)} the review comment ledger takes${score ? ' beside --score' : ''}.`,
    );
  }
  return { model, fallbacks, stateChars, nouls, score };
}

// The purpose a run asks as: the review comment ledger's for Nouls, park triage's otherwise.
export function tryPurpose(probe: TryProbe): DecidePurposeName {
  return probe.nouls === null ? PURPOSE : NOUL_PURPOSE;
}

// The request one try sends: the sample park and its questions, on a `try` subject of its own,
// as the probes change them.
export function tryRequest(key: string, probe: TryProbe = NO_PROBE): DecideInput {
  const questions = probe.nouls === null ? SAMPLE_QUESTIONS : sampleNouls(probe.nouls);
  return {
    state: probe.stateChars === null ? SAMPLE_STATE : paddedState(probe.stateChars),
    questions: probe.score ? [...questions, SAMPLE_SCORE] : questions,
    subject: { kind: TRY_SUBJECT_KIND, key },
    scope: {},
    correlationId: `decide-try-${key}`,
  };
}

// Where the header says the chain came from.
export function chainSource(
  useId: string,
  model: string | null,
  fallbacks: readonly string[],
): string {
  const head = model === null ? `use ${useId}` : '--model';
  return fallbacks.length === 0 ? head : `${head}, --fallback`;
}

const money = (usd: number | null): string => (usd === null ? 'unpriced' : `$${usd.toFixed(7)}`);

export function describeAnswers(
  result: DecideResult,
  questions: readonly DecisionQuestion[],
): string[] {
  if (result.status !== 'answered') return [];
  const answers = new Map(Object.entries(result.answers));
  return questions.map((question) => {
    const answer = answers.get(question.id);
    if (answer === undefined) return `  ${question.id}: no answer`;
    const value = statisticValue(answer)?.toFixed(3) ?? '-';
    if (answer.kind === 'noul') return `  ${question.id} (noul): p_yes ${value}`;
    if (answer.kind === 'choice') {
      const ranked = Object.entries(answer.probabilities)
        .toSorted((a, b) => b[1] - a[1])
        .map(([key, p]) => `${key} ${p.toFixed(3)}`)
        .join(' · ');
      return `  ${question.id} (choice, top_p ${value}, confidence ${answer.confidence.toFixed(3)}): ${ranked}`;
    }
    return `  ${question.id} (score ${answer.score.toFixed(2)}, top_p ${value}): ${answer.probabilities.map((p) => p.toFixed(3)).join(' · ')}`;
  });
}

export function describeAttempts(row: DecisionRow | null): string[] {
  if (row === null) return ['  (no row)'];
  return row.attempts.map((a, i) => {
    const why = a.detail === null ? '' : ` — ${a.detail}`;
    return `  ${String(i + 1)}. ${a.model} ${a.outcome} ${String(a.durationMs)} ms, ${String(a.inputTokens)} tokens, ${money(a.costUsd)}${why}`;
  });
}

async function entryNamed(model: string): Promise<ModelEntryRecord> {
  const entry = await getProviderRegistry().entry(model);
  if (entry === null) throw new UsageError(`no model entry is '${model}'.`);
  return entry;
}

// A model use read through, with the run's use changed in this process alone: its model replaced
// by `--model`'s entry (its fallbacks then dropped), its fallbacks by `--fallback`'s entries.
async function overridden(
  purpose: DecidePurposeName,
  model: string | null,
  fallbacks: readonly string[],
): Promise<IModelUses> {
  const uses = getModelUses();
  const ownId = decideUseId(purpose);
  const stored = model === null ? await uses.get(ownId) : null;
  const entry = model === null ? (stored?.entry ?? null) : await entryNamed(model);
  const chosen: ModelEntryRecord[] = [];
  for (const fallback of fallbacks) chosen.push(await entryNamed(fallback));
  if (entry !== null && chosen.some((f) => f.id === entry.id)) {
    throw new UsageError(`a --fallback is the model ${ownId} already calls first.`);
  }
  const own = { entry, fallbacks: fallbacks.length > 0 ? chosen : (stored?.fallbacks ?? []) };
  return {
    get: async (useId) => (useId === ownId ? own : await uses.get(useId)),
    read: (useId) => uses.read(useId),
    set: (useId, choice, by) => uses.set(useId, choice, by),
    naming: (entryId) => uses.naming(entryId),
  };
}

async function tryOnce(args: DecideTryArgs): Promise<boolean> {
  const purpose = tryPurpose(args);
  const useId = decideUseId(purpose);
  if (args.model !== null || args.fallbacks.length > 0) {
    registerModelUses(await overridden(purpose, args.model, args.fallbacks));
  }
  const use = await getModelUses().get(useId);
  const chain = [use.entry, ...use.fallbacks].flatMap((e) => (e === null ? [] : [modelRefOf(e)]));
  const via = chainSource(useId, args.model, args.fallbacks);
  console.log(`decide:try ${purpose} — ${via}: ${chain.join(' → ') || '(no model set)'}`);
  const request = tryRequest(randomUUID(), args);
  if (args.stateChars !== null || args.nouls !== null || args.score) {
    console.log(
      `probe: ${String(request.questions.length)} questions, state ${String(JSON.stringify(request.state).length)} characters before Decide's trim`,
    );
  }
  const result = await decide(purpose, request);
  const row = await getDecisionLog().bySubject(purpose, request.subject);
  if (result.status === 'answered') {
    console.log(
      `answered by ${result.model} (${result.modelVersion ?? 'no version'}), mode ${result.mode}`,
    );
    for (const line of describeAnswers(result, request.questions)) console.log(line);
  } else if (result.status === 'abstained') {
    console.log(`abstained: ${result.reason}`);
  } else {
    console.log('pending');
  }
  console.log('attempts:');
  for (const line of describeAttempts(row)) console.log(line);
  console.log(row === null ? 'row: none written' : `row: ${row.id} (${row.outcome})`);
  getLogger().info({ purpose, status: result.status, decisionId: row?.id ?? null }, 'decide:try');
  return result.status === 'answered';
}

// Imported by its spec for the pure parts above; only a direct run wires the ports and calls out.
const invokedDirectly = process.argv[1]?.endsWith('decide-try.ts') === true;

if (invokedDirectly) {
  let args: DecideTryArgs;
  try {
    args = parseDecideTryArgs(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    process.exit(2);
  }
  // Loaded here, not at the top: the spec imports this file and must not pull the whole
  // composition root in with it.
  const { wireSharedPorts } = await import('../src/infrastructure/wiring.js');
  const handles = await wireSharedPorts();
  try {
    process.exitCode = (await tryOnce(args)) ? 0 : 1;
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  } finally {
    await handles.stopEventDelivery();
    await handles.database.close();
    handles.redisClient.disconnect();
    await handles.temporalConnection.close();
    await handles.sessionToolHost.close();
  }
}
