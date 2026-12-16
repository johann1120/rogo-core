// Decide: put typed questions about one state to a decision model and get back a probability per
// option (_plans/jev/jev-pilots-implementation.md 1.3). The shape copies Ask (../ask/ask.ts): one
// service in core, its own ports, a purposes table, and it never throws. Unlike Ask the answers are
// typed decisions, not text, and a purpose carries a mode and bands.
//
// One call, in order:
//   1. The purpose: unknown or `off` abstains `off`. Over DECIDE_MAX_IN_FLIGHT calls in this
//      process, `off` too. Neither writes a row.
//   2. The questions and the state: every question text and state field scrubbed of secrets,
//      `unknown` added to each Choice, Choice options shuffled (a shadow or advise purpose:
//      first-option bias). More than the purpose takes, or questions that are not valid, are never
//      sent: `failed`, no row.
//   3. The model and its fallbacks, from the purpose's model use (`IModelUses`), and the request
//      fitted to the model: the state truncated in code to the caps, the model's own when they are
//      smaller (`requestCap`). A request still over them
//      is never sent: `failed`, no row. None set, or none that can be reached from this box:
//      `no_route`, no row.
//   4. The row, claimed `pending` by (purpose, subject) before any call. A subject asked already
//      gets that row's answer, or `pending`, and no second call.
//   5. The model, then each fallback in order, once, while the last one abstained `no_route`,
//      `timeout` or `failed`; each gets the same request, fitted to the model. No retry; each
//      attempt has its own DECIDE_TIMEOUT_MS. The caller's own signal bounds the whole call.
//   6. The row completed with the answering model, its version and every attempt.
//
// Steps 3–4 together, and step 6, are each bounded by DECIDE_TIMEOUT_MS, so a hanging registry
// or log abstains `timeout`. A failure anywhere returns every question `Abstained`; a log that
// cannot be completed only logs.
//
// A batch (`startDecideBatch`, at the end of this file) is the same for many subjects at once:
// each its own row, many in one request.

import { randomUUID } from 'node:crypto';
import { errorMessage, truncate } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { scrubSecretsInString } from '../../../agent-execution/core/domain/agent-trace-redaction.js';
import { getLogger } from '../../../logger.js';
import type { ModelEntryRecord } from '../../../models/core/domain/providers/provider.js';
import { getModelUses, type ModelUse } from '../../../models/core/ports/ModelUses.port.js';
import { withRunContext } from '../../../run-context.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { readJsonReply } from '../../../shared/core/domain/model-reply.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';

import {
  type DecisionAttempt,
  type DecisionCompletion,
  type DecisionRow,
  getDecisionLog,
} from './ports/DecisionLog.port.js';
import { type DecisionModelReply, getDecisionModel } from './ports/DecisionModel.port.js';
import {
  type DecidePurpose,
  type DecidePurposeName,
  decidePurpose,
  decideUseId,
  type EffectiveMode,
  isDecidePurposeName,
  resolveMode,
} from './purposes.js';
import {
  type Abstained,
  type AbstainReason,
  type Answer,
  type ChoiceAnswer,
  type ChoiceQuestion,
  type DecisionQuestion,
  type DecisionScope,
  type DecisionState,
  type DecisionSubject,
  questionProblems,
  withUnknownOption,
} from './types.js';
import { toWireQuestion } from './wire.js';

export interface DecideSettings {
  // DECIDE_TIMEOUT_MS: per attempt, and for the lookup-and-claim and the completion each.
  timeoutMs: number;
  // DECIDE_MAX_IN_FLIGHT: calls in flight in this process; over it a call abstains `off`.
  maxInFlight: number;
  // ROGO_DECIDE_ACT: the purposes that may act, once a threshold is set for the answering model.
  act: readonly string[];
  // CAPTURE_AGENT_CONTENT: keep the whole state on the row, not only its summary.
  captureContent: boolean;
  // The shuffle's source of randomness; Math.random outside specs.
  random?: () => number;
}

const DEFAULT_SETTINGS: DecideSettings = {
  timeoutMs: 2000,
  maxInFlight: 8,
  act: [],
  captureContent: false,
};

let settings: DecideSettings = DEFAULT_SETTINGS;

export function configureDecide(next: DecideSettings): void {
  settings = next;
}

// Whether ROGO_DECIDE_ACT lists a purpose — read-only on the Model uses page (2.12).
export function actListed(purpose: DecidePurposeName): boolean {
  return settings.act.includes(purpose);
}

// The names ROGO_DECIDE_ACT lists, as configured: the boot warning reads them (7.1).
export function actList(): readonly string[] {
  return settings.act;
}

// DECIDE_TIMEOUT_MS, as configured: what an act point waits for an answer at most (7.3).
export function decideTimeoutMs(): number {
  return settings.timeoutMs;
}

// What may be done now with an answer of `name` from `answeringModel` (`resolveMode`): an act point
// reading a stored row asks this, so a fallback's answer with no threshold of its own stays as
// declared (jev-pilots-implementation 7.1).
export function effectiveModeOf(
  name: DecidePurposeName,
  answeringModel: string | null,
): EffectiveMode {
  return resolveMode(decidePurpose(name), answeringModel, new Set(settings.act));
}

// Whether any answer of `name` could act now: not `off`, listed in ROGO_DECIDE_ACT, and a threshold
// set for some model. An act point that would wait or read for its answers asks this first, and on
// false does exactly what it did before the act switches existed (7.2, 7.3).
export function decideMayAct(name: DecidePurposeName): boolean {
  const purpose = decidePurpose(name);
  return (
    purpose.mode !== 'off' &&
    settings.act.includes(name) &&
    Object.keys(purpose.actThreshold).length > 0
  );
}

// The caps (https://docs.typesafe.ai/models): the state plus the longest question under 32K
// tokens, the whole request under 64K. Measured in characters of the request's JSON at a
// conservative three characters a token, so a count in characters over-counts tokens. A use whose
// model takes less is capped at that entry's context window (`requestCap`): Jev through
// OpenRouter takes 32,000 prompt tokens (_plans/jev/jev-openrouter-and-fallback.md 2.2).
const CHARS_PER_TOKEN = 3;
export const STATE_AND_QUESTION_TOKENS = 32_000;
export const REQUEST_TOKENS = 64_000;
const STATE_SUMMARY_CHARS = 1000;

export interface DecideInput {
  // Named text fields, filtered by the caller to what the questions need.
  readonly state: DecisionState;
  readonly questions: readonly DecisionQuestion[];
  // Asked once per (purpose, subject).
  readonly subject: DecisionSubject;
  readonly scope: DecisionScope;
  readonly correlationId?: string | null;
  // An awaited caller's own bound on the whole call.
  readonly signal?: AbortSignal;
}

