// Part `events`: the CR's `event_log` rows. A final record waits until the log holds the CR's
// terminal `cr.workflow.*` event (the archiver is a consumer of its own).

import { jsonPart } from '../domain/part.js';
import type { EventSource } from '../ports/RunSources.port.js';
import type { Assembled, CrAssembler, CrInput } from './assembler.js';

export const EVENTS_KIND = 'events';

export function eventsAssembler(source: EventSource): CrAssembler {
  return {
    kind: EVENTS_KIND,
    async assemble({ changeRequestId, kind, cr }: CrInput): Promise<Assembled> {
      const { rows, hasTerminal } = await source.events(changeRequestId);
      return {
        parts: [{ role: EVENTS_KIND, part: jsonPart(EVENTS_KIND, { events: rows }) }],
        gaps: [],
        // A deleted CR's log went with it; nothing more will arrive.
        ...(kind === 'final' &&
          cr !== null &&
          !hasTerminal && {
            notReady: 'event_log has no terminal cr.workflow event yet',
          }),
      };
    },
  };
}
