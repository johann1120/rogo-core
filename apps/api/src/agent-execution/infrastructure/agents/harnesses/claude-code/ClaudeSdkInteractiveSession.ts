// Concrete AgentSession over the Claude Agent SDK's `query()` in
// STREAMING-INPUT mode. Like ClaudeAgentSdkRunner, the SDK is reached ONLY
// through `./sdk.js` — `loadSdk()` defers the module load out of import time,
// so the unit suite runs without the SDK or any credentials present; only the
// production wiring constructs this adapter.
//
// ALL SDK types come from `./sdk.js`, which pins them to the real `sdk.d.ts`.
// Everything that crosses the port is a provider-agnostic SessionEvent.
//
// Two bridges make a single-shot generator API into a steerable session:
//
//   1. Streaming input — `query({ prompt: AsyncIterable<SDKUserMessage> })`.
//      We feed it an async queue that stays open for the life of the session,
//      and `sendUserMessage` enqueues onto that same queue. The queue's
//      lifetime IS the session's: while it is open the SDK waits for the next
//      turn, and ending it (close()) is what ends the conversation.
//
//   2. Interactive permissions — `options.canUseTool` is called by the SDK
//      before each tool run. We emit a `permission.requested` event and return
//      a Promise that stays pending until `answerPermission(toolUseId, …)`
//      resolves it with allow/deny. Pending promises are keyed by toolUseId.
//
// This is also the ONE place SDK messages become `SessionEvent`s
// (`_plans/agent-session` Phase A): every stream frame is mapped here, once,
// so the bridge, the log, and every viewer see one vocabulary and no SDK
// shape survives past this file.
//
// Credentials: the subscription, unless the session's use (`params.apiKeyUse`) is one
// `harnesses.claudeCode.apiKeyFor` lists while `harnesses.claudeCode.useApiKey` is on — then
// `ANTHROPIC_API_KEY` (`claudeCredential`, read once per open). A session on the key the API
// refuses for its credit balance, or for the key itself, turns the switch off.

import { randomUUID } from 'node:crypto';

import type { Span } from '@opentelemetry/api';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { liveEstimatedUsdOf } from '../../../../../models/core/domain/usage-summary.js';
import {
  injectTraceContextIntoEnv,
  recordInteractiveTurn,
  startInteractiveAgentSpan,
} from '../../../../../platform/infrastructure/otel/genai.js';
import { describeFailure } from '../../../../../shared/core/domain/describe-failure.js';
import {
  toolCategoryFor,
  toolLabelFor,
} from '../../../../core/agent-sessions/session-event-envelope.js';
import type {
  AgentSession,
  AgentSessionParams,
  AgentSessionResult,
  IAgentSessionRunner,
  OwnerAnswer,
  OwnerAnswerItem,
  SessionCloseCause,
  SessionEventBody,
  SessionToolServer,
} from '../../../../core/ports/AgentSessionRunner.port.js';
import { StderrTail } from '../stderr-tail.js';
import { AsyncQueue } from './async-queue.js';
import { claudeSavedCost } from './cost-state.js';
import { leashedClaudeSpawn } from './leashed-spawn.js';
import type {
  SdkCanUseToolOptions,
  SdkMessage,
  SdkModule,
  SdkPermissionResult,
  SdkQueryHandle,
  SdkSessionSettings,
  SdkUserMessage,
} from './sdk.js';
import {
  assertClaudeSubscription,
  buildSubprocessEnv,
  type ClaudeCredential,
  claudeConfigDir,
  claudeCredential,
  isCreditBalanceLow,
  loadSdk,
  logClaudeCredential,
  type SubagentCaps,
  subagentCaps,
  turnOffClaudeApiKey,
} from './sdk.js';
import type { FoldedAssistantTurn, FoldedResult, FoldedToolResult } from './sdk-fold.js';
import { foldSdkMessage } from './sdk-fold.js';
import type { ToolHostBindings } from './sdk-tool-host.js';
import { buildSdkMcpServers } from './sdk-tool-host.js';
import { claudeToolResultsDir, claudeTranscriptFiles } from './transcript-files.js';

// ---------------------------------------------------------------------------

export class ClaudeSdkInteractiveSession implements AgentSession {
  public readonly id: string;