export type DecideResult =
  | {
      readonly status: 'answered';
      readonly decisionId: string;
      // The answering model (`<provider>/<served name>`) and its version, as it named itself.
      readonly model: string;
      readonly modelVersion: string | null;
      // What may be done with these answers (`resolveMode`).
      readonly mode: EffectiveMode;
      readonly answers: Readonly<Record<string, Answer>>;
    }
  // The subject was asked already and its answer is not in yet.
  | { readonly status: 'pending'; readonly decisionId: string }
  | {
      readonly status: 'abstained';
      // The row, when one was written.
      readonly decisionId: string | null;
      readonly reason: AbstainReason;
      readonly answers: Readonly<Record<string, Abstained>>;
    };

let inFlight = 0;

// One call, started: `claimed` settles once the subject's row is claimed, found claimed
// already, or known never to be written (unknown, off, refused, no route, a failed claim);
// `result` settles with the answer. A consumer acks its message after `claimed`, so a
// person acting while the model answers finds the row (jev-pilots-implementation 4.2).
// Neither ever rejects.
export interface DecideRun {
  readonly claimed: Promise<void>;
  readonly result: Promise<DecideResult>;
}

// In the change request's frame when the scope names one (run-logging 6.6): park triage calls it
// from an event handler outside any frame, so its lines would otherwise carry no CR.
export function startDecide(name: DecidePurposeName, input: DecideInput): DecideRun {
  const claim = deferred();
  const changeRequestId = input.scope.changeRequestId ?? undefined;
  const running = (): Promise<DecideResult> => run(name, input, claim.settle);
  const result = (
    changeRequestId === undefined ? running() : withRunContext({ changeRequestId }, running)
  ).finally(claim.settle);
  return { claimed: claim.promise, result };
}

// A promise and what settles it, once; settling again does nothing.
function deferred(): { promise: Promise<void>; settle: () => void } {
  const hold: { resolve?: () => void } = {};
  const promise = new Promise<void>((resolve) => {
    hold.resolve = resolve;
  });
  return {
    promise,
    settle: () => {
      hold.resolve?.();
    },
  };
}

export async function decide(name: DecidePurposeName, input: DecideInput): Promise<DecideResult> {
  return startDecide(name, input).result;
}

async function run(
  name: DecidePurposeName,
  input: DecideInput,
  onClaimed: () => void,
): Promise<DecideResult> {
  const purpose = isDecidePurposeName(name) ? decidePurpose(name) : null;
  if (purpose === null) {
    getLogger().warn({ purpose: name }, 'decide: unknown purpose');
    return abstained(input.questions, 'off', null);
  }
  if (purpose.mode === 'off') return abstained(input.questions, 'off', null);
  if (inFlight >= settings.maxInFlight) {
    getLogger().info(
      { purpose: name, inFlight, maxInFlight: settings.maxInFlight },
      'decide: in-flight bound reached',
    );
    return abstained(input.questions, 'off', null);
  }
  inFlight += 1;
  try {
    return await decideNow(purpose, input, onClaimed);
  } catch (error) {
    getLogger().warn(
      { purpose: name, subjectKind: input.subject.kind, err: error },
      'decide failed',
    );
    return abstained(input.questions, 'failed', null);
  } finally {
    inFlight -= 1;
  }
}

function abstained(
  questions: readonly DecisionQuestion[],
  reason: AbstainReason,
  decisionId: string | null,
): DecideResult {
  const answer: Abstained = { kind: 'abstained', reason };
  return {
    status: 'abstained',
    decisionId,
    reason,
    answers: Object.fromEntries(questions.map((q) => [q.id, answer])),
  };
}

const modelKey = (entry: ModelEntryRecord): string => `${entry.providerId}/${entry.servedName}`;

const scrub = (text: string): string => scrubSecretsInString(text);

class DecideTimeout extends Error {
  constructor() {
    super('decide: timed out');
  }
}

// `work` bounded by `ms` and the caller's signal (`withTimeout`, shared/core/domain/timeout.ts).
// The work gets a signal aborted at either, before the caller hears `DecideTimeout`; its own late
// settling is swallowed (a late rejection said at debug), so a hanging port never leaves an
// unhandled rejection. A caller's signal already aborted starts no work.
async function within<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  outer?: AbortSignal,
): Promise<T> {
  if (outer?.aborted === true) throw new DecideTimeout();
  const controller = new AbortController();
  return withTimeout(work(controller.signal), ms, {
    ...(outer === undefined ? {} : { signal: outer }),
    onTimeout: () => {
      controller.abort(new DecideTimeout());
    },
    makeError: () => new DecideTimeout(),
    onLateRejection: (error) => {
      // Abandoned on purpose: the caller has moved on.
      getLogger().debug({ err: error }, 'decide.abandoned.settled');
    },
  });
}

// The request before it is fitted to a model: its questions as they will be sent, its state
// scrubbed and not yet cut.
interface Draft {
  readonly questions: readonly DecisionQuestion[];
  readonly state: ReadonlyMap<string, string>;
}

interface Prepared {
  readonly questions: readonly DecisionQuestion[];
  readonly state: Readonly<Record<string, string>>;
}

function scrubQuestion(question: DecisionQuestion): DecisionQuestion {
  const instructions = scrub(question.instructions);
  switch (question.kind) {
    case 'choice': {
      return {
        ...question,
        instructions,
        options: question.options.map((o) => ({ key: o.key, criterion: scrub(o.criterion) })),
      };
    }
    case 'score': {
      return { ...question, instructions, levels: question.levels.map((level) => scrub(level)) };
    }
    case 'noul': {
      if (question.criteria === undefined) return { ...question, instructions };
      return {
        ...question,
        instructions,
        criteria: {
          yes: scrub(question.criteria.yes),
          ...(question.criteria.no !== undefined && { no: scrub(question.criteria.no) }),
        },
      };
    }
  }
}

// Fisher–Yates over a copy.
function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = out.at(i) as T;
    out.splice(i, 1, out.at(j) as T);
    out.splice(j, 1, a);
  }
  return out;
}

const jsonLength = (value: unknown): number => JSON.stringify(value).length;

function questionChars(question: DecisionQuestion): number {
  return question.id.length + jsonLength(toWireQuestion(question));
}

