// Starts `crIntakeHeadlessWorkflow` (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The headless path") on the CR workflow's task queue, after the
// same readiness check a change request's start makes. `TemporalWorkflowEngine`
// stays the CR's.

import { Client, type Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../../logger.js';
import { refuseIfSystemDown } from '../../../../platform/core/health/guard.js';
import type { HeadlessIntakeInput } from '../../../core/cr-intake/headless-run.js';
import type { HeadlessIntakeLauncher } from '../../../core/cr-intake/ports/HeadlessIntakeLauncher.port.js';

import type { crIntakeHeadlessWorkflow } from '../workflows/index.js';

// The activity's two timeouts as the settings hold them now (`intake.headless.*`, live). A getter
// handed in by the composition root: this line imports no settings port
// (`cr-intake-imports-only-its-ports`).
export interface HeadlessIntakeTimeouts {
  startToCloseTimeoutMs: number;
  heartbeatTimeoutMs: number;
}

export interface HeadlessIntakeLimits {
  maximumAttempts: number;
  caps: HeadlessRunCaps;
}

export interface TemporalHeadlessIntakeLauncherOptions {
  namespace: string;
  taskQueue: string;
  version: string;
  timeouts?: () => Promise<HeadlessIntakeTimeouts>;
  limits?: (input: HeadlessIntakeInput) => Promise<HeadlessIntakeLimits>;
}

export function headlessIntakeWorkflowId(intakeId: string): string {
  return `cr-intake-${intakeId}`;
}

export class TemporalHeadlessIntakeLauncher implements HeadlessIntakeLauncher {
  private readonly client: Client;

  constructor(
    connection: Connection,
    private readonly options: TemporalHeadlessIntakeLauncherOptions,
  ) {
    this.client = new Client({ connection, namespace: options.namespace });
  }

  async launch(input: HeadlessIntakeInput): Promise<void> {
    await refuseIfSystemDown(this.options.version);
    const workflowId = headlessIntakeWorkflowId(input.intakeId);
    // Read once, when the run starts, and carried in its input: workflow code reads no settings
    // (_plans/settings-registry/step-execution-limits.md, 2.4). Without a getter the workflow
    // keeps its defaults.
    const timeouts = this.options.timeouts === undefined ? {} : await this.options.timeouts();
    const limits = this.options.limits === undefined ? {} : await this.options.limits(input);
    const captured = { ...input, ...timeouts, ...limits };
    if (captured.caps !== undefined) captured.caps = { ...captured.caps };
    try {
      await this.client.workflow.start<typeof crIntakeHeadlessWorkflow>(
        'crIntakeHeadlessWorkflow',
        { workflowId, taskQueue: this.options.taskQueue, args: [captured] },
      );
      getLogger().info({ workflowId }, 'cr_intake.headless.started');
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) return;
      throw error;
    }
  }
}
