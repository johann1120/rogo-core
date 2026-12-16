// AnalysisLauncher on Temporal (_plans/cr-retro/run-analysis-service.md, 6.5): one workflow per
// model analysis, `run-analysis-<analysisId>`, on the shared task queue — a new workflow type, so
// no CR history changes.

import { Client, type Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';
import type { runAnalysisWorkflow } from '../../../../change-requests/infrastructure/temporal/workflows/index.js';
import { getLogger } from '../../../../logger.js';
import type { AnalysisLauncher } from '../../../core/run-analysis/ports/AnalysisLauncher.port.js';

// The activity's two timeouts as the settings hold them now (`run-analysis.activity.*`, live),
// handed in by the composition root (_plans/settings-registry/step-execution-limits.md, 2.5).
export interface AnalysisTimeouts {
  startToCloseTimeoutMs: number;
  heartbeatTimeoutMs: number;
}

export interface AnalysisLimits {
  maximumAttempts: number;
  failureMaximumAttempts: number;
  caps: HeadlessRunCaps;
  retryInitialIntervalMs?: number;
  retryBackoffCoefficient?: number;
  retryMaximumIntervalMs?: number;
}

export interface TemporalAnalysisLauncherOptions {
  namespace: string;
  taskQueue: string;
  timeouts?: () => Promise<AnalysisTimeouts>;
  limits?: (analysisId: string) => Promise<AnalysisLimits>;
}

export function analysisWorkflowId(analysisId: string): string {
  return `run-analysis-${analysisId}`;
}

export class TemporalAnalysisLauncher implements AnalysisLauncher {
  private readonly client: Client;

  constructor(
    connection: Connection,
    private readonly options: TemporalAnalysisLauncherOptions,
  ) {
    this.client = new Client({ connection, namespace: options.namespace });
  }

  async launch(analysisId: string): Promise<void> {
    const workflowId = analysisWorkflowId(analysisId);
    // Read once, when the analysis starts, and carried in its input: workflow code reads no
    // settings. Without a getter the workflow keeps its defaults.
    const timeouts = this.options.timeouts === undefined ? {} : await this.options.timeouts();
    const limits = this.options.limits === undefined ? {} : await this.options.limits(analysisId);
    const captured: Parameters<typeof runAnalysisWorkflow>[0] = {
      analysisId,
      ...timeouts,
      ...limits,
    };
    if (captured.caps !== undefined) captured.caps = { ...captured.caps };
    try {
      await this.client.workflow.start<typeof runAnalysisWorkflow>('runAnalysisWorkflow', {
        workflowId,
        taskQueue: this.options.taskQueue,
        args: [captured],
      });
      getLogger().info({ workflowId }, 'run_analysis.started');
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) return;
      throw error;
    }
  }
}
