import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventLogDraft, IEventLog } from '../../src/shared/core/ports/EventLog.port.js';

interface EventLogHarness {
  log: IEventLog;
  forget?(streams: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

function draft(over: Partial<EventLogDraft> = {}): EventLogDraft {
  return {
    eventId: randomUUID(),
    eventType: 'contract.event',
    changeRequestId: null,
    correlationId: 'contract',
    occurredAt: new Date('2026-10-24T00:00:00.000Z'),
    entityType: 'contract',
    entityId: null,
    eventData: { message: 'original' },
    userId: 'contract',
    ...over,
  } as EventLogDraft;
}

export function describeEventLogContract(name: string, make: () => Promise<EventLogHarness>): void {
  describe(`EventLog contract — ${name}`, () => {
    let h: EventLogHarness;
    const streams: string[] = [];
    const fresh = (): string => {
      const stream = `platform/contract/${randomUUID()}`;
      streams.push(stream);
      return stream;
    };
    beforeAll(async () => {
      h = await make();
    });
    afterAll(async () => {
      await h.forget?.(streams);
      await h.teardown?.();
    });

    it('assigns independent gap-free stream sequences and reads after a bounded cursor', async () => {
      const a = fresh();
      const b = fresh();
      const first = await h.log.append(a, draft());
      const second = await h.log.append(a, draft());
      const other = await h.log.append(b, draft());
      expect([first.seq, second.seq, other.seq]).toEqual([1, 2, 1]);
      expect((await h.log.read(a, 0, 1)).map((row) => row.id)).toEqual([first.id]);
      expect((await h.log.read(a, 1, 100)).map((row) => row.id)).toEqual([second.id]);
      expect(await h.log.read(a, 2, 100)).toEqual([]);
    });

    it('orders concurrent appends without gaps', async () => {
      const stream = fresh();
      const rows = await Promise.all(
        Array.from({ length: 16 }, () => h.log.append(stream, draft())),
      );
      expect(new Set(rows.map((row) => row.id)).size).toBe(16);
      expect((await h.log.read(stream, 0, 100)).map((row) => row.seq)).toEqual(
        Array.from({ length: 16 }, (_, i) => i + 1),
      );
    });

    it('stores concurrent retries once and consumes no extra sequence', async () => {
      const stream = fresh();
      const event = draft();
      const rows = await Promise.all(Array.from({ length: 8 }, () => h.log.append(stream, event)));
      expect(new Set(rows.map((row) => row.id)).size).toBe(1);
      expect(rows.map((row) => row.seq)).toEqual(Array.from({ length: 8 }, () => 1));
      expect((await h.log.append(stream, draft())).seq).toBe(2);
    });

    it('deduplicates a global event identity racing across different streams without a sequence gap', async () => {
      const a = fresh();
      const b = fresh();
      const event = draft();
      const [first, second] = await Promise.all([h.log.append(a, event), h.log.append(b, event)]);
      expect(first.id).toBe(second.id);
      expect(first.stream).toBe(second.stream);
      expect((await h.log.read(a, 0, 100)).length + (await h.log.read(b, 0, 100)).length).toBe(1);
      expect((await h.log.append(a, draft())).seq).toBe(first.stream === a ? 2 : 1);
      expect((await h.log.append(b, draft())).seq).toBe(first.stream === b ? 2 : 1);
    });

    it('keeps the first payload and timestamp on a delayed retry', async () => {
      const stream = fresh();
      const event = draft();
      const first = await h.log.append(stream, event);
      const again = await h.log.append(stream, {
        ...event,
        eventData: { changed: true },
        occurredAt: new Date('2026-10-25T00:00:00.000Z'),
      });
      expect(again).toEqual(first);
      expect(await h.log.read(stream, 0, 100)).toEqual([first]);
    });

    it('preserves nullable legacy event identity, row identity, payload and author', async () => {
      const stream = fresh();
      const id = randomUUID();
      const event: EventLogDraft = {
        ...draft(),
        eventId: null,
        id,
        eventData: null,
        correlationId: null,
        entityType: null,
        userId: 'historical-import',
      };
      const first = await h.log.append(stream, event);
      expect(first).toMatchObject({
        id,
        eventId: null,
        eventData: null,
        correlationId: null,
        entityType: null,
        userId: 'historical-import',
        seq: 1,
      });
      expect(await h.log.append(stream, event)).toEqual(first);
      expect((await h.log.append(stream, { ...event, id: randomUUID() })).seq).toBe(2);
    });

    it('accepts platform event types independently of workflow event types', async () => {
      const stream = fresh();
      const event = draft({ eventType: 'setting.set', entityType: 'setting', userId: 'operator' });
      expect(await h.log.append(stream, event)).toMatchObject({
        eventType: 'setting.set',
        entityType: 'setting',
        userId: 'operator',
        changeRequestId: null,
      });
    });

    it('returns independent metadata and payload copies', async () => {
      const stream = fresh();
      const event = draft();
      const stored = await h.log.append(stream, event);
      if (event.eventData !== null) event.eventData['message'] = 'mutated input';
      event.occurredAt.setUTCFullYear(2000);
      if (stored.eventData !== null) stored.eventData['message'] = 'mutated output';
      stored.createdAt.setUTCFullYear(2001);
      expect((await h.log.read(stream, 0, 100))[0]).toMatchObject({
        eventData: { message: 'original' },
        occurredAt: new Date('2026-10-24T00:00:00.000Z'),
        createdAt: new Date('2026-10-24T00:00:00.000Z'),
      });
    });

    it('bounds empty and nonpositive reads', async () => {
      const stream = fresh();
      expect(await h.log.read(stream, 0, 100)).toEqual([]);
      await h.log.append(stream, draft());
      expect(await h.log.read(stream, 0, 0)).toEqual([]);
      expect(await h.log.read(stream, 0, -1)).toEqual([]);
    });
  });
}
