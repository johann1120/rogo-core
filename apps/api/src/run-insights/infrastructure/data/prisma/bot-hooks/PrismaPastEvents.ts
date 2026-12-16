// The events a redelivery re-sends, read back from `event_log` (_plans/cr-retro/improvement-bot.md,
// 2.5): every hooked event is archived there, with the id it was published with.

import type { IEventLogRepository } from '../../../../../shared/core/ports/EventLogRepository.port.js';

import type { HookedEventType } from '../../../../core/bot-hooks/domain.js';
import type { PastEvent, PastEvents } from '../../../../core/bot-hooks/ports/PastEvents.port.js';

export class PrismaPastEvents implements PastEvents {
  constructor(private readonly events: Pick<IEventLogRepository, 'since'>) {}

  async since(input: {
    types: readonly HookedEventType[];
    since: Date;
    changeRequestId?: string;
    limit: number;
  }): Promise<PastEvent[]> {
    const rows = await this.events.since(input);
    return rows.map((row) => {
      const type = input.types.find((requested) => requested === row.eventType);
      if (type === undefined)
        throw new Error(`Event reader returned unrequested type ${row.eventType}`);
      return {
        eventId: row.eventId,
        type,
        changeRequestId: row.changeRequestId,
        occurredAt: row.createdAt,
        data: row.eventData ?? {},
      };
    });
  }
}
