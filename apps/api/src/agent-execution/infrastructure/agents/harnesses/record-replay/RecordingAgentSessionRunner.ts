// C4 — a DECORATOR IAgentSessionRunner that records every session. It wraps an
// inner runner (the real ClaudeSdkInteractiveSessionRunner) and tees the exact
// event stream to a trace file on disk, so a real (possibly failing) session
// becomes a deterministic replay fixture. It is transparent: the bridge still
// drives the inner session's accessors; the decorator only OBSERVES the single-
// consumer events() stream by becoming its sole consumer and re-yielding.
//
// Recording is opt-in (AGENT_SESSION_RECORD_DIR set in env, resolved in wiring
// and INJECTED here — never read from env in this class).

import type { Logger } from '../../../../../logger.js';
import type {
  AgentSession,
  AgentSessionParams,
  IAgentSessionRunner,
  OwnerAnswerItem,
  SessionCloseCause,
  SessionEventBody,
} from '../../../../core/ports/AgentSessionRunner.port.js';

import { type AgentSessionTrace, traceFileName, writeTrace } from './agentSessionTrace.js';

class RecordingAgentSession implements AgentSession {
  private readonly recorded: SessionEventBody[] = [];

  constructor(
    private readonly inner: AgentSession,
    private readonly correlationId: string | undefined,
    private readonly params: AgentSessionParams,
    private readonly dir: string,
    private readonly logger: Logger,
    // Stamp the trace's recordedAt. Injected so the class stays clock-free
    // under test (the wiring passes () => new Date().toISOString()).
    private readonly now: () => string,
  ) {}

  get id(): string {
    return this.inner.id;
  }

  events(): AsyncIterable<SessionEventBody> {
    const source = this.inner.events();
    // Capture the collaborators as locals so the generator below doesn't alias
    // `this` (the generator's own `this` is the iterable object, not the session).
    const recorded = this.recorded;
    const flush = (): void => {
      this.flush();
    };
    return {
      async *[Symbol.asyncIterator](): AsyncGenerator<SessionEventBody> {
        try {
          for await (const event of source) {
            recorded.push(event);
            yield event;
            if (
              event.kind === 'session.status' &&
              (event.status === 'ended' || event.status === 'error')
            ) {
              flush();
            }
          }
        } finally {
          // Stream completed (e.g. close() before a terminal) — persist whatever
          // was seen so even a truncated session is replayable.
          flush();
        }
      },
    };
  }

  sendUserMessage(
    text: string,
    priority?: 'now' | 'next',
    meta?: { readonly by?: string },
  ): Promise<void> {
    return this.inner.sendUserMessage(text, priority, meta);
  }
  answerPermission(toolUseId: string, decision: 'allow' | 'deny', message?: string): Promise<void> {
    return this.inner.answerPermission(toolUseId, decision, message);
  }
  answerOwnerQuestion(callId: string, answers: OwnerAnswerItem[]): Promise<void> {
    return this.inner.answerOwnerQuestion(callId, answers);
  }
  interrupt(): Promise<void> {
    return this.inner.interrupt();
  }
  close(): Promise<void> {
    return this.inner.close();
  }
  onClosed(): Promise<SessionCloseCause> {
    return this.inner.onClosed();
  }
  initialized(): Promise<string | null> {
    return this.inner.initialized();
  }

  private flushed = false;
  private flush(): void {
    if (this.flushed) return;
    this.flushed = true;
    const trace: AgentSessionTrace = {
      version: 1,
      correlationId: this.correlationId,
      params: {
        cwd: this.params.cwd,
        model: this.params.model,
        permissionMode: this.params.permissionMode,
        authMode: this.params.authMode,
      },
      events: this.recorded,
      recordedAt: this.now(),
    };
    try {
      const file = writeTrace(this.dir, traceFileName(this.correlationId, this.inner.id), trace);
      this.logger.info(
        { correlationId: this.correlationId, file, events: this.recorded.length },
        'agent_session.trace.recorded',
      );
    } catch (error) {
      this.logger.warn(
        { correlationId: this.correlationId, error },
        'agent_session.trace.record_failed',
      );
    }
  }
}

export class RecordingAgentSessionRunner implements IAgentSessionRunner {
  constructor(
    private readonly inner: IAgentSessionRunner,
    private readonly dir: string,
    private readonly logger: Logger,
    private readonly now: () => string,
  ) {}

  async open(params: AgentSessionParams): Promise<AgentSession> {
    const session = await this.inner.open(params);
    return new RecordingAgentSession(
      session,
      params.correlationId,
      params,
      this.dir,
      this.logger,
      this.now,
    );
  }
}
