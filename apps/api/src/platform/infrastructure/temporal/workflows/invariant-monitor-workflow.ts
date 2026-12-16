// J4 — the SCHEDULED invariant-monitor workflow. A Temporal Schedule starts one
// run per tick; the run just calls the sweep activity (the invariant check needs
// ports/DB, so it lives in an activity, not workflow code). Determinism: the
// correlationId is derived from the run id (no new Date()/random in workflow).

import * as wf from '@temporalio/workflow';

import type { Activities } from '../../../../change-requests/infrastructure/temporal/activities/index.js';
import { INVARIANT_MONITOR_MAXIMUM_ATTEMPTS } from '../../../core/domain/settings/workflow.js';

export interface InvariantMonitorInput {
  maximumAttempts?: number;
}

export interface InvariantMonitorResult {
  scanned: number;
  crsWithViolations: number;
  violations: number;
}

export async function invariantMonitorWorkflow(
  input: InvariantMonitorInput = {},
): Promise<InvariantMonitorResult> {
  const { runInvariantSweepFn } = wf.proxyActivities<Activities>({
    startToCloseTimeout: '2 minutes',
    retry: { maximumAttempts: input.maximumAttempts ?? INVARIANT_MONITOR_MAXIMUM_ATTEMPTS.default },
  });
  const correlationId = `invariant-monitor-${wf.workflowInfo().runId}`;
  return runInvariantSweepFn({ correlationId });
}
