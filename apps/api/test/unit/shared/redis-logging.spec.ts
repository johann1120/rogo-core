// A Redis outage is logged on its state changes, never per retry (run-logging 15.1, 15.2 and the
// contract's "Repeats"): a client's errors and reconnects while it is down are one `redis.error`
// and one `redis.reconnecting`, its `redis.ready` after says how long and how many, and the next
// outage is logged again. A stream consumer's failed reads are one `consumer.read.failed`, then
// one `consumer.read.recovered` with the count. Proved here rather than by stopping the shared
// local Redis, which develop rides on.

import { EventEmitter } from 'node:events';

import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { attachRedisLogging } from '../../../src/shared/infrastructure/events/redis/attachRedisLogging.js';
import { StreamConsumerLoop } from '../../../src/shared/infrastructure/events/StreamConsumerLoop.js';

const { logs, fakeLogger } = vi.hoisted(() => {
  const logs: { level: string; obj: Record<string, unknown>; msg: string }[] = [];
  const at =
    (level: string) =>
    (obj: Record<string, unknown>, msg: string): void => {
      logs.push({ level, obj, msg });
    };
  return {
    logs,
    fakeLogger: { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') },
  };
});
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => fakeLogger };
});
// The loop's backoff is `node:timers/promises`' `setTimeout`, which vi's fake timers do not drive;
// here it waits on the global timer they do, so the outage below runs in fake time.
vi.mock('node:timers/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:timers/promises')>();
  return {
    ...actual,
    setTimeout: (ms?: number): Promise<void> =>
      new Promise((resolve) => {
        globalThis.setTimeout(resolve, ms);
      }),
  };
});

beforeEach(() => {
  logs.length = 0;
});

const named = (msg: string) => logs.filter((l) => l.msg === msg);

// An ioredis client is a Node EventEmitter: its `ready`, `error` and `reconnecting` are emitted.
function client(name = 'fanout') {
  // eslint-disable-next-line unicorn/prefer-event-target -- ioredis emits through EventEmitter
  const emitter = new EventEmitter();
  attachRedisLogging(emitter as unknown as Pick<Redis, 'on'>, name);
  return emitter;
}

describe('attachRedisLogging', () => {
  it('logs ready once at boot, at info, naming the client', () => {
    const redis = client();
    redis.emit('ready');
    redis.emit('ready');
    expect(logs).toEqual([{ level: 'info', obj: { client: 'fanout' }, msg: 'redis.ready' }]);
  });

  it('logs repeated errors and reconnects while down once each, then ready with the counts', () => {
    const redis = client();
    redis.emit('ready');
    for (let i = 0; i < 20; i += 1) {
      redis.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:6379'));
      redis.emit('reconnecting', 50 * (i + 1));
    }
    expect(named('redis.error')).toEqual([
      {
        level: 'warn',
        obj: {
          client: 'fanout',
          err: expect.objectContaining({ message: 'connect ECONNREFUSED 127.0.0.1:6379' }),
        },
        msg: 'redis.error',
      },
    ]);
    expect(named('redis.reconnecting')).toEqual([
      { level: 'warn', obj: { client: 'fanout', delayMs: 50 }, msg: 'redis.reconnecting' },
    ]);

    redis.emit('ready');
    expect(named('redis.ready')).toHaveLength(2);
    expect(named('redis.ready')[1]).toEqual({
      level: 'info',
      obj: { client: 'fanout', downMs: expect.any(Number), errors: 20, reconnects: 20 },
      msg: 'redis.ready',
    });
  });

  it('logs the next outage again once ready has reset it', () => {
    const redis = client();
    redis.emit('ready');
    redis.emit('error', new Error('first outage'));
    redis.emit('error', new Error('first outage'));
    redis.emit('ready');
    redis.emit('error', new Error('second outage'));
    redis.emit('error', new Error('second outage'));
    expect(named('redis.error').map((l) => (l.obj['err'] as Error).message)).toEqual([
      'first outage',
      'second outage',
    ]);
  });

  it('keeps each client its own state: one line per client, not per retry', () => {
    const clients = ['main', 'fanout', 'run_recorder'].map((name) => client(name));
    for (const redis of clients) redis.emit('ready');
    for (let i = 0; i < 5; i += 1) {
      for (const redis of clients) redis.emit('reconnecting', 100);
    }
    expect(named('redis.reconnecting').map((l) => l.obj['client'])).toEqual([
      'main',
      'fanout',
      'run_recorder',
    ]);
  });

  it('logs an error before the first ready (Redis down at boot), and the ready after it', () => {
    const redis = client();
    redis.emit('error', new Error('down at boot'));
    redis.emit('error', new Error('down at boot'));
    redis.emit('ready');
    expect(logs.map((l) => [l.level, l.msg])).toEqual([
      ['warn', 'redis.error'],
      ['info', 'redis.ready'],
    ]);
    expect(named('redis.ready')[0]?.obj).toMatchObject({ errors: 2, reconnects: 0 });
  });
});

