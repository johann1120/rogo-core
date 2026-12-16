import { randomUUID } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import type {
  WorkflowEvent,
  WorkflowEventType,
} from '../../../src/change-requests/core/domain/workflow.js';
import { InMemorySignalOutbox } from '../../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';
import { EventLogOrphanError } from '../../../src/shared/core/domain/errors.js';
import { encodeEventEnvelope } from '../../../src/shared/core/domain/workflow-event-log.js';
import type { IEventTransport } from '../../../src/shared/core/ports/EventDelivery.port.js';
import type {
  EventLogDraft,
  IEventLog,
  LoggedEvent,
} from '../../../src/shared/core/ports/EventLog.port.js';
import { DurableEventPublisher } from '../../../src/shared/infrastructure/events/DurableEventPublisher.js';
import {
  EventDeliveryRelay,
  startEventDeliveryRelay,
} from '../../../src/shared/infrastructure/events/EventDeliveryRelay.js';

function event(over: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    type: 'cr.activity.started',
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    occurredAt: '2026-01-01T00:00:00.000Z',
    data: {},
    ...over,
  };
}

function harness() {
  const deliveries = new InMemorySignalOutbox();
  const records: LoggedEvent[] = [];
  const append = vi.fn<IEventLog['append']>(async (stream, draft) => {
    const existing = records.find((row) => row.eventId === draft.eventId);
    const row: LoggedEvent = existing ?? {
      ...draft,
      id: randomUUID(),
      stream,
      seq: records.length + 1,
      userId: null,
      createdAt: new Date(),
    };
    if (existing === undefined) records.push(row);
    if (draft.envelope !== undefined)
      await deliveries.writeEventIn(undefined, {
        eventId: draft.eventId ?? row.id,
        envelope: draft.envelope,
        at: row.createdAt,
      });
    return row;
  });
  const log: IEventLog = { append, read: () => Promise.resolve(records) };
  const transient = { publish: vi.fn(() => Promise.resolve()) };
  const transport = {
    publishEnvelope: vi.fn<IEventTransport['publishEnvelope']>(() => Promise.resolve()),
  };
  const warn = vi.fn();
  const relay = new EventDeliveryRelay(deliveries, transport, { warn });
  const publisher = new DurableEventPublisher(log, transient, () => relay.run(), { warn });
  return { deliveries, records, append, transient, transport, warn, relay, publisher };
}

async function draftOf(e: WorkflowEvent): Promise<EventLogDraft> {
  const h = harness();
  await h.publisher.publish(e);
  const draft = h.append.mock.calls[0]?.[1];
  if (draft === undefined) throw new Error('event was not appended');
  return draft;
}

