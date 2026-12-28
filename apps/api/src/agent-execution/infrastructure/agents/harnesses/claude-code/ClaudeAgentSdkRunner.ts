// Concrete IHeadlessAgentRunner over the Claude Agent SDK's `query()`.
// The SDK is reached ONLY through `./sdk.js` — the one file that names the
// package. `loadSdk()` defers the module load out of import time, so the
// default test suite runs without touching the SDK or any credentials
// (P7-D2/P7-D10): only the production wiring constructs this adapter.
//
// Credentials: the agent's declared `params.authMode` must say subscription
// (`assertClaudeSubscription`, llm-provider-design D13). Per run, the live
// `harnesses.claudeCode.useApiKey` switch may put it on `ANTHROPIC_API_KEY`
// instead (`claudeCredential`) — only for a use (`params.apiKeyUse`) that
// `harnesses.claudeCode.apiKeyFor` lists; a run that declares none never is. This adapter injects that one credential into
// the subprocess env via `options.env` and strips every other, so the SDK never
// selects one by precedence (see buildSubprocessEnv). A run on the key the API
// refuses for its credit balance, or for the key itself, turns the switch off and
// is never held against the subscription.

import { randomUUID } from 'node:crypto';

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { LogFn, Logger } from 'pino';
import { ActivityCancelledError } from '../../../../../change-requests/core/domain/cancellation.js';
import {
  isSubmitCall,
  submitEvidenceOf,
} from '../../../../../change-requests/core/domain/submit-evidence.js';
import type { UsageSnapshot } from '../../../../../models/core/domain/subscriptions/subscription.js';
import {
  finishInvokeAgentSpan,
  injectTraceContextIntoEnv,
  recordAgentTurns,
  withInvokeAgentSpan,
} from '../../../../../platform/infrastructure/otel/genai.js';
import { currentRunIds, withRunContext } from '../../../../../run-context.js';
import { DomainError } from '../../../../../shared/core/domain/errors.js';
import { failureEvidence } from '../../../../../shared/core/domain/failure-evidence.js';
import {
  toolCategoryFor,
  toolLabelFor,
} from '../../../../core/agent-sessions/session-event-envelope.js';
import type {
  CapturedToolCall,
  CapturedTurn,
  TokenUsage,
  TranscriptEntry,
} from '../../../../core/domain/agent.js';
import type { SessionTranscriptEntry } from '../../../../core/domain/session-transcript.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  ResumeRefusedError,
  type RunFailure,
  type RunParams,
  type RunResult,
  type TranscriptRun,
  withHostStop,
} from '../../../../core/ports/HeadlessAgentRunner.port.js';
import { headlessOwnerAnswerRejector } from '../../../../core/ports/session-tools.js';
import { inputBytesOf, logSubmit, logToolEnded, runFrameOf } from '../run-lines.js';
import { StderrTail } from '../stderr-tail.js';
import { claudeSavedCost, claudeTranscriptSaved } from './cost-state.js';
import { claudeFailure } from './error-class.js';
import { FollowUpConversation, wantsFollowUps } from './follow-up-conversation.js';
import { leashedClaudeSpawn } from './leashed-spawn.js';
import { planUsageOf } from './plan-usage.js';
import type { SdkMessage, SdkModule, SdkQueryHandle, SdkRateLimitInfo } from './sdk.js';
import {
  assertClaudeSubscription,
  buildSubprocessEnv,
  type ClaudeCredential,
  claudeConfigDir,
  claudeCredential,
  isCreditBalanceLow,
  loadSdk,
  logClaudeCredential,
  subagentCaps,
  turnOffClaudeApiKey,
} from './sdk.js';
import type { FoldedAssistantTurn, FoldedResult } from './sdk-fold.js';
import { foldSdkMessage } from './sdk-fold.js';
import type { ToolHostBindings } from './sdk-tool-host.js';
import { buildSdkMcpServers } from './sdk-tool-host.js';
import { copiedClaudeTranscript, readClaudeTranscript } from './transcript-entries.js';
import { claudeTranscriptFiles } from './transcript-files.js';

