// Ask: put one question to a model and get the answer back in the shape the
// caller describes (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3b, decision 13). One request and one answer: no CR, no worktree, no
// worktree or Temporal. Evidence is served through question-local read-only tools. Rogo's, not the work items feature's; every
// screen that wants an answer from a model asks here.
//
// How it gets the shape:
//   1. The system message carries the output description and the schema as
//      JSON Schema, and asks for JSON only.
//   2. The request asks the route for structured output (`response_format`).
//   3. The reply is parsed and checked against the schema.
//   4. A reply that fails gets the errors sent back once, in the same
//      conversation, and is checked again. A second failure is `invalid`.
//
// It never throws: the answer is `{ ok: true, value }` or `{ ok: false,
// reason }`, so a caller can always go on without it. Every call is one
// `model_asks` row, written after the answer is returned under an id made
// before the call, which the answer carries (`askId`, stage 4, 7c), and one
// outcome line (`ask.answered` / `ask.no_model` / `ask.failed`). A failed
// call keeps its schema errors and its last reply, bounded, on the row and the
// line whatever CAPTURE_AGENT_CONTENT says (run-logging 2.6) — on the line only for a purpose
// whose replies may carry personal data, which says a fixed `failure` word instead (CR-12).
//
// A caller that picks its model through a model use (`ask.<purpose>`, the Model uses page) asks
// through `prepareModelUse`: the use's entry, then each fallback, one question each, under the
// caller's signal (CR-12).

import { randomUUID } from 'node:crypto';

import type { ModelRequest } from '../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../logger.js';
import { currentRunIds, withRunContext } from '../../../run-context.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';
import { getModelRequestPricer } from '../ports/ModelRequestPricer.port.js';
import { getModelUses } from '../ports/ModelUses.port.js';
import { getProviderRegistry } from '../ports/ProviderRegistry.port.js';

import { AskPolicyService, type AskSelection, splitAskModel } from './AskPolicyService.js';
import { type Attempts, ConverseFailure, converse } from './ask-conversation.js';
import { type AskExecutionAudit, withEvidenceReduction } from './evidence-audit.js';
import {
  beginEvidenceRun,
  EvidenceDeadlineExceededError,
  type EvidenceRun,
  prepareQuestionEvidence,
  UnsupportedEvidenceReplyError,
} from './evidence-execution.js';
import { reduceQuestionEvidence } from './evidence-reduction.js';
import { EvidenceBudgetExhaustedError, type EvidenceReadLog } from './evidence-tools.js';
import { type AskSchemaError, getAskLog } from './ports/AskLog.port.js';
import type { PreparedCompletion } from './ports/CompletionResolver.port.js';
import { type CompletionReply, getModelCompletion } from './ports/ModelCompletion.port.js';
import { askPurpose } from './purposes.js';
import type { AskAnswer, AskOutcome, AskQuestion } from './types.js';

export interface AskSettings {
  // ROGO_ASK_MODEL: the model of a purpose that names none. Null: none.
  defaultModel: string | null;
  // ASK_TIMEOUT_MS.
  timeoutMs: number;
  // CAPTURE_AGENT_CONTENT: keep the prompt and the reply on the record.
  captureContent: boolean;
}

// The timeout of a question with no time limit of its own: one that never fires.
const NEVER_TIMES_OUT: AbortSignal = new AbortController().signal;

// A question's own time limit: ASK_TIMEOUT_MS when it names none, none at all for null.
function questionTimeout(timeoutMs: number | null | undefined): AbortSignal {
  const limitMs = timeoutMs === undefined ? settings.timeoutMs : timeoutMs;
  return limitMs === null ? NEVER_TIMES_OUT : AbortSignal.timeout(limitMs);
}

let settings: AskSettings = { defaultModel: null, timeoutMs: 20_000, captureContent: false };

export function configureAsk(next: AskSettings): void {
  settings = next;
}

// Where a question goes: the provider id and the name it serves the model as.
interface AskTarget {
  route: string;
  model: string;
}

const splitModel = splitAskModel;

const policy = new AskPolicyService({
  uses: { get: (useId) => getModelUses().get(useId) },
  resolver: { prepare: (target, scope) => getModelCompletion().prepare(target, scope) },
  defaultModel: () => settings.defaultModel,
});
export function getAskPolicy(): AskPolicyService {
  return policy;
}

