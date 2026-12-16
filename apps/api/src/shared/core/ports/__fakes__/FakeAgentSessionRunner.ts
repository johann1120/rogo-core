// Deterministic, in-memory IAgentSessionRunner. Keeps the unit suite hermetic
// — no SDK, no credentials, no network, no cost. A test scripts the event
// sequence open() should emit; the returned session records every
// sentUserMessage and permission answer and honours interrupt/close, so the
// orchestrator (Phase 2) can be exercised against a faithful port contract.
//
// Fidelity to ClaudeSdkInteractiveSession (LSP), enforced here so a consumer
// written against the fake behaves identically against the real adapter:
//   - Lifecycle `status` events are adapter-owned. The fake injects
//     `status:running` as the first event and `status:idle` immediately before
//     a terminal `done`; scripts MUST NOT include status events.
//   - events() is single-consumer: the first call wins, a second throws.
//   - answerPermission correlates to an outstanding permission_request; an
//     unknown / already-answered id is a no-op.
//   - sendUserMessage / answerPermission / interrupt are no-ops once closed.

import type {
  AgentSession,
  AgentSessionParams,
  AgentSessionResult,
  IAgentSessionRunner,
  OwnerAnswer,
  OwnerAnswerItem,
  SessionCloseCause,
  SessionEventBody,
} from '../../../../agent-execution/core/ports/AgentSessionRunner.port.js';
import type { FakeToolInvocation } from './session-tool-invocation.js';
import { invokeSessionTool } from './session-tool-invocation.js';

export interface PermissionAnswer {
  toolUseId: string;
  decision: 'allow' | 'deny';
  message?: string;
}

// Re-exported: the shape is shared with FakeClaudeCodeRunner (both hosts run
// the same tools through the same helper), the import path stays put.
export type { FakeToolInvocation } from './session-tool-invocation.js';

export class FakeAgentSession implements AgentSession {
  public readonly sentUserMessages: string[] = [];
  // Each sent message's sender (12, A3), in order; null for one sent with none.
  public readonly sentSenders: (string | null)[] = [];
  public readonly permissionAnswers: PermissionAnswer[] = [];
  public interruptCount = 0;
  public closed = false;

  // The lifecycle-decorated queue this session will emit, built once in the
  // constructor (single-consumer: see events()).
  private readonly queue: SessionEventBody[];
  // toolUseIds for which a permission_request has been emitted but not yet
  // answered. answerPermission only acts on an id present here.
  private readonly outstandingPermissions = new Set<string>();
  private eventsConsumed = false;
  // Resolves a parked next() when the test closes the session.
  private pendingNext: ((r: IteratorResult<SessionEventBody>) => void)[] = [];

  // Terminal promise (onClosed): resolved exactly once when a terminal event is
  // yielded from the stream OR close() is called — mirroring the adapter so a
  // consumer that reconciles on onClosed() behaves identically against both.
  // Cause mirrors the adapter too: a yielded terminal ('done' carrying its
  // result, or 'error') settles 'terminal'; close() settles 'cancelled'.
  private resolveClosed!: (cause: SessionCloseCause) => void;
  private readonly closed_ = new Promise<SessionCloseCause>((resolve) => {
    this.resolveClosed = resolve;
  });
  private closedSettled = false;

  // Pending owner-answer waits keyed by callId — same accumulate-until-covered
  // contract as the adapter.
  private readonly pendingOwnerAnswers = new Map<
    string,
    {
      resolve: (answer: OwnerAnswer) => void;
      expected: Set<string>;
      answers: Map<string, OwnerAnswerItem>;
    }
  >();
  private toolCallSeq = 0;

  // refId → the questions of a live `agent.questions` batch, so an answer
  // re-emits the SAME card with a new status rather than adding a row
  // (mirrors the adapter).
  private readonly questionBatches = new Map<string, Record<string, unknown>[]>();