interface RunAccumulator {
  finalText: string;
  sessionId: string;
  model: string;
  usage: TokenUsage;
  totalCostUsd: number;
  numTurns: number;
  durationMs: number;
  stopReason: RunResult['stopReason'];
  // One per assistant MESSAGE, a subagent's included: the index `turns`, the transcript and
  // `onProgress` carry.
  turn: number;
  // The main agent's model turns so far — the unit of the SDK's `maxTurns` and `num_turns`, which
  // the turn-budget nudge is counted in (`follow-up-conversation.ts`). Assistant messages sharing
  // an API message id are one turn; a subagent's (`parentToolUseId`) count none.
  modelTurns: number;
  modelTurnIds: Set<string>;
  transcript: TranscriptEntry[];
  // G1 — full per-turn capture, plus an index of pending tool calls (by
  // tool_use_id) so a later tool_result can be stitched onto its turn.
  turns: CapturedTurn[];
  pendingToolCalls: Map<string, CapturedToolCall>;
  // toolUseId → when its `tool.started` went to the run's thread (`RunParams.onEvent`).
  toolStartedAt: Map<string, number>;
  // A person stepped in and the run stopped at a boundary (04-join-any-session).
  steppedIn: boolean;
  // Where the subscription's plan stands, from the last `rate_limit_event`,
  // and whether the run went into paid overage at any point (Q12).
  planUsage?: UsageSnapshot;
  overageSeen: boolean;
  // What a failure is classed by (subscription-fallback D7): the last
  // assistant `error` and its text, the last rejection.
  assistantError?: string;
  assistantErrorText?: string;
  rejected?: SdkRateLimitInfo;
  // What the run authenticated with: a run on the API key reports no plan usage, and its
  // credit or key failures are the key's, not the subscription's.
  credential: ClaudeCredential;
  // A RESUMED drive's baseline: the transcript's saved total before it (`cost-state`), which
  // the SDK's cumulative `total_cost_usd` carries on from (01-session-resume, Decision 4,
  // spike 2026-10-18). Null on a fresh drive.
  baselineCostUsd: number | null;
  // A resumed drive whose saved total could not be read (run-logging 3.5): its own cost is
  // unknown — never the session's whole total filed again.
  baselineUnread: boolean;
  // The CLI's last stderr lines (failure-logging-and-diagnosis 4.1): what a run that died says
  // on its error line.
  stderr: StderrTail;
  // Every submit the run made, and the refusals in a row (run-logging 3.3, `harness.run.submit`).
  // An accepted submit resets the streak — a run that repairs its payload is working, not looping —
  // and the streak is what `maxRejectedSubmits` stops the run on, as the ACP runner counts it.
  submitCount: number;
  rejectedStreak: number;
  carriedRefusalsPending: number;
  // The streak reached `maxRejectedSubmits`: the run stops there (`stopAtCap`), ends
  // `rejected_submits`, and nothing it says after — the interrupted turn's result included —
  // changes how it ended, or asks for a follow-up.
  capped: boolean;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class ClaudeCodeRunError extends Error {
  constructor(
    message: string,
    public readonly details: { sessionId: string; numTurns: number; durationMs: number },
  ) {
    super(message);
    this.name = 'ClaudeCodeRunError';
  }
}

export class ClaudeAgentSdkRunner implements IHeadlessAgentRunner {
  // `sdkLoader` is the test seam: the unit suite hands in a stub module so the
  // abort binding is provable without the SDK package or credentials.
  constructor(
    private readonly logger: Logger,
    private readonly sdkLoader: () => Promise<SdkModule> = loadSdk,
    // What a resumed session's transcript had saved before this drive (`cost-state`); the specs'
    // seam, so no transcript need exist on disk.
    private readonly savedCost: (
      cwd: string,
      sessionId: string,
    ) => Promise<number | null> = claudeSavedCost,
    private readonly transcriptSaved: (
      cwd: string,
      sessionId: string,
    ) => Promise<boolean> = claudeTranscriptSaved,
    private readonly credentials: NodeJS.ProcessEnv = process.env,
  ) {}

  // Every failure leaves as a `HeadlessRunError` carrying its class and what
  // the run had done (subscription-fallback D6), message verbatim — except a
  // cancel and a domain error, which mean what they say as they are.
  // The run in its own frame (run-logging 3.2-3.3): its harness and who it is on every line
  // written while it goes — the runner's and every callee's — from the logger's mixin.
  run(params: RunParams): Promise<RunResult> {
    return withRunContext(runFrameOf(params, 'claude_code'), () => this.runInFrame(params));
  }

  private async runInFrame(params: RunParams): Promise<RunResult> {
    const acc = createAccumulator(params.model);
    const startedAt = Date.now();
    // One start and one end line per run (failure-logging-and-diagnosis 4.2). The run's fields are
    // bound per run, from its own params and the activity's correlation frame — never from the
    // logger the runner was built with at wiring time (4.3).
    this.logger.info(runStartFields(params), 'harness.run.start');
    try {
      const result = await this.runOn(params, acc);
      this.logger.info(
        { ...runFields(params), ...runEndFields(acc, params, startedAt) },
        'harness.run.end',
      );
      return result;
    } catch (error) {
      throw await this.failed(params, acc, error, startedAt);
    }
  }

  // What a failed run throws, its line logged first.
  private async failed(
    params: RunParams,
    acc: RunAccumulator,
    error: unknown,
    startedAt: number,
  ): Promise<unknown> {
    const ended = { ...runFields(params), ...runEndFields(acc, params, startedAt) };
    if (error instanceof ActivityCancelledError) {
      // A cancel means what it says: the activity was cancelled (or its lease lost), and the SDK
      // killed the CLI. Logged once, with what the run had done.
      this.logger.info({ ...ended, stopReason: 'cancelled' }, 'harness.run.cancelled');
      return error;
    }
    if (
      error instanceof DomainError ||
      error instanceof HeadlessRunError ||
      error instanceof ResumeRefusedError
    ) {
      this.logger.warn({ ...ended, err: error }, 'harness.run.error');
      return error;
    }
    const classed = claudeFailure(
      error,
      {
        ...(acc.assistantError !== undefined && { assistantError: acc.assistantError }),
        ...(acc.assistantErrorText !== undefined && { assistantText: acc.assistantErrorText }),
        ...(acc.rejected !== undefined && { rejected: acc.rejected }),
      },
      params.model,
    );
    const failure = await this.keyFailure(acc, error, classed, params);
    const message = errorMessage(error);
    const stderrTail = acc.stderr.text();
    // The line every harness adapter logs for a failed run, with its class
    // — what the rate-limit and run-out alert matches (subscription-fallback
    // D11). A process that died says how, and what it wrote last (4.1).
    this.logger.warn(
      {
        ...ended,
        provider: null,
        credential: acc.credential,
        errorClass: failure.errorClass,
        reason: message,
        err: error,
        ...processExitOf(message),
        ...(stderrTail !== '' && { stderrTail }),
      },
      'harness.run.error',
    );
    return new HeadlessRunError(error, startedRun(acc) ? resultOf(acc, params.cwd) : null, failure);
  }

  // A run on the API key that failed for the key — its credit balance too low, or the key
  // refused — turns `harnesses.claudeCode.useApiKey` off, so the next run is on the
  // subscription, and is classed `unknown`: the gate cools nothing down, because the
  // subscription did not fail.
  private async keyFailure(
    acc: RunAccumulator,
    error: unknown,
    failure: RunFailure,
    params: RunParams,
  ): Promise<RunFailure> {
    if (acc.credential !== 'api_key') return failure;
    const message = errorMessage(error);
    const creditLow =
      acc.assistantError === 'billing_error' || isCreditBalanceLow(acc.assistantErrorText, message);
    if (!creditLow && failure.errorClass !== 'auth') return failure;
    try {
      await turnOffClaudeApiKey();
    } catch (turnOffError: unknown) {
      this.logger.error(
        { ...runFields(params), err: turnOffError },
        'claude.api_key.turn_off_failed',
      );
    }
    this.logger.warn(
      { reason: creditLow ? 'credit_balance_low' : 'key_refused' },
      'claude.api_key.turned_off',
    );
    return { errorClass: 'unknown' };
  }