// Why a question did not end `ok` or `no_model`, in a fixed word: what every `ask.failed` line
// says, and all a classified purpose's line says of it.
type AskFailure =
  | 'use_unread'
  | 'route_unread'
  | 'aborted'
  | 'timeout'
  | 'provider_error'
  | 'unfit'
  | 'refused'
  | 'accept_threw'
  | 'route_unsupported'
  | 'evidence_unservable'
  | 'evidence_unread'
  | 'evidence_unsupported'
  | 'evidence_budget';

// A purpose whose failure lines carry only the classification (`purposes.ts`).
function classified(purpose: string): boolean {
  return askPurpose(purpose).classifiedFailures === true;
}

// Where a question goes when nothing names a model: the agent the `ask` assignment names (the
// Activities page), run headless with no tools (`AssignedAgentCompletion`). No model in code
// (_plans/dispatcher-keeps-work-moving.md 1.2).
export { ASSIGNED_ASK_MODEL } from './AskPolicyService.js';
export { ConverseFailure } from './ask-conversation.js';
export type AskResolution = AskSelection;
export function askUseId(purpose: string): string | null {
  return policy.modelUseId(purpose);
}
export function askResolution(purpose: string): Promise<AskResolution> {
  return policy.selection(purpose);
}

export async function askHasModel(purpose: string): Promise<boolean> {
  const selection = await policy.selection(purpose);
  if (selection.from === 'unread') {
    getLogger().warn({ purpose, err: selection.error }, 'ask.use.unread');
    return false;
  }
  for (const ref of selection.refs) {
    const resolved = await policy.execution(purpose, ref);
    if (resolved.ok) return true;
    if (resolved.failure === 'route_unread')
      getLogger().warn({ purpose, err: resolved.error }, 'ask.route.unread');
  }
  return false;
}

export async function ask<T>(question: AskQuestion<T>): Promise<AskAnswer<T>> {
  const run =
    question.evidence === undefined
      ? undefined
      : beginEvidenceRun(question.purpose, question.timeoutMs ?? undefined, question.signal);
  if (run === null) return unsupportedQuestion(question, 'Invalid evidence deadline.');
  if (question.model !== undefined) return askDirect(question, run);
  const selected = await policy.selection(question.purpose, run?.signal ?? question.signal);
  return askSelected(question, selected, run);
}

async function askSelected<T>(
  question: AskQuestion<T>,
  selected: AskSelection,
  run?: EvidenceRun,
): Promise<AskAnswer<T>> {
  if (run?.signal.aborted) return askDirect({ ...question, model: '' }, run);
  if (selected.from === 'unread') return unreadUse(question);
  const [first, ...rest] = selected.refs;
  let answer = await askDirect({ ...question, model: first ?? '' }, run);
  for (const ref of rest) {
    if (answer.ok || (run?.signal ?? question.signal)?.aborted) break;
    answer = await askDirect({ ...question, model: ref }, run);
  }
  return answer;
}

function unsupportedQuestion<T>(question: AskQuestion<T>, detail: string): Promise<AskAnswer<T>> {
  const askId = randomUUID();
  record({
    id: askId,
    question,
    modelId: question.model ?? '',
    sentTo: null,
    outcome: 'failed',
    failure: 'evidence_unsupported',
    started: Date.now(),
    error: new Error(detail),
  });
  return Promise.resolve({ ok: false, reason: 'failed', failure: 'evidence_unsupported', askId });
}

function askDirect<T>(question: AskQuestion<T>, run?: EvidenceRun): Promise<AskAnswer<T>> {
  return inFrame(question, () => asked(question, run));
}

function inFrame<T, R>(question: AskQuestion<T>, run: () => Promise<R>): Promise<R> {
  const changeRequestId = question.scope.changeRequestId ?? undefined;
  if (changeRequestId === undefined) return run();
  return withRunContext({ changeRequestId }, run);
}

// The asker of a use that could not be read: one `failed` record per question, nothing sent.
function unreadUse<T>(question: AskQuestion<T>): Promise<AskAnswer<T>> {
  return inFrame(question, () => {
    const askId = randomUUID();
    record({
      id: askId,
      question,
      modelId: '',
      sentTo: null,
      outcome: 'failed',
      failure: 'use_unread',
      started: Date.now(),
    });
    return Promise.resolve({ ok: false, reason: 'failed', askId });
  });
}

// Asks through one model use: `ask`, with the model set.
export type UseAsker = <T>(question: AskQuestion<T>) => Promise<AskAnswer<T>>;

