// When the Dispatcher evaluates (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c):
// on every change of a customer's work (the consumers call `wake`), and on a sweep every
// `DISPATCH_SWEEP_MS` for what events do not announce. One process runs it: the api runs once,
// like every loop in `index.ts`.

import { noteSweepFailure, startSweep } from '../../run-context.js';
import type { DispatchService } from './DispatchService.js';
import type { DispatchPulse } from './pulse.js';

// A burst of events for one customer costs one evaluation.
const WAKE_DEBOUNCE_MS = 1000;

export interface DispatchLoop {
  wake(customerId: string): void;
  stop(): void;
}

export function startDispatchLoop(
  service: DispatchService,
  sweepMs: number,
  warn: (message: string, fields: Record<string, unknown>) => void,
  // The heartbeat the `dispatch.heartbeat` check reads (_plans/dispatcher-keeps-work-moving.md
  // 6.3): the loop's start and interval, each pass that completed and each that failed. Absent:
  // nothing is recorded.
  pulse?: Pick<DispatchPulse, 'loopStarted' | 'passSucceeded' | 'passFailed'>,
  now: () => Date = () => new Date(),
): DispatchLoop {
  const periodic = startSweep({
    name: 'dispatch',
    intervalMs: sweepMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: async () => {
      try {
        await service.sweep();
        pulse?.passSucceeded(now());
      } catch (error) {
        noteSweepFailure();
        pulse?.passFailed(now(), error);
        warn('dispatch.sweep.failed', { error });
      }
    },
  });
  // Wakes remain independent of the periodic guard, even when that timer is disabled.
  const wakes = startSweep<string>({
    name: 'dispatch_wake',
    intervalMs: 0,
    initial: false,
    overlap: 'allow',
    shutdown: 'drain',
    work: async (customerId) => {
      try {
        await service.evaluate(customerId);
      } catch (error) {
        noteSweepFailure();
        warn('dispatch.evaluate.failed', { customerId, error });
      }
    },
  });
  pulse?.loopStarted(sweepMs, now());
  return {
    wake(customerId) {
      if (wakes.stopped) return;
      service.invalidate(customerId);
      wakes.wake(customerId, WAKE_DEBOUNCE_MS, customerId, { customerId });
    },
    stop() {
      periodic.stop();
      wakes.stop();
    },
  };
}