// A value cut in the middle by `failureEvidence` (its head and tail kept, secrets scrubbed), the
// cut grown until its JSON fits `max` characters.
function cutToFit(value: string, max: number): string {
  if (jsonLength(value) <= max) return value;
  let room = Math.max(0, max - 2);
  for (;;) {
    const out = failureEvidence(value, room) ?? '';
    const over = jsonLength(out) - max;
    if (over <= 0 || room === 0) return out;
    room = Math.max(0, room - over);
  }
}

// The state cut to `budget` characters of JSON: the fields shorter than a fair share keep all of
// theirs, and the rest share what remains, each cut in the middle.
function fitState(state: ReadonlyMap<string, string>, budget: number): Record<string, string> {
  const whole = Object.fromEntries(state);
  if (jsonLength(whole) <= budget) return whole;
  const overhead = jsonLength(Object.fromEntries([...state.keys()].map((k) => [k, ''])));
  let remaining = Math.max(0, budget - overhead);
  let left = state.size;
  const allowance = new Map<string, number>();
  const byCost = [...state]
    .map(([key, value]) => ({ key, cost: jsonLength(value) - 2 }))
    .toSorted((a, b) => a.cost - b.cost);
  for (const { key, cost } of byCost) {
    const give = Math.min(cost, Math.floor(remaining / left));
    allowance.set(key, give);
    remaining -= give;
    left -= 1;
  }
  return Object.fromEntries(
    [...state].map(([key, value]) => [key, cutToFit(value, (allowance.get(key) ?? 0) + 2)]),
  );
}

function sendable(question: DecisionQuestion, random: () => number): DecisionQuestion {
  const scrubbed = scrubQuestion(question);
  if (scrubbed.kind !== 'choice') return scrubbed;
  const withUnknown: ChoiceQuestion = withUnknownOption(scrubbed);
  return { ...withUnknown, options: shuffled(withUnknown.options, random) };
}

// The cap of a request to `entry`, in tokens: its context window when that is under
// REQUEST_TOKENS; REQUEST_TOKENS otherwise, when it states none, and when there is no entry. A
// use's fallbacks get the request fitted to its model, never one of their own.
function requestCap(entry: ModelEntryRecord | null): number {
  const window = entry?.contextWindow ?? null;
  return window !== null && window < REQUEST_TOKENS ? window : REQUEST_TOKENS;
}

// The state a request may carry, in characters of JSON, for these questions under `cap` tokens:
// the state plus the longest question under the smaller of `cap` and STATE_AND_QUESTION_TOKENS,
// the whole request under `cap`.
function stateBudget(questions: readonly DecisionQuestion[], cap: number): number {
  const sizes = questions.map((q) => questionChars(q));
  return Math.min(
    Math.min(cap, STATE_AND_QUESTION_TOKENS) * CHARS_PER_TOKEN - Math.max(...sizes),
    cap * CHARS_PER_TOKEN - sizes.reduce((a, b) => a + b, 0),
  );
}

// The request as drafted, or why it will not be sent.
function draft(purpose: DecidePurpose, input: DecideInput): Draft | { problem: string } {
  if (input.questions.length > purpose.maxQuestions) {
    return {
      problem: `${String(input.questions.length)} questions, over the purpose's ${String(purpose.maxQuestions)}`,
    };
  }
  const random = settings.random ?? Math.random;
  const questions = input.questions.map((q) => sendable(q, random));
  const problems = questionProblems(questions);
  if (problems.length > 0) return { problem: problems.join('; ') };
  const state = new Map(Object.entries(input.state).map(([key, value]) => [key, scrub(value)]));
  return { questions, state };
}

// The request as it will be sent under `cap` tokens (`requestCap`), or why it will not be.
function prepare(drafted: Draft, cap: number): Prepared | { problem: string } {
  const budget = stateBudget(drafted.questions, cap);
  const state = fitState(drafted.state, Math.max(0, budget));
  if (jsonLength(state) > budget) {
    return { problem: 'the questions alone are over the request caps' };
  }
  return { questions: drafted.questions, state };
}

function summarise(state: Readonly<Record<string, string>>): string {
  const text = Object.entries(state)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
  return truncate(text, STATE_SUMMARY_CHARS);
}

const isProbability = (p: number): boolean => Number.isFinite(p) && p >= 0 && p <= 1;

function choiceFits(question: ChoiceQuestion, answer: ChoiceAnswer): boolean {
  const keys = question.options.map((o) => o.key);
  const got = Object.keys(answer.probabilities);
  return (
    keys.includes(answer.choice) &&
    got.length === keys.length &&
    got.every((k) => keys.includes(k)) &&
    Object.values(answer.probabilities).every((p) => isProbability(p))
  );
}

// Whether an answer fits its question: its kind, its keys or levels, its probabilities.
function fits(question: DecisionQuestion, answer: Answer | undefined): boolean {
  if (question.kind === 'choice' && answer?.kind === 'choice') return choiceFits(question, answer);
  if (question.kind === 'score' && answer?.kind === 'score') {
    return (
      answer.probabilities.length === question.levels.length &&
      answer.probabilities.every((p) => isProbability(p))
    );
  }
  if (question.kind === 'noul' && answer?.kind === 'noul') return isProbability(answer.pYes);
  return false;
}

// The answer of a subject asked already, as its row holds it now.
function fromRow(
  purpose: DecidePurpose,
  row: DecisionRow,
  questions: readonly DecisionQuestion[],
): DecideResult {
  if (row.outcome === 'pending') return { status: 'pending', decisionId: row.id };
  if (row.outcome === 'ok' && row.answers !== null && row.model !== null) {
    return {
      status: 'answered',
      decisionId: row.id,
      model: row.model,
      modelVersion: row.modelVersion,
      mode: resolveMode(purpose, row.model, new Set(settings.act)),
      answers: row.answers,
    };
  }
  return abstained(questions, row.outcome === 'timeout' ? 'timeout' : 'failed', row.id);
}

interface Candidate {
  readonly entry: ModelEntryRecord;
  readonly routed: boolean;
}

type Claimed =
  | { readonly kind: 'abstain'; readonly reason: AbstainReason }
  // The request fitted to the model is still over its caps: never sent.
  | { readonly kind: 'refused'; readonly problem: string }
  | { readonly kind: 'existing'; readonly row: DecisionRow }
  | {
      readonly kind: 'claimed';
      readonly id: string;
      readonly candidates: readonly Candidate[];
      readonly prepared: Prepared;
    };

type LookedUp =
  | { readonly kind: 'abstain'; readonly reason: AbstainReason }
  | { readonly kind: 'routed'; readonly candidates: readonly Candidate[] };

// The purpose's model use: its model, then its fallbacks.
const readUse = (purpose: DecidePurpose): Promise<ModelUse> =>
  getModelUses().get(decideUseId(purpose.name));