// A batch pins the configured selection once; each answer pins its actual execution for repair.
export async function prepareModelUse(useId: string, signal: AbortSignal): Promise<UseAsker> {
  const purpose = useId.startsWith('ask.') ? useId.slice('ask.'.length) : useId;
  const selected = await policy.selection(purpose, signal, useId);
  if (selected.from === 'unread')
    getLogger().warn(
      { useId, failure: signal.aborted ? 'aborted' : 'read_failed' },
      'ask.use.unread',
    );
  return (question) => {
    const run =
      question.evidence === undefined
        ? undefined
        : beginEvidenceRun(question.purpose, question.timeoutMs ?? undefined, signal);
    return run === null
      ? unsupportedQuestion(question, 'Invalid evidence deadline.')
      : askSelected({ ...question, signal }, policy.forQuestion(question.purpose, selected), run);
  };
}

async function asked<T>(question: AskQuestion<T>, run?: EvidenceRun): Promise<AskAnswer<T>> {
  const started = Date.now();
  const askId = randomUUID();
  const modelId = question.model ?? policy.defaultSelection(question.purpose).refs[0] ?? '';
  let resolved: Awaited<ReturnType<AskPolicyService['execution']>>;
  try {
    if (run?.signal.aborted) throw run.signal.reason;
    resolved = await withTimeout(
      policy.execution(
        question.purpose,
        modelId,
        {
          evidence: question.evidence !== undefined,
          dataOnly: true,
        },
        question.scope,
      ),
      null,
      run === undefined ? {} : { signal: run.signal },
    );
  } catch (error) {
    const outcome = run?.timeout.aborted ? 'timeout' : 'failed';
    record({
      id: askId,
      question,
      modelId,
      sentTo: null,
      outcome,
      failure: outcome === 'timeout' ? 'timeout' : 'aborted',
      started,
      error,
    });
    return { ok: false, reason: outcome, askId };
  }
  if (!resolved.ok) return resolutionRefused(question, resolved, askId, started, modelId);
  // The caller gave up while the route was looked up: nothing is sent.
  if (question.signal?.aborted === true) {
    record({
      id: askId,
      question,
      modelId,
      sentTo: null,
      outcome: 'failed',
      failure: 'aborted',
      started,
    });
    return { ok: false, reason: 'failed', askId };
  }

  return answerFrom(question, resolved.execution, askId, started, modelId, run);
}

function resolutionRefused<T>(
  question: AskQuestion<T>,
  resolved: Extract<Awaited<ReturnType<AskPolicyService['execution']>>, { ok: false }>,
  askId: string,
  started: number,
  modelId: string,
): AskAnswer<T> {
  const outcome = resolved.failure === 'no_model' ? 'no_model' : 'failed';
  record({
    id: askId,
    question,
    modelId,
    sentTo: null,
    outcome,
    started,
    ...(outcome === 'no_model'
      ? {}
      : {
          failure: resolved.failure as AskFailure,
          error: resolved.error ?? new Error(resolved.why),
        }),
  });
  return { ok: false, reason: outcome, askId };
}

