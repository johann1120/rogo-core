// Worker polling is a hint/claim coordinator. Durable job epochs, never this sweep lease,
// decide whether a result may publish. Missed work signals recover on the next poll.
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ISweepLeases } from '../../../shared/core/ports/SweepLeases.port.js';

export interface ScoringLoopOptions {
  name: string;
  leaseKey: string;
  failureLine: string;
  intervalMs: number;
  leases: ISweepLeases;
  holder: string;
  warn(message: string, fields: Record<string, unknown>): void;
  subscribe?: (wake: () => void) => () => void;
}
export interface ScoringLoop {
  wake(): void;
  stop(): Promise<void>;
}

export function startScoringLoop(
  service: { pass(viewer: Viewer): Promise<number>; drain(timeoutMs?: number): Promise<void> },
  options: ScoringLoopOptions,
  viewer: Viewer,
): ScoringLoop {
  if (!Number.isSafeInteger(options.intervalMs) || options.intervalMs < 1)
    throw new RangeError('Overlap polling interval must be positive');
  const sweep = startSweep({
    name: options.name,
    intervalMs: options.intervalMs,
    initial: true,
    overlap: 'coalesce',
    shutdown: 'drain',
    work: async () => {
      try {
        const acquired = await options.leases.acquire(
          options.leaseKey,
          options.holder,
          Math.max(5000, options.intervalMs),
        );
        if (!acquired) return;
        try {
          await service.pass(viewer);
        } finally {
          await options.leases.release(options.leaseKey, options.holder);
        }
      } catch (error) {
        noteSweepFailure();
        options.warn(options.failureLine, { err: error });
      }
    },
  });
  const wake = (): void => {
    void sweep.run();
  };
  const unsubscribe = options.subscribe?.(wake);
  return {
    wake,
    async stop() {
      sweep.stop();
      unsubscribe?.();
      await sweep.drain();
      await service.drain();
    },
  };
}
