// The one interactive session implementation for every ACP harness (design
// §5, H5; plan B3 §4). What differs per harness is the launch profile; what
// is the same — the `AgentSession` contract, the event stream, permission and
// owner-question round-trips, the park contract (DD9), resume, close — is
// written here once.
//
// Rogo's tools reach the harness over the MCP HTTP host: one registration per
// session, its token minted at open and dropped at close.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import {
  ProviderUnavailableError,
  UNAVAILABLE_CLASSES,
} from '../../../../../models/core/domain/providers/errors.js';
import type { ModelRoute } from '../../../../../models/core/domain/providers/route.js';
import { liveEstimatedUsdOf } from '../../../../../models/core/domain/usage-summary.js';
import type { IProviderProbe } from '../../../../../models/core/ports/ProviderProbe.port.js';
import type { IProviderRegistry } from '../../../../../models/core/ports/ProviderRegistry.port.js';
import {
  toolCategoryFor,
  toolLabelFor,
} from '../../../../core/agent-sessions/session-event-envelope.js';
import type { ModelRequest, TokenUsage } from '../../../../core/domain/agent.js';
import type {
  AgentSession,
  AgentSessionParams,
  AgentSessionResult,
  IAgentSessionRunner,
  OwnerAnswer,
  OwnerAnswerItem,
  SessionCloseCause,
  SessionEventBody,
} from '../../../../core/ports/AgentSessionRunner.port.js';
import type {
  GateDefectError,
  SessionToolServer,
  WaitingItem,
} from '../../../../core/ports/session-tools.js';
import {
  needsWorkingTreeTools,
  type WorkingTreeTools,
  withWorkingTreeTools,
} from '../../../../core/ports/working-tree-tools.js';
import {
  AcpClient,
  type AcpSpawn,
  leashedAcpSpawn,
  type PermissionRequest,
  type PermissionResponse,
  type PromptResponse,
  type SessionNotification,
} from './AcpClient.js';
import { foldUpdate } from './fold.js';
import {
  DEFAULT_MCP_TOOL_TIMEOUT_MS,
  type LaunchProfile,
  type LaunchRun,
  promptWithInstructions,
} from './launch-profile.js';
import type { HostedTools, SessionToolHttpHost } from './SessionToolHttpHost.js';

// The same single-consumer queue the other adapters use: one iterable, items
// delivered in order, `end()` completes it.
class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: ((r: IteratorResult<T>) => void)[] = [];
  private done = false;

  push(value: T): void {
    if (this.done) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.values.push(value);
  }

  end(): void {
    if (this.done) return;
    this.done = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined as never, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.done) return Promise.resolve({ value: undefined as unknown as T, done: true });
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

export interface AcpSessionConfig {
  readonly profile: LaunchProfile;
  // The harness owns its model access (`ownsModelAccess`, core/domain/execution-profile.ts): it
  // reaches its vendor on its own login, so a session resolves no route and probes no provider —
  // the harness is handed `route: null`, as the headless runner does (subscription-fallback D3).
  // Codex and Grok, whose only hosted session is a step-in's chat (04-join-any-session, step 8).
  readonly ownsModelAccess?: boolean;
  // Where a run's model is routed: the provider registry
  // (`IProviderRegistry`), read when the run starts.
  readonly routes: Pick<IProviderRegistry, 'route'>;
  // Whether the route's provider answers, asked before the spawn (D11).
  readonly probe?: Pick<IProviderProbe, 'probe'>;
  readonly host: SessionToolHttpHost;
  readonly dataDir: string;
  readonly spawn?: AcpSpawn;
  // Rogo's `read_file`, `search_files` and `list_files` over a run's directory, for a run
  // permitted a reading tool the profile has none of its own for (`sessionToolsFor`). Absent: no
  // run gets them.
  readonly workingTreeTools?: WorkingTreeTools;
}

/**
 * The server a run's own tools are hosted on: the one it was handed, with the working-tree tools
 * on it where the run is permitted a reading tool its harness has no tool of its own for.
 */
export function sessionToolsFor(
  config: Pick<AcpSessionConfig, 'profile' | 'workingTreeTools'>,
  params: {
    readonly sessionTools?: SessionToolServer;
    readonly tools?: readonly string[];
    readonly disallowedTools?: readonly string[];
    readonly cwd: string;
  },
): SessionToolServer | undefined {
  const own = params.sessionTools;
  if (
    config.workingTreeTools === undefined ||
    !needsWorkingTreeTools(config.profile.untranslatedTools, {
      tools: params.tools ?? null,
      disallowedTools: params.disallowedTools ?? [],
    })
  )
    return own;
  return withWorkingTreeTools(own, config.workingTreeTools(params.cwd, own?.responseLimit));
}

