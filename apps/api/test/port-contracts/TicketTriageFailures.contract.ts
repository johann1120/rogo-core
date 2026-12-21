import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  TicketTriageFailure,
  TicketTriageFailures,
} from '../../src/product/core/ports/TicketTriageFailures.port.js';

function failure(
  connectionId: string,
  ticketId: string,
  overrides: Partial<TicketTriageFailure> = {},
): TicketTriageFailure {
  return {
    connectionId,
    ticketId,
    attempts: 1,
    lastFailure: 'judge_invalid',
    firstFailedAt: new Date('2026-12-21T10:00:00Z'),
    lastFailedAt: new Date('2026-12-21T10:00:00Z'),
    givenUpAt: null,
    labelWritten: false,
    ...overrides,
  };
}

export function describeTicketTriageFailures(name: string, build: () => TicketTriageFailures) {
  describe(`TicketTriageFailures — ${name}`, () => {
    it('keeps one failure per ticket of a connection, oldest first, replaced on save', async () => {
      const store = build();
      const connectionId = randomUUID();
      const later = failure(connectionId, '2', { firstFailedAt: new Date('2026-12-21T11:00:00Z') });
      await store.save(later);
      await store.save(failure(connectionId, '1'));
      await store.save(failure(randomUUID(), '1'));
      await store.save(failure(connectionId, '1', { attempts: 2, lastFailure: 'board_not_found' }));
      expect(await store.list(connectionId)).toEqual([
        failure(connectionId, '1', { attempts: 2, lastFailure: 'board_not_found' }),
        later,
      ]);
    });

    it('lists only given-up tickets across connections and forgets a cleared one', async () => {
      const store = build();
      const connectionId = randomUUID();
      const given = failure(connectionId, '7', {
        attempts: 3,
        givenUpAt: new Date('2026-12-21T12:00:00Z'),
        labelWritten: true,
      });
      await store.save(given);
      await store.save(failure(connectionId, '8'));
      expect(await store.givenUp()).toEqual([given]);
      await store.clear(connectionId, '7');
      expect(await store.givenUp()).toEqual([]);
      expect(await store.list(connectionId)).toEqual([failure(connectionId, '8')]);
    });
  });
}
