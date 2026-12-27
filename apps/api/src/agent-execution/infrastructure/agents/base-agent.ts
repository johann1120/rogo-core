// Common scaffolding for every concrete agent: brackets the run with one
// SessionTracker start/end pair (P4-D9) and stamps session metadata onto the
// returned AgentResult. ONE attempt = one agent process (architecture-review
// Phase 11): a failure surfaces as the thrown error and the step parks; the
// re-run is a person's Resume, visible in the UI, never a hidden backoff loop
// of agent processes.

import { errorMessage, truncate } from '@rogo/api-schemas/primitives';
import { type AuditSubject, capList, fitPayload } from '@rogo/audit-events';
import { ActivityCancelledError } from '../../../change-requests/core/domain/cancellation.js';
import type { EndSessionParams } from '../../../change-requests/core/domain/inputs.js';
import { env } from '../../../env.js';
import { getLogger, type Logger } from '../../../logger.js';
import { sessionSubscriptionOf } from '../../../models/core/domain/subscriptions/session-subscription.js';
import { auditPanelOf } from '../../../platform/core/audit/panel.js';
import { systemText } from '../../../platform/core/audit/text.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { withRunContext } from '../../../run-context.js';
import { describeFailure } from '../../../shared/core/domain/describe-failure.js';
import { AgentCannotWorkActivityError } from '../../../shared/core/domain/errors.js';
import { refusalToWork } from '../../core/assignments/runs-on.js';
import type { AgentConfig, AgentContext, AgentResult, IAgent } from '../../core/domain/agent.js';
import {
  type ChosenRunLink,
  type RunResult,
  runFailureOf,
  type SubscriptionAttempt,
} from '../../core/ports/HeadlessAgentRunner.port.js';
import { runPartialOf } from '../../core/ports/run-partial.js';
import { getSessionTracker } from '../../core/ports/SessionTracker.port.js';
import { priceRun } from './pricing/price-run.js';
import { recordAgentTrace } from './trace/recordAgentTrace.js';

export abstract class BaseAgent implements IAgent {
  constructor(protected readonly config: AgentConfig) {}

  // The run in its step's frame (run-logging 3.8): the change request, the record, the step and
  // its phase on every line the run writes — the agent's, the pricing's, the runner's. Inside the
  // executor's step frame they are the same ids; a run started elsewhere gets them here.
  execute(context: AgentContext): Promise<AgentResult> {
    return withRunContext(
      {
        changeRequestId: context.changeRequestId,
        activityRecordId: context.activityRecordId,
        stepActivityType: context.activityType,
        // A fixture context may leave `phase` out entirely.
        ...(context.phase?.phaseId !== undefined && { phaseId: context.phase.phaseId }),
      },
      () => this.executeInFrame(context),
    );
  }