interface PendingPermission {
  readonly request: PermissionRequest;
  readonly resolve: (response: PermissionResponse) => void;
}

interface PendingOwnerAnswer {
  readonly resolve: (value: OwnerAnswer) => void;
  readonly expected: Set<string>;
  readonly answers: Map<string, OwnerAnswerItem>;
}

// A provider that does not answer fails the run before anything is spawned
// (D11), naming it and why. Only no host and no answer stop it here
// (`UNAVAILABLE_CLASSES`); the probe keeps only passing answers, so the next
// run — a Resume — asks again.
export async function assertAnswers(
  probe: Pick<IProviderProbe, 'probe'> | undefined,
  route: ModelRoute,
): Promise<void> {
  if (probe === undefined) return;
  const answer = await probe.probe({
    id: route.providerId,
    baseURL: route.baseURL,
    keyed: route.keyed,
    kind: route.kind,
    wire: route.wire,
  });
  if (answer.ok || !UNAVAILABLE_CLASSES.has(answer.errorClass)) return;
  throw new ProviderUnavailableError(
    route.providerId,
    route.baseURL,
    answer.reason,
    answer.errorClass,
  );
}

export function launchRunFor(
  params: Pick<
    AgentSessionParams,
    | 'model'
    | 'contextWindow'
    | 'effort'
    | 'fast'
    | 'permissionMode'
    | 'authMode'
    | 'settingSources'
    | 'systemPromptAppend'
    | 'tools'
    | 'disallowedTools'
    | 'cwd'
  > & { readonly lookOnly?: 'checked' },
  route: ModelRoute | null,
  mcp: LaunchRun['mcp'] = null,
): Omit<LaunchRun, 'tmpDir'> {
  return {
    model: params.model,
    route,
    mcp,
    contextWindow: params.contextWindow ?? null,
    effort: params.effort ?? null,
    fast: params.fast ?? false,
    permissionMode: params.permissionMode,
    authMode: params.authMode,
    settingSources: params.settingSources ?? ['project'],
    systemPromptAppend: params.systemPromptAppend ?? null,
    tools: params.tools ?? null,
    disallowedTools: params.disallowedTools ?? [],
    cwd: params.cwd,
    ...(params.lookOnly !== undefined && { lookOnly: params.lookOnly }),
  };
}

export class AcpSession implements AgentSession {
  public readonly id: string;
  private readonly client: AcpClient;
  private readonly events_ = new AsyncQueue<SessionEventBody>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly pendingOwnerAnswers = new Map<string, PendingOwnerAnswer>();
  private readonly questionBatches = new Map<string, Record<string, unknown>[]>();
  private readonly waiting: { kind: 'question' | 'permission' | 'approval'; refId: string }[] = [];
  private readonly toolStartedAt = new Map<string, number>();
  private readonly closed_: Promise<SessionCloseCause>;
  private readonly initialized_: Promise<string | null>;
  private resolveClosed: (cause: SessionCloseCause) => void = () => {
    /* replaced in the constructor */
  };
  private resolveInitialized: (id: string | null) => void = () => {
    /* replaced in the constructor */
  };
  private acpSessionId: string | undefined;
  // The provider this session's model is routed through, once `boot` has
  // resolved it.
  private route: ModelRoute | undefined;
  // Every server this session registered on the tool host: its own tools first, then each Rogo
  // toolset (11-rogo-toolsets, R4), one token each.
  private hosted: HostedTools[] = [];
  // The mounted toolsets' wire names (`mcp__rogo-cr__explain_cr`): a permission ask for one is
  // answered allow by policy, recorded `isAutomatic` — a toolset's act is gated by its card, never
  // by the harness's prompt. The session's own tools are asked as before.
  private readonly autoAllowed: ReadonlySet<string>;
  private closed = false;
  private closedSettled = false;
  private initializedSettled = false;
  private sessionEndEmitted = false;
  private promptInFlight = false;
  // Prompts waiting for the turn in flight to end, each with its sender (12, A3).
  private readonly queuedMessages: { text: string; by?: string }[] = [];
  private lastText = '';
  // The turn cap (`params.maxTurns`, counted in tool calls — `turnCapUnit: 'tool_calls'`): the tool
  // calls of the prompt in flight, and whether that prompt was cancelled at the cap. Per prompt, as
  // Claude Code's `maxTurns` is per query in a hosted session: a capped prompt ends the turn, never
  // the session, and the person's next message starts a fresh count.
  private promptToolCalls = 0;
  private promptCapped = false;
  // The assistant message being written (02 S4): each `agent_message_chunk` is a delta under its
  // refId; one `agent.text` with the whole text closes it — at a tool call, the prompt's end, an
  // interrupt, or the session closing. A thought or a usage update leaves it open.
  private openMessage: { refId: string; text: string } | null = null;
  private lastResult: AgentSessionResult | undefined;
  private sessionCostUsd: number | null = null;
  private usage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  // The highest request index the harness's record held when a RESUMED session opened: those
  // requests are an earlier drive's, and this one records only what came after
  // (_plans/mvp-rework/01-session-resume.md, Decision 4). Null: a fresh session, or no record.
  private baselineIndex: number | null = null;