// The purpose's model and fallbacks, and whether each can be reached from here.
async function lookUpCandidates(purpose: DecidePurpose): Promise<LookedUp> {
  return routesOf(await readUse(purpose));
}

// A use's model and fallbacks, and whether each can be reached from here.
async function routesOf(use: ModelUse): Promise<LookedUp> {
  const entries = use.entry === null ? [...use.fallbacks] : [use.entry, ...use.fallbacks];
  if (entries.length === 0) return { kind: 'abstain', reason: 'no_route' };
  const model = getDecisionModel();
  const routes = await Promise.all(entries.map((entry) => model.hasRoute(entry)));
  if (!routes.includes(true)) return { kind: 'abstain', reason: 'no_route' };
  return {
    kind: 'routed',
    candidates: entries.map((entry, i) => ({ entry, routed: routes.at(i) === true })),
  };
}

// Whether a purpose would reach a model from this box now: it is not `off`, and its model use names
// an entry with a route — read as a call starts (`lookUpCandidates`: the use, then `hasRoute` per
// entry, both cached by their adapters). A caller whose state costs reads asks this first and reads
// nothing on false (jev-pilots-implementation 5.2's follow-up; 6.2, 6.3). Bounded by
// DECIDE_TIMEOUT_MS. Never throws: nothing wired, a failure or a timeout is false, and says nothing
// louder than debug — on a box with no route it is asked on every gate round and tool call.
export async function decideHasRoute(name: DecidePurposeName): Promise<boolean> {
  const purpose = isDecidePurposeName(name) ? decidePurpose(name) : null;
  if (purpose === null || purpose.mode === 'off') return false;
  try {
    const looked = await within(() => lookUpCandidates(purpose), settings.timeoutMs);
    return looked.kind === 'routed';
  } catch (error) {
    getLogger().debug({ purpose: name, err: error }, 'decide: route not read');
    return false;
  }
}

// The purpose's model and fallbacks, the request fitted to the model, whether each can be reached
// from here, and the row.
async function lookUpAndClaim(
  purpose: DecidePurpose,
  input: DecideInput,
  drafted: Draft,
): Promise<Claimed> {
  const use = await readUse(purpose);
  const prepared = prepare(drafted, requestCap(use.entry));
  if ('problem' in prepared) return { kind: 'refused', problem: prepared.problem };
  const looked = await routesOf(use);
  if (looked.kind === 'abstain') return looked;
  const id = randomUUID();
  const result = await getDecisionLog().claim({
    id,
    purpose: purpose.name,
    questionVersion: purpose.questionVersion,
    mode: purpose.mode === 'advise' ? 'advise' : 'shadow',
    subject: input.subject,
    clientId: input.scope.clientId ?? null,
    customerId: input.scope.customerId ?? null,
    repositoryId: input.scope.repositoryId ?? null,
    changeRequestId: input.scope.changeRequestId ?? null,
    correlationId: input.correlationId ?? null,
    questions: prepared.questions,
    stateSummary: summarise(prepared.state),
    state: settings.captureContent ? JSON.stringify(prepared.state) : null,
    createdAt: new Date(),
  });
  if (!result.claimed) return { kind: 'existing', row: result.row };
  return { kind: 'claimed', id, candidates: looked.candidates, prepared };
}

interface Attempted {
  readonly entry: ModelEntryRecord;
  readonly attempt: DecisionAttempt;
  readonly reply: Extract<DecisionModelReply, { ok: true }> | null;
}

function notAnswered(
  entry: ModelEntryRecord,
  outcome: 'timeout' | 'failed' | 'no_route',
  detail: string,
  durationMs: number,
): Attempted {
  return {
    entry,
    attempt: {
      model: modelKey(entry),
      modelEntryId: entry.id,
      outcome,
      durationMs,
      inputTokens: 0,
      outputTokens: 0,
      // Never sent costs nothing; a call that failed may have been billed, and is not known.
      costUsd: outcome === 'no_route' ? 0 : null,
      modelVersion: null,
      detail,
    },
    reply: null,
  };
}

// The answers a reply must carry: one per question asked, each fitting its question
// (`fits`), as a schema `readJsonReply` checks — so a misfit names the questions it failed.
function answersSchema(questions: readonly DecisionQuestion[]): z.ZodType {
  return z.object(
    Object.fromEntries(
      questions.map((q) => [
        q.id,
        z.custom<Answer>((value) => fits(q, value as Answer | undefined), {
          message: `missing, or not an answer to this ${q.kind} question`,
        }),
      ]),
    ),
  );
}

// One model asked once. One `decide.attempt` line each (run-logging 6.6): info when it answered,
// warn when it did not — with the reason, and for answers that do not fit the questions the
// questions they failed and the reply as `evidence`.
async function attempt(
  purpose: string,
  entry: ModelEntryRecord,
  prepared: Prepared,
  outer: AbortSignal | undefined,
): Promise<Attempted> {
  const tried = await attempted(entry, prepared, outer);
  const { attempt: done } = tried;
  const fields = {
    purpose,
    model: done.model,
    outcome: done.outcome,
    durationMs: done.durationMs,
    inputTokens: done.inputTokens,
    outputTokens: done.outputTokens,
    costUsd: done.costUsd,
  };
  if (done.outcome === 'ok') getLogger().info(fields, 'decide.attempt');
  else {
    getLogger().warn(
      {
        ...fields,
        detail: done.detail,
        ...(tried.unfit !== undefined && {
          kind: tried.unfit.kind,
          ...(tried.unfit.excerpt !== undefined && { evidence: tried.unfit.excerpt }),
        }),
        ...(tried.error !== undefined && { err: tried.error }),
      },
      'decide.attempt',
    );
  }
  return tried;
}

