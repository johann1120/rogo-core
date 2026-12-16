// In-memory IAgentSessionLog — an append-only array per ticket, which is
// exactly what the bridge's old volatile replay backlog was, except that it
// now lives behind the same contract as the Prisma table and is never
// truncated or cleared on detach.

import type { SessionEvent, SessionEventDraft } from '@rogo/api-schemas';
import { sessionEventSchema } from '@rogo/api-schemas';

import type { IAgentSessionLog } from '../../../../agent-execution/core/ports/AgentSessionLog.port.js';

import type { InMemoryStore } from './store.js';

export class FakeAgentSessionLog implements IAgentSessionLog {
  constructor(private readonly store: InMemoryStore) {}

  append(ticketId: string, draft: SessionEventDraft): Promise<SessionEvent> {
    const events = this.store.agentSessionEvents.get(ticketId) ?? [];
    // Same rule as the real table: seq is 1-based and strictly increasing, so
    // it is the array length + 1 (the array is append-only).
    const event = sessionEventSchema.parse({ ...draft, ticketId, seq: events.length + 1 });
    events.push(event);
    this.store.agentSessionEvents.set(ticketId, events);
    return Promise.resolve(event);
  }

  readSince(ticketId: string, since: number, limit?: number): Promise<SessionEvent[]> {
    const events = (this.store.agentSessionEvents.get(ticketId) ?? []).filter(
      (event) => event.seq > since,
    );
    return Promise.resolve(limit === undefined ? events : events.slice(0, limit));
  }

  readLatest(ticketId: string, limit: number): Promise<SessionEvent[]> {
    const events = this.store.agentSessionEvents.get(ticketId) ?? [];
    return Promise.resolve(limit >= events.length ? [...events] : events.slice(-limit));
  }
}