  private async executeInFrame(context: AgentContext): Promise<AgentResult> {
    assertMayWork(context, this.config);

    // The agent's own names; the ids are the frame's.
    const log = getLogger().child({
      agentId: this.config.id,
      agentType: this.config.type,
      activityType: context.activityType,
      // The Temporal attempt this run serves, when the executor knows it (4.3).
      ...(context.attempt !== undefined && { attempt: context.attempt }),
    });

    const tracker = getSessionTracker();
    const sessionStart = Date.now();
    const session = await tracker.startSession({
      activityRecordId: context.activityRecordId,
      agentId: this.config.id,
      // How the run's link reaches its model, on the row before the run (CR-17, D4), so an
      // interrupted run keeps its route.
      authMode: this.config.authMode,
    });
    log.info({ sessionId: session.id }, 'agent.session.start');

    let result: AgentResult;
    try {
      result = await this.doExecute({ ...context, agentSessionId: session.id });
    } catch (error) {
      const durationMs = Date.now() - sessionStart;
      const message = errorMessage(error);
      // The failure is on the record first (failure-logging 4.5): whatever the bookkeeping
      // below does, the line naming the real error is already written. The logger was resolved
      // inside the activity's correlation frame, and carries the activity's type, record and
      // attempt (4.3).
      log.error(
        { sessionId: session.id, durationMs, err: error, failure: describeFailure(error) },
        'agent.session.end.failed',
      );
      // A run that died still spent tokens and sent requests; the harness
      // hands back what it had (`HeadlessRunError`), and the session records
      // it instead of a zero (pipeline-efficiency #6) — priced like a
      // finished run's (#15).
      const partial = await pricedPartial(partialRunOf(error), this.config, context, log);
      // On the record before the session is filed: the step failed whether
      // or not the filing does.
      emitStepHarnessError(this.config, context, error, message, partial, log);
      // Filing the session is bookkeeping: a failure to file it is logged, and the error the
      // step failed with is the one thrown — never the filing's (4.5).
      try {
        await tracker.endSession(session.id, {
          status: 'failed',
          durationMs,
          model: this.config.model,
          // The provider only a run that got as far as its route can name; the
          // entry is the agent's, whatever the run reached (D15).
          provider: partial?.provider ?? null,
          modelEntryId: this.config.modelEntryId,
          harness: this.config.harness,
          errorMessage: message,
          ...spentBy(partial),
        });
      } catch (endError) {
        log.error({ sessionId: session.id, err: endError }, 'agent.session.end.record_failed');
      }
      if (partial !== null) {
        try {
          await recordFailedRun(session.id, context, partial, this.config.modelEntryId, {
            harness: this.config.harness,
            model: partial.model,
          });
        } catch (traceError) {
          log.error(
            { sessionId: session.id, err: traceError },
            'agent.session.trace.record_failed',
          );
        }
      }
      throw error;
    }

    // Each request priced by its route before the session row is filed, so
    // the row's cost and the request rows agree (pipeline-efficiency #15).
    // After the run, never inside it; best-effort, never fails the step.
    result = await withPricedSession(result, this.config, context, log);
    emitCeilingHarnessError(this.config, context, result, log);
    const durationMs = Date.now() - sessionStart;
    // On success the filing still decides (4.5, kept as it was): a session row that cannot be
    // written rejects the step, so a delivered result never stands without its session. The
    // rejection is logged first — it used to leave no line at all.
    try {
      await tracker.endSession(session.id, endedWith(result, this.config, durationMs));
    } catch (endError) {
      log.error(
        { sessionId: session.id, durationMs, status: result.status, err: endError },
        'agent.session.end.record_failed',
      );
      throw endError;
    }
    // Status and, for a run that returned a failure, why (4.2).
    const reason = endReasonOf(result);
    log.info(
      {
        sessionId: session.id,
        durationMs,
        status: result.status,
        ...(reason !== undefined && { reason }),
      },
      'agent.session.end',
    );
    return {
      ...result,
      session: {
        ...result.session,
        sessionId: session.id,
        attempt: 1,
      },
    };
  }

  protected abstract doExecute(context: AgentContext): Promise<AgentResult>;
}

// Why a run that returned ended the way it did: a failed result's stop reason (a ceiling,
// `no_submit`, …) or its error message, bounded. None for a success.
function endReasonOf(result: AgentResult): string | undefined {
  if (result.status === 'success') return undefined;
  const stop = (result.outputData as { reason?: unknown } | undefined)?.reason;
  if (typeof stop === 'string' && stop !== '') return stop;
  const message = result.errorMessage;
  if (message === undefined || message === '') return undefined;
  return truncate(message, 300);
}

// What a run that returned files on its session row.
function endedWith(result: AgentResult, config: AgentConfig, durationMs: number): EndSessionParams {
  return {
    status: result.status,
    durationMs,
    tokenUsage: result.session?.tokenUsage ?? null,
    // No session at all means no model ran (a system or null agent): that
    // is FREE, and the row says 0. A session that ran and priced nothing is
    // the harness saying "billed, amount unknown", and its null is kept.
    // `?? null` across both would file a deterministic commit step as
    // unpriced spend.
    estimatedCost: result.session === undefined ? 0 : (result.session.estimatedCost ?? null),
    model: result.session?.model ?? config.model,
    ...(result.session?.answeredModel !== undefined && {
      answeredModel: result.session.answeredModel,
    }),
    // The route the harness reported (none for Claude, which owns its model
    // access) and the entry the agent runs — llm-provider-design D15.
    provider: result.session?.provider ?? null,
    // The entry that answered last: a fallback's when the run failed over.
    modelEntryId: result.session?.modelEntryId ?? config.modelEntryId,
    presetVersion: result.session?.presetVersion ?? null,
    // The harness that ran: a chained run's link's (subscription-fallback D9).
    harness: result.session?.harness ?? config.harness,
    ...(result.session?.subscription !== undefined && {
      subscription: { ...result.session.subscription },
    }),
    errorMessage: result.errorMessage ?? null,
    transcript: result.session?.transcript ?? [],
    ...(result.session?.promptHash !== undefined && { promptHash: result.session.promptHash }),
    ...(result.session?.configHash !== undefined && { configHash: result.session.configHash }),
    ...(result.session?.templateSha !== undefined && { templateSha: result.session.templateSha }),
    ...(result.session?.resolvedPromptText !== undefined && {
      resolvedPromptText: result.session.resolvedPromptText,
    }),
    ...(result.session?.promptBytes !== undefined && {
      promptBytes: result.session.promptBytes,
    }),
    ...(result.session?.followUps !== undefined && { followUps: result.session.followUps }),
    ...(result.session?.followUpChecks !== undefined && {
      followUpChecks: result.session.followUpChecks,
    }),
    ...(result.session?.upstreamRetries !== undefined && {
      upstreamRetries: result.session.upstreamRetries,
    }),
    ...(result.session?.providerSessionId !== undefined && {
      providerSessionId: result.session.providerSessionId,
    }),
    ...(result.session?.transcriptFiles !== undefined && {
      transcriptFiles: result.session.transcriptFiles,
    }),
    // How the harness run ended and its turns (cr-diagnosis-finds-the-cause 2.1); a result with
    // no harness run (a system or null agent, a ticket) names neither and the row keeps NULL.
    ...(result.session?.stopReason !== undefined && { stopReason: result.session.stopReason }),
    ...(result.session?.numTurns !== undefined && { numTurns: result.session.numTurns }),
  };
}