  // Resolves with the provider session id when the scripted `session.status`
  // 'started' event is yielded (null if the session closes first) — mirrors
  // the adapter.
  private resolveInitialized!: (id: string | null) => void;
  private readonly initialized_ = new Promise<string | null>((resolve) => {
    this.resolveInitialized = resolve;
  });
  private initializedSettled = false;

  constructor(
    public readonly id: string,
    scripted: SessionEventBody[],
    private readonly params?: AgentSessionParams,
    // What onClosed() reports when the scripted terminal status is yielded.
    // `session.status` carries no provider result (the real adapter takes it
    // from the SDK's `result` frame, not from an event), so a test that cares
    // hands it here.
    private readonly terminalResult?: AgentSessionResult,
  ) {
    this.queue = decorateLifecycle(scripted);
  }

  // ── Session-tool support (request-intake §12) ─────────────────────────
  // Invoke a hosted session tool by name, exactly as the adapter would: the
  // handler with a live SessionToolContext. Emitted events land on the SAME
  // single-consumer stream the scripted events use. A `sessionTools` tool is
  // named bare (`submit_design`), a mounted toolset's by its wire name
  // (`mcp__rogo-cr__explain_cr`) — 11-rogo-toolsets R1.
  invokeTool(name: string, input: Record<string, unknown>): Promise<FakeToolInvocation> {
    this.toolCallSeq += 1;
    return invokeSessionTool(
      this.params?.sessionTools,
      name,
      input,
      {
        callId: `stc_${String(this.toolCallSeq)}`,
        ...(this.params?.ticketId !== undefined && { ticketId: this.params.ticketId }),
        ...(this.params?.correlationId !== undefined && {
          correlationId: this.params.correlationId,
        }),
        emitEvent: (event: SessionEventBody): void => {
          this.pushEvent(event);
        },
        awaitOwnerAnswer: (id: string, questionIds: string[]): Promise<OwnerAnswer> =>
          this.awaitOwnerAnswer(id, questionIds),
        // An act's card (11-rogo-toolsets, A2): the waiting status on the stream, as the adapter.
        beginWaiting: (item) => {
          this.pushEvent({
            kind: 'session.status',
            actor: 'system',
            status: 'waiting_owner',
            waitingOn: [item],
          });
          return () => {
            this.pushEvent({ kind: 'session.status', actor: 'system', status: 'thinking' });
          };
        },
      },
      this.params?.toolsets,
    );
  }

  // Push a live event into the stream (wakes a parked consumer, else queues).
  // Session tools never emit terminal done/error events, so no settle here.
  pushEvent(event: SessionEventBody): void {
    if (this.closed) return;
    if (event.kind === 'permission.requested') {
      this.outstandingPermissions.add(event.refId);
    }
    if (event.kind === 'agent.questions' && event.status === 'asked') {
      this.questionBatches.set(event.refId, event.questions);
    }
    const waiter = this.pendingNext.shift();
    if (waiter) {
      waiter({ value: event, done: false });
    } else {
      this.queue.push(event);
    }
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

  events(): AsyncIterable<SessionEventBody> {
    // Single-consumer contract: the real adapter returns the SAME AsyncQueue
    // every call, so a second consumer competes for items rather than getting a
    // fresh replay. We forbid the second call outright to surface the misuse.
    if (this.eventsConsumed) {
      throw new Error('events() is single-consumer and was already called.');
    }
    this.eventsConsumed = true;

    let ended = false;
    return {
      [Symbol.asyncIterator]: (): AsyncIterator<SessionEventBody> => ({
        next: (): Promise<IteratorResult<SessionEventBody>> => {
          if (ended || this.closed) {
            return Promise.resolve({ value: undefined as never, done: true });
          }
          const value = this.queue.shift();
          if (value) {
            // Track outstanding permission prompts as they are emitted so
            // answerPermission can correlate.
            if (value.kind === 'permission.requested') {
              this.outstandingPermissions.add(value.refId);
            }
            if (value.kind === 'session.status' && value.status === 'started') {
              this.settleInitialized(value.providerSessionId ?? '');
            }
            if (
              value.kind === 'session.status' &&
              (value.status === 'ended' || value.status === 'error')
            ) {
              ended = true;
              // Turn loop reached a terminal status — settle onClosed() so the
              // orchestrator reconciles its registry (matches the adapter).
              // The terminal result rides the scripted `terminalResult`, not
              // the event: `session.status` carries no provider result.
              this.settleClosed(
                this.terminalResult === undefined
                  ? { cause: 'terminal' }
                  : { cause: 'terminal', result: this.terminalResult },
              );
            }
            return Promise.resolve({ value, done: false });
          }
          // No more scripted events and not closed: park until close().
          return new Promise<IteratorResult<SessionEventBody>>((resolve) => {
            this.pendingNext.push(resolve);
          });
        },
      }),
    };
  }

  // The fake consumes a message as it is sent: its sender is the turn's at once.
  sendUserMessage(
    text: string,
    _priority?: 'now' | 'next',
    meta?: { readonly by?: string },
  ): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.sentUserMessages.push(text);
    this.sentSenders.push(meta?.by ?? null);
    if (meta?.by !== undefined) this.params?.onMessageConsumed?.(meta.by);
    return Promise.resolve();
  }