  constructor(
    id: string,
    private readonly params: AgentSessionParams,
    private readonly config: AcpSessionConfig,
    private readonly logger: Logger,
  ) {
    this.id = id;
    // A held session's harness runs under the lease's leash; a spec's own spawner (in-process
    // streams) is used as it is.
    const spawn =
      config.spawn ?? (params.leash === undefined ? undefined : leashedAcpSpawn(params.leash));
    this.client = new AcpClient(config.profile, logger, spawn, params.correlationId);
    this.closed_ = new Promise<SessionCloseCause>((resolve) => {
      this.resolveClosed = resolve;
    });
    this.initialized_ = new Promise<string | null>((resolve) => {
      this.resolveInitialized = resolve;
    });
    // `none` says the endpoint takes no credential — a local GPU. Nobody bills
    // for it, so zero is the truth; a keyed route stays `null` until priced.
    if (params.authMode === 'none') this.sessionCostUsd = 0;
    this.autoAllowed = new Set(
      (params.toolsets ?? []).flatMap((server) =>
        server.tools.map((tool) => `mcp__${server.serverName}__${tool.name}`),
      ),
    );
  }

  // Spawn, open (or resume), configure, send the first prompt. Failures end
  // the session with a named reason; the constructor never throws.
  start(): void {
    void this.boot();
  }