async function answerFrom<T>(
  question: AskQuestion<T>,
  execution: PreparedCompletion,
  askId: string,
  started: number,
  modelId: string,
  run?: EvidenceRun,
  reduction?: AskExecutionAudit['reduction'],
): Promise<AskAnswer<T>> {
  const target = execution.target;
  const budgetAbort = new AbortController();
  const preparation = prepareQuestionEvidence(question, execution, () => {
    budgetAbort.abort(new EvidenceBudgetExhaustedError());
  });
  if (!preparation.ok) {
    if (
      question.reduceEvidence &&
      run !== undefined &&
      (preparation.audit?.failure === 'context_limit' ||
        preparation.audit?.failure === 'turn_limit')
    ) {
      const reduced = await reduceQuestionEvidence(
        question,
        execution,
        (summary) => answerFrom(summary, execution, randomUUID(), Date.now(), modelId, run),
        run.signal,
      );
      if (reduced.ok)
        return answerFrom(reduced.question, execution, askId, started, modelId, run, {
          summaryAskIds: reduced.summaryAskIds,
          sourceManifestIds: preparation.audit.coverage?.manifestIds ?? [],
        });
      if (reduced.answer !== undefined) return reduced.answer;
    }
    record({
      id: askId,
      question,
      modelId,
      sentTo: null,
      outcome: 'failed',
      failure: preparation.failure,
      started,
      error: preparation.error,
      executionAudit: preparation.audit,
    });
    return { ok: false, reason: 'failed', askId, ...typedEvidenceFailure(preparation.failure) };
  }
  const { prepared, jsonSchema } = preparation;
  const evidence = prepared?.session;
  const timeout = run?.timeout ?? questionTimeout(question.timeoutMs);
  let signal = timeout;
  if (run !== undefined) signal = AbortSignal.any([run.signal, budgetAbort.signal]);
  else if (question.signal !== undefined) signal = AbortSignal.any([question.signal, timeout]);
  let attempts: Attempts;
  try {
    attempts = await converse(question, execution, signal, prepared, jsonSchema, run?.deadlineAt);
  } catch (error: unknown) {
    // Sent, and it did not come back: the record still names where it went, and keeps what
    // came back before it failed.
    const failed = conversationFailure(error, timeout, signal);
    record({
      id: askId,
      question,
      modelId,
      sentTo: target,
      started,
      outcome: failed.outcome,
      failure: failed.failure,
      replies: failed.replies,
      schemaErrors: failed.schemaErrors,
      error: failed.error,
      evidenceReads: evidence?.log,
      executionAudit: withEvidenceReduction(prepared?.audit(), reduction),
    });
    return { ok: false, reason: failed.outcome, askId, ...typedEvidenceFailure(failed.failure) };
  }
  if (evidence !== undefined && evidence.unreadRequired().length > 0) {
    record({
      id: askId,
      question,
      modelId,
      sentTo: target,
      started,
      replies: attempts.replies,
      schemaErrors: attempts.schemaErrors,
      outcome: 'invalid',
      failure: 'evidence_unread',
      evidenceReads: evidence.log,
      executionAudit: withEvidenceReduction(prepared?.audit('evidence_unread'), reduction),
    });
    return { ok: false, reason: 'invalid', askId };
  }
  return answerOf(question, attempts, {
    id: askId,
    question,
    modelId,
    sentTo: target,
    started,
    replies: attempts.replies,
    evidenceReads: evidence?.log,
    executionAudit: withEvidenceReduction(prepared?.audit(), reduction),
  });
}

function typedEvidenceFailure(failure: AskFailure): {
  failure?: 'evidence_unsupported' | 'evidence_budget';
} {
  return failure === 'evidence_unsupported' || failure === 'evidence_budget' ? { failure } : {};
}
function conversationFailure(error: unknown, timeout: AbortSignal, signal: AbortSignal) {
  const kept = error instanceof ConverseFailure ? error : null;
  const expired = timeout.aborted || kept?.cause instanceof EvidenceDeadlineExceededError;
  let failure = expired ? ('timeout' as AskFailure) : thrownFailure(timeout, signal);
  if (signal.reason instanceof EvidenceBudgetExhaustedError) failure = 'evidence_budget';
  else if (kept?.cause instanceof UnsupportedEvidenceReplyError) failure = 'evidence_unsupported';
  return {
    outcome: expired ? ('timeout' as const) : ('failed' as const),
    failure,
    replies: kept?.replies ?? [],
    schemaErrors: kept?.schemaErrors ?? [],
    error: kept?.cause ?? error,
  };
}

// Why a sent conversation threw: its own timeout, the caller's abort, or the provider.
function thrownFailure(timeout: AbortSignal, signal: AbortSignal): AskFailure {
  if (timeout.aborted) return 'timeout';
  return signal.aborted ? 'aborted' : 'provider_error';
}

// A conversation that came back: unfit, refused or thrown by the caller's check, or ok — recorded.
function answerOf<T>(
  question: AskQuestion<T>,
  attempts: Attempts,
  sent: Pick<
    Recorded<T>,
    | 'id'
    | 'question'
    | 'modelId'
    | 'sentTo'
    | 'started'
    | 'replies'
    | 'evidenceReads'
    | 'executionAudit'
  >,
): AskAnswer<T> {
  const askId = sent.id;
  if (attempts.outcome !== 'ok') {
    record({
      ...sent,
      outcome: 'invalid',
      failure: 'unfit',
      schemaErrors: attempts.schemaErrors,
    });
    return { ok: false, reason: 'invalid', askId };
  }
  const value = attempts.value as T;
  // The caller's own check of a value that fits: a refusal moves on, with no repair turn.
  let refused: string | null;
  try {
    refused = question.accept?.(value) ?? null;
  } catch (error: unknown) {
    record({
      ...sent,
      outcome: 'failed',
      failure: 'accept_threw',
      schemaErrors: attempts.schemaErrors,
      error,
    });
    return { ok: false, reason: 'failed', askId };
  }
  if (refused !== null) {
    record({
      ...sent,
      outcome: 'invalid',
      failure: 'refused',
      schemaErrors: [
        ...attempts.schemaErrors,
        { reply: attempts.replies.length, errors: `refused: ${refused}` },
      ],
    });
    return { ok: false, reason: 'invalid', askId };
  }
  record({ ...sent, outcome: 'ok', schemaErrors: attempts.schemaErrors });
  return { ok: true, value, askId };
}

