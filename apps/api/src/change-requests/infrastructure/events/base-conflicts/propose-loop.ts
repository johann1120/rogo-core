// The propose loop (_plans/merge-conflict-with-main.md 2.4, Open decision D): Claude's proposals
// for a stored merge conflict run in the api, outside Temporal, as the bot hook dispatcher's
// passes do. One pass every BASE_CONFLICT_PROPOSE_MS (5 s), unref'd; a pass already running is
// not overlapped, so one proposal runs at a time per process. Several api processes may run it:
// the merge conflict's lease (`IBaseConflicts.claimProposal`, under `holder`) lets one take each,
// and a proposal a dead process held is taken again once its lease runs out.
//
// One api runs per hostname, so a process starting as `holder` knows the one before it under
// that name is gone: before its first pass it queues again what that one still ran, rather than
// leaving it for its lease — a reload or a restart mid-proposal does not wait at all. A process
// under another name (a deploy recreates the container, and its id with it) waits out the
// lease, which is short: the proposer renews it while its run is alive (`PROPOSE_LEASE_MS`).
// 0 disables it.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../../run-context.js';
import type { ConflictProposer } from '../../../core/pipeline/base-conflict/index.js';

export function startProposeLoop(
  proposer: Pick<ConflictProposer, 'runNext' | 'requeueHeld'>,
  holder: string,
  intervalMs: number,
  logger: Logger,
): () => void {
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'base_conflict.propose.disabled');
    return () => {
      /* no-op */
    };
  }
  // No pass until what this holder still ran is queued again.
  let running = true;
  proposer
    .requeueHeld(holder)
    .then((requeued) => {
      if (requeued > 0) logger.info({ requeued, holder }, 'base_conflict.propose.requeued');
    })
    .catch((error: unknown) => {
      logger.warn({ err: error, holder }, 'base_conflict.propose.requeue_failed');
    })
    .finally(() => {
      running = false;
    });
  const sweep = startSweep({
    name: 'base_conflict_propose',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: async () => {
      if (running) return;
      try {
        const outcome = await proposer.runNext(holder);
        if (outcome !== 'idle') logger.info({ outcome, holder }, 'base_conflict.propose.pass');
      } catch (error) {
        noteSweepFailure();
        logger.warn({ err: error }, 'base_conflict.propose.pass_failed');
      }
    },
  });
  logger.info({ intervalMs, holder }, 'base_conflict.propose.started');
  return () => {
    sweep.stop();
  };
}