  private async boot(): Promise<void> {
    try {
      this.client.validatePromptInput(
        promptWithInstructions(
          this.config.profile,
          this.params.initialPrompt,
          this.params.systemPromptAppend,
          this.params.resume !== undefined,
        ),
      );
      this.emit({ kind: 'session.status', actor: 'system', status: 'thinking' });
      // A harness that takes Rogo's server from its own configuration (Codex) mounts one; a
      // session with toolsets needs several (11-rogo-toolsets, R4).
      if (this.config.profile.mcpInConfig === true && (this.params.toolsets ?? []).length > 0) {
        throw new Error(
          `harness '${this.config.profile.id}' mounts Rogo's tools from its own configuration, ` +
            'one server only; it cannot host a session with Rogo toolsets',
        );
      }
      // No ACP harness declares `forks` (ACP's `session/fork` is unstable and unproven on Codex,
      // 04 step 8): a fork asked of one fails here rather than resuming the original.
      if (this.params.forkSession === true) {
        throw new Error(`harness '${this.config.profile.id}' cannot fork a session`);
      }
      const run = launchRunFor(this.params, await this.routeOf());
      await this.client.start(run, {
        onPermission: (request) => this.onPermission(request),
        onUpdate: (notification) => {
          this.onUpdate(notification);
        },
        onExit: (code, signal, stderrTail) => {
          this.onProcessExit(code, signal, stderrTail);
        },
      });
      const bindings = {
        onGateDefect: (error: GateDefectError) => {
          const result: AgentSessionResult = {
            finalText: error.message,
            sessionId: this.acpSessionId ?? '',
            stopReason: 'gate_defect',
            resultSubtype: 'error_gate_defect',
          };
          this.lastResult = result;
          this.emit({ kind: 'system.note', actor: 'system', level: 'error', text: error.message });
          this.settleClosed({ cause: 'terminal', result });
          void this.close().catch((closeError: unknown) => {
            this.logger.warn({ err: closeError }, 'session.gate_defect.close_failed');
          });
        },
        ...(this.params.ticketId !== undefined && { ticketId: this.params.ticketId }),
        ...(this.params.correlationId !== undefined && {
          correlationId: this.params.correlationId,
        }),
        harness: this.config.profile.id,
        emitEvent: (event: SessionEventBody) => {
          this.emit(event);
        },
        awaitOwnerAnswer: (callId: string, questionIds: string[]) =>
          this.awaitOwnerAnswer(callId, questionIds),
        // An act's card (11-rogo-toolsets, A2): waited on like a question, until the tool returns;
        // the tool returns before the harness's MCP client gives up on the call.
        beginWaiting: (item: WaitingItem) => {
          this.beginWaiting(item);
          return () => {
            this.stopWaiting(item.refId);
          };
        },
        callCeilingMs: this.config.profile.mcpToolTimeoutMs ?? DEFAULT_MCP_TOOL_TIMEOUT_MS,
      };
      const own = sessionToolsFor(this.config, this.params);
      const servers = [...(own === undefined ? [] : [own]), ...(this.params.toolsets ?? [])];
      this.hosted = servers.map((server) => this.config.host.register(server, bindings));
      const open =
        this.params.resume === undefined
          ? await this.client.newSession(this.params.cwd, this.hosted)
          : await this.client.resumeSession(this.params.resume, this.params.cwd, this.hosted);
      this.acpSessionId = open.sessionId;
      await this.client.applyConfigOptions(open, run);
      if (this.params.resume !== undefined) await this.readBaseline(open.sessionId);
      // The anchor, before the first prompt (Decision 2): a throw ends the session here.
      await this.params.onSessionStarted?.({ providerSessionId: open.sessionId });
      this.settleInitialized(open.sessionId);
      this.emit({
        kind: 'session.status',
        actor: 'system',
        status: 'started',
        providerSessionId: open.sessionId,
      });
      await this.runPrompt(
        promptWithInstructions(
          this.config.profile,
          this.params.initialPrompt,
          this.params.systemPromptAppend,
          this.params.resume !== undefined,
        ),
      );
    } catch (error) {
      if (this.closed) return;
      const why = errorMessage(error);
      this.logger.error({ err: error, ...this.logFields() }, 'acp.session.boot_failed');
      this.closeMessage('done');
      this.emitSessionEnd('error', why);
      this.events_.end();
      this.settleClosed({ cause: 'terminal' });
      await this.teardown();
    }
  }

  // The route the session's model runs on, its provider asked first; none for a harness that owns
  // its model access.
  private async routeOf(): Promise<ModelRoute | null> {
    if (this.config.ownsModelAccess === true) return null;
    this.route = await this.config.routes.route(this.params.model);
    await assertAnswers(this.config.probe, this.route);
    return this.route;
  }

  // One prompt at a time per session (ACP). A message that arrives mid-turn is
  // queued and sent when the turn settles.
  // The prompt's sender, if it carries one, is the turn's (12, A3): told as it starts.
  private async runPrompt(text: string, by?: string): Promise<void> {
    if (this.acpSessionId === undefined || this.closed) return;
    this.promptInFlight = true;
    this.promptToolCalls = 0;
    this.promptCapped = false;
    this.emit({ kind: 'session.status', actor: 'system', status: 'thinking' });
    let response: PromptResponse;
    try {
      const pending = this.client.prompt(this.acpSessionId, text);
      if (by !== undefined) this.params.onMessageConsumed?.(by);
      response = await pending;
    } catch (error) {
      // The turn failed mid-message: what was written so far is kept, as written.
      this.closeMessage('done');
      throw error;
    } finally {
      this.promptInFlight = false;
    }
    if (this.isClosed()) return;
    // Before the result, so its final text is the whole message (02 S4).
    this.closeMessage(response.stopReason === 'cancelled' ? 'interrupted' : 'done');
    const capped = this.wasCapped();
    this.lastResult = {
      finalText: this.lastText,
      sessionId: this.acpSessionId,
      usage: this.usage,
      totalCostUsd: this.sessionCostUsd,
      // A capped prompt reads as Claude's does: the subtype the session's owner keys a spent cap
      // on (`error_max_turns`), the stop reason the headless runner names it by.
      ...(capped && { stopReason: 'max_turns', resultSubtype: 'error_max_turns' }),
    };
    if (capped) {
      this.emit({
        kind: 'system.note',
        actor: 'system',
        level: 'error',
        text: maxTurnsNote(this.params.maxTurns ?? 0),
      });
    }
    if (response.stopReason === 'refusal') {
      this.emit({
        kind: 'system.note',
        actor: 'system',
        level: 'error',
        text: 'the model refused the request',
      });
    }
    this.emit({ kind: 'session.status', actor: 'system', status: 'idle' });
    this.emit({
      kind: 'usage.tick',
      actor: 'system',
      scope: 'session',
      inputTokens: this.usage.inputTokens,
      outputTokens: this.usage.outputTokens,
      ...(this.sessionCostUsd !== null && {
        costUsd: this.sessionCostUsd,
        // Its estimated share by the route this session was opened on (tokens-and-cost-everywhere
        // 5.2), so a live amount on a plan reads `~`.
        costEstimatedUsd: liveEstimatedUsdOf(this.params.authMode, this.sessionCostUsd),
      }),
    });
    const next = this.queuedMessages.shift();
    if (next !== undefined) await this.runPrompt(next.text, next.by);
  }

