import { getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { AreaSynchronizationService } from '../../core/areas/AreaSynchronizationService.js';

// Catch-up reads the current published state, even if every callback was missed during downtime.
// Every tick also retries failed operations and reconciliation, so a lost notification cannot
// permanently strand a projection. The queue allows callers to signal work without reentry.
export function startAreaSynchronization(
  service: AreaSynchronizationService,
  intervalMs = 30_000,
): () => void {
  const sweep = startSweep({
    name: 'product_area_synchronization',
    intervalMs,
    initial: true,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      service.reconcileAll().catch((error: unknown) => {
        noteSweepFailure();
        getLogger().warn({ err: error }, 'product.area_sync.sweep_failed');
      }),
  });
  return () => {
    sweep.stop();
  };
}
