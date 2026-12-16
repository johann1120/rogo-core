// The approval sweep's timer (_plans/change-request-agent-interface.md, 2.4, 2.6): every
// `intervalMs`, unref'd, one pass of `ApprovalService.sweep` — pending requests past their expiry
// expire, interrupted executions are recovered. The store's lease lets one pass run at a time
// across processes; a pass still running skips the next tick. 0 disables it.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { ApprovalService } from './ApprovalService.js';

export function startApprovalSweep(
  service: Pick<ApprovalService, 'sweep'>,
  intervalMs: number,
  logger: Pick<Logger, 'info' | 'warn'>,
): () => void {
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'agent_approvals.sweep.disabled');
    return () => {
      // Sweep disabled — nothing to stop.
    };
  }
  const sweep = startSweep({
    name: 'agent_approvals',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      service.sweep().catch((error: unknown) => {
        noteSweepFailure();
        logger.warn({ err: error }, 'agent_approvals.sweep.failed');
      }),
  });
  logger.info({ intervalMs }, 'agent_approvals.sweep.started');
  return () => {
    sweep.stop();
  };
}