  // ── AgentSession ──────────────────────────────────────────────────────────

  events(): AsyncIterable<SessionEventBody> {
    return this.events_;
  }

  async sendUserMessage(
    text: string,
    priority?: 'now' | 'next',
    meta?: { readonly by?: string },
  ): Promise<void> {
    if (this.closed || this.acpSessionId === undefined) return;
    this.client.validatePromptInput(text, this.acpSessionId);
    const queued = { text, ...(meta?.by !== undefined && { by: meta.by }) };
    if (this.promptInFlight) {
      // `now` interrupts the turn; the message goes out when the cancel lands.
      if (priority === 'now') {
        this.queuedMessages.unshift(queued);
        await this.client.cancel(this.acpSessionId);
      } else {
        this.queuedMessages.push(queued);
      }
      return;
    }
    void this.runPrompt(text, meta?.by).catch((error: unknown) => {
      this.logger.error({ err: error, ...this.logFields() }, 'acp.session.prompt_failed');
    });
  }

  answerPermission(toolUseId: string, decision: 'allow' | 'deny', message?: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    const pending = this.pendingPermissions.get(toolUseId);
    if (pending === undefined) return Promise.resolve();
    this.pendingPermissions.delete(toolUseId);
    this.emit({
      kind: 'permission.decided',
      actor: 'agent',
      refId: toolUseId,
      decision,
      ...(message !== undefined && { message }),
    });
    this.stopWaiting(toolUseId);
    pending.resolve(selectOption(pending.request, decision));
    return Promise.resolve();
  }

  answerOwnerQuestion(callId: string, answers: OwnerAnswerItem[]): Promise<void> {
    if (this.closed) return Promise.resolve();
    const pending = this.pendingOwnerAnswers.get(callId);
    if (pending === undefined) return Promise.resolve();
    let accepted = false;
    for (const answer of answers) {
      if (pending.expected.has(answer.questionId) && !pending.answers.has(answer.questionId)) {
        pending.answers.set(answer.questionId, answer);
        accepted = true;
      }
    }
    const complete = pending.answers.size >= pending.expected.size;
    if (accepted) this.emitQuestionBatch(callId, complete ? 'answered' : 'partially_answered');
    if (!complete) return Promise.resolve();
    this.pendingOwnerAnswers.delete(callId);
    this.questionBatches.delete(callId);
    this.stopWaiting(callId);
    pending.resolve({ pending: false, answers: [...pending.answers.values()] });
    return Promise.resolve();
  }

  initialized(): Promise<string | null> {
    return this.initialized_;
  }

  async interrupt(): Promise<void> {
    if (this.closed || this.acpSessionId === undefined) return;
    await this.client.cancel(this.acpSessionId);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    // Outstanding permission prompts are cancelled so the agent is not left
    // hanging; parked owner asks resolve PENDING with the ids still open (DD9).
    for (const [, pending] of this.pendingPermissions) {
      pending.resolve({ outcome: { outcome: 'cancelled' } });
    }
    this.pendingPermissions.clear();
    for (const [, pending] of this.pendingOwnerAnswers) {
      pending.resolve({
        pending: true,
        questionIds: [...pending.expected].filter((id) => !pending.answers.has(id)),
      });
    }
    this.pendingOwnerAnswers.clear();
    this.questionBatches.clear();
    this.closeMessage('done');
    this.emitSessionEnd('ended');
    this.events_.end();
    this.settleClosed({ cause: 'cancelled' });
    await this.teardown();
  }