async function attempted(
  entry: ModelEntryRecord,
  prepared: Prepared,
  outer: AbortSignal | undefined,
): Promise<Attempted & { unfit?: { kind: string; excerpt?: string }; error?: unknown }> {
  const started = Date.now();
  let reply: DecisionModelReply;
  try {
    reply = await within(
      (signal) =>
        getDecisionModel().decide({
          model: entry,
          state: prepared.state,
          questions: prepared.questions,
          signal,
        }),
      settings.timeoutMs,
      outer,
    );
  } catch (error) {
    if (error instanceof DecideTimeout) {
      return notAnswered(entry, 'timeout', 'no answer in time', Date.now() - started);
    }
    const detail = errorMessage(error);
    return { ...notAnswered(entry, 'failed', detail, Date.now() - started), error };
  }
  if (!reply.ok) return notAnswered(entry, reply.reason, reply.detail, Date.now() - started);
  // run-logging 2.1: read through `readJsonReply`, so a misfit keeps which questions it failed
  // (on the row's attempt) and a bounded excerpt of the answers (on the line).
  const read = readJsonReply(JSON.stringify(reply.answers), answersSchema(prepared.questions), {
    mode: 'first_object',
  });
  if (!read.ok) {
    const detail = `the answers do not fit the questions asked: ${read.detail}`;
    return {
      ...notAnswered(entry, 'failed', detail, Date.now() - started),
      unfit: { kind: read.kind, ...(read.excerpt !== undefined && { excerpt: read.excerpt }) },
    };
  }
  return {
    entry,
    attempt: {
      model: modelKey(entry),
      modelEntryId: entry.id,
      outcome: 'ok',
      durationMs: Date.now() - started,
      inputTokens: reply.inputTokens,
      outputTokens: reply.outputTokens,
      costUsd: reply.costUsd,
      modelVersion: reply.modelVersion,
      detail: null,
    },
    reply,
  };
}

interface Tried {
  readonly attempts: readonly DecisionAttempt[];
  // The attempt that answered; null when none did.
  readonly answered: Attempted | null;
  // The last model asked and how it failed, when none answered.
  readonly last: {
    readonly entry: ModelEntryRecord;
    readonly outcome: 'timeout' | 'failed';
  } | null;
  // The caller's signal ended the round before every model was tried.
  readonly cutShort: boolean;
}

// The model, then each fallback in order, once, until one answers. One with no route is recorded
// and skipped; the caller's signal stops the round.
async function tryInOrder(
  purpose: string,
  candidates: readonly Candidate[],
  prepared: Prepared,
  outer: AbortSignal | undefined,
): Promise<Tried> {
  const attempts: DecisionAttempt[] = [];
  let last: Tried['last'] = null;
  for (const { entry, routed } of candidates) {
    if (!routed) {
      attempts.push(notAnswered(entry, 'no_route', 'no URL or no key on this box', 0).attempt);
      continue;
    }
    // The caller gave up: nothing more is tried, and the row says it timed out.
    if (outer?.aborted === true) return { attempts, answered: null, last, cutShort: true };
    const tried = await attempt(purpose, entry, prepared, outer);
    attempts.push(tried.attempt);
    if (tried.reply !== null) return { attempts, answered: tried, last, cutShort: false };
    last = { entry, outcome: tried.attempt.outcome === 'timeout' ? 'timeout' : 'failed' };
  }
  return { attempts, answered: null, last, cutShort: false };
}

function costOf(attempts: readonly DecisionAttempt[]): number | null {
  let total = 0;
  for (const a of attempts) {
    if (a.costUsd === null) return null;
    total += a.costUsd;
  }
  return total;
}

function outcomeOf(tried: Tried): DecisionCompletion['outcome'] {
  if (tried.answered !== null) return 'ok';
  if (tried.cutShort) return 'timeout';
  return tried.last?.outcome ?? 'failed';
}

function completionOf(tried: Tried, started: number): DecisionCompletion {
  const entry = tried.answered?.entry ?? tried.last?.entry ?? null;
  return {
    outcome: outcomeOf(tried),
    model: entry === null ? null : modelKey(entry),
    provider: entry?.providerId ?? null,
    modelEntryId: entry?.id ?? null,
    modelVersion: tried.answered?.reply?.modelVersion ?? null,
    attempts: tried.attempts,
    answers: tried.answered?.reply?.answers ?? null,
    tokensInput: tried.attempts.reduce((sum, a) => sum + a.inputTokens, 0),
    durationMs: Date.now() - started,
    costUsd: costOf(tried.attempts),
    completedAt: new Date(),
  };
}

async function decideNow(
  purpose: DecidePurpose,
  input: DecideInput,
  onClaimed: () => void,
): Promise<DecideResult> {
  const started = Date.now();
  const log = getLogger();
  const where = { purpose: purpose.name, subjectKind: input.subject.kind };
  const drafted = draft(purpose, input);
  if ('problem' in drafted) {
    log.warn({ ...where, problem: drafted.problem }, 'decide.request.refused');
    return abstained(input.questions, 'failed', null);
  }

  let claimed: Claimed;
  try {
    claimed = await within(
      () => lookUpAndClaim(purpose, input, drafted),
      settings.timeoutMs,
      input.signal,
    );
  } catch (error) {
    const reason = error instanceof DecideTimeout ? 'timeout' : 'failed';
    log.warn({ ...where, reason, err: error }, 'decide.claim.failed');
    return abstained(input.questions, reason, null);
  }
  onClaimed();
  if (claimed.kind === 'refused') {
    log.warn({ ...where, problem: claimed.problem }, 'decide.request.refused');
    return abstained(input.questions, 'failed', null);
  }
  if (claimed.kind === 'abstain') {
    log.info({ ...where, outcome: claimed.reason }, 'decide.outcome');
    return abstained(input.questions, claimed.reason, null);
  }
  if (claimed.kind === 'existing') {
    log.info(
      { ...where, decisionId: claimed.row.id, outcome: claimed.row.outcome, asked: 'before' },
      'decide.outcome',
    );
    return fromRow(purpose, claimed.row, input.questions);
  }

  const tried = await tryInOrder(purpose.name, claimed.candidates, claimed.prepared, input.signal);
  const completion = completionOf(tried, started);
  try {
    await within(() => getDecisionLog().complete(claimed.id, completion), settings.timeoutMs);
  } catch (error) {
    log.warn({ ...where, decisionId: claimed.id, err: error }, 'decide: row not completed');
  }

  // The call's one outcome line (run-logging 6.6): info whatever it was — each failed attempt
  // has its own warn line already.
  log.info(
    {
      ...where,
      decisionId: claimed.id,
      outcome: completion.outcome,
      model: completion.model,
      attempts: completion.attempts.length,
      tokensInput: completion.tokensInput,
      durationMs: completion.durationMs,
      costUsd: completion.costUsd,
    },
    'decide.outcome',
  );
  const reply = tried.answered?.reply ?? null;
  if (reply === null || completion.model === null) {
    const reason = completion.outcome === 'timeout' ? 'timeout' : 'failed';
    return abstained(input.questions, reason, claimed.id);
  }
  return {
    status: 'answered',
    decisionId: claimed.id,
    model: completion.model,
    modelVersion: completion.modelVersion,
    mode: resolveMode(purpose, completion.model, new Set(settings.act)),
    answers: reply.answers,
  };
}

