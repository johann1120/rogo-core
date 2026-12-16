// The events a person's redelivery re-sends (_plans/cr-retro/improvement-bot.md, 2.5): read back
// from the event log, so an event from before the hook was made reaches it too.

import type { HookedEventType } from '../domain.js';

export interface PastEvent {
  // Null for an event published with none (the fold derives one).
  eventId: string | null;
  type: HookedEventType;
  changeRequestId: string | null;
  occurredAt: Date;
  data: Record<string, unknown>;
}

export interface PastEvents {
  // Events of these types since a time, oldest first; of one change request when it is named.
  since(input: {
    types: readonly HookedEventType[];
    since: Date;
    changeRequestId?: string;
    limit: number;
  }): Promise<PastEvent[]>;
}