  private async runOn(params: RunParams, acc: RunAccumulator): Promise<RunResult> {
    const sdk = await this.sdkLoader();

    const systemPrompt = params.systemPromptAppend
      ? { type: 'preset', preset: 'claude_code', append: params.systemPromptAppend }
      : { type: 'preset', preset: 'claude_code' };

    // I1 — wrap the whole invocation in a gen_ai `invoke_agent` span so the
    // per-turn `chat`/`execute_tool` spans nest under it and (when this runs as
    // a Temporal activity) the agent subtree hangs off the activity span.
    return withInvokeAgentSpan(
      {
        model: params.model,
        ...(params.correlationId !== undefined && { correlationId: params.correlationId }),
      },
      async (span) => {
        assertClaudeSubscription(params.authMode);
        acc.credential = await claudeCredential(params.apiKeyUse);
        logClaudeCredential(this.logger, {
          surface: 'headless',
          use: params.apiKeyUse,
          credential: acc.credential,
        });
        const env = buildSubprocessEnv(await subagentCaps(), acc.credential, this.credentials);
        // Hand the agent subprocess the active trace context (W3C TRACEPARENT).
        injectTraceContextIntoEnv(env);

        // Cancellation (Phase 5): the activity's signal is bound to the SDK's
        // own AbortController — on abort the SDK kills the subprocess. An
        // already-aborted signal aborts before the subprocess is even spawned.
        const abortController = bindAbort(params.signal);

        // The session this drive runs (01-session-resume, Decisions 2 and 4): its id settled
        // BEFORE the spawn — a fresh drive's chosen here, a resumed one's its own, a fork's new —
        // so the anchor is written before the subprocess exists; and a resumed drive's baseline,
        // the transcript's saved total, read before its first query.
        const drive = await this.driveOf(params);
        acc.baselineCostUsd = drive.baselineCostUsd;
        acc.baselineUnread = drive.baselineUnread;
        await params.onSessionStarted?.({
          providerSessionId: drive.providerSessionId,
          link: {
            harness: 'claude_code',
            model: params.model,
            cwd: params.cwd,
            lookOnly: params.lookOnly === 'checked',
          },
        });

        // The follow-up turns (design-review-convergence 8.8): with an `onTurnEnd` to ask, the
        // prompt is an open queue of user messages, so a completion check's message is the next
        // turn of the SAME session (`follow-up-conversation.ts`). Without one the run is the one
        // string prompt it always was.
        const conversation = this.conversationFor(params, acc);

        const stream = sdk.query({
          prompt: conversation?.input ?? params.prompt,
          options: {
            cwd: params.cwd,
            abortController,
            model: params.model,
            ...drive.options,
            // Under a session lease, the CLI runs in a process group its leash kills when the
            // lease can no longer be proven (Decision 1, layer 2).
            // The CLI's stderr: each line at debug, the last ones kept for the run's error line
            // (4.1). Under a session lease the leash drains it; otherwise the SDK hands it here.
            ...(params.leash === undefined
              ? { stderr: this.stderrSink(acc) }
              : {
                  spawnClaudeCodeProcess: leashedClaudeSpawn(
                    params.leash,
                    // The leash hands whole lines, without their newline.
                    this.leashedStderr(acc),
                    this.leashedExit(params, acc),
                  ),
                }),
            // A full cap on every drive, a resumed one too: the SDK counts both from its own
            // query's start (spike 2026-10-18).
            ...(params.maxTurns !== undefined && { maxTurns: params.maxTurns }),
            // Raised only where a killer stage can absorb the extra
            // candidates (review-levels Phase 6); omitted otherwise, so the
            // SDK's own default stands rather than a number we invented.
            ...(params.effort !== undefined && { effort: params.effort }),
            // The cost ceiling maxTurns cannot express. Omitted when the agent
            // config sets none, so an unbudgeted agent behaves exactly as before.
            ...(params.maxBudgetUsd !== undefined && { maxBudgetUsd: params.maxBudgetUsd }),
            // The SDK's shape (`{ total }`) is built here, at the edge, so the
            // port stays a flat number and does not carry an SDK type.
            ...(params.taskBudgetTokens !== undefined && {
              taskBudget: { total: params.taskBudgetTokens },
            }),
            permissionMode: params.permissionMode ?? 'bypassPermissions',
            ...(params.additionalDirectories && {
              additionalDirectories: params.additionalDirectories,
            }),
            settingSources: params.settingSources ?? ['project'],
            ...(params.subscription?.leaseKind === 'question' && {
              strictMcpConfig: true,
              settings: { permissions: { blockReadsOutsideWorkingDirectories: true } },
            }),
            // Tool hosting (design-stage machinery §2) — the SAME in-process
            // tools and PreToolUse gates the interactive session hosts, mapped
            // by the shared sdk-tool-host. Gates therefore run in-process on
            // the API side for headless runs too: a corrective deny reaches
            // the model as a permission decision and it self-repairs in-run.
            ...(params.tools && { tools: params.tools }),
            ...(params.allowedTools && { allowedTools: params.allowedTools }),
            ...(params.disallowedTools && { disallowedTools: params.disallowedTools }),
            ...(params.sessionTools && {
              mcpServers: buildSdkMcpServers(sdk, params.sessionTools, {
                ...headlessToolHostBindings(params, () => acc.turn),
                onCarriedRefusal: () => {
                  acc.carriedRefusalsPending += 1;
                },
                onGateDefect: (error) => {
                  // A gate defect wins before a tool-result update can reach the generic cap.
                  acc.capped = true;
                  acc.stopReason = 'gate_defect';
                  this.logger.warn(
                    { ...runFields(params), item: error.item },
                    'harness.run.gate_defect',
                  );
                },
              }),
            }),
            systemPrompt,
            env,
          },
        });

        const atBoundary = this.armStepIn(stream, acc, params, conversation);
        const stopAtCap = this.capStop(stream, acc, params, conversation);
        await this.drain(stream, acc, params, conversation, { atBoundary, stopAtCap });
        // A turn that ended because the caller stopped the run says so (`hostStop`, one-citation-
        // reader 1.4): on the result and on `harness.run.end`.
        acc.stopReason = withHostStop(acc.stopReason, params);

        const result =
          conversation === null
            ? resultOf(acc, params.cwd)
            : { ...resultOf(acc, params.cwd), followUps: conversation.followUps() };

        // Reconstruct the per-turn span tree from the captured turns (keeps the
        // pure message-fold pure) and stamp aggregate usage on the agent span.
        recordAgentTurns(acc.turns, acc.model);
        finishInvokeAgentSpan(span, result);
        return result;
      },
    );
  }