  private readonly events_ = new AsyncQueue<SessionEventBody>();
  // The terminal `session.status` is emitted exactly once — by close() or by
  // the drain loop finishing, whichever gets there first.
  private sessionEndEmitted = false;
  // The `refId` of the assistant message currently streaming, so its deltas
  // and its final folded text share one identity in the projection.
  private streamingTextRefId: string | undefined;
  // refId → the questions payload of a live `agent.questions` batch, so an
  // answer can re-emit the SAME card with an updated status instead of
  // pushing a second row.
  private readonly questionBatches = new Map<string, Record<string, unknown>[]>();
  // toolUseId → when `tool.started` was emitted, for `tool.ended.durationMs`.
  private readonly toolStartedAt = new Map<string, number>();
  // What the session is blocked on right now, keyed by refId. Emitted on
  // `session.status` so a viewer joining late renders the pending card
  // straight from the log instead of re-deriving "is a question still open"
  // from the whole history.
  private readonly waitingOn = new Map<
    string,
    { kind: 'question' | 'permission' | 'approval'; refId: string }
  >();
  private readonly inbound = new AsyncQueue<SdkUserMessage>();
  // Who sent each queued message (12, A3): told to `params.onMessageConsumed` when the SDK pulls
  // that message from `inbound` — the turn it starts (or the steer it lands as) is theirs.
  private readonly senders = new WeakMap<SdkUserMessage, string>();
  private readonly abort = new AbortController();
  // Keeps the ORIGINAL tool input beside the resolver: an allow must echo it
  // back as updatedInput (the SDK replaces the input with that field).
  private readonly pendingPermissions = new Map<
    string,
    { resolve: (result: SdkPermissionResult) => void; input: Record<string, unknown> }
  >();
  // Pending ask_owner-style waits, keyed by callId. Answers accumulate across
  // partial deliveries; the promise resolves when every expected question id
  // is covered — the mirror of pendingPermissions for session tools.
  private readonly pendingOwnerAnswers = new Map<
    string,
    {
      resolve: (answer: OwnerAnswer) => void;
      expected: Set<string>;
      answers: Map<string, OwnerAnswerItem>;
    }
  >();
  private query?: SdkQueryHandle;
  private providerSessionId = '';
  private closed = false;
  // The credential this session runs on (`start`), and whether a refusal of the key already
  // turned the switch off (once per session).
  private credential: ClaudeCredential = 'subscription';
  private keyTurnedOff = false;
  // The CLI's last stderr lines (failure-logging-and-diagnosis 4.1): what a session that died says
  // on its error line.
  private readonly stderr = new StderrTail();
  // I1 — the long-lived gen_ai `invoke_agent` span for this interactive session.
  private agentSpan: Span | undefined;
  // The most recent terminal result (success or error subtype) — carried out
  // through onClosed() so the orchestrator can persist it (§3.2/§8.1). Derived
  // ONLY from `result` messages, never from a thrown stream error: the SDK
  // throws AFTER yielding an error result (spike-verified).
  private lastResult: AgentSessionResult | undefined;

  // Resolves once the session is terminal (turn loop ended OR close() called).
  // Resolved exactly once via settleClosed(); onClosed() returns this promise.
  private resolveClosed!: (cause: SessionCloseCause) => void;
  private readonly closed_ = new Promise<SessionCloseCause>((resolve) => {
    this.resolveClosed = resolve;
  });
  private closedSettled = false;

  // Resolves with the provider session id on the `session.status` 'started'
  // event (null if the session closes first) — the orchestrator persists it
  // for resume (§9).
  private resolveInitialized!: (id: string | null) => void;
  private readonly initialized_ = new Promise<string | null>((resolve) => {
    this.resolveInitialized = resolve;
  });
  private initializedSettled = false;

  constructor(
    id: string,
    private readonly params: AgentSessionParams,
    private readonly logger: Logger,
    // What the runner settled before the spawn (_plans/mvp-rework/01-session-resume.md,
    // Decisions 2 and 4): the id a FRESH session takes (chosen here, so the anchor is written
    // before the subprocess exists), and the transcript's saved total a resumed session's
    // cumulative cost carries on from.
    private readonly drive: { sessionId?: string; baselineCostUsd: number } = {
      baselineCostUsd: 0,
    },
  ) {
    this.id = id;
  }

  // The session's `additionalDirectories`. Under read confinement, the session's own tool-results
  // folder joins them (_plans/cr-assist-tool-limits.md, 1.2): a result over Claude Code's inline
  // cap is saved there, and a confined Read refused it. The id is settled before the spawn — a
  // fresh session's or a fork's chosen by the runner, a resumed one's its own — and a fork also
  // reads the folder of the session it copied, whose transcript names those files. Never the whole
  // config or project folder.
  private readableDirectories(): string[] | undefined {
    const given = this.params.additionalDirectories;
    if (this.params.confineReads !== true) return given;
    const sessions = [this.drive.sessionId, this.params.resume].filter(
      (id): id is string => id !== undefined && id !== '',
    );
    const own = sessions.flatMap((sessionId) => {
      const dir = claudeToolResultsDir(claudeConfigDir(), this.params.cwd, sessionId);
      return dir === null ? [] : [dir];
    });
    if (own.length === 0) return given;
    return [...new Set([...(given ?? []), ...own])];
  }

