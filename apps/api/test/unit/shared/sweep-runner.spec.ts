import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSweepTimer } from '../../../src/shared/core/sweeps/__fakes__/FakeSweepTimer.js';
import {
  type SweepObserver,
  SweepRunner,
  type SweepTimer,
} from '../../../src/shared/core/sweeps/SweepRunner.js';

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
for (const adapter of ['fake', 'node'] as const)
  describe(`sweep timer contract (${adapter})`, () => {
    let clock: { timer: SweepTimer; now: () => number; advance(ms: number): Promise<void> };
    let runner: SweepRunner;
    let observer: SweepObserver;
    beforeEach(() => {
      if (adapter === 'fake') {
        const timer = new FakeSweepTimer();
        clock = { timer, now: () => timer.now, advance: (ms) => timer.advance(ms) };
      } else {
        vi.useFakeTimers();
        clock = {
          timer: {
            repeat: (callback, ms) => {
              const handle = setInterval(callback, ms);
              return () => {
                clearInterval(handle);
              };
            },
            later: (callback, ms) => {
              const handle = setTimeout(callback, ms);
              return () => {
                clearTimeout(handle);
              };
            },
          },
          now: Date.now,
          advance: async (ms) => {
            await vi.advanceTimersByTimeAsync(ms);
          },
        };
      }
      observer = {
        execute: async (_name, work) => {
          try {
            return await work();
          } catch {
            return;
          }
        },
        skipped: vi.fn(),
        overrun: vi.fn(),
        timeout: vi.fn(),
      };
      runner = new SweepRunner(clock.timer, observer, clock.now);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('honors disable and boot choices and refuses late starts/wakes', async () => {
      const work = vi.fn<() => void>();
      const disabled = runner.register({
        name: 'off',
        intervalMs: 10,
        initial: true,
        enabled: false,
        overlap: 'allow',
        shutdown: 'drain',
        work,
      });
      disabled.wake('x', 1);
      await clock.advance(20);
      expect(work).not.toHaveBeenCalled();
      const active = runner.register({
        name: 'on',
        intervalMs: 10,
        initial: true,
        overlap: 'allow',
        shutdown: 'drain',
        work,
      });
      expect(work).toHaveBeenCalledTimes(1);
      active.wake('pending', 1);
      active.stop();
      active.wake('late', 1);
      await active.run();
      await clock.advance(20);
      expect(work).toHaveBeenCalledTimes(1);
      expect(await runner.stop()).toEqual({ running: 0, timedOut: false });
    });

    it('refuses registrations created after process shutdown has started', async () => {
      await runner.stop();
      const work = vi.fn<() => void>();
      const late = runner.register({
        name: 'late',
        intervalMs: 10,
        initial: true,
        overlap: 'allow',
        shutdown: 'drain',
        work,
      });
      await late.run();
      late.wake('late', 1);
      await clock.advance(20);
      expect(late.stopped).toBe(true);
      expect(work).not.toHaveBeenCalled();
    });

    it('preserves independent allowed overlap and reports skipped/overrun work', async () => {
      const held = deferred();
      const work = vi.fn(() => held.promise);
      const skipped = runner.register({
        name: 'skip',
        intervalMs: 10,
        initial: true,
        overlap: 'skip',
        shutdown: 'drain',
        work,
      });
      const allowed = runner.register({
        name: 'allow',
        intervalMs: 10,
        initial: false,
        overlap: 'allow',
        shutdown: 'drain',
        work,
      });
      await clock.advance(25);
      expect(work).toHaveBeenCalledTimes(3);
      expect(observer.skipped).toHaveBeenCalledTimes(2);
      skipped.stop();
      allowed.stop();
      held.release();
      await clock.advance(0);
      expect(observer.overrun).toHaveBeenCalledWith('skip', 25, 10);
      expect(await runner.stop()).toEqual({ running: 0, timedOut: false });
    });

    it('debounces by first wake deadline and coalesces busy hints once', async () => {
      const held = deferred();
      const work = vi
        .fn()
        .mockReturnValueOnce(held.promise)
        .mockImplementation(() => Promise.resolve());
      const sweep = runner.register<string>({
        name: 'hints',
        intervalMs: 0,
        initial: false,
        overlap: 'coalesce',
        shutdown: 'drain',
        work,
      });
      sweep.wake('customer', 10, 'first');
      await clock.advance(5);
      sweep.wake('customer', 10, 'later');
      await clock.advance(5);
      expect(work.mock.calls[0]?.[0]).toBe('first');
      void sweep.run('a');
      void sweep.run('b');
      expect(work).toHaveBeenCalledOnce();
      held.release();
      await clock.advance(0);
      expect(work).toHaveBeenCalledTimes(2);
      expect(work.mock.calls[1]?.[0]).toBe('b');
      await sweep.drain();
    });

    it('stops all registrations before draining and truthfully reports timed-out work', async () => {
      const held = deferred();
      let signal!: AbortSignal;
      const work = vi.fn((_input: unknown, current: AbortSignal) => {
        signal = current;
        return held.promise;
      });
      const sweep = runner.register({
        name: 'slow',
        intervalMs: 10,
        initial: true,
        overlap: 'skip',
        shutdown: 'abort',
        work,
      });
      const stopping = runner.stop(20);
      expect(signal.aborted).toBe(true);
      expect(sweep.stopped).toBe(true);
      await clock.advance(20);
      expect(await stopping).toEqual({ running: 1, timedOut: true });
      expect(observer.timeout).toHaveBeenCalledWith('slow', 1);
      await clock.advance(100);
      expect(work).toHaveBeenCalledOnce();
      held.release();
      await clock.advance(0);
      expect(await runner.stop()).toEqual({ running: 0, timedOut: false });
    });

    it.each([
      'throw',
      'reject',
    ] as const)('executes once when observation fails before callback (%s)', async (failure) => {
      observer.execute = () => {
        if (failure === 'throw') throw new Error('telemetry offline');
        return Promise.reject(new Error('telemetry offline'));
      };
      const work = vi.fn(() => Promise.resolve());
      const sweep = runner.register({
        name: 'unobserved',
        intervalMs: 10,
        initial: true,
        overlap: 'skip',
        shutdown: 'drain',
        work,
      });
      await clock.advance(10);
      expect(work).toHaveBeenCalledTimes(2);
      expect(await sweep.drain()).toEqual({ running: 0, timedOut: false });
    });

    it('retains actual work and runs it once when observation fails after invoking', async () => {
      const held = deferred();
      observer.execute = (_name, work) => {
        expect(work()).toBe(held.promise);
        throw new Error('telemetry offline');
      };
      const work = vi.fn(() => held.promise);
      const sweep = runner.register({
        name: 'detached-observer',
        intervalMs: 10,
        initial: true,
        overlap: 'skip',
        shutdown: 'drain',
        work,
      });
      await clock.advance(20);
      expect(work).toHaveBeenCalledOnce();
      const stopping = sweep.drain(10);
      await clock.advance(10);
      expect(await stopping).toEqual({ running: 1, timedOut: true });
      held.release();
      await clock.advance(0);
      expect(await sweep.drain()).toEqual({ running: 0, timedOut: false });
      expect(work).toHaveBeenCalledOnce();
    });

    it('records failures before recovery and still schedules the next tick', async () => {
      const failure = vi.fn();
      observer.execute = async (_name, work) => {
        try {
          return await work();
        } catch (error) {
          failure(error);
          return;
        }
      };
      const work = vi
        .fn()
        .mockRejectedValueOnce(new Error('fail'))
        .mockImplementation(() => Promise.resolve());
      const sweep = runner.register({
        name: 'retry',
        intervalMs: 10,
        initial: true,
        overlap: 'skip',
        shutdown: 'drain',
        work,
      });
      await clock.advance(10);
      expect(failure).toHaveBeenCalledOnce();
      expect(work).toHaveBeenCalledTimes(2);
      await sweep.drain();
    });
  });