  onClosed(): Promise<SessionCloseCause> {
    return this.closed_;
  }

  // The requests the session sent, from the harness's session record — the
  // same record the headless runner prices a run from. Missing numbers, never
  // a failed session: an unreadable record is null.
  async recordedRequests(): Promise<{ requests: ModelRequest[]; route: string | null } | null> {
    const { profile } = this.config;
    if (this.acpSessionId === undefined || profile.recordedSession === undefined) return null;
    try {
      const recorded = await profile.recordedSession({
        sessionId: this.acpSessionId,
        cwd: this.params.cwd,
        model: this.params.model,
      });
      if (recorded === null) return null;
      const since = this.baselineIndex;
      const requests =
        since === null ? recorded.requests : recorded.requests.filter((r) => r.index > since);
      return { requests, route: this.route?.providerId ?? null };
    } catch (error) {
      this.logger.warn(
        {
          harness: profile.id,
          sessionId: this.acpSessionId,
          err: error,
        },
        'acp.session.recorded_session.unreadable',
      );
      return null;
    }
  }

  // What the record held when this resumed session opened: an earlier drive's requests.
  // Missing numbers, never a failed session — an unreadable record leaves no baseline.
  private async readBaseline(sessionId: string): Promise<void> {
    const { profile } = this.config;
    if (profile.recordedSession === undefined) return;
    try {
      const recorded = await profile.recordedSession({
        sessionId,
        cwd: this.params.cwd,
        model: this.params.model,
      });
      const indices = (recorded?.requests ?? []).map((r) => r.index);
      this.baselineIndex = indices.length === 0 ? null : Math.max(...indices);
    } catch (error) {
      this.logger.warn(
        {
          harness: profile.id,
          sessionId,
          err: error,
        },
        'acp.session.baseline.unreadable',
      );
    }
  }

  // ── The agent's calls back ────────────────────────────────────────────────

  private onPermission(request: PermissionRequest): Promise<PermissionResponse> {
    if (this.closed) return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    const refId = request.toolCall.toolCallId;
    const toolName = this.contractName(request.toolCall.name ?? request.toolCall.title ?? refId);
    if (this.autoAllowed.has(toolName)) {
      // A mounted toolset's tool: allowed by policy, as Claude allows an `allowedTools` entry.
      this.emit({
        kind: 'permission.decided',
        actor: 'agent',
        refId,
        decision: 'allow',
        isAutomatic: true,
      });
      return Promise.resolve(selectOption(request, 'allow'));
    }
    this.logger.info(
      { correlationId: this.params.correlationId, requestId: refId, name: toolName },
      'agent_session.permission_request',
    );
    return new Promise<PermissionResponse>((resolve) => {
      this.pendingPermissions.set(refId, { request, resolve });
      this.emit({
        kind: 'permission.requested',
        actor: 'agent',
        refId,
        toolName,
        input: rawInputOf(request.toolCall.rawInput),
        status: 'pending',
      });
      this.beginWaiting({ kind: 'permission', refId });
    });
  }

  private onUpdate(notification: SessionNotification): void {
    if (this.closed) return;
    foldUpdate(notification.update, {
      onText: (chunk) => {
        this.writeChunk(chunk);
      },
      onThought: () => {
        /* thoughts are not events Rogo records */
      },
      onToolCall: (call) => {
        // The message before a tool call is finished: the call is the next row.
        this.closeMessage('done');
        const name = this.contractName(call.name);
        this.toolStartedAt.set(call.id, Date.now());
        this.logger.info(
          { correlationId: this.params.correlationId, toolUseId: call.id, name: call.name },
          'agent_session.tool_use',
        );
        this.emit({
          kind: 'tool.started',
          actor: 'agent',
          refId: call.id,
          toolName: call.name,
          category: toolCategoryFor(name),
          label: toolLabelFor(name, call.input),
          input: call.input,
        });
        this.countToolCall();
      },
      onToolUpdate: (update) => {
        if (update.status !== 'completed' && update.status !== 'failed') return;
        const startedAt = this.toolStartedAt.get(update.id);
        this.toolStartedAt.delete(update.id);
        this.emit({
          kind: 'tool.ended',
          actor: 'agent',
          refId: update.id,
          outcome: update.status === 'failed' ? 'error' : 'ok',
          ...(update.text !== null && { summary: update.text.slice(0, 20_000) }),
          ...(startedAt !== undefined && { durationMs: Date.now() - startedAt }),
        });
      },
      onUsage: (usage) => {
        // Context used is the closest the wire gives to tokens in; nothing
        // says tokens out. A cost, when the agent reports one, is cumulative.
        this.usage = {
          inputTokens: usage.used,
          outputTokens: this.usage.outputTokens,
          totalTokens: usage.used + this.usage.outputTokens,
        };
        if (usage.costUsd !== null) this.sessionCostUsd = usage.costUsd;
      },
    });
  }