  // Boots the SDK query and starts draining its messages into the event queue.
  // Called once by the runner immediately after construction, with the fan-out caps it read for
  // this session and the credential it picked (_plans/claude-api-key-per-use.md: the key only for
  // a use `harnesses.claudeCode.apiKeyFor` lists, while the switch is on).
  start(sdk: SdkModule, caps: SubagentCaps, credential: ClaudeCredential = 'subscription'): void {
    const systemPrompt = this.params.systemPromptAppend
      ? { type: 'preset', preset: 'claude_code', append: this.params.systemPromptAppend }
      : { type: 'preset', preset: 'claude_code' };

    // Claude runs on the operator's subscription only (llm-provider-design
    // D13); any other declared mode fails loud here, never picks one.
    assertClaudeSubscription(this.params.authMode);
    this.credential = credential;
    const env = buildSubprocessEnv(caps, credential);
    // I1 — open the session's invoke_agent span and propagate the active W3C
    // trace context (if any) into the subprocess.
    this.agentSpan = startInteractiveAgentSpan({
      model: this.params.model,
      ...(this.params.correlationId !== undefined && { correlationId: this.params.correlationId }),
    });
    injectTraceContextIntoEnv(env);

    // Seed the inbound stream with the initial user turn before query() drains.
    this.inbound.push(this.toUserMessage(this.params.initialPrompt));

    this.query = sdk.query({
      prompt: this.pulledWithSenders(this.inbound),
      options: {
        cwd: this.params.cwd,
        model: this.params.model,
        permissionMode: this.params.permissionMode,
        ...(this.params.tools && { tools: this.params.tools }),
        ...(this.params.allowedTools && { allowedTools: this.params.allowedTools }),
        ...(this.params.disallowedTools && { disallowedTools: this.params.disallowedTools }),
        ...(this.readableDirectories() !== undefined && {
          additionalDirectories: this.readableDirectories(),
        }),
        // Read confinement (_plans/chats-read-code.md, 1.7): Read/Grep/Glob/LSP refused outside
        // `cwd` plus `additionalDirectories`, before `allowedTools`, `canUseTool` and bypass mode.
        // Absent unless asked for, so every other session's options stay as they were.
        ...(this.params.confineReads === true && {
          settings: {
            permissions: { blockReadsOutsideWorkingDirectories: true },
          } satisfies SdkSessionSettings,
        }),
        // Session tools / gates / caps / resume (request-intake §3.1).
        // The session's own tools and its Rogo toolsets, one server each (11-rogo-toolsets, R4).
        ...(this.toolServers().length > 0 && {
          mcpServers: buildSdkMcpServers(sdk, this.toolServers(), this.toolHostBindings()),
        }),
        ...(this.params.maxTurns !== undefined && { maxTurns: this.params.maxTurns }),
        ...(this.params.maxBudgetUsd !== undefined && { maxBudgetUsd: this.params.maxBudgetUsd }),
        // How hard the model thinks, from the session's execution profile
        // (execution-profiles Phase 3) — the same SDK option the headless
        // runner sets, so one vocabulary reaches Claude through both ports.
        // Set once at open() and never changed: effort is a top-level option,
        // so moving it mid-conversation invalidates the prompt cache, and an
        // interactive session is exactly the long conversation that cache is
        // for. Omitted when the profile names none, so the SDK's own default
        // stands rather than a number we invented.
        ...(this.params.effort !== undefined && { effort: this.params.effort }),
        ...(this.params.resume !== undefined && { resume: this.params.resume }),
        // A fork (04-join-any-session, "Ask a copy"): the resumed transcript copied to the new
        // `sessionId`, the original untouched (sdk.d.ts:1645,2026-2029).
        ...(this.params.resume !== undefined &&
          this.params.forkSession === true && { forkSession: true }),
        ...(this.drive.sessionId !== undefined && { sessionId: this.drive.sessionId }),
        // Under the session lease, the CLI runs in a process group its leash kills when the
        // lease can no longer be proven (Decision 1, layer 2).
        // The CLI's stderr: each line at debug, the last ones kept for the session's error line
        // (4.1). Under the lease the leash drains it (whole lines); otherwise the SDK hands it here.
        ...(this.params.leash === undefined
          ? {
              stderr: (data: string) => {
                this.onStderr(data);
              },
            }
          : {
              spawnClaudeCodeProcess: leashedClaudeSpawn(
                this.params.leash,
                (line) => {
                  this.onStderr(`${line}\n`);
                },
                (code, signal) => {
                  this.processExited(code, signal);
                },
              ),
            }),
        // Rogo used to provision `.claude/commands/rogo-verdict.md` into every
        // CR worktree (today the `/rogo-verdict` skill goes into DEV worktrees
        // only) — a way for a person in their own editor to report back. Loading
        // project settings put that command in front of the SERVER-hosted
        // model too, and it reads as an instruction: write a verdict file,
        // `git push` it to the CR branch. A read-only design_triage did
        // exactly that, the reconciler saw the pushed branch, and the agent
        // resolved its own human ticket with a verdict nobody gave.
        //
        // A structured contract is the TOTAL instruction set for its activity
        // — its submit tool is the only deliverable — so it loads no setting
        // sources. Prose activities keep ['project']: a developer agent still
        // wants the repo's CLAUDE.md.
        settingSources: this.params.settingSources ?? ['project'],
        includePartialMessages: true,
        systemPrompt,
        abortController: this.abort,
        canUseTool: (
          toolName: string,
          input: Record<string, unknown>,
          opts: SdkCanUseToolOptions,
        ): Promise<SdkPermissionResult> => this.handlePermission(toolName, input, opts),
        env,
      },
    });

    void this.drain(this.query);
  }

  events(): AsyncIterable<SessionEventBody> {
    return this.events_;
  }

  // Push onto `inbound` — the SAME queue handed to `sdk.query({ prompt })` at
  // open, which stays open until close(). One path, whether the query exists
  // yet or not.
  //
  // This used to call `query.streamInput(asyncOnce(msg))` once the query was
  // up. `asyncOnce` yields one message and then COMPLETES, and the SDK reads a
  // completed input stream as end-of-input: it finished the turn and closed
  // the query. So every owner message was the session's last — reply, then
  // dead. The log showed it plainly, an `agent_session.bridge.relay_terminal`
  // four seconds after each `client_message`.
  sendUserMessage(
    text: string,
    priority?: 'now' | 'next',
    meta?: { readonly by?: string },
  ): Promise<void> {
    if (this.closed) return Promise.resolve();
    const message = this.toUserMessage(text, priority);
    if (meta?.by !== undefined) this.senders.set(message, meta.by);
    this.inbound.push(message);
    return Promise.resolve();
  }

  // `inbound` as the SDK reads it: each message it pulls tells its sender, if it carries one.
  private pulledWithSenders(source: AsyncIterable<SdkUserMessage>): AsyncIterable<SdkUserMessage> {
    const senders = this.senders;
    const consumed = (by: string): void => {
      this.params.onMessageConsumed?.(by);
    };
    return {
      [Symbol.asyncIterator]: () => {
        const it = source[Symbol.asyncIterator]();
        return {
          next: async () => {
            const result = await it.next();
            if (result.done !== true) {
              const by = senders.get(result.value);
              if (by !== undefined) {
                senders.delete(result.value);
                consumed(by);
              }
            }
            return result;
          },
        };
      },
    };
  }