describe('DurableEventPublisher', () => {
  it('bypasses durable history for cr.changed and keeps the transient publish', async () => {
    const h = harness();
    const e = event({ type: 'cr.changed' });
    await h.publisher.publish(e);
    expect(h.append).not.toHaveBeenCalled();
    expect(h.transient.publish).toHaveBeenCalledWith(e);
    expect(h.transport.publishEnvelope).not.toHaveBeenCalled();
  });

  it('commits history and its queue before transport, and a deterministic retry publishes once', async () => {
    const h = harness();
    const e = event({ eventId: 'workflow:seq:1', data: { z: 1, a: { b: 2, a: 1 } } });
    h.transport.publishEnvelope.mockImplementation(async () => {
      expect(h.records).toHaveLength(1);
      expect(await h.deliveries.pendingEvents(10)).toHaveLength(1);
    });
    await h.publisher.publish(e);
    await h.publisher.publish(e);
    expect(h.records).toHaveLength(1);
    expect(h.transport.publishEnvelope).toHaveBeenCalledTimes(1);
    expect(h.transport.publishEnvelope.mock.calls[0]?.[0]).toBe(encodeEventEnvelope(e));
  });

  it('retains failed transport deliveries and retries them in original order', async () => {
    const h = harness();
    h.transport.publishEnvelope.mockRejectedValue(new Error('Redis down'));
    const a = event({ eventId: 'a' });
    const b = event({ eventId: 'b', type: 'cr.activity.completed' });
    await h.publisher.publish(a);
    await h.publisher.publish(b);
    expect(h.records).toHaveLength(2);
    expect(await h.deliveries.pendingEvents(10)).toHaveLength(2);
    h.transport.publishEnvelope.mockReset();
    h.transport.publishEnvelope.mockResolvedValue();
    expect(await h.relay.run()).toBe(2);
    expect(h.transport.publishEnvelope.mock.calls.map(([envelope]) => envelope)).toEqual([
      encodeEventEnvelope(a),
      encodeEventEnvelope(b),
    ]);
    expect(await h.deliveries.pendingEvents(10)).toEqual([]);
    expect(await h.relay.run()).toBe(0);
  });

  // Formerly durable-event-delivery.e2e "deduplicates a transport success whose outbox
  // acknowledgement failed". The relay half: the delivery stays queued and the retry hands the
  // transport the same delivery id. The transport here keeps one message per delivery id, as the
  // Redis adapter's marker does (that Lua script's own run needs Redis and is not tested here).
  it('an outbox ack that fails after a publish is retried by the relay with the same delivery id', async () => {
    const h = harness();
    const stream: string[] = [];
    const delivered = new Set<string>();
    h.transport.publishEnvelope.mockImplementation((envelope, deliveryId) => {
      if (deliveryId === undefined) throw new Error('no delivery id');
      if (!delivered.has(deliveryId)) {
        delivered.add(deliveryId);
        stream.push(envelope);
      }
      return Promise.resolve();
    });
    const ack = vi
      .spyOn(h.deliveries, 'markEventPublished')
      .mockRejectedValueOnce(new Error('database acknowledgement lost'));
    const e = event({ eventId: 'ack-lost' });

    await h.publisher.publish(e);

    expect(stream).toEqual([encodeEventEnvelope(e)]);
    const pending = await h.deliveries.pendingEvents(10);
    expect(pending).toHaveLength(1);
    const deliveryId = pending[0]?.id;
    expect(h.transport.publishEnvelope.mock.calls.map(([, id]) => id)).toEqual([deliveryId]);

    expect(await h.relay.run()).toBe(1);
    expect(h.transport.publishEnvelope.mock.calls.map(([, id]) => id)).toEqual([
      deliveryId,
      deliveryId,
    ]);
    expect(ack).toHaveBeenCalledTimes(2);
    expect(await h.deliveries.pendingEvents(10)).toEqual([]);
    expect(stream).toEqual([encodeEventEnvelope(e)]);
    expect(await h.relay.run()).toBe(0);
  });

  it('keeps a gone CR on the original transport, and propagates every other persistence failure', async () => {
    const h = harness();
    h.append.mockRejectedValueOnce(new EventLogOrphanError('cr-gone'));
    await expect(
      h.publisher.publish(event({ changeRequestId: 'cr-gone' })),
    ).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledWith(
      expect.objectContaining({ changeRequestId: 'cr-gone', eventType: 'cr.activity.started' }),
      'events.orphan_cr.skipped',
    );
    expect(h.transport.publishEnvelope).not.toHaveBeenCalled();
    expect(h.transient.publish).toHaveBeenCalledWith(event({ changeRequestId: 'cr-gone' }));
    h.append.mockRejectedValueOnce(new Error('database disconnected'));
    await expect(h.publisher.publish(event())).rejects.toThrow('database disconnected');
  });

  it('propagates a gone CR transport outage so the original signal remains retryable', async () => {
    const h = harness();
    h.append.mockRejectedValue(new EventLogOrphanError('cr-gone'));
    h.transient.publish.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(h.publisher.publish(event({ changeRequestId: 'cr-gone' }))).rejects.toThrow(
      'Redis unavailable',
    );
    expect(h.records).toEqual([]);
    expect(await h.deliveries.pendingEvents(10)).toEqual([]);
  });

  it('keeps absent wire eventId empty while assigning an internal durable identity', async () => {
    const draft = await draftOf(event({ changeRequestId: '' }));
    expect(draft.eventId).toMatch(/^[a-f0-9-]{36}$/);
    expect(JSON.parse(draft.envelope ?? '[]')).toEqual(expect.arrayContaining(['eventId', '']));
  });

  it('stores CR-less events and empty phase ids with null identities', async () => {
    expect(
      await draftOf(event({ type: 'run_analysis.answered', changeRequestId: '' })),
    ).toMatchObject({ changeRequestId: null, entityType: 'workflow', entityId: null });
    expect(
      await draftOf(
        event({
          type: 'cr.phase.started',
          changeRequestId: '',
          phaseId: '',
          data: { phaseId: '' },
        }),
      ),
    ).toMatchObject({ changeRequestId: null, entityId: null });
  });

  it('keeps a present CR and its fallback entity, using the canonical stream', async () => {
    const h = harness();
    await h.publisher.publish(event({ type: 'cr.state.changed', changeRequestId: 'cr-9' }));
    expect(h.append).toHaveBeenCalledWith(
      'cr/cr-9',
      expect.objectContaining({
        changeRequestId: 'cr-9',
        entityType: 'change_request',
        entityId: 'cr-9',
      }),
    );
  });

  it.each([
    'work.signal.ready_to_close',
    'work.signal.plan_moved',
    'work.signal.stale',
  ])('stores %s against its work item and keeps its CR separately', async (type) => {
    expect(
      await draftOf(
        event({
          type: type as WorkflowEventType,
          changeRequestId: '',
          data: { workItemId: 'wi-1', customerId: 'cu-1' },
        }),
      ),
    ).toMatchObject({ changeRequestId: null, entityType: 'work_item', entityId: 'wi-1' });
    expect(
      await draftOf(
        event({
          type: type as WorkflowEventType,
          changeRequestId: 'cr-closing',
          data: { workItemId: 'wi-1', activityRecordId: 'record-1' },
        }),
      ),
    ).toMatchObject({ changeRequestId: 'cr-closing', entityType: 'work_item', entityId: 'wi-1' });
  });

  it('stores a proposal as its own entity, and a missing work entity stays null', async () => {
    expect(
      await draftOf(
        event({
          type: 'work.signal.proposal_decided',
          changeRequestId: '',
          data: { proposalId: 'prop-1', workItemId: 'wi-filed' },
        }),
      ),
    ).toMatchObject({ entityType: 'work_item_proposal', entityId: 'prop-1' });
    expect(
      await draftOf(event({ type: 'work.signal.stale', data: { workItemId: '' } })),
    ).toMatchObject({ entityType: 'work_item', entityId: null });
  });

  it('uses canonical platform entity streams for a CR-less event', async () => {
    const h = harness();
    await h.publisher.publish(event({ type: 'run_analysis.answered', changeRequestId: '' }));
    expect(h.append.mock.calls[0]?.[0]).toBe('platform/workflow/global');
  });
});