interface Recorded<T> {
  id: string;
  question: AskQuestion<T>;
  modelId: string;
  // Where the question went — null when it reached no provider (`no_model`, or rows that could
  // not be read).
  sentTo: AskTarget | null;
  outcome: AskOutcome;
  // Why it failed, in a fixed word; set for every outcome but `ok` and `no_model`.
  failure?: AskFailure;
  started: number;
  replies?: CompletionReply[];
  evidenceReads?: EvidenceReadLog | undefined;
  executionAudit?: AskExecutionAudit | undefined;
  schemaErrors?: AskSchemaError[];
  // What the call threw, when it threw.
  error?: unknown;
}

// A thrown error's own `evidence` (an adapter's bounded quote of what it was decided on).
function evidenceOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('evidence' in error)) return undefined;
  return typeof error.evidence === 'string' ? error.evidence : undefined;
}

// The last reply as the record keeps it: whole with CAPTURE_AGENT_CONTENT; without it only a
// question that did not end `ok` keeps it, bounded and scrubbed, as failure evidence.
function replyKept(outcome: AskOutcome, replies: CompletionReply[]): string | null {
  const last = replies.at(-1)?.content ?? null;
  if (last === null) return null;
  if (settings.captureContent) return last;
  return outcome === 'ok' ? null : (failureEvidence(last) ?? null);
}

// Why a question reached no model, for its `ask.no_model` warning (1.3).
function noModelWhy(purpose: string, modelId: string): string {
  return modelId === ''
    ? `no model is set for '${purpose}': its model use, its own model and ROGO_ASK_MODEL are all empty`
    : `model '${modelId}' names no wired provider route on this box`;
}

// The record and the ask's one outcome line, written after the answer: pricing asks the route
// and may take a while, and a question never waits for its own bookkeeping. `ask.answered`
// (info) on `ok`, `ask.no_model` (warn: a question that reached no model is a misconfiguration,
// never silent — dispatcher-keeps-work-moving 1.3) when no model is set or routed, `ask.failed` (warn)
// otherwise — with its `failure` word, the thrown error under `err`, the schema errors and the last
// reply as `evidence` (run-logging 2.6); a classified purpose's says the word alone.
function auditOf<T>(input: Recorded<T>): AskExecutionAudit | undefined {
  if (input.executionAudit === undefined) return undefined;
  return {
    ...input.executionAudit,
    failure: input.executionAudit.failure ?? input.failure ?? null,
  };
}