  // Where the CLI's stderr goes: the run's tail, and a debug line per chunk — in the run's frame,
  // taken when the sink is made, whatever context the SDK or the leash calls it from (3.3).
  private stderrSink(acc: RunAccumulator): (data: string) => void {
    const frame = currentRunIds();
    return (data) => {
      acc.stderr.write(data);
      withRunContext(frame, () => {
        this.logger.debug({ line: data }, 'claude.stderr');
      });
    };
  }

  // The leash's stderr: whole lines, without their newline, into the run's sink.
  private leashedStderr(acc: RunAccumulator): (line: string) => void {
    const sink = this.stderrSink(acc);
    return (line) => {
      sink(`${line}\n`);
    };
  }

  // The leash's exit, said in the run's frame, taken now (3.3).
  private leashedExit(
    params: RunParams,
    acc: RunAccumulator,
  ): (code: number | null, signal: NodeJS.Signals | null) => void {
    const frame = currentRunIds();
    return (code, signal) => {
      withRunContext(frame, () => {
        this.processExited(params, acc, code, signal);
      });
    };
  }

  // The leased CLI's exit (4.1): its code, signal and stderr tail. A clean exit is debug; a
  // non-zero code or a signal is warn — it is what a run that dies mid-prompt says first.
  private processExited(
    params: RunParams,
    acc: RunAccumulator,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    const failed = (code !== null && code !== 0) || signal !== null;
    const stderrTail = acc.stderr.text();
    const line = {
      ...runFields(params),
      ...(acc.sessionId !== '' && { sessionId: acc.sessionId }),
      exitCode: code,
      signal,
      ...(stderrTail !== '' && { stderrTail }),
    };
    if (failed) this.logger.warn(line, 'harness.process.exited');
    else this.logger.debug(line, 'harness.process.exited');
  }

  transcriptFiles(run: { sessionId: string; cwd: string }): Promise<string[]> {
    return Promise.resolve(claudeTranscriptFiles(claudeConfigDir(), run.cwd, run.sessionId));
  }

  readTranscript(run: TranscriptRun): Promise<SessionTranscriptEntry[] | null> {
    if (run.copied !== undefined) {
      return Promise.resolve(copiedClaudeTranscript(run.sessionId, run.copied));
    }
    return readClaudeTranscript(claudeConfigDir(), run.cwd, run.sessionId, run.files);
  }

  // The ids and options of this drive: fresh (`sessionId`), resumed (`resume`), or a fork of the
  // resumed one (`resume` + `forkSession` + a new `sessionId`, sdk.d.ts:1645,2026-2029).
  private async driveOf(params: RunParams): Promise<{
    providerSessionId: string;
    baselineCostUsd: number | null;
    baselineUnread: boolean;
    options: Record<string, unknown>;
  }> {
    if (params.resume === undefined) {
      const fresh = params.sessionId ?? randomUUID();
      return {
        providerSessionId: fresh,
        baselineCostUsd: null,
        baselineUnread: false,
        options: { sessionId: fresh },
      };
    }
    if (!(await this.transcriptSaved(params.cwd, params.resume))) {
      throw new ResumeRefusedError(params.resume);
    }
    const saved = await this.savedCost(params.cwd, params.resume);
    const baseline = { baselineCostUsd: saved ?? 0, baselineUnread: saved === null };
    if (params.forkSession === true) {
      const fork = params.sessionId ?? randomUUID();
      return {
        providerSessionId: fork,
        ...baseline,
        options: { resume: params.resume, forkSession: true, sessionId: fork },
      };
    }
    return {
      providerSessionId: params.resume,
      ...baseline,
      options: { resume: params.resume },
    };
  }

  // The run's follow-up turns, when it has an `onTurnEnd` to ask (8.8); null for
  // a one-prompt run.
  private conversationFor(params: RunParams, acc: RunAccumulator): FollowUpConversation | null {
    if (!wantsFollowUps(params)) return null;
    return new FollowUpConversation(params, acc, (error, where) => {
      this.logger.warn(
        {
          ...runFields(params),
          err: error,
        },
        where === 'bound_reached'
          ? 'claude.follow_up.bound_report_failed'
          : 'claude.follow_up.nudge_failed',
      );
    });
  }

