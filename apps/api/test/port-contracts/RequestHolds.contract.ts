import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  NewRequestHold,
  RequestHolds,
} from '../../src/product/core/ports/RequestHolds.port.js';

const heldAt = new Date('2026-12-21T10:00:00Z');

function hold(customerId: string, requestId: string, opId = 'op-1'): NewRequestHold {
  return { customerId, requestId, opId, heldBy: 'owner-a', heldAt, note: null };
}

const released = (opId: string) => ({ opId, by: 'owner-a', at: new Date('2026-12-21T11:00:00Z') });

export function describeRequestHolds(name: string, build: () => RequestHolds) {
  describe(`RequestHolds — ${name}`, () => {
    it('holds a request once; the same operation replays, another answers the hold it found', async () => {
      const store = build();
      const customerId = randomUUID();
      const requestId = randomUUID();
      const expected = {
        customerId,
        requestId,
        heldBy: 'owner-a',
        heldAt,
        note: null,
        paused: [],
      };
      expect(await store.hold(hold(customerId, requestId))).toEqual({
        outcome: 'held',
        hold: expected,
      });
      expect(await store.hold(hold(customerId, requestId))).toEqual({
        outcome: 'replayed',
        hold: expected,
      });
      expect(await store.hold({ ...hold(customerId, requestId, 'op-2'), heldBy: 'b' })).toEqual({
        outcome: 'already_held',
        hold: expected,
      });
      expect(await store.of(customerId, requestId)).toEqual(expected);
      expect(await store.of(randomUUID(), requestId)).toBeNull();
    });

    it('releases once per operation; a replayed release answers it, a later hold is new', async () => {
      const store = build();
      const customerId = randomUUID();
      const requestId = randomUUID();
      await store.hold(hold(customerId, requestId));
      expect((await store.release(customerId, requestId, released('r-1'))).outcome).toBe(
        'released',
      );
      expect((await store.release(customerId, requestId, released('r-1'))).outcome).toBe(
        'replayed',
      );
      expect((await store.release(customerId, requestId, released('r-2'))).outcome).toBe(
        'not_held',
      );
      expect(await store.of(customerId, requestId)).toBeNull();
      expect((await store.hold(hold(customerId, requestId))).outcome).toBe('replayed');
      expect(await store.of(customerId, requestId)).toBeNull();
      expect((await store.hold(hold(customerId, requestId, 'op-3'))).outcome).toBe('held');
      expect(await store.of(customerId, requestId)).toMatchObject({ requestId });
      expect((await store.release(customerId, randomUUID(), released('r-3'))).outcome).toBe(
        'not_held',
      );
    });

    it('keeps the change requests a hold paused, and lists the held requests asked for', async () => {
      const store = build();
      const customerId = randomUUID();
      const prefix = randomUUID();
      const [one, two, free] = [`${prefix}-1`, `${prefix}-2`, `${prefix}-3`];
      await store.hold(hold(customerId, two));
      await store.hold(hold(customerId, one));
      await store.notePaused(customerId, one, ['cr-2', 'cr-1']);
      await store.notePaused(customerId, one, ['cr-1']);
      await store.notePaused(customerId, free, ['cr-9']);
      const held = await store.ofRequests(customerId, [two, one, free]);
      expect(held.map((h) => [h.requestId, h.paused])).toEqual([
        [one, ['cr-1', 'cr-2']],
        [two, []],
      ]);
      expect(await store.ofRequests(customerId, [])).toEqual([]);
    });
  });
}