  private onProcessExit(
    code: number | null,
    signal: NodeJS.Signals | null,
    stderrTail: string,
  ): void {
    // An exit after Rogo closed the session is the close's own kill; anything else is the
    // harness dying under the session, said loudest when it died non-zero or mid-prompt
    // (failure-logging-and-diagnosis 4.1).
    const unexpected = code !== 0 || this.promptInFlight;
    const fields = {
      ...this.logFields(),
      code,
      signal,
      midPrompt: this.promptInFlight,
      stderrTail,
    };
    if (this.closed) this.logger.debug(fields, 'harness.process.exited');
    else if (unexpected) this.logger.warn(fields, 'harness.process.exited');
    else this.logger.info(fields, 'harness.process.exited');
    if (this.closed) return;
    // Closed FIRST: the teardown below kills a process that may fire `exit`
    // again synchronously (the fake does), and that must not re-enter here.
    this.closed = true;
    this.closeMessage('done');
    this.emitSessionEnd('ended', exitReasonOf(code, signal, this.promptInFlight));
    this.events_.end();
    this.settleClosed({
      cause: 'terminal',
      ...(this.lastResult !== undefined && { result: this.lastResult }),
    });
    void this.teardown();
  }

  // What every line about this session carries: the correlation it belongs to, the harness, the
  // model, its provider session and its ticket.
  private logFields(): Record<string, unknown> {
    return {
      harness: this.config.profile.id,
      model: this.params.model,
      sessionId: this.acpSessionId ?? null,
      ...(this.params.correlationId !== undefined && { correlationId: this.params.correlationId }),
      ...(this.params.ticketId !== undefined && { ticketId: this.params.ticketId }),
    };
  }

  // One more tool call of the prompt in flight; at the cap, the prompt is cancelled, as the headless
  // runner cancels at `max_turns`, and said once.
  private countToolCall(): void {
    const cap = this.params.maxTurns;
    this.promptToolCalls += 1;
    if (cap === undefined || this.promptCapped || this.promptToolCalls < cap) return;
    if (this.acpSessionId === undefined) return;
    this.promptCapped = true;
    this.logger.warn(
      {
        ...this.logFields(),
        subtype: 'error_max_turns',
        cap: 'max_turns',
        toolCalls: this.promptToolCalls,
        maxTurns: cap,
      },
      'interactive.turn.error',
    );
    // The client's cancel logs and swallows its own failure.
    void this.client.cancel(this.acpSessionId);
  }

  // ── The owner ask, parked ─────────────────────────────────────────────────

  private awaitOwnerAnswer(callId: string, questionIds: string[]): Promise<OwnerAnswer> {
    if (questionIds.length === 0) return Promise.resolve({ pending: false, answers: [] });
    if (this.closed) return Promise.resolve({ pending: true, questionIds });
    return new Promise<OwnerAnswer>((resolve) => {
      this.pendingOwnerAnswers.set(callId, {
        resolve,
        expected: new Set(questionIds),
        answers: new Map(),
      });
      this.beginWaiting({ kind: 'question', refId: callId });
    });
  }

  // ── Plumbing ──────────────────────────────────────────────────────────────

  // Read through a call so a check after an `await` sees the current value —
  // the compiler narrows a field checked earlier in the same function.
  private isClosed(): boolean {
    return this.closed;
  }

  private wasCapped(): boolean {
    return this.promptCapped;
  }

  private contractName(harnessName: string): string {
    return this.config.profile.toolNames.get(harnessName) ?? harnessName;
  }

  private emit(body: SessionEventBody): void {
    if (body.kind === 'agent.questions' && body.status === 'asked') {
      this.questionBatches.set(body.refId, body.questions);
    }
    this.events_.push(body);
  }

  // One chunk of the assistant's message, as a delta under the open message's refId.
  private writeChunk(chunk: string): void {
    this.openMessage ??= { refId: randomUUID(), text: '' };
    this.openMessage.text += chunk;
    this.emit({
      kind: 'agent.text.delta',
      actor: 'agent',
      refId: this.openMessage.refId,
      delta: chunk,
      transient: true,
    });
  }