  answerOwnerQuestion(callId: string, answers: OwnerAnswerItem[]): Promise<void> {
    if (this.closed) return Promise.resolve();
    const pending = this.pendingOwnerAnswers.get(callId);
    if (!pending) return Promise.resolve();
    let accepted = false;
    for (const answer of answers) {
      // First answer wins — mirrors the adapter (two windows, one card).
      if (pending.expected.has(answer.questionId) && !pending.answers.has(answer.questionId)) {
        pending.answers.set(answer.questionId, answer);
        accepted = true;
      }
    }
    const complete = pending.answers.size >= pending.expected.size;
    // ONE card re-emitted with a new status — mirrors the adapter exactly, so
    // a consumer that merges on refId behaves the same against both (LSP).
    const questions = this.questionBatches.get(callId);
    if (accepted && questions !== undefined) {
      this.pushEvent({
        kind: 'agent.questions',
        actor: 'agent',
        refId: callId,
        questions,
        status: complete ? 'answered' : 'partially_answered',
      });
    }
    if (complete) {
      this.pendingOwnerAnswers.delete(callId);
      this.questionBatches.delete(callId);
      pending.resolve({ pending: false, answers: [...pending.answers.values()] });
    }
    return Promise.resolve();
  }

  answerPermission(toolUseId: string, decision: 'allow' | 'deny', message?: string): Promise<void> {
    // No-op for unknown / already-answered ids, or once closed — mirroring the
    // adapter, which only resolves a pending canUseTool promise for that id.
    if (this.closed || !this.outstandingPermissions.delete(toolUseId)) {
      return Promise.resolve();
    }
    this.permissionAnswers.push({
      toolUseId,
      decision,
      ...(message !== undefined && { message }),
    });
    return Promise.resolve();
  }

  interrupt(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.interruptCount += 1;
    return Promise.resolve();
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    // Resolve parked owner-answer waits as PENDING with the ids still
    // unanswered — an aborted ask must never wedge its handler (mirrors the
    // adapters; code-harness-architecture DD9).
    for (const [, pending] of this.pendingOwnerAnswers) {
      pending.resolve({
        pending: true,
        questionIds: [...pending.expected].filter((id) => !pending.answers.has(id)),
      });
    }
    this.pendingOwnerAnswers.clear();
    const waiters = this.pendingNext;
    this.pendingNext = [];
    for (const resolve of waiters) {
      resolve({ value: undefined as never, done: true });
    }
    this.settleClosed({ cause: 'cancelled' });
    return Promise.resolve();
  }