  answerPermission(toolUseId: string, decision: 'allow' | 'deny', message?: string): Promise<void> {
    const pending = this.pendingPermissions.get(toolUseId);
    if (!pending) return Promise.resolve();
    this.pendingPermissions.delete(toolUseId);
    this.emit({
      kind: 'permission.decided',
      actor: 'agent',
      refId: toolUseId,
      decision,
      ...(message !== undefined && { message }),
    });
    this.stopWaiting(toolUseId);
    if (decision === 'allow') {
      // Pass the ORIGINAL input through — updatedInput REPLACES the tool
      // input, so `{}` here would run the approved tool with empty args.
      pending.resolve({ behavior: 'allow', updatedInput: pending.input });
    } else {
      pending.resolve({ behavior: 'deny', message: message ?? 'Denied by user.' });
    }
    return Promise.resolve();
  }

  // Deliver owner answers for a pending session-tool call. Partial batches
  // accumulate (last write per questionId wins); the blocked tool handler
  // resolves once every expected question id is covered.
  answerOwnerQuestion(callId: string, answers: OwnerAnswerItem[]): Promise<void> {
    if (this.closed) return Promise.resolve();
    const pending = this.pendingOwnerAnswers.get(callId);
    if (!pending) return Promise.resolve();
    let accepted = false;
    for (const answer of answers) {
      // FIRST answer wins. Two windows can have the same card open; the
      // second arrival must not quietly overwrite what the owner already
      // committed to in the first. The re-emitted batch below is what makes
      // the losing window re-render as answered rather than sit there.
      if (pending.expected.has(answer.questionId) && !pending.answers.has(answer.questionId)) {
        pending.answers.set(answer.questionId, answer);
        accepted = true;
      }
    }
    const complete = pending.answers.size >= pending.expected.size;
    // ONE card, re-emitted with a new status — not a second row per answer.
    // Every viewer advances because the projection merges on refId (§5.1).
    if (accepted) {
      this.emitQuestionBatch(callId, complete ? 'answered' : 'partially_answered');
    }
    if (complete) {
      this.pendingOwnerAnswers.delete(callId);
      this.questionBatches.delete(callId);
      pending.resolve({ pending: false, answers: [...pending.answers.values()] });
    }
    return Promise.resolve();
  }

  async interrupt(): Promise<void> {
    if (this.query) {
      await this.query.interrupt();
    }
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    // Deny any outstanding permission prompts so the SDK isn't left hanging.
    for (const [, pending] of this.pendingPermissions) {
      pending.resolve({ behavior: 'deny', message: 'Session closed.' });
    }
    this.pendingPermissions.clear();
    // Resolve parked owner-answer waits as PENDING, naming the ids still
    // unanswered — an aborted ask must never wedge its handler, and the model
    // re-asks after a resume (§10; code-harness-architecture DD9).
    for (const [, pending] of this.pendingOwnerAnswers) {
      pending.resolve({
        pending: true,
        questionIds: [...pending.expected].filter((id) => !pending.answers.has(id)),
      });
    }
    this.pendingOwnerAnswers.clear();
    this.abort.abort();
    this.inbound.end();
    this.emitSessionEnd('ended');
    this.events_.end();
    // close() = cancel / idle reclaim — NOT a dead conversation (§3.2). If the
    // turn loop already settled 'terminal', settleClosed is a no-op.
    this.settleClosed({ cause: 'cancelled' });
    return Promise.resolve();
  }

  onClosed(): Promise<SessionCloseCause> {
    return this.closed_;
  }

  initialized(): Promise<string | null> {
    return this.initialized_;
  }

  // ---- internals --------------------------------------------------------

  // The single exit onto the event stream. A session emits BODIES — what
  // happened; the bridge stamps the transcript envelope (id / turnId / ts)
  // and the log stamps seq / ticketId.
  private emit(body: SessionEventBody): void {
    this.events_.push(body);
  }

  // Re-emit a live question batch under its own refId with a new status. The
  // projection merges on refId, so this updates the card in place.
  private emitQuestionBatch(
    refId: string,
    status: 'asked' | 'partially_answered' | 'answered' | 'dismissed',
  ): void {
    const questions = this.questionBatches.get(refId);
    if (questions === undefined) return;
    this.emit({ kind: 'agent.questions', actor: 'agent', refId, questions, status });
    if (status === 'answered' || status === 'dismissed') this.stopWaiting(refId);
  }

  // ── What the owner is being waited on ──────────────────────────────────
  // Every change emits a fresh `session.status`, so the CURRENT waitingOn set
  // is always the latest status event — no client ever has to replay the
  // whole log to know whether a card is still open.
  private beginWaiting(item: {
    kind: 'question' | 'permission' | 'approval';
    refId: string;
  }): void {
    this.waitingOn.set(item.refId, item);
    this.emitWaitingStatus();
  }

  private stopWaiting(refId: string): void {
    if (!this.waitingOn.delete(refId)) return;
    this.emitWaitingStatus();
  }

  private emitWaitingStatus(): void {
    const waiting = [...this.waitingOn.values()];
    this.emit(
      waiting.length === 0
        ? { kind: 'session.status', actor: 'system', status: 'thinking' }
        : { kind: 'session.status', actor: 'system', status: 'waiting_owner', waitingOn: waiting },
    );
  }

  // Resolve the terminal promise exactly once (close() or the drain finally).
  private settleClosed(cause: SessionCloseCause): void {
    if (this.closedSettled) return;
    this.closedSettled = true;
    // A session that dies before init resolves initialized() with null.
    this.settleInitialized(null);
    // I1 — close the session's invoke_agent span exactly once.
    this.agentSpan?.end();
    this.agentSpan = undefined;
    this.resolveClosed(cause);
  }