  // The open message, whole, as one `agent.text`; nothing open, nothing emitted.
  private closeMessage(state: 'done' | 'interrupted'): void {
    const message = this.openMessage;
    if (message === null) return;
    this.openMessage = null;
    this.lastText = message.text;
    this.emit({
      kind: 'agent.text',
      actor: 'agent',
      refId: message.refId,
      text: message.text,
      state,
    });
  }

  private emitQuestionBatch(refId: string, status: 'answered' | 'partially_answered'): void {
    const questions = this.questionBatches.get(refId);
    if (questions === undefined) return;
    this.emit({ kind: 'agent.questions', actor: 'agent', refId, questions, status });
  }

  private beginWaiting(item: {
    kind: 'question' | 'permission' | 'approval';
    refId: string;
  }): void {
    this.waiting.push(item);
    this.emitWaitingStatus();
  }

  private stopWaiting(refId: string): void {
    const i = this.waiting.findIndex((w) => w.refId === refId);
    if (i !== -1) this.waiting.splice(i, 1);
    this.emitWaitingStatus();
  }

  private emitWaitingStatus(): void {
    this.emit(
      this.waiting.length === 0
        ? { kind: 'session.status', actor: 'system', status: 'thinking' }
        : {
            kind: 'session.status',
            actor: 'system',
            status: 'waiting_owner',
            waitingOn: [...this.waiting],
          },
    );
  }

  private settleClosed(cause: SessionCloseCause): void {
    if (this.closedSettled) return;
    this.closedSettled = true;
    this.settleInitialized(null);
    this.resolveClosed(cause);
  }

  private settleInitialized(id: string | null): void {
    if (this.initializedSettled) return;
    this.initializedSettled = true;
    this.resolveInitialized(id);
  }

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

  private async teardown(): Promise<void> {
    for (const hosted of this.hosted) this.config.host.unregister(hosted);
    this.hosted = [];
    await this.client.close(this.acpSessionId);
  }
}

// Pick the agent's own option for the decision: `allow_once` / `reject_once`
// first, then any option of that family; none → cancelled.
export function selectOption(
  request: PermissionRequest,
  decision: 'allow' | 'deny',
): PermissionResponse {
  const family = decision === 'allow' ? 'allow' : 'reject';
  const option =
    request.options.find((o) => o.kind === `${family}_once`) ??
    request.options.find((o) => o.kind.startsWith(family));
  return option === undefined
    ? { outcome: { outcome: 'cancelled' } }
    : { outcome: { outcome: 'selected', optionId: option.optionId } };
}

export function rawInputOf(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : {};
}

// What the person reads when a prompt was stopped at the turn cap: the turn is over, the session is
// not.
function maxTurnsNote(cap: number): string {
  return (
    `error_max_turns: the turn was stopped at its cap of ${String(cap)} tool calls. ` +
    'Send a message to carry on.'
  );
}

// Why a session whose harness exited under it ended — the reason on its `session.status` end.
function exitReasonOf(
  code: number | null,
  signal: NodeJS.Signals | null,
  midPrompt: boolean,
): string {
  const how = signal === null ? `with code ${String(code)}` : `on ${signal}`;
  return `the harness process exited ${how}${midPrompt ? ' during a prompt' : ''}`;
}

export class AcpSessionRunner implements IAgentSessionRunner {
  private seq = 0;

  constructor(
    private readonly config: AcpSessionConfig,
    private readonly logger: Logger,
  ) {}

  open(params: AgentSessionParams): Promise<AgentSession> {
    this.seq += 1;
    const id = `ias_${Date.now().toString(36)}_${String(this.seq)}`;
    const session = new AcpSession(id, params, this.config, this.logger);
    session.start();
    return Promise.resolve(session);
  }

  // The harness's own list, else its session log alone; none when it keeps neither.
  async transcriptFiles(run: { sessionId: string; cwd: string }): Promise<string[]> {
    const { profile } = this.config;
    if (profile.transcriptFiles !== undefined) return profile.transcriptFiles(run);
    const log = (await profile.sessionLogPath?.(run)) ?? null;
    return log === null ? [] : [log];
  }
}

// Where a harness keeps what must outlive a container: `<DATA_DIR>/harness/<id>`.
export function harnessStateDir(dataDir: string, harnessId: string): string {
  return path.join(dataDir, 'harness', harnessId);
}