describe('StreamConsumerLoop — a failed read while Redis is down', () => {
  let loop: StreamConsumerLoop<string> | null = null;

  afterEach(async () => {
    await loop?.stop();
    loop = null;
  });

  it('logs consumer.read.failed once for repeated failures, then recovered with the count', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      let failures = 4;
      let reads = 0;
      const redis = {
        xreadgroup: () => {
          reads += 1;
          if (failures > 0) {
            failures -= 1;
            return Promise.reject(new Error('ECONNREFUSED'));
          }
          return new Promise((r) =>
            setImmediate(() => {
              r(null);
            }),
          );
        },
        xack: () => Promise.resolve(1),
      } as unknown as Redis;
      loop = new StreamConsumerLoop(
        redis,
        'rogo:events',
        'rogo-test',
        'consumer-1',
        { parse: (fields) => fields[1] ?? null, consumer: { consume: () => Promise.resolve() } },
        { blockMs: 5000, count: 10 },
      );
      loop.start();
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(500);
        expect(reads).toBeGreaterThan(5);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(named('consumer.read.failed')).toEqual([
      {
        level: 'warn',
        obj: { group: 'rogo-test', err: expect.objectContaining({ message: 'ECONNREFUSED' }) },
        msg: 'consumer.read.failed',
      },
    ]);
    expect(named('consumer.read.recovered')).toEqual([
      {
        level: 'info',
        obj: { group: 'rogo-test', failedReads: 4, failingMs: expect.any(Number) },
        msg: 'consumer.read.recovered',
      },
    ]);
  });

  it('logs each consumed message at debug in its frame', async () => {
    const redis = {
      xreadgroup: vi
        .fn()
        .mockResolvedValueOnce([['rogo:events', [['1-0', ['data', 'a']]]]])
        .mockImplementation(
          () =>
            new Promise((r) =>
              setImmediate(() => {
                r(null);
              }),
            ),
        ),
      xack: () => Promise.resolve(1),
    } as unknown as Redis;
    loop = new StreamConsumerLoop(
      redis,
      'rogo:events',
      'rogo-test',
      'consumer-1',
      {
        parse: (fields) => fields[1] ?? null,
        identify: () => ({ type: 'cr.status_changed', eventId: 'ev-1', changeRequestId: 'cr-1' }),
        consumer: { consume: () => Promise.resolve() },
      },
      { blockMs: 5000, count: 10 },
    );
    loop.start();
    await vi.waitFor(() => {
      expect(named('consumer.processed')).toHaveLength(1);
    });
    expect(named('consumer.processed')[0]).toMatchObject({
      level: 'debug',
      obj: {
        type: 'cr.status_changed',
        eventId: 'ev-1',
        messageId: '1-0',
        group: 'rogo-test',
        stream: 'rogo:events',
      },
    });
  });
});