  onClosed(): Promise<SessionCloseCause> {
    return this.closed_;
  }

  initialized(): Promise<string | null> {
    return this.initialized_;
  }

  private settleInitialized(id: string | null): void {
    if (this.initializedSettled) return;
    this.initializedSettled = true;
    this.resolveInitialized(id);
  }

  private settleClosed(cause: SessionCloseCause): void {
    if (this.closedSettled) return;
    this.closedSettled = true;
    this.settleInitialized(null);
    this.resolveClosed(cause);
  }
}

export class FakeAgentSessionRunner implements IAgentSessionRunner {
  public readonly opened: AgentSessionParams[] = [];
  public lastSession?: FakeAgentSession;
  private script: SessionEventBody[] = [];
  private terminalResult: AgentSessionResult | undefined;
  private seq = 0;

  constructor(script?: SessionEventBody[]) {
    if (script) this.script = script;
  }

  // Set the event sequence the NEXT open() will emit. Scripts must NOT include
  // lifecycle statuses other than 'started' and the terminal — the fake injects
  // 'thinking' and 'idle' (see FakeAgentSession).
  setScript(events: SessionEventBody[]): void {
    this.script = events;
  }

  // What onClosed() reports when the scripted terminal status is reached.
  // `session.status` carries no provider result — the real adapter takes it
  // from the SDK's `result` frame — so a test that asserts on persistence
  // (usage, cost, resultSubtype) supplies it here.
  setTerminalResult(result: AgentSessionResult): void {
    this.terminalResult = result;
  }

  async open(params: AgentSessionParams): Promise<AgentSession> {
    this.opened.push(params);
    // The anchor is written before the first prompt (01-session-resume, Decision 2): the scripted
    // `started` carries the provider id, and the host is told it before the session exists, as
    // the real adapters tell it before their first prompt. A throw refuses the open.
    const started = this.script.find(
      (event) => event.kind === 'session.status' && event.status === 'started',
    );
    const providerSessionId =
      started?.kind === 'session.status' ? (started.providerSessionId ?? null) : null;
    if (providerSessionId !== null && providerSessionId !== '') {
      await params.onSessionStarted?.({ providerSessionId });
    }
    this.seq += 1;
    const session = new FakeAgentSession(
      `fake_ias_${String(this.seq)}`,
      [...this.script],
      params,
      this.terminalResult,
    );
    this.lastSession = session;
    return session;
  }
}

// Wraps a script with adapter-owned lifecycle events: 'thinking' first, and
// 'idle' immediately before a terminal 'ended'/'error'. Any lifecycle statuses
// the caller mistakenly scripted are dropped so the fake is the single owner
// of the lifecycle (matching the real adapter). A scripted 'started' survives:
// it carries the provider session id, which is the script's to choose.
function decorateLifecycle(scripted: SessionEventBody[]): SessionEventBody[] {
  const body = scripted.filter(
    (e) => e.kind !== 'session.status' || e.status === 'started' || isTerminalStatus(e.status),
  );
  const out: SessionEventBody[] = [];
  let opened = false;
  for (const event of body) {
    if (!opened && !(event.kind === 'session.status' && event.status === 'started')) {
      out.push({ kind: 'session.status', actor: 'system', status: 'thinking' });
      opened = true;
    }
    if (event.kind === 'session.status' && event.status === 'started') {
      out.push(event, { kind: 'session.status', actor: 'system', status: 'thinking' });
      opened = true;
      continue;
    }
    if (event.kind === 'session.status' && isTerminalStatus(event.status)) {
      out.push({ kind: 'session.status', actor: 'system', status: 'idle' });
    }
    out.push(event);
  }
  if (!opened) out.push({ kind: 'session.status', actor: 'system', status: 'thinking' });
  return out;
}

function isTerminalStatus(status: string): boolean {
  return status === 'ended' || status === 'error';
}