// The open session row names the subscription the link the gate chose counts against
// (tokens-and-cost-everywhere 6.1): bound by the agent to its own row, called by the gate at the
// first lease and on each failover. A row that is no longer active takes nothing, and says so.
export async function stampSessionLink(sessionId: string, link: ChosenRunLink): Promise<void> {
  const stamped = await getSessionTracker().stampSubscription(
    sessionId,
    sessionSubscriptionOf(link),
  );
  if (!stamped) {
    getLogger().warn(
      { sessionId, harness: link.harness, linkIndex: link.index },
      'agent.session.link_stamp_missed',
    );
  }
}

// One attempt of a chained run that failed over to the next link
// (subscription-fallback D6): its own session row — the link it ran on, its
// error and class, what it spent — and its turns, through the same seams a
// failed run uses. Called by the subscription gate, between links.
export async function recordFailedAttempt(
  config: AgentConfig,
  context: AgentContext,
  attempt: SubscriptionAttempt,
): Promise<void> {
  const tracker = getSessionTracker();
  const session = await tracker.startSession({
    activityRecordId: context.activityRecordId,
    agentId: config.id,
    // Every link runs on the invocation's auth mode: `SubscriptionGate.linksOf` spreads the
    // invocation's params into each fallback's (CR-17).
    authMode: config.authMode,
    // The attempt's own link: its spend counts against that link's plan (6.1).
    subscriptionId: sessionSubscriptionOf({ authMode: config.authMode, harness: attempt.harness }),
  });
  const partial = attempt.partial;
  await tracker.endSession(session.id, {
    status: 'failed',
    durationMs: attempt.durationMs,
    model: attempt.model,
    provider: null,
    modelEntryId: null,
    harness: attempt.harness,
    errorMessage: errorMessage(attempt.error),
    subscription: {
      link: attempt.link,
      harness: attempt.harness,
      model: attempt.model,
      errorClass: attempt.errorClass,
      failedOver: true,
    },
    ...spentBy(partial),
  });
  if (partial !== null) {
    await recordFailedRun(session.id, context, partial, null, {
      harness: attempt.harness,
      model: attempt.model,
    });
  }
  // After the filing: an attempt the agent could not file stops the gate, so
  // the run never moved on and the facts would say it did.
  emitFailedOver(context, attempt);
}

