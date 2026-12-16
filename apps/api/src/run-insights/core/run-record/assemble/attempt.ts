// Part `attempt`: the `activity_records` row in full, its sessions (failed-over attempts
// included), model requests, turns, step comments and tickets with their session events.

import { jsonPart } from '../domain/part.js';
import type { Assembled, AttemptAssembler, AttemptInput } from './assembler.js';

export const ATTEMPT_KIND = 'attempt';

export function attemptAssembler(): AttemptAssembler {
  return {
    kind: ATTEMPT_KIND,
    assemble: ({ rows, key }: AttemptInput): Promise<Assembled> =>
      Promise.resolve({
        parts: [
          {
            role: `attempts/${key}`,
            part: jsonPart(ATTEMPT_KIND, {
              record: rows.record,
              sessions: rows.sessions.map((session) => session.row),
              modelRequests: rows.modelRequests,
              turns: rows.turns,
              comments: rows.comments,
              tickets: rows.tickets,
            }),
          },
        ],
        gaps: [],
      }),
  };
}
