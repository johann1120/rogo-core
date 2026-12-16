// The propose loop (_plans/merge-conflict-with-main.md 2.4): what this holder still ran queued
// again before the first pass, one pass per interval as this process's holder, never two at
// once, a failed pass logged and the next one run; 0 disables it.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProposeOutcome } from '../../../src/change-requests/core/pipeline/base-conflict/index.js';
import { startProposeLoop } from '../../../src/change-requests/infrastructure/events/base-conflicts/propose-loop.js';

const logger = pino({ level: 'silent' });

// Nothing held from before.
const requeueHeld = () => Promise.resolve(0);

describe('the propose loop (merge-conflict-with-main 2.4)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs a pass per interval as its holder', async () => {
    const holders: string[] = [];
    const stop = startProposeLoop(
      {
        requeueHeld,
        runNext: (holder) => {
          holders.push(holder);
          return Promise.resolve<ProposeOutcome>('idle');
        },
      },
      'api-1',
      5000,
      logger,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    stop();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(holders).toEqual(['api-1', 'api-1', 'api-1']);
  });

  it('never overlaps a pass that is still running: one proposal at a time', async () => {
    let started = 0;
    const pending: ((outcome: ProposeOutcome) => void)[] = [];
    const stop = startProposeLoop(
      {
        requeueHeld,
        runNext: () => {
          started += 1;
          return new Promise<ProposeOutcome>((resolve) => {
            pending.push(resolve);
          });
        },
      },
      'api-1',
      5000,
      logger,
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(started).toBe(1);
    pending.shift()?.('proposed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(started).toBe(2);
    stop();
  });

  it('a pass that throws is logged, and the next one runs', async () => {
    let calls = 0;
    const warn = vi.spyOn(logger, 'warn');
    const stop = startProposeLoop(
      {
        requeueHeld,
        runNext: () => {
          calls += 1;
          return calls === 1 ? Promise.reject(new Error('db down')) : Promise.resolve('idle');
        },
      },
      'api-1',
      5000,
      logger,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    stop();
    expect(calls).toBe(2);
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'base_conflict.propose.pass_failed');
  });

  it('0 disables it', async () => {
    const runNext = vi.fn<() => Promise<ProposeOutcome>>().mockResolvedValue('idle');
    const requeue = vi.fn(requeueHeld);
    const stop = startProposeLoop({ runNext, requeueHeld: requeue }, 'api-1', 0, logger);
    await vi.advanceTimersByTimeAsync(60_000);
    stop();
    expect(runNext).not.toHaveBeenCalled();
    expect(requeue).not.toHaveBeenCalled();
  });

  it('queues again what this holder still ran, before its first pass', async () => {
    const order: string[] = [];
    const releases: ((n: number) => void)[] = [];
    const stop = startProposeLoop(
      {
        requeueHeld: (holder) => {
          order.push(`requeue ${holder}`);
          return new Promise<number>((resolve) => {
            releases.push(resolve);
          });
        },
        runNext: (holder) => {
          order.push(`pass ${holder}`);
          return Promise.resolve<ProposeOutcome>('idle');
        },
      },
      'api-1',
      5000,
      logger,
    );
    // A slow requeue holds every pass back.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(order).toEqual(['requeue api-1']);
    releases.shift()?.(2);
    await vi.advanceTimersByTimeAsync(5000);
    stop();
    expect(order).toEqual(['requeue api-1', 'pass api-1']);
  });

  it('a requeue that fails is logged, and the passes run', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const runNext = vi.fn<() => Promise<ProposeOutcome>>().mockResolvedValue('idle');
    const stop = startProposeLoop(
      { requeueHeld: () => Promise.reject(new Error('db down')), runNext },
      'api-1',
      5000,
      logger,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    stop();
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'base_conflict.propose.requeue_failed');
    expect(runNext).toHaveBeenCalledTimes(2);
  });
});
