// The session event relay over Redis pub/sub (_plans/mvp-rework/04-join-any-session.md,
// "Watching a headless run"): the worker publishes each stored event of a headless run on
// `rogo:session-events`; the api subscribes and emits it to the session key's room. Pub/sub,
// not the workflow stream: no stream consumer should see the volume. A lost message costs a viewer
// nothing it cannot read back: the row is stored, and a gap in `seq` makes it read the tail.
//
// A subscribed ioredis connection can issue nothing else, so the subscriber is a connection of
// its own, opened on the first `subscribe`.

import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import type { ISessionEventRelay } from '../../../agent-execution/core/ports/SessionEventRelay.port.js';
import type { SessionEvent } from '../../../agent-execution/core/ports/session-tools.js';

export const SESSION_EVENTS_CHANNEL = 'rogo:session-events';

export class RedisSessionEventRelay implements ISessionEventRelay {
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private subscriber: Pick<Redis, 'subscribe' | 'on'> | null = null;

  constructor(
    private readonly client: Pick<Redis, 'publish'>,
    // A fresh connection for the subscriber (`client.duplicate()`).
    private readonly openSubscriber: () => Pick<Redis, 'subscribe' | 'on'>,
    private readonly logger: Pick<Logger, 'warn'>,
  ) {}

  async publish(event: SessionEvent): Promise<void> {
    await this.client.publish(SESSION_EVENTS_CHANNEL, JSON.stringify(event));
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    this.ensureSubscribed();
    return () => {
      this.listeners.delete(listener);
    };
  }

  private ensureSubscribed(): void {
    if (this.subscriber !== null) return;
    const subscriber = this.openSubscriber();
    this.subscriber = subscriber;
    subscriber.on('message', (channel: string, message: string) => {
      if (channel !== SESSION_EVENTS_CHANNEL) return;
      const parsed = parseEvent(message);
      if (parsed.event === null) {
        this.logger.warn(
          { channel, bytes: message.length, ...(parsed.err !== undefined && { err: parsed.err }) },
          'session_events.relay.unreadable',
        );
        return;
      }
      const { event } = parsed;
      for (const listener of this.listeners) {
        try {
          listener(event);
        } catch (error) {
          this.logger.warn(
            { key: event.ticketId, err: error },
            'session_events.relay.listener_failed',
          );
        }
      }
    });
    void subscriber.subscribe(SESSION_EVENTS_CHANNEL).catch((error: unknown) => {
      this.logger.warn({ err: error }, 'session_events.relay.subscribe_failed');
    });
  }
}

// A message this code did not write is dropped: it never reaches a room. Not JSON keeps the parse
// error for the line that says so.
function parseEvent(message: string): { event: SessionEvent | null; err?: unknown } {
  let value: Partial<SessionEvent> | null;
  try {
    value = JSON.parse(message) as Partial<SessionEvent> | null;
  } catch (error) {
    return { event: null, err: error };
  }
  if (value === null || typeof value !== 'object') return { event: null };
  if (typeof value.ticketId !== 'string' || typeof value.seq !== 'number') return { event: null };
  if (typeof value.kind !== 'string' || typeof value.id !== 'string') return { event: null };
  return { event: value as SessionEvent };
}
