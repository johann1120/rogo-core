// The reconciler's timer (_plans/cr-retro/run-retrospective-service.md, 4.4): one pass every
// 15 s, unref'd, in the api. Several api processes may run it; the store's lease row lets one
// pass run at a time. 0 disables it.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../../run-context.js';
import type { RetrospectiveReconciler } from '../../../core/run-retrospectives/Reconciler.js';

export function startRetrospectiveReconcile(
  reconciler: Pick<RetrospectiveReconciler, 'tick'>,
  intervalMs: number,
  logger: Logger,
): () => void {
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'run_retrospective.reconcile.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'run_retrospective_reconcile',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      reconciler.tick().catch((error: unknown) => {
        noteSweepFailure();
        logger.warn({ err: error }, 'run_retrospective.reconcile.failed');
      }),
  });
  logger.info({ intervalMs }, 'run_retrospective.reconcile.started');
  return () => {
    sweep.stop();
  };
}