export async function fileSideRun(
  config: AgentConfig,
  context: AgentContext,
  purpose: string,
  run: (agentSessionId: string) => Promise<RunResult>,
): Promise<{ agentSessionId: string; result: RunResult }> {
  const log = getLogger().child({
    agentId: config.id,
    activityType: context.activityType,
    purpose,
  });
  const tracker = getSessionTracker();
  const started = Date.now();
  const session = await tracker.startSession({
    activityRecordId: context.activityRecordId,
    agentId: config.id,
    authMode: config.authMode,
    purpose,
  });
  let ran: RunResult;
  try {
    ran = await run(session.id);
  } catch (error) {
    const partial = await pricedPartial(partialRunOf(error), config, context, log);
    await tracker.endSession(session.id, {
      status: 'failed',
      durationMs: Date.now() - started,
      model: partial?.model ?? config.model,
      provider: partial?.provider ?? null,
      modelEntryId: config.modelEntryId,
      harness: config.harness,
      errorMessage: errorMessage(error),
      purpose,
      effort: config.effort ?? null,
      ...spentBy(partial),
    });
    if (partial !== null)
      await recordFailedRun(session.id, context, partial, config.modelEntryId, {
        harness: config.harness,
        model: partial.model,
      });
    throw error;
  }
  const result = (await pricedPartial(ran, config, context, log)) ?? ran;
  const harness = result.subscription?.harness ?? config.harness;
  const model = result.subscription?.model ?? result.model;
  await tracker.endSession(session.id, {
    status: 'success',
    durationMs: Date.now() - started,
    model,
    ...(result.answeredModel !== undefined && { answeredModel: result.answeredModel }),
    provider: result.provider ?? null,
    modelEntryId: result.modelEntryId ?? config.modelEntryId,
    presetVersion: result.presetVersion ?? null,
    harness,
    ...(result.subscription !== undefined && { subscription: { ...result.subscription } }),
    errorMessage: null,
    purpose,
    effort: result.subscription?.effort ?? config.effort ?? null,
    ...spentBy(result),
  });
  await recordFailedRun(session.id, context, result, result.modelEntryId ?? config.modelEntryId, {
    harness,
    model,
  });
  return { agentSessionId: session.id, result };
}

// Before anything starts: a stale assignment that puts a model on a system
// activity (or the system agent on a model's) is refused here, the one seam
// every agent run passes through — never run and found out later
// (`core/assignments/runs-on.ts`). A DomainError, so it is not retried.
function assertMayWork(context: AgentContext, config: AgentConfig): void {
  const refusal = refusalToWork(context.activityType, config);
  if (refusal !== null) throw new AgentCannotWorkActivityError(context.activityType, refusal);
}

// The partial result a failed headless run carried, wherever it sits in the
// cause chain — the engine may wrap the runner's error in its own.
// A cancelled or interrupted run, and one a completion check stopped, carry theirs attached
// (`withRunPartial`) rather than as a `HeadlessRunError`, so their error keeps its class.
function partialRunOf(error: unknown): RunResult | null {
  return runPartialOf(error);
}

// A finished run's requests, priced, and the session's cost from them
// (`runCostOf`). Untouched when nothing was priced.
async function withPricedSession(
  result: AgentResult,
  config: AgentConfig,
  context: AgentContext,
  log: Logger,
): Promise<AgentResult> {
  const session = result.session;
  if (session === undefined || session.segmentAccounting === true) return result;
  const priced = await priceRun({
    requests: session.requests,
    harnessCost: session.estimatedCost ?? null,
    route: session.provider ?? null,
    authMode: config.authMode,
    ...(context.signal !== undefined && { signal: context.signal }),
    log,
  });
  if (priced === null) return result;
  return {
    ...result,
    session: { ...session, requests: priced.requests, estimatedCost: priced.costUsd },
  };
}

// The same for a run that died with a partial result.
async function pricedPartial(
  partial: RunResult | null,
  config: AgentConfig,
  context: AgentContext,
  log: Logger,
): Promise<RunResult | null> {
  if (partial === null || partial.segmentAccounting === true) return partial;
  const priced = await priceRun({
    requests: partial.requests,
    harnessCost: partial.totalCostUsd,
    route: partial.provider ?? null,
    authMode: config.authMode,
    ...(context.signal !== undefined && { signal: context.signal }),
    log,
  });
  if (priced === null) return partial;
  return { ...partial, requests: priced.requests, totalCostUsd: priced.costUsd };
}

// What a failed run spent, for its session row: nothing known without a
// partial result — never a zero that would read as free.
function spentBy(partial: RunResult | null) {
  if (partial === null) return { tokenUsage: null, estimatedCost: null };
  return {
    tokenUsage: partial.usage,
    estimatedCost: partial.totalCostUsd,
    ...(partial.upstreamRetries !== undefined && { upstreamRetries: partial.upstreamRetries }),
    // A run that died still names its session and its transcript, when it got
    // that far (run-analysis-service 2.2) — a failed-over link's included.
    ...(partial.sessionId !== '' && { providerSessionId: partial.sessionId }),
    ...(partial.transcriptFiles !== undefined && { transcriptFiles: partial.transcriptFiles }),
    // How the run that died had ended, when it returned before the failure (a write after it
    // threw, `withRunPartial`), or how far it got (cr-diagnosis-finds-the-cause 2.1).
    stopReason: partial.stopReason,
    numTurns: partial.numTurns,
  };
}

