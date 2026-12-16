// A workflow that logs one line through `wf.log` and returns — what
// `temporal-runtime-logger.sim.spec.ts` runs to see the SDK's built-in `__temporal_logger` sink
// carry a workflow's line to the installed runtime logger.

import { log } from '@temporalio/workflow';

export async function runtimeLoggerProbeWorkflow(): Promise<void> {
  await Promise.resolve();
  log.warn('probe.workflow.warn', { correlationId: 'corr-probe' });
}
