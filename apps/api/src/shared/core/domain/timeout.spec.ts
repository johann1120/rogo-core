import { getEventListeners } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type TimedOutBy, TimeoutError, withTimeout } from './timeout.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

// A promise the spec settles.
function deferred<T>(): Deferred<T> {
  let settle: Omit<Deferred<T>, 'promise'> | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return {
    promise,
    resolve: (value) => settle?.resolve(value),
    reject: (error) => settle?.reject(error),
  };
}

interface Tracked<T> {
  status: 'pending' | 'resolved' | 'rejected';
  value?: T;
  error?: unknown;
}

// Where a promise stands, read without awaiting it (and so never left unhandled).
function track<T>(promise: Promise<T>): Tracked<T> {
  const state: Tracked<T> = { status: 'pending' };
  promise.then(
    (value) => {
      state.status = 'resolved';
      state.value = value;
    },
    (error: unknown) => {
      state.status = 'rejected';
      state.error = error;
    },
  );
  return state;
}

// A real macrotask turn (setImmediate is not faked below): every microtask has run, and Node has
// said any unhandled rejection by then.
const realTurn = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

describe('withTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('the work settles first', () => {
    it('resolves with its value, clears the timer and never calls onTimeout', async () => {
      const work = deferred<string>();
      const onTimeout = vi.fn();
      const result = track(withTimeout(work.promise, 1000, { onTimeout }));
      expect(vi.getTimerCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(999);
      expect(result.status).toBe('pending');
      work.resolve('done');
      await vi.advanceTimersByTimeAsync(0);

      expect(result).toEqual({ status: 'resolved', value: 'done' });
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(onTimeout).not.toHaveBeenCalled();
    });

    it('rejects with its own error unchanged, clears the timer, reports nothing late', async () => {
      const work = deferred<string>();
      const onTimeout = vi.fn();
      const onLateRejection = vi.fn();
      const makeError = vi.fn(() => new Error('timed out'));
      const waited = withTimeout(work.promise, 1000, { onTimeout, onLateRejection, makeError });
      const failure = new Error('read failed');

      work.reject(failure);

      await expect(waited).rejects.toBe(failure);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(onTimeout).not.toHaveBeenCalled();
      expect(makeError).not.toHaveBeenCalled();
      expect(onLateRejection).not.toHaveBeenCalled();
    });

    it('passes a rejection that is not an Error through as it is', async () => {
      const work = deferred<string>();
      const waited = withTimeout(work.promise, 1000);
      work.reject('a bare string');
      await expect(waited).rejects.toBe('a bare string');
    });
  });

  describe('the bound passes first', () => {
    it('runs onTimeout (aborting the work) before it rejects with makeError()', async () => {
      const order: string[] = [];
      const controller = new AbortController();
      controller.signal.addEventListener('abort', () => {
        order.push('work hears the abort');
      });
      const work = deferred<string>();
      const waited = withTimeout(work.promise, 1000, {
        onTimeout: (by) => {
          order.push(`onTimeout(${by})`);
          controller.abort();
        },
        makeError: (by) => {
          order.push(`makeError(${by})`);
          return new Error('timed out');
        },
      });
      waited.then(
        () => order.push('resolved'),
        () => order.push('rejected'),
      );

      await vi.advanceTimersByTimeAsync(999);
      expect(order).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);

      expect(order).toEqual([
        'onTimeout(bound)',
        'work hears the abort',
        'makeError(bound)',
        'rejected',
      ]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('never lets the work win once the wait ended, even when it settles inside onTimeout', async () => {
      // The verifier's case: the check rejects the moment it hears its abort.
      const controller = new AbortController();
      const work = new Promise<string>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => {
          reject(controller.signal.reason as Error);
        });
      });
      const timedOut = new Error('timed out after 1000 ms');
      const cancelled = new Error('cancelled');
      const onLateRejection = vi.fn();
      const result = track(
        withTimeout(work, 1000, {
          onTimeout: () => {
            controller.abort(cancelled);
          },
          makeError: () => timedOut,
          onLateRejection,
        }),
      );

      await vi.advanceTimersByTimeAsync(1000);

      expect(result).toEqual({ status: 'rejected', error: timedOut });
      expect(onLateRejection).toHaveBeenCalledExactlyOnceWith(cancelled);
    });

    it('rejects with a TimeoutError naming the bound when no makeError is given', async () => {
      const result = track(withTimeout(deferred<string>().promise, 250));

      await vi.advanceTimersByTimeAsync(250);

      expect(result.status).toBe('rejected');
      expect(result.error).toBeInstanceOf(TimeoutError);
      expect(result.error).toMatchObject({
        name: 'TimeoutError',
        by: 'bound',
        message: 'timed out after 250 ms',
      });
    });

    it("keeps the caller's classification: makeError's class tells a timeout from a failure", async () => {
      class ActTimeout extends Error {}
      const classify = (error: unknown): string =>
        error instanceof ActTimeout ? 'timeout' : 'failure';
      const options = { makeError: () => new ActTimeout('decide act: timed out') };

      const slow = track(withTimeout(deferred<string>().promise, 10, options));
      const failing = deferred<string>();
      const broken = track(withTimeout(failing.promise, 10, options));
      failing.reject(new Error('port down'));
      await vi.advanceTimersByTimeAsync(10);

      expect(classify(slow.error)).toBe('timeout');
      expect(classify(broken.error)).toBe('failure');
    });

    it('rejects with what onTimeout threw, when it throws, and never calls makeError', async () => {
      const thrown = new Error('abort failed');
      const makeError = vi.fn(() => new Error('timed out'));
      const result = track(
        withTimeout(deferred<string>().promise, 10, {
          onTimeout: () => {
            throw thrown;
          },
          makeError,
        }),
      );

      await vi.advanceTimersByTimeAsync(10);

      expect(result).toEqual({ status: 'rejected', error: thrown });
      expect(makeError).not.toHaveBeenCalled();
    });
  });

  describe('after the wait ended', () => {
    it('hands a late rejection of the work to onLateRejection, once', async () => {
      const work = deferred<string>();
      const onLateRejection = vi.fn();
      const result = track(withTimeout(work.promise, 10, { onLateRejection }));
      await vi.advanceTimersByTimeAsync(10);
      expect(result.status).toBe('rejected');

      const late = new Error('late');
      work.reject(late);
      await vi.advanceTimersByTimeAsync(0);

      expect(onLateRejection).toHaveBeenCalledExactlyOnceWith(late);
      expect(result.error).toBeInstanceOf(TimeoutError);
    });

    it('leaves no unhandled rejection when there is no onLateRejection, and drops a late value', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        const failing = deferred<string>();
        const succeeding = deferred<string>();
        const failed = track(withTimeout(failing.promise, 10));
        const succeeded = track(withTimeout(succeeding.promise, 10));
        await vi.advanceTimersByTimeAsync(10);

        failing.reject(new Error('late, reported to no one'));
        succeeding.resolve('late value');
        await realTurn();
        await realTurn();

        expect(unhandled).not.toHaveBeenCalled();
        expect(failed.status).toBe('rejected');
        expect(succeeded.status).toBe('rejected');
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });
  });

  describe('a null bound', () => {
    it('starts no timer and waits for the work alone', async () => {
      const work = deferred<number>();
      const onTimeout = vi.fn();
      const result = track(withTimeout(work.promise, null, { onTimeout }));
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(result.status).toBe('pending');
      work.resolve(7);
      await vi.advanceTimersByTimeAsync(0);

      expect(result).toEqual({ status: 'resolved', value: 7 });
      expect(onTimeout).not.toHaveBeenCalled();
    });

    it("passes the work's rejection through", async () => {
      const work = deferred<number>();
      const waited = withTimeout(work.promise, null);
      const failure = new Error('check failed');
      work.reject(failure);
      await expect(waited).rejects.toBe(failure);
    });

    it('still ends at the signal', async () => {
      const controller = new AbortController();
      const result = track(
        withTimeout(deferred<number>().promise, null, { signal: controller.signal }),
      );
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(result.error).toMatchObject({ name: 'TimeoutError', by: 'signal' });
    });
  });

  describe('the bound itself', () => {
    it('reads a negative or NaN bound as 0: a settled work still wins, a pending one ends at the next timer turn', async () => {
      for (const ms of [-5, Number.NaN]) {
        const ready = track(withTimeout(Promise.resolve('ready'), ms));
        const pending = track(withTimeout(deferred<string>().promise, ms));

        await vi.advanceTimersByTimeAsync(0);

        expect(ready).toEqual({ status: 'resolved', value: 'ready' });
        expect(pending.error).toMatchObject({ message: 'timed out after 0 ms' });
      }
    });

    it("reads a bound past the timer's ceiling as no bound, not setTimeout's 1 ms", async () => {
      const infinite = track(withTimeout(deferred<string>().promise, Number.POSITIVE_INFINITY));
      const huge = track(withTimeout(deferred<string>().promise, 3_000_000_000));
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(10);

      expect(infinite.status).toBe('pending');
      expect(huge.status).toBe('pending');
    });
  });

  describe('the signal', () => {
    it('already aborted: onTimeout runs at the call, no timer starts, and even a settled work loses', async () => {
      const controller = new AbortController();
      const reason = new Error('caller gone');
      controller.abort(reason);
      const seen: TimedOutBy[] = [];

      const waited = withTimeout(Promise.resolve('already there'), 1000, {
        signal: controller.signal,
        onTimeout: (by) => seen.push(by),
      });

      expect(seen).toEqual(['signal']);
      expect(vi.getTimerCount()).toBe(0);
      const result = track(waited);
      await vi.advanceTimersByTimeAsync(0);
      expect(result.status).toBe('rejected');
      expect(result.error).toBeInstanceOf(TimeoutError);
      expect(result.error).toMatchObject({ by: 'signal', cause: reason });
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    });

    it("already aborted: the work's rejection goes to onLateRejection", async () => {
      const controller = new AbortController();
      controller.abort();
      const onLateRejection = vi.fn();
      const failure = new Error('never awaited');

      const result = track(
        withTimeout(Promise.reject(failure), 1000, { signal: controller.signal, onLateRejection }),
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(result.status).toBe('rejected');
      expect(onLateRejection).toHaveBeenCalledExactlyOnceWith(failure);
    });

    it('aborted during the wait: ends it as the bound would, with by = signal', async () => {
      const controller = new AbortController();
      const order: string[] = [];
      const result = track(
        withTimeout(deferred<string>().promise, 1000, {
          signal: controller.signal,
          onTimeout: (by) => order.push(`onTimeout(${by})`),
          makeError: (by) => {
            order.push(`makeError(${by})`);
            return new Error(`ended by ${by}`);
          },
        }),
      );
      await vi.advanceTimersByTimeAsync(500);

      controller.abort();
      await vi.advanceTimersByTimeAsync(0);

      expect(order).toEqual(['onTimeout(signal)', 'makeError(signal)']);
      expect(result.error).toMatchObject({ message: 'ended by signal' });
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(order).toHaveLength(2);
    });

    it('removes its abort listener once the work settles, so a later abort does nothing', async () => {
      const controller = new AbortController();
      const work = deferred<string>();
      const onTimeout = vi.fn();
      const result = track(
        withTimeout(work.promise, 1000, { signal: controller.signal, onTimeout }),
      );
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);

      work.resolve('done');
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();

      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(onTimeout).not.toHaveBeenCalled();
      expect(result).toEqual({ status: 'resolved', value: 'done' });
    });
  });
});
