// The analyses' checkouts no open analysis holds, removed at boot and every six hours
// (_plans/cr-retro/run-analysis-service.md, 6.2): what a crash between prepare and release left.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../../run-context.js';
import type { AnalysisStore } from '../ports/AnalysisStore.port.js';
import type { RunCheckouts } from '../ports/RunCheckouts.port.js';

const SIX_HOURS_MS = 6 * 3_600_000;

export async function sweepAnalysisCheckouts(
  checkouts: Pick<RunCheckouts, 'sweep'>,
  analyses: Pick<AnalysisStore, 'list'>,
): Promise<string[]> {
  const open = await analyses.list({ states: ['queued', 'running'], limit: 500 });
  return checkouts.sweep(open.map((a) => a.id));
}

export function startAnalysisCheckoutSweep(
  checkouts: Pick<RunCheckouts, 'sweep'>,
  analyses: Pick<AnalysisStore, 'list'>,
  logger: Logger,
  intervalMs = SIX_HOURS_MS,
): () => void {
  const sweep = startSweep({
    name: 'run_analysis_checkouts',
    intervalMs,
    initial: true,
    overlap: 'allow',
    shutdown: 'drain',
    work: () =>
      sweepAnalysisCheckouts(checkouts, analyses)
        .then((removed) => {
          if (removed.length > 0) logger.info({ removed }, 'run_analysis.checkouts.swept');
        })
        .catch((error: unknown) => {
          noteSweepFailure();
          logger.warn({ err: error }, 'run_analysis.checkouts.sweep_failed');
        }),
  });
  return () => {
    sweep.stop();
  };
}