// ── A batch: many subjects, one request (jev-pilots-implementation 5.2) ─────────────────────────
//
// The gate comment ledger asks one Noul per review item, and each item is its own subject with its
// own row — asked once whoever asks, labelled on its own — while the model reads every item of a
// delivery in one request. A batch is `decide()` for many subjects at once:
//
//   1. The purpose, `off` and the in-flight bound as for one call; a batch holds one in-flight
//      place, and its requests run one after another.
//   2. Each item as it will be sent: its own fields and questions scrubbed, `unknown` added, Choice
//      options shuffled. An item over the purpose's question count, with invalid questions, or with
//      a field another item or the shared state already has, is refused: `failed`, no row.
//   3. The model and its fallbacks, once, and the items cut into requests: each under the
//      purpose's `maxQuestions` and the request caps (the model's, as for one call), its items'
//      own fields given at most half its state, the shared state cut to the rest. An item that
//      does not fit even alone is refused: `failed`, no row.
//   4. Every item's row claimed `pending` by its own subject; step 3 and the claims together
//      within one DECIDE_TIMEOUT_MS. A subject asked already gets its row's answer, or `pending`,
//      and is left out of the request; a claim that fails leaves that item `failed` and out of
//      the request.
//   5. Each request: the model, then each fallback in order, once, exactly as for one call. Its
//      question ids are renamed apart in the request (`<n>.<id>`) and named back on each row, so a
//      row keeps the ids its item gave.
//   6. Each row completed with its own answers, every attempt of its request, and its share of the
//      request's tokens and cost (by its questions), so summing the rows sums the requests.
//
// Never throws: every failure is an abstention, item by item.

export interface DecideBatchItem {
  // Asked once per (purpose, subject), as one call is.
  readonly subject: DecisionSubject;
  // The fields only this item's questions read, sent beside the shared state. Their names are
  // unique in the batch and never a shared field's: the item's questions name them.
  readonly state: DecisionState;
  // Ids unique within the item; its row keeps them.
  readonly questions: readonly DecisionQuestion[];
}

export interface DecideBatchInput {
  // The fields every item's questions read.
  readonly state: DecisionState;
  readonly items: readonly DecideBatchItem[];
  readonly scope: DecisionScope;
  readonly correlationId?: string | null;
  // An awaited caller's own bound on the whole batch.
  readonly signal?: AbortSignal;
}

export interface DecideBatchRun {
  // Settles once every item's row is claimed, found claimed already, or known never to be written.
  readonly claimed: Promise<void>;
  // One result per item, in the order given. Never rejects.
  readonly results: Promise<readonly DecideResult[]>;
}

// In the change request's frame when the batch's scope names one, as `startDecide` (run-logging 6.6).
export function startDecideBatch(name: DecidePurposeName, input: DecideBatchInput): DecideBatchRun {
  const claim = deferred();
  const changeRequestId = input.scope.changeRequestId ?? undefined;
  const running = (): Promise<readonly DecideResult[]> => runBatch(name, input, claim.settle);
  const results = (
    changeRequestId === undefined ? running() : withRunContext({ changeRequestId }, running)
  ).finally(claim.settle);
  return { claimed: claim.promise, results };
}

export async function decideBatch(
  name: DecidePurposeName,
  input: DecideBatchInput,
): Promise<readonly DecideResult[]> {
  return startDecideBatch(name, input).results;
}

function allAbstained(input: DecideBatchInput, reason: AbstainReason): DecideResult[] {
  return input.items.map((item) => abstained(item.questions, reason, null));
}

async function runBatch(
  name: DecidePurposeName,
  input: DecideBatchInput,
  onClaimed: () => void,
): Promise<readonly DecideResult[]> {
  const purpose = isDecidePurposeName(name) ? decidePurpose(name) : null;
  if (purpose === null) {
    getLogger().warn({ purpose: name }, 'decide: unknown purpose');
    return allAbstained(input, 'off');
  }
  if (purpose.mode === 'off' || input.items.length === 0) return allAbstained(input, 'off');
  if (inFlight >= settings.maxInFlight) {
    getLogger().info(
      { purpose: name, inFlight, maxInFlight: settings.maxInFlight, items: input.items.length },
      'decide: in-flight bound reached',
    );
    return allAbstained(input, 'off');
  }
  inFlight += 1;
  try {
    return await batchNow(purpose, input, onClaimed);
  } catch (error) {
    getLogger().warn(
      { purpose: name, subjectKind: input.items[0]?.subject.kind, err: error },
      'decide: batch failed',
    );
    return allAbstained(input, 'failed');
  } finally {
    inFlight -= 1;
  }
}

// One item as it will be sent.
interface BatchSlot {
  // Its place in the batch's items.
  readonly index: number;
  readonly item: DecideBatchItem;
  // Scrubbed, `unknown` added, options shuffled; the item's own ids.
  readonly questions: readonly DecisionQuestion[];
  // Its own fields, scrubbed.
  readonly state: ReadonlyMap<string, string>;
}

// One request's items, and its state as sent: the shared fields and every item's own, cut to the caps.
interface BatchChunk {
  readonly slots: readonly BatchSlot[];
  readonly state: Readonly<Record<string, string>>;
}

function prepareSlot(
  purpose: DecidePurpose,
  index: number,
  item: DecideBatchItem,
  taken: ReadonlySet<string>,
): BatchSlot | { problem: string } {
  if (item.questions.length > purpose.maxQuestions) {
    return {
      problem: `${String(item.questions.length)} questions, over the purpose's ${String(purpose.maxQuestions)}`,
    };
  }
  const clash = Object.keys(item.state).find((key) => taken.has(key));
  if (clash !== undefined) return { problem: `the state field "${clash}" is used twice` };
  const random = settings.random ?? Math.random;
  const questions = item.questions.map((q) => sendable(q, random));
  const problems = questionProblems(questions);
  if (problems.length > 0) return { problem: problems.join('; ') };
  const state = new Map(Object.entries(item.state).map(([key, value]) => [key, scrub(value)]));
  return { index, item, questions, state };
}

// A question's id in a request: its item's place in the request, then its own id.
const requestId = (n: number, id: string): string => `${String(n + 1)}.${id}`;

function requestQuestions(slots: readonly BatchSlot[]): DecisionQuestion[] {
  return slots.flatMap((slot, n) => slot.questions.map((q) => ({ ...q, id: requestId(n, q.id) })));
}

const ownFieldsLength = (slots: readonly BatchSlot[]): number =>
  jsonLength(Object.fromEntries(slots.flatMap((slot) => [...slot.state])));

// Whether these items fit one request under `cap` tokens: the purpose's question count, and their
// own fields in half the state the request may carry, the shared state cut to the rest.
function fitsOneRequest(purpose: DecidePurpose, slots: readonly BatchSlot[], cap: number): boolean {
  const questions = requestQuestions(slots);
  if (questions.length > purpose.maxQuestions) return false;
  return ownFieldsLength(slots) <= stateBudget(questions, cap) / 2;
}