  private settleInitialized(id: string | null): void {
    if (this.initializedSettled) return;
    this.initializedSettled = true;
    this.resolveInitialized(id);
  }

  // `priority` is the steer-vs-queue control the SDK exposes: 'now' takes the
  // turn at the next tool boundary, 'next' waits for the current one to end.
  // Omitted entirely when the owner did not choose — the SDK's own default is
  // the right one, and sending a value we invented would be a silent policy.
  private toUserMessage(text: string, priority?: 'now' | 'next'): SdkUserMessage {
    return {
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: this.providerSessionId,
      ...(priority !== undefined && { priority }),
    };
  }

  private handlePermission(
    toolName: string,
    input: Record<string, unknown>,
    opts: SdkCanUseToolOptions,
  ): Promise<SdkPermissionResult> {
    const toolUseId = opts.toolUseID;
    // The Ask boundary explicitly opts out of directory denials and per-tool permission cards.
    // All other sessions keep the existing hard denials, including bypass-mode activities.
    if (this.params.askAccess === 'full') {
      this.logger.info(
        { ...this.lineContext(), toolUseId, name: toolName, access: 'full' },
        'agent_session.permission_allowed_by_access',
      );
      this.emit({
        kind: 'permission.decided',
        actor: 'agent',
        refId: toolUseId,
        decision: 'allow',
        isAutomatic: true,
      });
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }

    // Supplying `canUseTool` makes this callback the LAST word — the SDK
    // routes the call here instead of applying allowedTools/disallowedTools
    // itself. So a session that declared `disallowedTools: ['Bash', …]` did
    // not block Bash at all; it turned a hard deny into a question for the
    // human, once per call. A read-only design triage asked "Allow Bash?"
    // over and over while trying to git-push a verdict file it was never
    // permitted to write. The lists have to be honoured here or they mean
    // nothing.
    if (this.params.disallowedTools?.includes(toolName)) {
      this.logger.info(
        { correlationId: this.params.correlationId, toolUseId, name: toolName },
        'agent_session.permission_denied_by_policy',
      );
      const message =
        `${toolName} is not available in this activity. Use the tools this ` +
        `activity provides — its submit tool is the deliverable.`;
      // Policy decided, not a human — recorded so the transcript shows WHY a
      // tool never ran, without an owner ever seeing a card.
      this.emit({
        kind: 'permission.decided',
        actor: 'agent',
        refId: toolUseId,
        decision: 'deny',
        message,
        isAutomatic: true,
      });
      return Promise.resolve({ behavior: 'deny', message });
    }
    // A call reaching outside the allowed directories (a Bash command on an outside path — the
    // read fence does not cover Bash) arrives as an ask carrying `blockedPath`. Denied whatever
    // `allowedTools` says: allowing it by name would read past the confinement (1.7).
    if (opts.blockedPath !== undefined) {
      this.logger.info(
        {
          correlationId: this.params.correlationId,
          toolUseId,
          name: toolName,
          blockedPath: opts.blockedPath,
          ...(opts.decisionReason !== undefined && { decisionReason: opts.decisionReason }),
        },
        'agent_session.permission_denied_outside_directories',
      );
      const message =
        `${toolName} reaches outside the folders this session may use (${opts.blockedPath}). ` +
        `Work inside the working directory and the folders it was given.`;
      this.emit({
        kind: 'permission.decided',
        actor: 'agent',
        refId: toolUseId,
        decision: 'deny',
        message,
        isAutomatic: true,
      });
      return Promise.resolve({ behavior: 'deny', message });
    }
    const bashRule = bashPatternDecision(toolName, input, this.params.allowedTools ?? []);
    if (bashRule !== null) {
      const message = bashRule ? undefined : 'Only read-only git commands are available here.';
      this.emit({
        kind: 'permission.decided',
        actor: 'agent',
        refId: toolUseId,
        decision: bashRule ? 'allow' : 'deny',
        ...(message !== undefined && { message }),
        isAutomatic: true,
      });
      return Promise.resolve(
        bashRule
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: message ?? '' },
      );
    }
    if (this.params.allowedTools?.includes(toolName)) {
      this.emit({
        kind: 'permission.decided',
        actor: 'agent',
        refId: toolUseId,
        decision: 'allow',
        isAutomatic: true,
      });
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }

    // A2 — name + id only (tool inputs are deferred to B3's flight recorder).
    this.logger.info(
      { correlationId: this.params.correlationId, toolUseId, name: toolName },
      'agent_session.permission_request',
    );
    this.emit({
      kind: 'permission.requested',
      actor: 'agent',
      refId: toolUseId,
      toolName,
      input,
      status: 'pending',
    });
    this.beginWaiting({ kind: 'permission', refId: toolUseId });
    return new Promise<SdkPermissionResult>((resolve) => {
      this.pendingPermissions.set(toolUseId, { resolve, input });
    });
  }

  // Host-specific half of the shared SDK tool host (sdk-tool-host.ts): events
  // land on this session's single-consumer stream, and owner asks park on the
  // pending-answer map until the UI delivers.
  // Every tool server this session hosts: its own tools, then its Rogo toolsets.
  private toolServers(): SessionToolServer[] {
    return [
      ...(this.params.sessionTools === undefined ? [] : [this.params.sessionTools]),
      ...(this.params.toolsets ?? []),
    ];
  }

  private toolHostBindings(): ToolHostBindings {
    return {
      onGateDefect: (error) => {
        const result: AgentSessionResult = {
          finalText: error.message,
          sessionId: this.providerSessionId,
          stopReason: 'gate_defect',
          resultSubtype: 'error_gate_defect',
        };
        this.lastResult = result;
        this.emit({ kind: 'system.note', actor: 'system', level: 'error', text: error.message });
        this.settleClosed({ cause: 'terminal', result });
        void this.close();
      },
      ...(this.params.ticketId !== undefined && { ticketId: this.params.ticketId }),
      ...(this.params.correlationId !== undefined && { correlationId: this.params.correlationId }),
      emitEvent: (event: SessionEventBody): void => {
        this.emit(event);
        // `agent.questions` is cached so an answer can re-emit the SAME card,
        // and it is what the session is now blocked on.
        if (event.kind === 'agent.questions' && event.status === 'asked') {
          this.questionBatches.set(event.refId, event.questions);
          this.beginWaiting({ kind: 'question', refId: event.refId });
        }
      },
      awaitOwnerAnswer: (id: string, questionIds: string[]): Promise<OwnerAnswer> =>
        this.awaitOwnerAnswer(id, questionIds),
      // An act's card (11-rogo-toolsets, A2): waited on like a question, until the tool returns.
      beginWaiting: (item) => {
        this.beginWaiting(item);
        return () => {
          this.stopWaiting(item.refId);
        };
      },
    };
  }

  private awaitOwnerAnswer(callId: string, questionIds: string[]): Promise<OwnerAnswer> {
    if (questionIds.length === 0) return Promise.resolve({ pending: false, answers: [] });
    if (this.closed) return Promise.resolve({ pending: true, questionIds });
    return new Promise<OwnerAnswer>((resolve) => {
      this.pendingOwnerAnswers.set(callId, {
        resolve,
        expected: new Set(questionIds),
        answers: new Map(),
      });
    });
  }

  private async drain(query: SdkQueryHandle): Promise<void> {
    try {
      this.emit({ kind: 'session.status', actor: 'system', status: 'thinking' });
      for await (const message of query) {
        this.applyMessage(message);
      }
    } catch (error) {
      if (!this.closed) {
        const reason = errorMessage(error);
        this.keyRefused(undefined, reason);
        this.emitSessionEnd('error', reason);
        const stderrTail = this.stderr.text();
        this.logger.warn(
          {
            ...this.lineContext(),
            err: error,
            failure: describeFailure(error),
            ...(stderrTail !== '' && { stderrTail }),
          },
          'interactive.session.error',
        );
      }
    } finally {
      // The stream is done, so the conversation really is over — THIS is the
      // terminal, not the per-turn `result` above.
      this.emitSessionEnd('ended');
      this.events_.end();
      // The turn loop ended on its own — mark the session terminal so the
      // orchestrator drops it from the registry even without an explicit
      // close, carrying the last provider result (if any) for persistence.
      // If close() already settled 'cancelled', this is a no-op.
      this.settleClosed({
        cause: 'terminal',
        ...(this.lastResult !== undefined && { result: this.lastResult }),
      });
    }
  }

  // The interactive half of the ONE fold (`sdk-fold.ts`): what a live session
  // EMITS for each thing the stream said. No message shapes here — the fold
  // reads those once, for this host and the headless runner alike.
  private applyMessage(message: SdkMessage): void {
    foldSdkMessage(message, {
      onInit: (init) => {
        this.applyInit(init.sessionId);
      },
      onTextDelta: (delta) => {
        this.applyTextDelta(delta.text);
      },
      onAssistant: (turn) => {
        this.keyRefused(turn.error, turn.text);
        this.applyAssistant(turn);
      },
      onToolResults: (results) => {
        this.applyToolResults(results);
      },
      onToolProgress: (progress) => {
        this.applyToolProgress(progress);
      },
      onToolRunSummary: (summary) => {
        this.applyToolRunSummary(summary);
      },
      onResult: (result) => {
        if (result.isError) this.keyRefused(undefined, result.finalText, ...result.errors);
        this.applyResult(result);
      },
    });
  }

  // A session on the API key refused for its credit balance, or with the key refused, turns
  // `harnesses.claudeCode.useApiKey` off (`system`) — the same two cases as the headless runner —
  // so the next session opens on the subscription. This one ends as a failed session does.
  private keyRefused(error: string | undefined, ...texts: readonly (string | undefined)[]): void {
    if (this.credential !== 'api_key' || this.keyTurnedOff) return;
    const creditLow = error === 'billing_error' || isCreditBalanceLow(...texts);
    if (!creditLow && error !== 'authentication_failed') return;
    this.keyTurnedOff = true;
    const reason = creditLow ? 'credit_balance_low' : 'key_refused';
    turnOffClaudeApiKey().then(
      () => {
        this.logger.warn({ ...this.lineContext(), reason }, 'claude.api_key.turned_off');
      },
      (turnOffError: unknown) => {
        this.logger.error(
          { ...this.lineContext(), err: turnOffError },
          'claude.api_key.turn_off_failed',
        );
      },
    );
  }

  private applyInit(providerSessionId: string): void {
    this.providerSessionId = providerSessionId;
    this.settleInitialized(this.providerSessionId === '' ? null : this.providerSessionId);
    this.emit({
      kind: 'session.status',
      actor: 'system',
      status: 'started',
      providerSessionId: this.providerSessionId,
    });
  }

  // Deltas are wire-only. They share the refId of the `agent.text` that will
  // fold them, so a viewer that joins mid-stream and one that replays the log
  // converge on the same single message.
  private applyTextDelta(text: string): void {
    this.streamingTextRefId ??= randomUUID();
    this.emit({
      kind: 'agent.text.delta',
      actor: 'agent',
      refId: this.streamingTextRefId,
      delta: text,
      transient: true,
    });
  }

  private applyToolProgress(progress: { toolUseId: string; elapsedSeconds?: number }): void {
    this.emit({
      kind: 'tool.progress',
      actor: 'agent',
      refId: progress.toolUseId,
      elapsedMs: Math.round((progress.elapsedSeconds ?? 0) * 1000),
      transient: true,
    });
  }

  // The model's own receipt for a run of tool calls — the WorkReceipt line.
  // Previously dropped on the floor.
  private applyToolRunSummary(summary: { text: string; toolRefIds: string[] }): void {
    this.emit({
      kind: 'tool.run.summary',
      actor: 'agent',
      summary: summary.text,
      toolRefIds: summary.toolRefIds,
    });
  }

  private applyAssistant(turn: FoldedAssistantTurn): void {
    if (turn.text) {
      // Fold the streamed deltas: same refId, `state: 'done'`, so the
      // projection replaces the accumulating text with the authoritative one.
      const refId = this.streamingTextRefId ?? randomUUID();
      this.streamingTextRefId = undefined;
      this.emit({ kind: 'agent.text', actor: 'agent', refId, text: turn.text, state: 'done' });
    }
    for (const call of turn.toolCalls) {
      // A2 — name + id only (tool inputs are deferred to B3's flight recorder).
      this.logger.info(
        { ...this.lineContext(), toolUseId: call.toolUseId, name: call.name },
        'agent_session.tool_use',
      );
      this.toolStartedAt.set(call.toolUseId, Date.now());
      this.emit({
        kind: 'tool.started',
        actor: 'agent',
        refId: call.toolUseId,
        toolName: call.name,
        category: toolCategoryFor(call.name),
        label: toolLabelFor(call.name, call.input),
        input: call.input,
      });
    }
    // I1 — one gen_ai `chat` span per assistant turn (with token usage), tools
    // nested beneath it, under the session's invoke_agent span.
    if (this.agentSpan) {
      recordInteractiveTurn(
        this.agentSpan,
        this.params.model,
        turn.usage,
        turn.toolCalls.map((call) => call.name),
      );
    }
  }

  private applyToolResults(results: FoldedToolResult[]): void {
    for (const result of results) {
      const startedAt = this.toolStartedAt.get(result.toolUseId);
      this.toolStartedAt.delete(result.toolUseId);
      this.emit({
        kind: 'tool.ended',
        actor: 'agent',
        refId: result.toolUseId,
        outcome: result.isError ? 'error' : 'ok',
        summary: result.summary,
        ...(startedAt !== undefined && { durationMs: Date.now() - startedAt }),
      });
    }
  }

  private applyResult(folded: FoldedResult): void {
    // Only a SUCCESS result carries `finalText`; an error result (a blown turn
    // or budget cap, a mid-execution failure) carries `errors` and no result.
    // Both are carried out via onClosed() so the orchestrator persists them
    // (§8.1), but an error surfaces as a terminal `error`, never a clean `done`.
    const result: AgentSessionResult = {
      finalText: folded.finalText,
      sessionId: folded.sessionId === '' ? this.providerSessionId : folded.sessionId,
      usage: {
        inputTokens: folded.usage.inputTokens,
        outputTokens: folded.usage.outputTokens,
        totalTokens: folded.usage.inputTokens + folded.usage.outputTokens,
        cachedInputTokens: folded.usage.cachedInputTokens,
      },
      // The SDK's total is CUMULATIVE across a resumed transcript, on a success and a cap end
      // alike (spike 2026-10-18): the drive's own is the total less what the transcript had
      // saved when it resumed, and the total rides beside it for the anchor (Decision 4).
      ...(folded.totalCostUsd !== undefined && this.costFields(folded.totalCostUsd)),
      ...(folded.stopReason !== undefined && { stopReason: folded.stopReason }),
      ...(folded.subtype !== undefined && { resultSubtype: folded.subtype }),
    };
    this.lastResult = result;
    if (folded.isError) {
      // A turn that ended on an error — a cap, a mid-execution failure — leaves the session live,
      // so nothing else logs it (4.3).
      this.logger.warn(
        {
          ...this.lineContext(),
          subtype: folded.subtype ?? null,
          errors: folded.errors.slice(0, 5).map((text) => text.slice(0, 1024)),
        },
        'interactive.turn.error',
      );
      this.emitTurnEnd(
        result,
        folded.errors.length > 0 ? folded.errors.join('\n') : (folded.subtype ?? 'error'),
      );
      return;
    }
    this.emitTurnEnd(result);
  }

  // What every failure line of this session carries (4.3): which session, of which ticket, on
  // which model, under which correlation.
  private lineContext(): Record<string, unknown> {
    return {
      harness: 'claude_code',
      ...(this.params.askAccess !== undefined && { access: this.params.askAccess }),
      model: this.params.model,
      sessionId: this.id,
      ...(this.providerSessionId !== '' && { providerSessionId: this.providerSessionId }),
      ...(this.params.ticketId !== undefined && { ticketId: this.params.ticketId }),
      ...(this.params.correlationId !== undefined && { correlationId: this.params.correlationId }),
    };
  }

  private onStderr(data: string): void {
    this.stderr.write(data);
    this.logger.debug({ correlationId: this.params.correlationId, line: data }, 'claude.stderr');
  }

  // The leased CLI's exit (4.1): a clean exit at debug, a non-zero code or a signal at warn, with
  // the stderr tail.
  private processExited(code: number | null, signal: NodeJS.Signals | null): void {
    const stderrTail = this.stderr.text();
    const line = {
      ...this.lineContext(),
      exitCode: code,
      signal,
      ...(stderrTail !== '' && { stderrTail }),
    };
    if ((code !== null && code !== 0) || signal !== null) {
      this.logger.warn(line, 'harness.process.exited');
    } else {
      this.logger.debug(line, 'harness.process.exited');
    }
  }

  private costFields(total: number): Pick<AgentSessionResult, 'totalCostUsd' | 'sessionCostUsd'> {
    const baseline = this.drive.baselineCostUsd;
    if (baseline <= 0) return { totalCostUsd: total };
    return { totalCostUsd: Math.max(0, total - baseline), sessionCostUsd: total };
  }

  // A TURN ended — not the session. In a streaming-input session the SDK
  // sends a `result` at the end of every turn and then waits for the next
  // message; the conversation is still open and still accepts input.
  //
  // This used to emit `session.status: 'ended'` here, which is the status the
  // bridge reads as "stop relaying". So the FIRST time Claude finished a turn
  // the relay detached, the room closed, and the session went permanently
  // deaf: the orchestrator still held it (a later start returned
  // SESSION_ALREADY_OPEN) but nothing was listening for inbound steering and
  // nothing was draining events back out. Typing into the session did
  // nothing, forever, with no error anywhere.
  //
  // So: a turn end reports idle + what the turn cost. An error result says so
  // as a note — a failed turn is still a live session you can talk to. The
  // terminal status is emitted exactly once, by `emitSessionEnd`.
  private emitTurnEnd(result: AgentSessionResult, errorText?: string): void {
    if (errorText !== undefined) {
      this.emit({ kind: 'system.note', actor: 'system', level: 'error', text: errorText });
    }
    this.emit({ kind: 'session.status', actor: 'system', status: 'idle' });
    this.emit({
      kind: 'usage.tick',
      actor: 'system',
      scope: 'session',
      inputTokens: result.usage?.inputTokens ?? 0,
      outputTokens: result.usage?.outputTokens ?? 0,
      // Over the same interval as input and output; absent when the SDK reported none (CR-17).
      ...(result.usage?.cachedInputTokens !== undefined && {
        cachedInputTokens: result.usage.cachedInputTokens,
      }),
      ...(result.totalCostUsd !== undefined && { costUsd: result.totalCostUsd }),
      // Its estimated share by the route this session was opened on (tokens-and-cost-everywhere
      // 5.2), so a live amount on a plan reads `~`. Absent when the cost is.
      ...(typeof result.totalCostUsd === 'number' && {
        costEstimatedUsd: liveEstimatedUsdOf(this.params.authMode, result.totalCostUsd),
      }),
    });
  }

  // The session itself is over: the SDK's message stream finished, or close()
  // was called (cancel / idle reclaim). Emitted before `events_.end()` so the
  // terminal status is the last thing on the stream, and guarded so the two
  // callers cannot both emit it.
  private emitSessionEnd(status: 'ended' | 'error', reason?: string): void {
    if (this.sessionEndEmitted) return;
    this.sessionEndEmitted = true;
    this.emit({
      kind: 'session.status',
      actor: 'system',
      status,
      ...(reason !== undefined && { reason }),
    });
  }
}