describe('EventDeliveryRelay during an outage (run-logging 15.2)', () => {
  it('logs the first failed pass and then the recovery with its count, never one line per tick', async () => {
    const h = harness();
    const info = vi.fn();
    const relay = new EventDeliveryRelay(h.deliveries, h.transport, { warn: h.warn, info });
    h.transport.publishEnvelope.mockRejectedValue(new Error('Redis unavailable'));
    await h.publisher.publish(event());
    h.warn.mockClear();
    for (let tick = 0; tick < 5; tick += 1) await relay.run();
    expect(h.warn.mock.calls.map((call: unknown[]) => String(call[1]))).toEqual([
      'events.delivery.failed',
    ]);
    h.transport.publishEnvelope.mockResolvedValue();
    expect(await relay.run()).toBe(1);
    expect(info).toHaveBeenCalledWith({ failedPasses: 5 }, 'events.delivery.recovered');
    await relay.run();
    expect(info).toHaveBeenCalledTimes(1);
  });
});

describe('EventDeliveryRelay lifecycle', () => {
  it('prepares the transport at boot even with an empty queue, before reading deliveries', async () => {
    const h = harness();
    const pending = vi.spyOn(h.deliveries, 'pendingEvents');
    const prepare = vi.fn(() => {
      expect(pending).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    const transport = { ...h.transport, prepare };
    const relay = new EventDeliveryRelay(h.deliveries, transport);
    expect(await relay.run()).toBe(0);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(pending).toHaveBeenCalledTimes(1);
  });

  it('starts at boot, stops its timer, and drains the active transport before resolving shutdown', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      await h.deliveries.writeEventIn(undefined, {
        eventId: 'pending',
        envelope: encodeEventEnvelope(event()),
        at: new Date(),
      });
      let finish: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      h.transport.publishEnvelope.mockImplementation(() => gate);
      const stop = startEventDeliveryRelay(h.relay, 1000);
      await vi.waitFor(() => {
        expect(h.transport.publishEnvelope).toHaveBeenCalledTimes(1);
      });
      let stopped = false;
      const shutdown = stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(stopped).toBe(false);
      finish?.();
      await shutdown;
      expect(stopped).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.transport.publishEnvelope).toHaveBeenCalledTimes(1);
      expect(await h.relay.run()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