// The request's state, cut to its caps under `cap` tokens; null when its fields' names alone are
// over them.
function chunkOf(
  slots: readonly BatchSlot[],
  shared: ReadonlyMap<string, string>,
  cap: number,
): BatchChunk | null {
  const budget = Math.max(0, stateBudget(requestQuestions(slots), cap));
  const all = new Map([...shared, ...slots.flatMap((slot) => [...slot.state])]);
  const state = fitState(all, budget);
  return jsonLength(state) > budget ? null : { slots, state };
}

// The items cut into requests under `cap` tokens (`requestCap`), in order; the items that fit no
// request.
function chunked(
  purpose: DecidePurpose,
  slots: readonly BatchSlot[],
  shared: ReadonlyMap<string, string>,
  cap: number,
): { chunks: BatchChunk[]; refused: BatchSlot[] } {
  const chunks: BatchChunk[] = [];
  const refused: BatchSlot[] = [];
  let current: BatchSlot[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    const chunk = chunkOf(current, shared, cap);
    if (chunk === null) refused.push(...current);
    else chunks.push(chunk);
    current = [];
  };
  for (const slot of slots) {
    if (current.length > 0 && !fitsOneRequest(purpose, [...current, slot], cap)) flush();
    current.push(slot);
  }
  flush();
  return { chunks, refused };
}

// An item's fields first — what a person labels by — then the shared ones, as its request sends them.
function slotState(slot: BatchSlot, chunk: BatchChunk): Record<string, string> {
  const own = new Set(slot.state.keys());
  const sent = Object.entries(chunk.state);
  return Object.fromEntries([
    ...sent.filter(([key]) => own.has(key)),
    ...sent.filter(([key]) => !ownedBySomeSlot(chunk, key)),
  ]);
}

function ownedBySomeSlot(chunk: BatchChunk, key: string): boolean {
  return chunk.slots.some((slot) => slot.state.has(key));
}

type SlotClaim =
  | { readonly kind: 'claimed'; readonly id: string }
  | { readonly kind: 'existing'; readonly row: DecisionRow }
  | { readonly kind: 'failed' };

// An item refused before sending: `failed`, no row.
type RefuseItem = (slot: { index: number; item: DecideBatchItem }, problem: string) => void;

type BatchClaims =
  | {
      readonly kind: 'abstain';
      readonly reason: AbstainReason;
      // The requests the items were cut into; null when the model use was never read.
      readonly chunks: readonly BatchChunk[] | null;
    }
  | {
      readonly kind: 'claimed';
      readonly candidates: readonly Candidate[];
      // By the slot's index in the batch.
      readonly claims: ReadonlyMap<number, SlotClaim>;
      readonly chunks: readonly BatchChunk[];
    };

async function claimSlot(
  purpose: DecidePurpose,
  input: DecideBatchInput,
  slot: BatchSlot,
  chunk: BatchChunk,
): Promise<SlotClaim> {
  const id = randomUUID();
  const state = slotState(slot, chunk);
  try {
    const result = await getDecisionLog().claim({
      id,
      purpose: purpose.name,
      questionVersion: purpose.questionVersion,
      mode: purpose.mode === 'advise' ? 'advise' : 'shadow',
      subject: slot.item.subject,
      clientId: input.scope.clientId ?? null,
      customerId: input.scope.customerId ?? null,
      repositoryId: input.scope.repositoryId ?? null,
      changeRequestId: input.scope.changeRequestId ?? null,
      correlationId: input.correlationId ?? null,
      questions: slot.questions,
      stateSummary: summarise(state),
      state: settings.captureContent ? JSON.stringify(state) : null,
      createdAt: new Date(),
    });
    return result.claimed ? { kind: 'claimed', id } : { kind: 'existing', row: result.row };
  } catch (error) {
    getLogger().warn(
      { purpose: purpose.name, subjectKind: slot.item.subject.kind, err: error },
      'decide: batch item not claimed',
    );
    return { kind: 'failed' };
  }
}

// The model and its fallbacks, the items cut into requests fitted to the model (an item that fits
// none refused as soon as it is known), then every item's row.
async function lookUpAndClaimBatch(
  purpose: DecidePurpose,
  input: DecideBatchInput,
  prepared: { slots: readonly BatchSlot[]; shared: ReadonlyMap<string, string> },
  refuse: RefuseItem,
): Promise<BatchClaims> {
  const use = await readUse(purpose);
  const { chunks, refused } = chunked(
    purpose,
    prepared.slots,
    prepared.shared,
    requestCap(use.entry),
  );
  for (const slot of refused) refuse(slot, 'the item alone is over the request caps');
  const looked = await routesOf(use);
  if (looked.kind === 'abstain') return { ...looked, chunks };
  const pairs = chunks.flatMap((chunk) => chunk.slots.map((slot) => ({ slot, chunk })));
  const claims = await Promise.all(
    pairs.map(async ({ slot, chunk }) => {
      const claim = await claimSlot(purpose, input, slot, chunk);
      return [slot.index, claim] as const;
    }),
  );
  return { kind: 'claimed', candidates: looked.candidates, claims: new Map(claims), chunks };
}

// The request for a chunk's items that are to be asked: their questions renamed apart, the state
// as cut for the chunk less the fields of the items left out.
function requestFor(chunk: BatchChunk, asking: readonly BatchSlot[]): Prepared {
  const leftOut = new Set(
    chunk.slots.filter((slot) => !asking.includes(slot)).flatMap((slot) => [...slot.state.keys()]),
  );
  return {
    questions: requestQuestions(asking),
    state: Object.fromEntries(Object.entries(chunk.state).filter(([key]) => !leftOut.has(key))),
  };
}

// An item's share of its request's tokens and cost: its questions over the request's.
function shareOf(attempts: readonly DecisionAttempt[], share: number): DecisionAttempt[] {
  return attempts.map((a) => ({
    ...a,
    inputTokens: Math.round(a.inputTokens * share),
    outputTokens: Math.round(a.outputTokens * share),
    costUsd: a.costUsd === null ? null : a.costUsd * share,
  }));
}

