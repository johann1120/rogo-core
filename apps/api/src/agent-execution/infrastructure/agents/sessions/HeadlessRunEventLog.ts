// A headless run's thread (_plans/mvp-rework/04-join-any-session.md, "Watching a headless run"):
// every event the run emits (`RunParams.onEvent`) is appended to the session log under the
// step's session key — 01's `stepSessionKey(seat)`, the key of the anchor, the lease, the
// conversation and the chat — and the stored event is then published on the session event relay,
// for the api to emit to the key's room. Log, then relay: pub/sub may lose a message, the row is
// already stored, and a viewer that sees a gap in `seq` reads the tail again.
//
// `onEvent` is synchronous (a runner never waits on its viewers): events queue here and are
// written one at a time, in the order they came, so `seq` follows the run. A failed write is
// logged and dropped; the run goes on. `flush()` waits for what is queued (the executor awaits it
// as the run ends). Transient drafts (`agent.text.delta`, `tool.progress`) are never logged.

import type { Logger } from 'pino';

import { stampSessionEvent } from '../../../core/agent-sessions/session-event-envelope.js';
import type { IAgentSessionLog } from '../../../core/ports/AgentSessionLog.port.js';
import type { ISessionEventRelay } from '../../../core/ports/SessionEventRelay.port.js';
import type { SessionEventBody } from '../../../core/ports/session-tools.js';
import { frameBound, type InFrame } from './frame-bound.js';

const TRANSIENT_KINDS: ReadonlySet<string> = new Set(['agent.text.delta', 'tool.progress']);

export interface HeadlessRunEventLogDeps {
  readonly log: IAgentSessionLog;
  // Absent where none is wired: the events are still stored.
  readonly relay?: ISessionEventRelay;
  readonly logger: Pick<Logger, 'warn'>;
}

export class HeadlessRunEventLog {
  private chain: Promise<void> = Promise.resolve();
  // The drive's frame, for the lines the write chain says later (run-logging 3.6).
  private readonly inFrame: InFrame = frameBound();

  // `turnId` groups the run's events in the thread: one turn per attempt.
  constructor(
    readonly key: string,
    private readonly turnId: string,
    private readonly deps: HeadlessRunEventLogDeps,
  ) {}

  readonly onEvent = (body: SessionEventBody): void => {
    if (TRANSIENT_KINDS.has(body.kind)) return;
    const draft = stampSessionEvent(body, this.turnId);
    this.chain = this.chain.then(async () => {
      try {
        const stored = await this.deps.log.append(this.key, draft);
        await this.deps.relay?.publish(stored).catch((error: unknown) => {
          this.inFrame(() => {
            this.deps.logger.warn(
              { key: this.key, kind: body.kind, err: error },
              'headless_run.event.relay_failed',
            );
          });
        });
      } catch (error) {
        this.inFrame(() => {
          this.deps.logger.warn(
            { key: this.key, kind: body.kind, err: error },
            'headless_run.event.append_failed',
          );
        });
      }
    });
  };

  // Everything queued so far is written (or given up on).
  flush(): Promise<void> {
    return this.chain;
  }
}