  // A person stepping in (04-join-any-session, "Stopping a running run"). The boundary is the same
  // for every harness: no tool call pending. With none pending when the person steps in, the run
  // is interrupted at once — a slow or silent model request does not hold the stop until its next
  // stream message; otherwise `drain` stops it after the message that leaves no call pending, or
  // at a `result`. The stop: `stopReason 'stepped_in'`, the queue closed (no `onTurnEnd` is asked
  // after it), the query interrupted. `shouldStop()` — the host's — is false once a submit was
  // accepted, so a run that delivered is never stopped. A note is folded into the running turn.
  // Returns the boundary check `drain` asks after each message: true once stopped.
  private armStepIn(
    stream: SdkQueryHandle,
    acc: RunAccumulator,
    params: RunParams,
    conversation: FollowUpConversation | null,
  ): () => boolean {
    const intervention = params.intervention;
    if (intervention === undefined) return () => false;
    const stop = (): void => {
      if (acc.steppedIn) return;
      acc.steppedIn = true;
      acc.stopReason = 'stepped_in';
      conversation?.close();
      this.logger.info(runFields(params), 'claude.headless.stepped_in');
      void stream.interrupt().catch((error: unknown) => {
        this.logger.warn(
          {
            ...runFields(params),
            err: error,
          },
          'claude.headless.interrupt_failed',
        );
      });
    };
    const atBoundary = (): boolean => {
      if (!acc.steppedIn && acc.pendingToolCalls.size === 0 && intervention.shouldStop()) stop();
      return acc.steppedIn;
    };
    intervention.onStepIn(() => {
      atBoundary();
    });
    intervention.onNote(() => {
      for (let note = intervention.takeNote(); note !== null; note = intervention.takeNote()) {
        conversation?.note(note);
      }
    });
    return atBoundary;
  }

  // The rejected-submit ceiling's stop (`capAtRejectedSubmits` marks it): the queue closed, so no
  // follow-up, nudge or note is sent after it and the query ends with the turn, and the running
  // turn interrupted — the SDK's form of the ACP runner's `session/cancel`. Unlike a step-in the
  // stream is drained on: the interrupted turn's `result` carries what the run spent. Returns the
  // check `drain` asks after each message; it acts once.
  private capStop(
    stream: SdkQueryHandle,
    acc: RunAccumulator,
    params: RunParams,
    conversation: FollowUpConversation | null,
  ): () => void {
    let stopped = false;
    return () => {
      if (stopped || !acc.capped) return;
      stopped = true;
      conversation?.close();
      void stream.interrupt().catch((error: unknown) => {
        this.logger.warn({ ...runFields(params), err: error }, 'claude.headless.interrupt_failed');
      });
    };
  }

