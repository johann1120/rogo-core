// C4 — replay. An IAgentSessionRunner that, instead of calling the SDK, emits a
// previously RECORDED event stream from a trace file. Selected explicitly by the
// operator (AGENT_SESSION_REPLAY=<trace file>) — NO silent fallback: if replay
// is requested the SDK is never touched, and a missing/invalid trace fails loud
// at open(). Turns a real failed session into a deterministic regression that
// reproduces the exact (normally random) agent behaviour.
//
// Events are emitted VERBATIM — the trace already contains the adapter-owned
// status events, so unlike the in-memory fake nothing is re-decorated. Steering
// accessors (sendUserMessage / answerPermission / interrupt) are no-ops: a
// recording cannot truly be steered, it just plays back.
//
// One thing is NOT a recording: the session tools. A recorded `tool_use` that
// names one of the session's own in-process tools (request-intake §3 — the
// wire name `mcp__<server>__<tool>`, or the bare name) runs that tool's REAL
// handler, exactly as the SDK host would have. The model's choices are the
// recording; what our code does with them (persist the submitted draft,
// signal the workflow, emit the structured-channel event) is code and must
// happen for real, or a replayed intake session leaves the workflow parked
// forever with nothing to advance on. Events the handler emits are yielded
// right after the `tool_use`, ahead of the recorded `tool_result`. Owner asks
// resolve empty (a recording cannot be steered); a thrown handler surfaces as
// a terminal `error` event — fail loud, never a silent half-replay.

import { setTimeout as sleep } from 'node:timers/promises';

import { toolWireName } from '../../../../../change-requests/core/structured-contract/index.js';
import type {
  AgentSession,
  AgentSessionParams,
  IAgentSessionRunner,
  SessionCloseCause,
  SessionEventBody,
} from '../../../../core/ports/AgentSessionRunner.port.js';
import type { SessionToolServer } from '../../../../core/ports/session-tools.js';

// The session-tool half of a replay: the tools the service handed open(), and
// the ids their handlers see on the context.
interface ReplayToolHost {
  server: SessionToolServer;
  ticketId?: string;
  correlationId?: string;
}

import { errorMessage } from '@rogo/api-schemas/primitives';
import { type AgentSessionTrace, readTrace } from './agentSessionTrace.js';

class ReplayAgentSession implements AgentSession {
  private readonly queue: SessionEventBody[];
  private eventsConsumed = false;
  private closed = false;
  private pendingNext: ((r: IteratorResult<SessionEventBody>) => void)[] = [];

  private resolveClosed!: (cause: SessionCloseCause) => void;
  private readonly closed_ = new Promise<SessionCloseCause>((resolve) => {
    this.resolveClosed = resolve;
  });
  private closedSettled = false;

  private resolveInitialized!: (id: string | null) => void;
  private readonly initialized_ = new Promise<string | null>((resolve) => {
    this.resolveInitialized = resolve;
  });
  private initializedSettled = false;

  constructor(
    public readonly id: string,
    events: SessionEventBody[],
    // ms to wait before emitting each event. 0 = instant (unit tests). A small
    // value paces the replay like a real streaming session, so a reconnecting/
    // joining socket overlaps the stream instead of arriving after it completed
    // (and its backlog was cleared).
    private readonly delayMs = 0,
    private readonly toolHost: ReplayToolHost | null = null,
  ) {
    this.queue = [...events];
  }

  private toolCalls = 0;

