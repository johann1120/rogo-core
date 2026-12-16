import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventLogCreateInput } from '../../src/shared/core/domain/event-log.js';
import type { IEventLogRepository } from '../../src/shared/core/ports/EventLogRepository.port.js';

interface ReaderHarness {
  reader: IEventLogRepository;
  crs: readonly [string, string];
  teardown?(): Promise<void>;
}

export function describeEventLogReaderContract(
  name: string,
  make: () => Promise<ReaderHarness>,
): void {
  describe(`EventLogRepository readers — ${name}`, () => {
    let h: ReaderHarness;
    const time = new Date('2199-10-24T00:00:00.000Z');
    const events: EventLogCreateInput[] = [];
    beforeAll(async () => {
      h = await make();
      for (const [crIndex, crId] of h.crs.entries())
        for (let i = 0; i < 3; i += 1) {
          const event: EventLogCreateInput = {
            eventId: randomUUID(),
            eventType: i === 1 ? 'cr.workflow.completed' : 'cr.gate.max_cycles',
            changeRequestId: crId,
            correlationId: `reader-${crIndex}-${i}`,
            occurredAt: new Date(time.getTime() + (i * 2 + crIndex) * 1000),
            entityType: 'change_request',
            entityId: crId,
            eventData: { i },
          };
          events.push(event);
          await h.reader.create(event);
        }
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('retains existing per-CR time/type and batched newest-first readers', async () => {
      const [first, second] = h.crs;
      expect((await h.reader.findByCrSince(first, time, 2)).map((row) => row.eventId)).toEqual(
        events.slice(0, 2).map((row) => row.eventId),
      );
      expect(
        (await h.reader.findByCrAndType(first, 'cr.gate.max_cycles', 100)).map(
          (row) => row.eventId,
        ),
      ).toEqual([events[0]?.eventId, events[2]?.eventId]);
      const latest = await h.reader.latestOfType([...h.crs], ['cr.gate.max_cycles'], 1);
      expect(
        latest.filter((row) => row.changeRequestId === first).map((row) => row.eventId),
      ).toEqual([events[2]?.eventId]);
      expect(
        latest.filter((row) => row.changeRequestId === second).map((row) => row.eventId),
      ).toEqual([events[5]?.eventId]);
    });

    // _plans/failure-logging-and-diagnosis.md, 6.5: `cr_events`' type filter and its one-event read.
    it('filters by type before the limit cuts the page', async () => {
      const [first] = h.crs;
      expect(
        (await h.reader.findByCrSince(first, time, 1, ['cr.workflow.completed'])).map(
          (row) => row.eventId,
        ),
      ).toEqual([events[1]?.eventId]);
      expect(
        (await h.reader.findByCrSince(first, time, 100, ['cr.gate.max_cycles'])).map(
          (row) => row.eventId,
        ),
      ).toEqual([events[0]?.eventId, events[2]?.eventId]);
    });

    it('reads one event of one CR by its row id, and no other CR’s', async () => {
      const [first, second] = h.crs;
      const [row] = await h.reader.findByCrSince(first, time, 1);
      if (row === undefined) throw new Error('no row');
      expect(await h.reader.findOneForCr(first, row.id)).toMatchObject({
        id: row.id,
        eventId: events[0]?.eventId,
        eventData: { i: 0 },
      });
      expect(await h.reader.findOneForCr(second, row.id)).toBeNull();
      expect(await h.reader.findOneForCr(first, randomUUID())).toBeNull();
      expect(await h.reader.findOneForCr(first, 'not-a-uuid')).toBeNull();
    });

    it('reads complete CR history with original timestamps and metadata', async () => {
      const rows = await h.reader.allForCr(h.crs[0]);
      expect(rows.map((row) => row.eventId)).toEqual(events.slice(0, 3).map((row) => row.eventId));
      expect(rows[0]).toMatchObject({
        stream: `cr/${h.crs[0]}`,
        seq: 1,
        occurredAt: time,
        createdAt: time,
        userId: null,
        eventData: { i: 0 },
      });
    });

    it('filters bounded cross-CR redelivery reads and preserves per-CR scope', async () => {
      const input = { types: ['cr.gate.max_cycles'], since: time, limit: 3 };
      expect((await h.reader.since(input)).map((row) => row.eventId)).toEqual([
        events[0]?.eventId,
        events[3]?.eventId,
        events[2]?.eventId,
      ]);
      expect(
        (await h.reader.since({ ...input, changeRequestId: h.crs[1] })).map((row) => row.eventId),
      ).toEqual([events[3]?.eventId, events[5]?.eventId]);
      expect(await h.reader.since({ ...input, types: [] })).toEqual([]);
      expect(await h.reader.since({ ...input, limit: 0 })).toEqual([]);
    });
  });
}