  // Folds the stream into the accumulator, the conversation deciding after
  // each message what it says next; ends the conversation however it stops.
  // A step-in ends it at a boundary (`atBoundary`): nothing after the stop is
  // folded, and no turn end is asked. The rejected-submit ceiling stops it
  // (`stopAtCap`) and the rest of the interrupted turn is folded.
  private async drain(
    stream: AsyncIterable<SdkMessage>,
    acc: RunAccumulator,
    params: RunParams,
    conversation: FollowUpConversation | null,
    stops: { atBoundary: () => boolean; stopAtCap: () => void },
  ): Promise<void> {
    try {
      for await (const message of stream) {
        if (acc.steppedIn) break;
        applyMessage(acc, message, params, this.logger, this.logger);
        stops.stopAtCap();
        if (stops.atBoundary()) break;
        await conversation?.after(message);
      }
    } catch (error) {
      // Whatever the SDK throws on a killed subprocess, the caller sees
      // one clear cancellation — never a partial success.
      if (params.signal?.aborted) throw new ActivityCancelledError();
      // Stopped at the rejected-submit ceiling, the run has already ended there: what the stream
      // throws while its interrupted turn winds down is said, and is not a harness failure to fail
      // over from — the step fails on the ceiling, as on the ACP runner.
      if (acc.capped) {
        this.logger.warn(
          { ...runFields(params), err: error },
          'claude.headless.capped_stream_error',
        );
        return;
      }
      throw error;
    } finally {
      conversation?.close();
    }
    if (params.signal?.aborted) throw new ActivityCancelledError();
  }
}

// The SDK owns the subprocess and kills it when ITS AbortController aborts;
// our signal is the activity's. Bridge one to the other, and honour a signal
// that already fired before the run began.
function bindAbort(signal: AbortSignal | undefined): AbortController {
  const controller = new AbortController();
  if (!signal) return controller;
  if (signal.aborted) {
    controller.abort(signal.reason);
  } else {
    signal.addEventListener(
      'abort',
      () => {
        controller.abort(signal.reason);
      },
      { once: true },
    );
  }
  return controller;
}

// ── Message folding (extracted so it is unit-testable WITHOUT the SDK) ───────
// The class's run() and the test seam `foldSdkMessages` share this one source
// of truth for how an SDK stream becomes captured turns.

type WarnLogger = Pick<Logger, 'warn'>;
// The lines a fold writes beside its warnings: each tool call (debug) and each submit (3.3).
type RunLineLogger = Pick<Logger, 'debug' | 'info' | 'warn'>;

// Host-specific half of the shared SDK tool host (sdk-tool-host.ts) for a
// HEADLESS run. There is no owner:
//   - tool events are folded onto `onProgress` (kind 'tool_use' already
//     exists) so the executor's Temporal heartbeat keeps beating through
//     multi-minute tool turns;
//   - what a tool's handler emits goes to the run's thread (`onEvent`, 04's
//     watch) — except tool steps: every call, Rogo's in-process ones too, is
//     told from the fold by its `toolUseId` (`applyAssistant`), so none is
//     told twice;
//   - awaitOwnerAnswer rejects correctively (headlessOwnerAnswerRejector).
function headlessToolHostBindings(params: RunParams, currentTurn: () => number): ToolHostBindings {
  const changeRequestId = params.decisionContext?.changeRequestId ?? null;
  return {
    ...(params.correlationId !== undefined && { correlationId: params.correlationId }),
    ...(changeRequestId !== null && { changeRequestId }),
    emitEvent: (event): void => {
      if (event.kind === 'tool.started') {
        params.onProgress?.({ kind: 'tool_use', turn: currentTurn() });
      }
      if (!event.kind.startsWith('tool.')) params.onEvent?.(event);
    },
    awaitOwnerAnswer: headlessOwnerAnswerRejector(),
  };
}

// The run as far as it got. `planUsage` only when the plan reported one. A resumed drive reports
// its own cost — the SDK's cumulative total less the transcript's saved total when it resumed —
// and the total beside it for the anchor (01-session-resume, Decision 4). `usage` and `numTurns`
// are the drive's own already (spike 2026-10-18).
function resultOf(acc: RunAccumulator, cwd: string): RunResult {
  const transcriptFiles = claudeTranscriptFiles(claudeConfigDir(), cwd, acc.sessionId);
  const baseline = acc.baselineCostUsd;
  return {
    finalText: acc.finalText,
    sessionId: acc.sessionId,
    model: acc.model,
    usage: acc.usage,
    totalCostUsd: resultCost(acc),
    ...(baseline !== null && {
      sessionCostUsd: acc.totalCostUsd,
      baseline: {
        usage: null,
        maxRequestIndex: null,
        costUsd: acc.baselineUnread ? null : baseline,
      },
    }),
    numTurns: acc.numTurns,
    durationMs: acc.durationMs,
    stopReason: acc.stopReason,
    transcript: acc.transcript,
    turns: acc.turns,
    ...(acc.planUsage !== undefined && { planUsage: acc.planUsage }),
    ...(transcriptFiles.length > 0 && { transcriptFiles }),
  };
}

// Whether the run got as far as a session: before it, nothing was spent and a
// failure carries no partial (a zero would read as free).
function startedRun(acc: RunAccumulator): boolean {
  return acc.sessionId !== '' || acc.turn > 0;
}

function createAccumulator(model: string): RunAccumulator {
  return {
    finalText: '',
    sessionId: '',
    model,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    totalCostUsd: 0,
    numTurns: 0,
    durationMs: 0,
    stopReason: 'end_turn',
    turn: 0,
    modelTurns: 0,
    modelTurnIds: new Set(),
    transcript: [],
    turns: [],
    pendingToolCalls: new Map(),
    toolStartedAt: new Map(),
    steppedIn: false,
    overageSeen: false,
    credential: 'subscription',
    baselineCostUsd: null,
    baselineUnread: false,
    stderr: new StderrTail(),
    submitCount: 0,
    rejectedStreak: 0,
    carriedRefusalsPending: 0,
    capped: false,
  };
}

// The headless half of the ONE fold (`sdk-fold.ts`): what a run ACCUMULATES
// from each thing the stream said. No message shapes here — the fold reads
// those once, for both hosts.
function applyMessage(
  acc: RunAccumulator,
  message: SdkMessage,
  params: RunParams,
  logger: WarnLogger,
  lines: RunLineLogger,
): void {
  foldSdkMessage(message, {
    onInit: (init) => {
      acc.sessionId = init.sessionId;
      acc.model = init.model ?? acc.model;
      params.onProgress?.({ kind: 'init', turn: acc.turn });
    },
    onAssistant: (turn) => {
      applyAssistant(acc, turn, params);
    },
    onToolResults: (results) => {
      // Stitch each result onto the pending tool_use it answers, so the
      // captured turn carries both the call and its outcome.
      for (const result of results) {
        const pending = acc.pendingToolCalls.get(result.toolUseId);
        if (pending === undefined) continue;
        pending.resultSummary = result.summary;
        pending.isError = result.isError;
        acc.pendingToolCalls.delete(result.toolUseId);
        const durationMs = toolEnded(acc, params, result);
        toolLines(acc, params, lines, pending, result, durationMs);
      }
    },
    onResult: (result) => {
      applyResult(acc, result, params, logger);
    },
    onRateLimit: (info) => {
      // The API's own limits, not the plan's: nothing to record against the subscription.
      if (acc.credential === 'api_key') return;
      if (info.status === 'rejected') acc.rejected = info;
      const usage = planUsageOf(info, params.model, new Date(), acc.overageSeen);
      acc.overageSeen = usage.overage === true;
      acc.planUsage = usage;
    },
  });
}

function applyAssistant(acc: RunAccumulator, turn: FoldedAssistantTurn, params: RunParams): void {
  acc.turn += 1;
  countModelTurn(acc, turn);
  if (turn.error !== undefined) {
    acc.assistantError = turn.error;
    acc.assistantErrorText = turn.text;
  }
  if (turn.text) {
    acc.finalText = turn.text;
    acc.transcript.push({ turn: acc.turn, type: 'assistant', text: turn.text });
    params.onEvent?.({
      kind: 'agent.text',
      actor: 'agent',
      refId: `turn-${String(acc.turn)}`,
      text: turn.text,
      state: 'done',
    });
  }

  const toolCalls: CapturedToolCall[] = [];
  for (const call of turn.toolCalls) {
    acc.transcript.push({ turn: acc.turn, type: 'tool_use', toolName: call.name });
    acc.toolStartedAt.set(call.toolUseId, Date.now());
    toolStarted(params, call);
    const captured: CapturedToolCall = {
      toolUseId: call.toolUseId,
      name: call.name,
      input: call.input,
    };
    toolCalls.push(captured);
    acc.pendingToolCalls.set(captured.toolUseId, captured);
  }

  const usage: TokenUsage | undefined =
    turn.usage === undefined
      ? undefined
      : {
          inputTokens: turn.usage.inputTokens,
          outputTokens: turn.usage.outputTokens,
          totalTokens: turn.usage.inputTokens + turn.usage.outputTokens,
          cachedInputTokens: turn.usage.cachedInputTokens,
        };

  const ts = nowIso();
  acc.turns.push({
    index: acc.turn,
    ...(params.lookOnly === 'checked' && { lookOnly: true as const }),
    ...(turn.text ? { text: turn.text } : {}),
    textBytes: Buffer.byteLength(turn.text, 'utf8'),
    toolCalls,
    ...(usage ? { usage } : {}),
    startedAt: ts,
    endedAt: ts,
  });
  params.onProgress?.({ kind: 'assistant', turn: acc.turn });
}

// A model turn of the main agent: its first assistant message by API message id. A message with
// no id (an older producer) counts as a turn of its own.
function countModelTurn(acc: RunAccumulator, turn: FoldedAssistantTurn): void {
  if (turn.parentToolUseId !== undefined) return;
  if (turn.messageId !== undefined) {
    if (acc.modelTurnIds.has(turn.messageId)) return;
    acc.modelTurnIds.add(turn.messageId);
  }
  acc.modelTurns += 1;
}

// A tool step of the run's thread (04, "Watching a headless run"): every call the model makes —
// a native one (Read, Grep, Bash) and Rogo's in-process ones alike — by its `toolUseId`.
function toolStarted(
  params: RunParams,
  call: { toolUseId: string; name: string; input: Record<string, unknown> },
): void {
  if (params.onEvent === undefined) return;
  params.onEvent({
    kind: 'tool.started',
    actor: 'agent',
    refId: call.toolUseId,
    toolName: call.name,
    category: toolCategoryFor(call.name),
    label: toolLabelFor(call.name, call.input),
    input: call.input,
  });
}

// A tool step's end, told to the run's thread; returns how long the call took, for its line.
function toolEnded(
  acc: RunAccumulator,
  params: RunParams,
  result: { toolUseId: string; summary: string; isError: boolean },
): number | null {
  const startedAt = acc.toolStartedAt.get(result.toolUseId);
  acc.toolStartedAt.delete(result.toolUseId);
  const durationMs = startedAt === undefined ? null : Date.now() - startedAt;
  if (params.onEvent === undefined) return durationMs;
  params.onEvent({
    kind: 'tool.ended',
    actor: 'agent',
    refId: result.toolUseId,
    outcome: result.isError ? 'error' : 'ok',
    summary: result.summary.slice(0, 20_000),
    ...(durationMs !== null && { durationMs }),
  });
  return durationMs;
}

// A finished tool call's lines (run-logging 3.3): `harness.run.tool` at debug, and for the
// deliverable call `harness.run.submit` — info accepted, warn refused with the gate's words.
// The run's ids are the frame's.
function toolLines(
  acc: RunAccumulator,
  params: RunParams,
  lines: RunLineLogger,
  call: CapturedToolCall,
  result: { toolUseId: string; summary: string; isError: boolean },
  durationMs: number | null,
): void {
  const fields = acc.sessionId === '' ? {} : { sessionId: acc.sessionId };
  logToolEnded(lines, fields, {
    toolUseId: result.toolUseId,
    tool: call.name,
    inputBytes: inputBytesOf(call.input),
    failed: result.isError,
    durationMs,
    resultBytes: Buffer.byteLength(result.summary, 'utf8'),
  });
  if (params.submitTool === undefined || !isSubmitCall(call.name, params.submitTool)) return;
  acc.submitCount += 1;
  const carried = result.isError && acc.carriedRefusalsPending > 0;
  if (carried) acc.carriedRefusalsPending -= 1;
  acc.rejectedStreak = result.isError && !carried ? acc.rejectedStreak + 1 : 0;
  logSubmit(lines, fields, {
    submitTool: params.submitTool,
    accepted: !result.isError,
    rejectedStreak: acc.rejectedStreak,
    submits: acc.submitCount,
    result: result.summary,
  });
  // The deliverable call, refused again. A run that keeps sending a payload the gate refuses is
  // spending full model round-trips on nothing, and only this ends it — as `AcpHeadlessRunner`
  // ends it, on the same streak. Absent `maxRejectedSubmits`: no ceiling.
  if (params.maxRejectedSubmits !== undefined && acc.rejectedStreak >= params.maxRejectedSubmits) {
    capAtRejectedSubmits(acc, params, lines, fields);
  }
}

// The rejected-submit ceiling reached: the run ends `rejected_submits`, said once on the line every
// harness says a ceiling on (`harness.run.cap_reached`, the ACP runner's fields). The refusals'
// own words are on their `harness.run.submit` lines and the captured turns, where the engine's
// failure message reads them (`submitEvidenceOf`). `drain` stops the run.
function capAtRejectedSubmits(
  acc: RunAccumulator,
  params: RunParams,
  lines: RunLineLogger,
  fields: Record<string, unknown>,
): void {
  if (acc.capped) return;
  acc.capped = true;
  acc.stopReason = 'rejected_submits';
  lines.warn(
    {
      ...runFields(params),
      ...fields,
      cap: 'rejected_submits',
      turns: acc.modelTurns,
      maxTurns: params.maxTurns ?? null,
      rejectedSubmits: acc.rejectedStreak,
      maxRejectedSubmits: params.maxRejectedSubmits ?? null,
    },
    'harness.run.cap_reached',
  );
}

function applyResult(
  acc: RunAccumulator,
  result: FoldedResult,
  params: RunParams,
  logger: WarnLogger,
): void {
  // One `result` per turn. A single-prompt run has one; a run with follow-up turns
  // (streaming input) one per turn, whose usage, round-trips and duration are that
  // turn's own — so they are summed — while `total_cost_usd` is the query's running
  // total, so the latest is kept (the SDK's own `SDKResultMessage` docs).
  const inputTokens = acc.usage.inputTokens + result.usage.inputTokens;
  const outputTokens = acc.usage.outputTokens + result.usage.outputTokens;
  acc.usage = {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedInputTokens: (acc.usage.cachedInputTokens ?? 0) + result.usage.cachedInputTokens,
  };
  acc.totalCostUsd = result.totalCostUsd ?? 0;
  acc.numTurns = result.numTurns === undefined ? acc.turn : acc.numTurns + result.numTurns;
  acc.durationMs += result.durationMs ?? 0;
  params.onProgress?.({ kind: 'result', turn: acc.turn });

  // Stopped at the rejected-submit ceiling: the turn the stop interrupted reports what it spent,
  // and nothing else — its error (the interrupt's) is not the run's, and a turn that ended on its
  // own before the interrupt landed does not make the run `end_turn`.
  if (acc.capped) return;
  if (!result.isError) {
    acc.stopReason = 'end_turn';
    if (result.finalText) acc.finalText = result.finalText;
    return;
  }
  if (result.subtype === 'error_max_turns') {
    acc.stopReason = 'max_turns';
    logger.warn(
      { ...capFields(acc, params), cap: 'max_turns', maxTurns: params.maxTurns ?? null },
      'harness.run.cap_reached',
    );
    return;
  }
  // A budget cap is a cap, not a crash: the run stopped because it was told to.
  // Same soft-failure path as max_turns, kept nameable so the failure says
  // which ceiling was hit.
  if (result.subtype === 'error_max_budget_usd') {
    acc.stopReason = 'budget';
    logger.warn(
      {
        ...capFields(acc, params),
        cap: 'max_budget_usd',
        maxBudgetUsd: params.maxBudgetUsd ?? null,
      },
      'harness.run.cap_reached',
    );
    return;
  }
  // The result's own words — its `errors`, else the assistant's error text — kept on the line as
  // evidence: the thrown error names only the subtype (run-logging 3.3).
  const evidence = failureEvidence(
    result.errors.length > 0 ? result.errors.join('\n') : acc.assistantErrorText,
  );
  logger.warn(
    {
      ...runFields(params),
      ...(acc.sessionId !== '' && { sessionId: acc.sessionId }),
      subtype: result.subtype,
      ...(evidence !== undefined && { evidence }),
    },
    'claude.run.error',
  );
  throw new ClaudeCodeRunError(`Claude Code run failed: ${result.subtype ?? 'unknown'}`, {
    sessionId: acc.sessionId,
    numTurns: acc.numTurns,
    durationMs: acc.durationMs,
  });
}

// What every harness line of one run carries beyond the frame's ids (failure-logging-and-diagnosis
// 4.2; run-logging 3.2): the requested model, the purpose its identity names, the decision
// context's activity as these lines have always named it, and the activity's Temporal attempt
// (null outside one). The ids — the change request, the record, the step, the harness, the
// correlation — are the run's frame's (`runFrameOf`), written by the logger's mixin.
function runFields(params: RunParams): Record<string, unknown> {
  const decision = params.decisionContext;
  const identity = params.identity;
  return {
    model: params.model,
    ...(identity !== undefined && { purpose: identity.purpose }),
    ...(decision !== undefined && { activityType: decision.activityType }),
    attempt: params.attempt ?? null,
  };
}

// `harness.run.start`: the run's fields, and the caps it runs under.
function runStartFields(params: RunParams): Record<string, unknown> {
  return {
    ...runFields(params),
    promptBytes: Buffer.byteLength(params.prompt, 'utf8'),
    ...(params.effort !== undefined && { effort: params.effort }),
    ...(params.maxTurns !== undefined && { maxTurns: params.maxTurns }),
    ...(params.maxTurnsSetting !== undefined && { maxTurnsSetting: params.maxTurnsSetting }),
    ...(params.maxBudgetUsd !== undefined && { maxBudgetUsd: params.maxBudgetUsd }),
    ...(params.maxRejectedSubmits !== undefined && {
      maxRejectedSubmits: params.maxRejectedSubmits,
    }),
    ...(params.taskBudgetTokens !== undefined && { taskBudgetTokens: params.taskBudgetTokens }),
    ...(params.resume !== undefined && { resume: params.resume }),
    leased: params.leash !== undefined,
  };
}

// What the run had done when it ended, however it ended: `harness.run.end`'s body, and the
// context on a cancel or an error line.
function runEndFields(
  acc: RunAccumulator,
  params: RunParams,
  startedAt: number,
): Record<string, unknown> {
  const submits = submitEvidenceOf(acc.turns, params.submitTool ?? null);
  return {
    ...(acc.sessionId !== '' && { sessionId: acc.sessionId }),
    stopReason: acc.stopReason,
    turns: acc.numTurns > 0 ? acc.numTurns : acc.turn,
    submits: submits.attempts,
    rejectedSubmits: submits.rejected,
    costUsd: resultCost(acc),
    inputTokens: acc.usage.inputTokens,
    outputTokens: acc.usage.outputTokens,
    cachedInputTokens: acc.usage.cachedInputTokens ?? null,
    finalTextBytes: Buffer.byteLength(acc.finalText, 'utf8'),
    durationMs: Date.now() - startedAt,
  };
}

function capFields(acc: RunAccumulator, params: RunParams): Record<string, unknown> {
  return {
    ...runFields(params),
    ...(acc.sessionId !== '' && { sessionId: acc.sessionId }),
    turns: acc.numTurns,
    costUsd: resultCost(acc),
  };
}

// The drive's own cost, as `resultOf` reports it: unknown when the resumed session's saved total
// could not be read (run-logging 3.5).
function resultCost(acc: RunAccumulator): number | null {
  if (acc.baselineUnread) return null;
  const baseline = acc.baselineCostUsd;
  return baseline === null ? acc.totalCostUsd : Math.max(0, acc.totalCostUsd - baseline);
}

// The exit code or signal the SDK names in its process-failure message (sdk.mjs: "Claude Code
// process exited with code N", "… terminated by signal S"); nothing when it names neither.
function processExitOf(message: string): { exitCode?: number; signal?: string } {
  const code = /process exited with code (\d+)/.exec(message)?.[1];
  const signal = /terminated by signal (\w+)/.exec(message)?.[1];
  return {
    ...(code !== undefined && { exitCode: Number(code) }),
    ...(signal !== undefined && { signal }),
  };
}

// Test seam — fold a synthetic SDK message stream into captured turns + result
// fields, exactly as run() does, but with no SDK package or credentials.
export function foldSdkMessages(
  messages: SdkMessage[],
  params: RunParams,
  logger: WarnLogger,
): RunAccumulator {
  const acc = createAccumulator(params.model);
  // The seam's callers hear the fold's warnings only; the per-call lines are the run's.
  const lines: RunLineLogger = {
    warn: logger.warn.bind(logger),
    info: ignoreLine,
    debug: ignoreLine,
  };
  for (const message of messages) applyMessage(acc, message, params, logger, lines);
  return acc;
}

const ignoreLine: LogFn = () => {
  /* the test seam writes no per-call lines */
};

export type { SdkMessage } from './sdk.js';