function record<T>(input: Recorded<T>): void {
  const { id, question, modelId, sentTo, outcome } = input;
  const replies = input.replies ?? [];
  const schemaErrors = input.schemaErrors ?? [];
  const durationMs = Date.now() - input.started;
  const toolCalls = question.evidence === undefined ? null : (input.evidenceReads?.calls ?? 0);
  const partsRead =
    question.evidence === undefined ? null : [...(input.evidenceReads?.partsRead ?? [])];
  const executionAudit = auditOf(input);
  const auditFields = executionAudit === undefined ? {} : { executionAudit };
  const tokensInput = replies.reduce((sum, r) => sum + r.inputTokens, 0);
  const tokensOutput = replies.reduce((sum, r) => sum + r.outputTokens, 0);
  const changeRequestId = question.scope.changeRequestId ?? currentRunIds().changeRequestId ?? null;
  const log = getLogger();
  void (async () => {
    // A pricer that throws still leaves the outcome line; the row is then not written, as before.
    let costUsd: number | null = null;
    let priceError: { error: unknown } | null = null;
    try {
      costUsd = await priceOf(modelId, replies);
    } catch (error: unknown) {
      priceError = { error };
    }
    const fields = {
      askId: id,
      purpose: question.purpose,
      model: modelId,
      provider: sentTo?.route ?? null,
      outcome,
      repairs: Math.max(0, replies.length - 1),
      toolCalls,
      partsRead,
      ...auditFields,
      tokensInput,
      tokensOutput,
      durationMs,
      costUsd,
    };
    if (outcome === 'ok') log.info(fields, 'ask.answered');
    else if (outcome === 'no_model')
      log.warn({ ...fields, why: noModelWhy(question.purpose, modelId) }, 'ask.no_model');
    else {
      // The last reply; with none, what the thrown error kept (a provider's body, 2.8).
      const failure = { ...(input.failure !== undefined && { failure: input.failure }) };
      if (classified(question.purpose)) log.warn({ ...fields, ...failure }, 'ask.failed');
      else {
        const evidence = failureEvidence(replies.at(-1)?.content) ?? evidenceOf(input.error);
        log.warn(
          {
            ...fields,
            ...failure,
            ...(input.error !== undefined && { err: input.error }),
            ...(schemaErrors.length > 0 && { schemaErrors }),
            ...(evidence !== undefined && { evidence }),
          },
          'ask.failed',
        );
      }
    }
    if (priceError !== null) throw priceError.error;
    const modelEntryId = sentTo === null ? null : await entryIdOf(sentTo);
    await getAskLog().record({
      id,
      purpose: question.purpose,
      model: modelId,
      // llm-provider-design D15: `model` keeps its string, these tie it to
      // the rows.
      provider: sentTo?.route ?? null,
      modelEntryId,
      clientId: question.scope.clientId ?? null,
      customerId: question.scope.customerId ?? null,
      repositoryId: question.scope.repositoryId ?? null,
      changeRequestId,
      outcome,
      repairs: Math.max(0, replies.length - 1),
      toolCalls,
      partsRead,
      ...auditFields,
      tokensInput,
      tokensOutput,
      durationMs,
      costUsd,
      correlationId: question.correlationId ?? null,
      prompt: settings.captureContent ? question.prompt : null,
      reply: replyKept(outcome, replies),
      schemaErrors: schemaErrors.length > 0 ? schemaErrors : null,
    });
  })().catch((error: unknown) => {
    // The record is best-effort: a question never fails for its bookkeeping.
    log.warn(
      {
        askId: id,
        purpose: question.purpose,
        ...(classified(question.purpose)
          ? { errName: error instanceof Error ? error.name : 'unknown' }
          : { err: error }),
      },
      'ask.record.failed',
    );
  });
}

// The model entry `<route>/<model>` names, read once per question; null when
// none does, and when the rows cannot be read (or no registry is wired), so
// the record is still written.
async function entryIdOf(target: AskTarget): Promise<string | null> {
  try {
    const entry = await getProviderRegistry().entry(`${target.route}/${target.model}`);
    return entry?.id ?? null;
  } catch (error: unknown) {
    getLogger().debug(
      { route: target.route, model: target.model, err: error },
      'ask.model_entry.unread',
    );
    return null;
  }
}

// What the replies cost, from the route's pricer. 0 on a free route; null
// when any reply is unpriced, no pricer is wired (replay), or the provider
// rows cannot be read to say whether the route is billed.
async function priceOf(modelId: string, replies: CompletionReply[]): Promise<number | null> {
  if (replies.length === 0) return null;
  const target = splitModel(modelId);
  if (target === null) return null;
  const billed = await getModelCompletion()
    .routeIsBilled(target.route)
    .catch((error: unknown) => {
      getLogger().warn({ route: target.route, err: error }, 'ask.billing.unread');
      return null;
    });
  if (billed === null) return null;
  if (!billed) return 0;
  const pricer = getModelRequestPricer();
  if (pricer === null) return null;
  const now = new Date().toISOString();
  const requests: ModelRequest[] = replies.map((reply, i) => ({
    index: i + 1,
    prompt: 1,
    provider: target.route,
    model: target.model,
    answeredModel: reply.answeredModel,
    responseId: reply.responseId,
    stopReason: null,
    uncachedInputTokens: reply.inputTokens - reply.cachedInputTokens,
    cachedInputTokens: reply.cachedInputTokens,
    outputTokens: reply.outputTokens,
    toolCalls: [],
    retries: 0,
    startedAt: now,
    firstTokenAt: null,
    endedAt: now,
    error: null,
  }));
  const prices = await pricer.price({ requests, route: target.route, authMode: 'api_key' });
  let total = 0;
  for (const price of prices) {
    if (price.costUsd === null) return null;
    total += price.costUsd;
  }
  return total;
}