// One item's own completion out of its request's: its answers by its own ids, its share.
function slotCompletion(
  request: DecisionCompletion,
  slot: BatchSlot,
  n: number,
  share: number,
): DecisionCompletion {
  const answers = new Map(Object.entries(request.answers ?? {}));
  const own =
    request.answers === null
      ? null
      : Object.fromEntries(
          slot.questions.flatMap((q) => {
            const answer = answers.get(requestId(n, q.id));
            return answer === undefined ? [] : [[q.id, answer] as const];
          }),
        );
  const attempts = shareOf(request.attempts, share);
  return {
    ...request,
    answers: own,
    attempts,
    tokensInput: attempts.reduce((sum, a) => sum + a.inputTokens, 0),
    costUsd: costOf(attempts),
  };
}

function slotResult(
  purpose: DecidePurpose,
  slot: BatchSlot,
  id: string,
  completion: DecisionCompletion,
): DecideResult {
  if (completion.outcome !== 'ok' || completion.answers === null || completion.model === null) {
    const reason = completion.outcome === 'timeout' ? 'timeout' : 'failed';
    return abstained(slot.item.questions, reason, id);
  }
  return {
    status: 'answered',
    decisionId: id,
    model: completion.model,
    modelVersion: completion.modelVersion,
    mode: resolveMode(purpose, completion.model, new Set(settings.act)),
    answers: completion.answers,
  };
}

// One request: its items asked together, each row completed with its own answers.
async function askChunk(
  purpose: DecidePurpose,
  input: DecideBatchInput,
  candidates: readonly Candidate[],
  asking: readonly { readonly slot: BatchSlot; readonly id: string }[],
  chunk: BatchChunk,
  started: number,
): Promise<[number, DecideResult][]> {
  const request = requestFor(
    chunk,
    asking.map((a) => a.slot),
  );
  const tried = await tryInOrder(purpose.name, candidates, request, input.signal);
  const completion = completionOf(tried, started);
  // One outcome line per request the batch settles (run-logging 6.6): its rows, and the request's
  // own attempts, tokens and cost — each row keeps its share of them.
  getLogger().info(
    {
      purpose: purpose.name,
      decisionIds: asking.map((a) => a.id),
      items: asking.length,
      outcome: completion.outcome,
      model: completion.model,
      attempts: completion.attempts.length,
      tokensInput: completion.tokensInput,
      durationMs: completion.durationMs,
      costUsd: completion.costUsd,
    },
    'decide.outcome',
  );
  return Promise.all(
    asking.map(async ({ slot, id }, n): Promise<[number, DecideResult]> => {
      const own = slotCompletion(
        completion,
        slot,
        n,
        slot.questions.length / request.questions.length,
      );
      try {
        await within(() => getDecisionLog().complete(id, own), settings.timeoutMs);
      } catch (error) {
        getLogger().warn(
          {
            purpose: purpose.name,
            subjectKind: slot.item.subject.kind,
            decisionId: id,
            err: error,
          },
          'decide: row not completed',
        );
      }
      return [slot.index, slotResult(purpose, slot, id, own)];
    }),
  );
}

// The batch's items as they will be sent, not yet cut into requests, and the shared state
// scrubbed; the ones refused before sending.
function batchSlots(
  purpose: DecidePurpose,
  input: DecideBatchInput,
  refuse: RefuseItem,
): { slots: BatchSlot[]; shared: ReadonlyMap<string, string> } {
  const shared = new Map(
    Object.entries(input.state).map(([key, value]) => [key, scrub(value)] as const),
  );
  const taken = new Set(shared.keys());
  const slots: BatchSlot[] = [];
  for (const [index, item] of input.items.entries()) {
    const slot = prepareSlot(purpose, index, item, taken);
    if ('problem' in slot) {
      refuse({ index, item }, slot.problem);
      continue;
    }
    for (const key of slot.state.keys()) taken.add(key);
    slots.push(slot);
  }
  return { slots, shared };
}

// A chunk's items to ask — those this batch claimed — and the answers of the rest: a row asked
// already, or a claim that failed.
function claimedIn(
  purpose: DecidePurpose,
  chunk: BatchChunk,
  claims: ReadonlyMap<number, SlotClaim>,
  results: Map<number, DecideResult>,
): { slot: BatchSlot; id: string }[] {
  const asking: { slot: BatchSlot; id: string }[] = [];
  for (const slot of chunk.slots) {
    const claim = claims.get(slot.index) ?? { kind: 'failed' };
    if (claim.kind === 'claimed') {
      asking.push({ slot, id: claim.id });
    } else {
      results.set(
        slot.index,
        claim.kind === 'existing'
          ? fromRow(purpose, claim.row, slot.item.questions)
          : abstained(slot.item.questions, 'failed', null),
      );
    }
  }
  return asking;
}

function abstainSlots(
  slots: readonly BatchSlot[],
  reason: AbstainReason,
  results: Map<number, DecideResult>,
): void {
  for (const slot of slots) results.set(slot.index, abstained(slot.item.questions, reason, null));
}

async function batchNow(
  purpose: DecidePurpose,
  input: DecideBatchInput,
  onClaimed: () => void,
): Promise<readonly DecideResult[]> {
  const started = Date.now();
  const log = getLogger();
  const where = {
    purpose: purpose.name,
    subjectKind: input.items[0]?.subject.kind,
    items: input.items.length,
  };
  const results = new Map<number, DecideResult>();
  const finish = (): DecideResult[] =>
    input.items.map((item, i) => results.get(i) ?? abstained(item.questions, 'failed', null));
  const refuse: RefuseItem = (slot, problem) => {
    log.warn({ ...where, index: slot.index, problem }, 'decide: batch item refused before sending');
    results.set(slot.index, abstained(slot.item.questions, 'failed', null));
  };
  const prepared = batchSlots(purpose, input, refuse);

  let claims: BatchClaims;
  try {
    claims = await within(
      () => lookUpAndClaimBatch(purpose, input, prepared, refuse),
      settings.timeoutMs,
      input.signal,
    );
  } catch (error) {
    const reason = error instanceof DecideTimeout ? 'timeout' : 'failed';
    log.warn({ ...where, reason, err: error }, 'decide.claim.failed');
    claims = { kind: 'abstain', reason, chunks: null };
  }
  onClaimed();
  if (claims.kind === 'abstain') {
    // Cut, the items in its requests take the reason; never cut, every item not refused already.
    const asked =
      claims.chunks?.flatMap((chunk) => chunk.slots) ??
      prepared.slots.filter((slot) => !results.has(slot.index));
    abstainSlots(asked, claims.reason, results);
    return finish();
  }

  for (const chunk of claims.chunks) {
    const asking = claimedIn(purpose, chunk, claims.claims, results);
    if (asking.length === 0) continue;
    const answered = await askChunk(purpose, input, claims.candidates, asking, chunk, started);
    for (const [index, result] of answered) results.set(index, result);
  }
  return finish();
}
