import { afterEach, describe, expect, it, vi } from 'vitest';
import { startScoringLoop } from '../../../src/dispatch/core/background/scoring-loop.js';
import { FakeSweepLeases } from '../../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
afterEach(() => {
  vi.useRealTimers();
});

describe('worker overlap polling lifecycle', () => {
  it('runs a boot pass, recovers lost hints by polling, and drains on stop', async () => {
    vi.useFakeTimers();
    const pass = vi.fn(() => Promise.resolve(0));
    const drain = vi.fn(() => Promise.resolve());
    const loop = startScoringLoop(
      { pass, drain },
      {
        name: 'overlap_scoring',
        leaseKey: 'dispatch.overlap_scoring.poll',
        failureLine: 'dispatch.score.poll_failed',
        intervalMs: 1000,
        leases: new FakeSweepLeases(),
        holder: 'worker',
        warn: vi.fn(),
      },
      EVERYONE,
    );
    await flush();
    expect(pass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pass).toHaveBeenCalledTimes(2);
    await loop.stop();
    expect(drain).toHaveBeenCalledOnce();
    loop.wake();
    await vi.advanceTimersByTimeAsync(2000);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('coalesces hints during a claim pass and unsubscribes on shutdown', async () => {
    vi.useFakeTimers();
    let release!: (value: number) => void;
    const first = new Promise<number>((resolve) => {
      release = resolve;
    });
    const pass = vi.fn().mockReturnValueOnce(first).mockResolvedValue(0);
    const unsubscribe = vi.fn();
    let hint: (() => void) | undefined;
    const loop = startScoringLoop(
      { pass, drain: () => Promise.resolve() },
      {
        name: 'overlap_scoring',
        leaseKey: 'dispatch.overlap_scoring.poll',
        failureLine: 'dispatch.score.poll_failed',
        intervalMs: 1000,
        leases: new FakeSweepLeases(),
        holder: 'worker',
        warn: vi.fn(),
        subscribe: (wake) => {
          hint = wake;
          return unsubscribe;
        },
      },
      EVERYONE,
    );
    await flush();
    hint?.();
    hint?.();
    hint?.();
    expect(pass).toHaveBeenCalledTimes(1);
    release(1);
    await flush();
    expect(pass).toHaveBeenCalledTimes(2);
    await loop.stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('leaves another sweep holder alone and retries after its lease expires', async () => {
    vi.useFakeTimers();
    const leases = new FakeSweepLeases();
    await leases.acquire('dispatch.overlap_scoring.poll', 'other', 1500);
    const pass = vi.fn(() => Promise.resolve(0));
    const loop = startScoringLoop(
      { pass, drain: () => Promise.resolve() },
      {
        name: 'overlap_scoring',
        leaseKey: 'dispatch.overlap_scoring.poll',
        failureLine: 'dispatch.score.poll_failed',
        intervalMs: 1000,
        leases,
        holder: 'worker',
        warn: vi.fn(),
      },
      EVERYONE,
    );
    await flush();
    expect(pass).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(pass).toHaveBeenCalledOnce();
    await loop.stop();
  });

  it('releases the polling lease on a red pass and a later hint still works', async () => {
    vi.useFakeTimers();
    const pass = vi
      .fn()
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValue(0);
    const warn = vi.fn();
    const leases = new FakeSweepLeases();
    const loop = startScoringLoop(
      { pass, drain: () => Promise.resolve() },
      {
        name: 'overlap_scoring',
        leaseKey: 'dispatch.overlap_scoring.poll',
        failureLine: 'dispatch.score.poll_failed',
        intervalMs: 1000,
        leases,
        holder: 'worker',
        warn,
      },
      EVERYONE,
    );
    await flush();
    expect(warn).toHaveBeenCalledWith('dispatch.score.poll_failed', { err: expect.any(Error) });
    loop.wake();
    await flush();
    expect(pass).toHaveBeenCalledTimes(2);
    await loop.stop();
  });
});
