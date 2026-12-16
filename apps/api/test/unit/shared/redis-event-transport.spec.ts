import { EventEmitter } from 'node:events';

import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { encodeEventEnvelope } from '../../../src/shared/core/domain/workflow-event-log.js';
import {
  EVENTS_STREAM,
  RedisStreamsEventPublisher,
} from '../../../src/shared/infrastructure/events/RedisStreamsEventPublisher.js';

const event: WorkflowEvent = {
  type: 'cr.activity.started',
  changeRequestId: '',
  correlationId: 'correlation',
  occurredAt: '2026-01-01T00:00:00Z',
  data: { z: 1, a: { z: 'Ω', a: 2 } },
};

function redis() {
  const xadd = vi.fn(() => Promise.resolve('1-0'));
  const evaluate = vi.fn(() => Promise.resolve('1-0'));
  const xgroup = vi.fn(() => Promise.resolve('OK'));
  // eslint-disable-next-line unicorn/prefer-event-target -- mirrors ioredis EventEmitter connection events
  const client = Object.assign(new EventEmitter(), {
    status: 'ready',
    xadd,
    eval: evaluate,
    xgroup,
  });
  return {
    client,
    transport: new RedisStreamsEventPublisher(client as unknown as Redis),
    xadd,
    evaluate,
    xgroup,
  };
}

describe('Redis event transport', () => {
  it('keeps the original ordered fields, nested JSON key order, and absent eventId empty', async () => {
    const h = redis();
    await h.transport.publish(event);
    expect(h.xadd).toHaveBeenCalledWith(
      EVENTS_STREAM,
      'MAXLEN',
      '~',
      '100000',
      '*',
      'type',
      event.type,
      'correlationId',
      'correlation',
      'changeRequestId',
      '',
      'phaseId',
      '',
      'occurredAt',
      event.occurredAt,
      'data',
      '{"z":1,"a":{"z":"Ω","a":2}}',
      'eventId',
      '',
    );
  });

  it('prepares consumers for a raw signal while cr.changed keeps its transient bypass', async () => {
    const h = redis();
    await h.transport.publish({ ...event, type: 'cr.changed' });
    expect(h.xgroup).not.toHaveBeenCalled();
    await h.transport.publish(event);
    expect(h.xgroup).toHaveBeenCalled();
  });

  it('uses bounded retry deduplication with XADD before SET, without changing any wire field', async () => {
    const h = redis();
    const envelope = encodeEventEnvelope(event);
    await h.transport.publishEnvelope(envelope, 'delivery-id');
    const args = h.evaluate.mock.calls[0] as unknown as unknown[] | undefined;
    expect(args?.slice(1, 5)).toEqual([
      1,
      'rogo:event-delivery:delivery-id',
      EVENTS_STREAM,
      String(30 * 24 * 60 * 60),
    ]);
    expect(args?.slice(5)).toEqual(JSON.parse(envelope));
    const script = String(args?.[0]);
    expect(script.indexOf("redis.call('XADD'")).toBeLessThan(script.indexOf("redis.call('SET'"));
    expect(h.xadd).not.toHaveBeenCalled();
  });

  it('prepares groups before a queued delivery and repeats preparation after reconnect', async () => {
    const h = redis();
    h.evaluate.mockImplementation(() => {
      expect(h.xgroup).toHaveBeenCalled();
      return Promise.resolve('1-0');
    });
    await h.transport.publishEnvelope(encodeEventEnvelope(event), 'first');
    const count = h.xgroup.mock.calls.length;
    expect(count).toBeGreaterThan(1);
    await h.transport.publishEnvelope(encodeEventEnvelope(event), 'same-connection');
    expect(h.xgroup).toHaveBeenCalledTimes(count);
    h.client.emit('close');
    h.client.emit('ready');
    await h.transport.publishEnvelope(encodeEventEnvelope(event), 'after-reconnect');
    expect(h.xgroup).toHaveBeenCalledTimes(count * 2);
  });

  it('keeps failed group initialization retryable and never delivers ahead of its consumers', async () => {
    const h = redis();
    h.xgroup.mockRejectedValueOnce(new Error('Redis unavailable during setup'));
    await expect(h.transport.publishEnvelope(encodeEventEnvelope(event), 'first')).rejects.toThrow(
      'unavailable',
    );
    expect(h.evaluate).not.toHaveBeenCalled();
    await h.transport.publishEnvelope(encodeEventEnvelope(event), 'retry');
    expect(h.evaluate).toHaveBeenCalledTimes(1);
  });

  it('refuses invalid envelopes and an offline client without queuing a late publish', async () => {
    const h = redis();
    await expect(h.transport.publishEnvelope('{"wrong":true}')).rejects.toThrow(
      'Invalid event transport envelope',
    );
    h.client.status = 'reconnecting';
    await expect(
      h.transport.publishEnvelope(encodeEventEnvelope(event), 'delivery-id'),
    ).rejects.toThrow('not ready');
    expect(h.xadd).not.toHaveBeenCalled();
    expect(h.evaluate).not.toHaveBeenCalled();
  });
});
