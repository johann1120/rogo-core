// `decide/act/bounded.ts` on `withTimeout` (_plans/one-citation-reader-and-shared-helpers.md, 6.6):
// the work's own answer or failure inside the bound, `ActTimeout` once it passes — the class
// `act/still-open.ts` tells apart (debug, not warn) — and a failure after that said at debug as
// `decide.act.abandoned_rejected`, never an unhandled rejection.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ActTimeout, bounded } from '../../../../src/change-requests/core/decide/act/bounded.js';
import { getLogger } from '../../../../src/logger.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('act bounded', () => {
  it('answers with the work inside the bound', async () => {
    await expect(bounded(Promise.resolve('row'), 50)).resolves.toBe('row');
  });

  it('passes the work’s own failure on unchanged — not an ActTimeout', async () => {
    const failure = new Error('decision log down');
    const error: unknown = await bounded(Promise.reject(failure), 50).catch((e: unknown) => e);
    expect(error).toBe(failure);
    expect(error).not.toBeInstanceOf(ActTimeout);
  });

  it('rejects with ActTimeout once the bound passes', async () => {
    vi.useFakeTimers();
    const read = bounded(
      new Promise<never>(() => {
        // Never settles.
      }),
      100,
    ).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    const error = await read;
    expect(error).toBeInstanceOf(ActTimeout);
    expect(error).toMatchObject({ name: 'ActTimeout', message: 'decide act: timed out' });
  });

  it('a negative bound is 0: a settled work still wins, a pending one times out', async () => {
    await expect(bounded(Promise.resolve('row'), -5)).resolves.toBe('row');
    vi.useFakeTimers();
    const read = bounded(
      new Promise<never>(() => {
        // Never settles.
      }),
      -5,
    ).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    expect(await read).toBeInstanceOf(ActTimeout);
  });

  it('says a failure after the bound at debug, and nothing for one before it', async () => {
    vi.useFakeTimers();
    const debug = vi.spyOn(getLogger(), 'debug');
    let fail: ((error: Error) => void) | undefined;
    const work = new Promise<never>((_resolve, reject) => {
      fail = reject;
    });
    const read = bounded(work, 100).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    expect(await read).toBeInstanceOf(ActTimeout);
    const late = new Error('answered too late');
    fail?.(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(debug).toHaveBeenCalledWith({ err: late }, 'decide.act.abandoned_rejected');

    debug.mockClear();
    await bounded(Promise.reject(new Error('early')), 100).catch(() => {
      // The early failure is the caller's; this reads only the log.
    });
    expect(debug.mock.calls.some(([, msg]) => msg === 'decide.act.abandoned_rejected')).toBe(false);
  });
});
