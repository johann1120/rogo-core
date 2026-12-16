// The worker restart request (_plans/change-request-agent-interface.md 4.4): the Redis adapter's
// rate limit and repeat over a scripted client, and the worker's watch acting once on a request
// newer than its boot.

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  RedisWorkerRestart,
  watchWorkerRestart,
  workerRestartKey,
} from '../../../../src/shared/infrastructure/events/RedisWorkerRestart.js';

// GET and the compare-and-set script over one map, as Redis would run them.
function scriptedRedis() {
  const values = new Map<string, string>();
  let interleave: (() => void) | null = null;
  return {
    values,
    // Runs once, between the next read and its write: another writer.
    interleaveOnce(fn: () => void): void {
      interleave = fn;
    },
    get: vi.fn((key: string) => {
      const value = values.get(key) ?? null;
      const between = interleave;
      interleave = null;
      between?.();
      return Promise.resolve(value);
    }),
    eval: vi.fn((_script: string, _keys: number, key: string, expected: string, next: string) => {
      if ((values.get(key) ?? '') !== expected) return Promise.resolve(0);
      values.set(key, next);
      return Promise.resolve(1);
    }),
  };
}

const T0 = new Date('2026-10-15T10:00:00.000Z');
const TEN_MINUTES = 10 * 60_000;

function ask(executionId: string | null, now: Date) {
  return { by: 'auth0|op', reason: 'not_picked_up', executionId, now, minIntervalMs: TEN_MINUTES };
}

describe('RedisWorkerRestart', () => {
  it('records a request under its task queue’s key, and reads it back', async () => {
    const redis = scriptedRedis();
    const restarts = new RedisWorkerRestart(redis as never, 'rogo-v9');
    await expect(restarts.request(ask('e1', T0))).resolves.toMatchObject({ status: 'requested' });
    expect([...redis.values.keys()]).toEqual([workerRestartKey('rogo-v9')]);
    await expect(restarts.latest()).resolves.toEqual({
      requestedAt: T0.toISOString(),
      by: 'auth0|op',
      reason: 'not_picked_up',
      executionId: 'e1',
    });
  });

  it('the same execution again is reused; another inside the interval is rate limited', async () => {
    const restarts = new RedisWorkerRestart(scriptedRedis() as never, 'q');
    await restarts.request(ask('e1', T0));
    await expect(restarts.request(ask('e1', new Date(T0.getTime() + 1000)))).resolves.toMatchObject(
      { status: 'reused' },
    );
    await expect(
      restarts.request(ask('e2', new Date(T0.getTime() + 60_000))),
    ).resolves.toMatchObject({
      status: 'rate_limited',
      nextAt: new Date(T0.getTime() + TEN_MINUTES).toISOString(),
    });
    await expect(
      restarts.request(ask('e2', new Date(T0.getTime() + TEN_MINUTES))),
    ).resolves.toMatchObject({ status: 'requested' });
  });

  it('a writer between the read and the write: decided again on what it wrote', async () => {
    const redis = scriptedRedis();
    const restarts = new RedisWorkerRestart(redis as never, 'q');
    redis.interleaveOnce(() => {
      redis.values.set(
        workerRestartKey('q'),
        JSON.stringify({
          requestedAt: T0.toISOString(),
          by: 'system:other',
          reason: 'r',
          executionId: 'e-other',
        }),
      );
    });
    // The interleaved request writes after this one read; this one's write is refused, and the
    // second round sees a request inside the interval.
    await expect(restarts.request(ask('e1', T0))).resolves.toMatchObject({
      status: 'rate_limited',
    });
    await expect(restarts.latest()).resolves.toMatchObject({ executionId: 'e-other' });
  });

  it('a value it did not write is no request', async () => {
    const redis = scriptedRedis();
    redis.values.set(workerRestartKey('q'), 'not json');
    await expect(new RedisWorkerRestart(redis as never, 'q').latest()).resolves.toBeNull();
  });
});

describe('watchWorkerRestart', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('acts once on a request newer than the boot, never on an older one', async () => {
    vi.useFakeTimers();
    let latest: { requestedAt: string } | null = {
      requestedAt: new Date(T0.getTime() - 1000).toISOString(),
    };
    const onRequest = vi.fn();
    const stop = watchWorkerRestart(
      { latest: () => Promise.resolve(latest as never) },
      { bootAt: T0, everyMs: 5000, onRequest, onError: vi.fn() },
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(onRequest).not.toHaveBeenCalled();
    latest = { requestedAt: new Date(T0.getTime() + 1000).toISOString() };
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onRequest).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a poll that fails is reported and the next one tries again', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const latest = vi
      .fn()
      .mockRejectedValueOnce(new Error('redis down'))
      .mockResolvedValue({ requestedAt: new Date(T0.getTime() + 1).toISOString() });
    const onRequest = vi.fn();
    watchWorkerRestart({ latest }, { bootAt: T0, everyMs: 5000, onRequest, onError });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onRequest).toHaveBeenCalledTimes(1);
  });
});