  // Run the real handler behind a recorded call to one of the session's own
  // tools. Anything it emits is queued to play next; a throw ends the replay
  // with an `error` event rather than continuing as if the call had worked.
  private async runSessionTool(event: {
    toolName: string;
    input?: Record<string, unknown> | undefined;
  }): Promise<void> {
    if (this.toolHost === null) return;
    const { server } = this.toolHost;
    const def = server.tools.find(
      (t) =>
        t.name === event.toolName || toolWireName(server.serverName, t.name) === event.toolName,
    );
    if (def === undefined) return;
    this.toolCalls += 1;
    const emitted: SessionEventBody[] = [];
    try {
      await def.handler(event.input ?? {}, {
        callId: `stc_replay_${String(this.toolCalls)}`,
        ...(this.toolHost.ticketId !== undefined && { ticketId: this.toolHost.ticketId }),
        ...(this.toolHost.correlationId !== undefined && {
          correlationId: this.toolHost.correlationId,
        }),
        emitEvent: (e: SessionEventBody): void => {
          emitted.push(e);
        },
        awaitOwnerAnswer: () => Promise.resolve({ pending: false, answers: [] }),
      });
    } catch (error) {
      emitted.push({
        kind: 'session.status',
        actor: 'system',
        status: 'error',
        reason: `replay: session tool ${event.toolName} failed — ${errorMessage(error)}`,
      });
    }
    this.queue.unshift(...emitted);
  }

  events(): AsyncIterable<SessionEventBody> {
    if (this.eventsConsumed) {
      throw new Error('events() is single-consumer and was already called.');
    }
    this.eventsConsumed = true;
    let ended = false;
    const nextValue = (): IteratorResult<SessionEventBody> | undefined => {
      if (ended || this.closed) return { value: undefined as never, done: true };
      const value = this.queue.shift();
      if (!value) return undefined;
      if (value.kind === 'session.status' && value.status === 'started') {
        this.settleInitialized(value.providerSessionId ?? '');
      }
      if (
        value.kind === 'session.status' &&
        (value.status === 'ended' || value.status === 'error')
      ) {
        ended = true;
        // Mirror the adapter: a replayed terminal settles onClosed(). The
        // recorded trace holds no provider result — `session.status` carries
        // none — so a replay reports the cause only.
        this.settleClosed({ cause: 'terminal' });
      }
      return { value, done: false };
    };
    return {
      [Symbol.asyncIterator]: (): AsyncIterator<SessionEventBody> => ({
        next: async (): Promise<IteratorResult<SessionEventBody>> => {
          if (this.delayMs > 0 && !ended && !this.closed && this.queue.length > 0) {
            await sleep(this.delayMs);
          }
          const result = nextValue();
          if (result) {
            if (!result.done && result.value.kind === 'tool.started') {
              await this.runSessionTool(result.value);
            }
            return result;
          }
          // Trace exhausted with no terminal event — park until close().
          return new Promise<IteratorResult<SessionEventBody>>((resolve) => {
            this.pendingNext.push(resolve);
          });
        },
      }),
    };
  }

  sendUserMessage(): Promise<void> {
    return Promise.resolve();
  }
  answerPermission(): Promise<void> {
    return Promise.resolve();
  }
  // Replay no-ops ALL steering — question/answer round-trips are untestable
  // under session replay by construction (fakes + Playwright cover them).
  answerOwnerQuestion(): Promise<void> {
    return Promise.resolve();
  }
  interrupt(): Promise<void> {
    return Promise.resolve();
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    const waiters = this.pendingNext;
    this.pendingNext = [];
    for (const resolve of waiters) resolve({ value: undefined as never, done: true });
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

export class RecordedAgentSessionRunner implements IAgentSessionRunner {
  private seq = 0;
  // The trace is loaded eagerly in the constructor so a bad path fails at wiring
  // time (fail-loud), not on the first session open.
  private readonly trace: AgentSessionTrace;

  constructor(
    traceFile: string,
    private readonly delayMs = 0,
  ) {
    this.trace = readTrace(traceFile);
  }

  open(params: AgentSessionParams): Promise<AgentSession> {
    this.seq += 1;
    const toolHost: ReplayToolHost | null =
      params.sessionTools === undefined
        ? null
        : {
            server: params.sessionTools,
            ...(params.ticketId !== undefined && { ticketId: params.ticketId }),
            ...(params.correlationId !== undefined && { correlationId: params.correlationId }),
          };
    return Promise.resolve(
      new ReplayAgentSession(
        `replay_ias_${String(this.seq)}`,
        this.trace.events,
        this.delayMs,
        toolHost,
      ),
    );
  }
}