export class ClaudeSdkInteractiveSessionRunner implements IAgentSessionRunner {
  private seq = 0;

  constructor(private readonly logger: Logger) {}

  async open(params: AgentSessionParams): Promise<AgentSession> {
    const sdk = await loadSdk();
    const caps = await subagentCaps();
    // Read per open: a change of either setting applies to the next session; a running one keeps
    // its credential.
    const credential = await claudeCredential(params.apiKeyUse);
    logClaudeCredential(this.logger, {
      surface: 'session',
      use: params.apiKeyUse,
      credential,
      correlationId: params.correlationId,
    });

    // The id is known before the spawn — a fresh session's or a fork's chosen here, a resumed
    // one's its own — so the anchor is written before the subprocess starts (Decision 2). A throw
    // stops the open. A fork carries the source transcript's saved total, as a resume does.
    const forks = params.resume !== undefined && params.forkSession === true;
    const fresh = params.resume === undefined || forks ? randomUUID() : undefined;
    const providerSessionId = fresh ?? params.resume ?? '';
    // An unreadable saved total (null, logged by `claudeSavedCost`) keeps this session's
    // reporting as it was: the whole total.
    const baselineCostUsd =
      params.resume === undefined ? 0 : ((await claudeSavedCost(params.cwd, params.resume)) ?? 0);
    await params.onSessionStarted?.({ providerSessionId });

    this.seq += 1;
    const id = `ias_${Date.now().toString(36)}_${String(this.seq)}`;
    const session = new ClaudeSdkInteractiveSession(id, params, this.logger, {
      ...(fresh !== undefined && { sessionId: fresh }),
      baselineCostUsd,
    });
    session.start(sdk, caps, credential);
    return session;
  }

  transcriptFiles(run: { sessionId: string; cwd: string }): Promise<string[]> {
    return Promise.resolve(claudeTranscriptFiles(claudeConfigDir(), run.cwd, run.sessionId));
  }
}

export function bashPatternDecision(
  toolName: string,
  input: Record<string, unknown>,
  allowedTools: readonly string[],
): boolean | null {
  if (toolName !== 'Bash') return null;
  const prefixes = allowedTools
    .map((tool) => /^Bash\((.+):\*\)$/.exec(tool)?.[1])
    .filter((prefix): prefix is string => prefix !== undefined);
  if (prefixes.length === 0) return null;
  const command = typeof input['command'] === 'string' ? input['command'].trim() : '';
  if (/[;&|`$<>\n\\]/.test(command) || /(^|\s)--output\b/.test(command)) return false;
  return prefixes.some((prefix) => command === prefix || command.startsWith(`${prefix} `));
}