// The executor records a run's turns and requests only for a run that
// returned; a run that threw is recorded here, through the same seam (G1/G5/G7),
// with no on-disk trail — there is no delivered step folder to put it in.
async function recordFailedRun(
  agentSessionId: string,
  context: AgentContext,
  partial: RunResult,
  modelEntryId: string | null,
  ran: { harness: string; model: string },
): Promise<void> {
  await recordAgentTrace({
    agentSessionId,
    activityRecordId: context.activityRecordId,
    changeRequestId: context.changeRequestId,
    correlationId: context.correlationId,
    turns: partial.turns,
    ...(partial.requests !== undefined && { requests: partial.requests }),
    modelEntryId,
    harness: ran.harness,
    model: ran.model,
    captureContent: env.CAPTURE_AGENT_CONTENT,
    audit: { worktreePath: context.worktreePath, additionalDirectories: [context.crDocsDir] },
    ...(context.panel !== undefined && { panel: context.panel }),
  });
}

// ── Audit facts (_plans/cr-retro/detailed-design.md §4) ─────────────────────
// Emitted here, where a change request's step and the error's class meet: a
// runner knows no CR. The class is the one the runner put on its
// `HeadlessRunError` (`runFailureOf`; `unknown` without one) — nothing here
// classifies an error again. Each emitter is wrapped whole: a fact that cannot
// be built is dropped, and never fails or changes the step it describes.

// The ceilings a run can stop on before it submits; any other stop is not one. `no_progress` is the
// host's stop on an accepted payload that kept drawing the same finding (one-citation-reader 1.4):
// it fails the step the same way, returned with the payload discarded, never thrown.
const CEILINGS: ReadonlySet<string> = new Set([
  'max_turns',
  'budget',
  'rejected_submits',
  'gate_defect',
  'no_progress',
]);

// `harness.error` for the run that failed the step (1.5, `failedOver: false`).
// Only a headless agent runs its harness inside `execute`: a session-mode
// agent opens a ticket here, and a system, null or human agent runs none, so
// their failures are not a harness's. A cancel is no error at all. A chained
// run's error does not say which link it ended on, so `link` is absent and
// `harness` is the agent's own; `model` is the one the run reported.
function emitStepHarnessError(
  config: AgentConfig,
  context: AgentContext,
  error: unknown,
  message: string,
  partial: RunResult | null,
  log: Logger,
): void {
  try {
    if (config.mode !== 'headless' || !onChangeRequest(context) || cancelled(error, context)) {
      return;
    }
    const model = partial?.model ?? config.model;
    emitAudit({
      type: 'harness.error',
      subject: stepSubject(context),
      correlationId: context.correlationId,
      payload: {
        harness: config.harness,
        ...(partial?.provider !== undefined && { provider: partial.provider }),
        ...(model !== null && model !== '' && { model }),
        errorClass: runFailureOf(error).errorClass,
        ...ceilingOf(partial),
        failedOver: false,
        message: systemText(message),
        ...tokensOf(partial),
      },
    });
  } catch (error) {
    // The record never fails the work; a fact that could not be built is a line (4.6).
    log.warn({ err: error, fact: 'harness.error' }, 'agent.audit.emit_failed');
  }
}

// A run that stopped on a ceiling before it submitted RETURNS `failed` rather than throwing
// (model-agent, P7-D8), so the catch above never sees it: the same `harness.error`, from the
// result, with the ceiling as `stopReason` (`no_submit` too — a run that chatted and never
// called its submit tool). No provider failed, so the class is `unknown`.
const NO_SUBMIT_STOPS: ReadonlySet<string> = new Set([...CEILINGS, 'no_submit']);

