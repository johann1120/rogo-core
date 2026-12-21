import { getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { WorkByPolicy } from '../../core/policy/work-by-policy.js';

const TICK_MS = 60_000;

export function startWorkByPolicy(
  service: Pick<WorkByPolicy, 'sweep'>,
  tickMs = TICK_MS,
): () => void {
  const sweep = startSweep({
    name: 'product_work_by_policy',
    intervalMs: tickMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      service.sweep().catch((error: unknown) => {
        noteSweepFailure();
        getLogger().warn({ err: error }, 'product.policy.sweep_failed');
      }),
  });
  return () => {
    sweep.stop();
  };
}
