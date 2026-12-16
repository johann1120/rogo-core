// One model analysis (_plans/cr-retro/run-analysis-service.md, 6.5): its one activity, retried
// with backoff while no subscription has an `analysis` lease free; given up after that, the
// analysis is ended failed. A workflow type of its own: no CR history changes.

import * as wf from '@temporalio/workflow';
import type { HeadlessRunCaps } from '../../../../../agent-execution/core/domain/agent.js';
import {
  RUN_ANALYSIS_FAILURE_MAXIMUM_ATTEMPTS,
  RUN_ANALYSIS_HEARTBEAT_TIMEOUT_MS,
  RUN_ANALYSIS_MAXIMUM_ATTEMPTS,
  RUN_ANALYSIS_RETRY_BACKOFF_COEFFICIENT,
  RUN_ANALYSIS_RETRY_INITIAL_INTERVAL_MS,
  RUN_ANALYSIS_RETRY_MAXIMUM_INTERVAL_MS,
  RUN_ANALYSIS_START_TO_CLOSE_TIMEOUT_MS,
} from '../../../../../platform/core/domain/settings/run-analysis.js';
import { describeTemporalFailure } from '../../../../../shared/infrastructure/temporal/describe-temporal-failure.js';
import type { Activities } from '../../activities/index.js';

export interface RunAnalysisWorkflowInput {
  analysisId: string;
  // The activity's timeouts, read live from `run-analysis.activity.*` by the launcher when the
  // analysis starts (_plans/settings-registry/step-execution-limits.md, 2.5). Absent on an
  // analysis started before they were carried here: the declarations' defaults apply.
  startToCloseTimeoutMs?: number;
  heartbeatTimeoutMs?: number;
  maximumAttempts?: number;
  failureMaximumAttempts?: number;
  caps?: HeadlessRunCaps;
  retryInitialIntervalMs?: number;
  retryBackoffCoefficient?: number;
  retryMaximumIntervalMs?: number;
}

export async function runAnalysisWorkflow(input: RunAnalysisWorkflowInput): Promise<string> {
  const { failModelAnalysisFn } = wf.proxyActivities<Activities>({
    startToCloseTimeout: '1 minute',
    retry: {
      maximumAttempts:
        input.failureMaximumAttempts ?? RUN_ANALYSIS_FAILURE_MAXIMUM_ATTEMPTS.default,
    },
  });
  // Built from the input, so only the activity's options change, never the commands: a history
  // from before replays unmarked (`run-analysis-busy-then-answered`). The declarations come from
  // `run-analysis.ts` itself, never `settings/index.ts`, which would pull every area into the
  // bundle.
  const { runModelAnalysisFn } = wf.proxyActivities<Activities>({
    startToCloseTimeout:
      input.startToCloseTimeoutMs ?? RUN_ANALYSIS_START_TO_CLOSE_TIMEOUT_MS.default,
    // The headless host beats on every progress event, and the gate while it waits for a slot.
    heartbeatTimeout: input.heartbeatTimeoutMs ?? RUN_ANALYSIS_HEARTBEAT_TIMEOUT_MS.default,
    retry: {
      initialInterval:
        input.retryInitialIntervalMs ?? RUN_ANALYSIS_RETRY_INITIAL_INTERVAL_MS.default,
      backoffCoefficient:
        input.retryBackoffCoefficient ?? RUN_ANALYSIS_RETRY_BACKOFF_COEFFICIENT.default,
      maximumInterval:
        input.retryMaximumIntervalMs ?? RUN_ANALYSIS_RETRY_MAXIMUM_INTERVAL_MS.default,
      maximumAttempts: input.maximumAttempts ?? RUN_ANALYSIS_MAXIMUM_ATTEMPTS.default,
      nonRetryableErrorTypes: ['RunAnalysisError'],
    },
  });
  try {
    // The analysis id alone: the timeouts are the workflow's, not the activity's.
    return await runModelAnalysisFn({
      analysisId: input.analysisId,
      ...(input.caps !== undefined && { caps: input.caps }),
    });
  } catch (error) {
    // The inner message, not the wrapper's "Activity task failed" (failure-logging-and-diagnosis
    // 2.2), and the whole description in the log.
    const failure = describeTemporalFailure(error);
    wf.log.warn('run.analysis.gave.up', { ...failure, analysisId: input.analysisId });
    await failModelAnalysisFn({
      analysisId: input.analysisId,
      error: `gave up: ${failure.message}`,
    });
    return 'failed';
  }
}