function emitCeilingHarnessError(
  config: AgentConfig,
  context: AgentContext,
  result: AgentResult,
  log: Logger,
): void {
  try {
    if (result.status !== 'failed' || config.mode !== 'headless' || !onChangeRequest(context)) {
      return;
    }
    const reason = (result.outputData as { reason?: unknown } | undefined)?.reason;
    if (typeof reason !== 'string' || !NO_SUBMIT_STOPS.has(reason)) return;
    const session = result.session;
    const model = session?.model ?? config.model;
    emitAudit({
      type: 'harness.error',
      subject: stepSubject(context),
      correlationId: context.correlationId,
      payload: {
        harness: session?.harness ?? config.harness,
        ...(session?.provider != null && { provider: session.provider }),
        ...(model !== null && model !== '' && { model }),
        errorClass: 'unknown',
        stopReason: reason,
        failedOver: false,
        message: systemText(result.errorMessage ?? reason),
        ...(session?.tokenUsage !== undefined && {
          tokensInput: session.tokenUsage.inputTokens,
          tokensOutput: session.tokenUsage.outputTokens,
        }),
        ...(session !== undefined && { costUsd: session.estimatedCost ?? null }),
      },
    });
  } catch (error) {
    // The record never fails the work; a fact that could not be built is a line (4.6).
    log.warn({ err: error, fact: 'harness.error', stop: 'ceiling' }, 'agent.audit.emit_failed');
  }
}

// A subscription link that failed over (1.5 with `failedOver: true`, and
// 1.5b `run.failed_over`): the error on the link it left, and the move — what
// the abandoned attempt spent and the links passed over before it. Links are
// 1-based in the facts; the gate counts the main as 0.
function emitFailedOver(context: AgentContext, attempt: SubscriptionAttempt): void {
  try {
    if (!onChangeRequest(context)) return;
    const { partial } = attempt;
    const subject = stepSubject(context);
    emitAudit({
      type: 'harness.error',
      subject,
      correlationId: context.correlationId,
      payload: {
        harness: attempt.harness,
        ...(partial?.provider !== undefined && { provider: partial.provider }),
        model: attempt.model,
        errorClass: attempt.errorClass,
        ...ceilingOf(partial),
        link: attempt.link + 1,
        failedOver: true,
        message: systemText(errorMessage(attempt.error)),
        ...tokensOf(partial),
      },
    });
    const moved = {
      fromLink: attempt.link + 1,
      fromHarness: attempt.harness,
      fromModel: attempt.model,
      errorClass: attempt.errorClass,
      durationMs: Math.max(0, Math.round(attempt.durationMs)),
      ...(partial !== null && {
        tokensInput: partial.usage.inputTokens,
        ...(partial.usage.cachedInputTokens !== undefined && {
          tokensCachedInput: partial.usage.cachedInputTokens,
        }),
        tokensOutput: partial.usage.outputTokens,
        costUsd: partial.totalCostUsd,
      }),
      skipped: capList(attempt.skipped ?? [], 10).items.map((skip) => ({
        harness: skip.harness,
        model: skip.model,
        reason: skip.reason,
      })),
    };
    emitAudit({
      type: 'run.failed_over',
      subject,
      correlationId: context.correlationId,
      payload: fitPayload(moved, ['skipped']),
    });
  } catch (error) {
    // The record never fails the work; a fact that could not be built is a line (4.6).
    getLogger().warn(
      {
        err: error,
        fact: 'run.failed_over',
        activityType: context.activityType,
        activityRecordId: context.activityRecordId,
      },
      'agent.audit.emit_failed',
    );
  }
}

// An intake or other feature run has no change request, and no fact here.
function onChangeRequest(context: AgentContext): boolean {
  return typeof context.changeRequestId === 'string' && context.changeRequestId !== '';
}

// A cancelled activity: the signal fired, or the run rejected with the cancel
// error anywhere in the cause chain.
function cancelled(error: unknown, context: AgentContext): boolean {
  if (context.signal?.aborted === true) return true;
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ActivityCancelledError) return true;
  }
  return false;
}

// A panel run's facts name its place on the panel (review-panels 5.3).
function stepSubject(context: AgentContext): AuditSubject {
  const phaseId = context.phase?.phaseId;
  const panel = auditPanelOf(context.panel);
  return {
    changeRequestId: context.changeRequestId,
    activityRecordId: context.activityRecordId,
    activityType: context.activityType,
    ...(phaseId !== undefined && { phaseId }),
    ...(panel !== undefined && { panel }),
  };
}

function ceilingOf(partial: RunResult | null): { stopReason?: string } {
  return partial !== null && CEILINGS.has(partial.stopReason)
    ? { stopReason: partial.stopReason }
    : {};
}

// What the failed run spent; nothing without a partial — never a zero.
function tokensOf(partial: RunResult | null) {
  if (partial === null) return {};
  return {
    tokensInput: partial.usage.inputTokens,
    tokensOutput: partial.usage.outputTokens,
    costUsd: partial.totalCostUsd,
  };
}
