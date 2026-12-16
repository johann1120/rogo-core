import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoundedJobRunner } from '../../../src/dispatch/core/background/BoundedJobRunner.js';

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
afterEach(() => {
  vi.useRealTimers();
});

describe('bounded background execution', () => {
  it('bounds process and customer slots while unrelated work runs beside a blocked model', async () => {
    const runner = new BoundedJobRunner(
      { concurrency: 2, perCustomer: 1, runtimeMs: 1000 },
      vi.fn(),
    );
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const complete = vi.fn(() => Promise.resolve());
    expect(runner.schedule('a', 'customer-a', () => blocked, complete)).toBe(true);
    expect(runner.schedule('b', 'customer-a', () => Promise.resolve(), complete)).toBe(false);
    expect(runner.schedule('c', 'customer-b', () => Promise.resolve(), complete)).toBe(true);
    expect(runner.schedule('d', 'customer-c', () => Promise.resolve(), complete)).toBe(false);
    await flush();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(runner.room).toBe(1);
    release();
    await runner.drain();
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('aborts timed out work, drops its late result, and releases its slot', async () => {
    vi.useFakeTimers();
    const runner = new BoundedJobRunner(
      { concurrency: 1, perCustomer: 1, runtimeMs: 100 },
      vi.fn(),
    );
    let release!: (value: string) => void;
    let signal: AbortSignal | undefined;
    const complete = vi.fn(() => Promise.resolve());
    runner.schedule(
      'a',
      'customer',
      (run) => {
        signal = run.signal;
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      },
      complete,
    );
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    expect(signal?.aborted).toBe(true);
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    expect(runner.room).toBe(1);
    release('late');
    await flush();
    expect(complete).toHaveBeenCalledTimes(1);
    await runner.drain();
  });

  it('aborts and drains on shutdown and refuses later starts', async () => {
    const runner = new BoundedJobRunner(
      { concurrency: 1, perCustomer: 1, runtimeMs: 1000 },
      vi.fn(),
    );
    let signal: AbortSignal | undefined;
    const complete = vi.fn(() => Promise.resolve());
    runner.schedule(
      'a',
      'customer',
      (run) => {
        signal = run.signal;
        return new Promise(() => {
          /* Deliberately ignores cancellation like a stuck provider. */
        });
      },
      complete,
    );
    await flush();
    await runner.drain();
    expect(signal?.aborted).toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(runner.schedule('b', 'other', () => Promise.resolve(), complete)).toBe(false);
  });
});
