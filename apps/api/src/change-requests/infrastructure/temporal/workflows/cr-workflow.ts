// v9 runs directly on compact CrProgressState. v8 executions stay on their frozen queue/runtime.
import * as wf from '@temporalio/workflow';
import type { CrWorkflowInput } from '../../../core/domain/inputs.js';
import type { StepExecutionResult } from '../../../core/domain/workflow.js';
import type { Activities } from '../activities/index.js';
import { v9CrWorkflow } from './v9-workflow.js';
import type { CrWorkflowResult, SessionCapped } from './workflow-state.js';

export type { CrWorkflowResult } from './workflow-state.js';

export async function crWorkflow(input: CrWorkflowInput): Promise<CrWorkflowResult> {
  return v9CrWorkflow(input);
}

export async function sessionCapResult(
  core: { changeRequestId: string; correlationId: string },
  capped: SessionCapped,
  cancelTickets: Activities['cancelOpenTicketsFn'] = wf.proxyActivities<Activities>({
    startToCloseTimeout: '15 seconds',
  }).cancelOpenTicketsFn,
): Promise<StepExecutionResult> {
  await cancelTickets({
    correlationId: core.correlationId,
    changeRequestId: core.changeRequestId,
    scope: {
      phaseId: capped.slot.phaseId,
      activityType: capped.slot.activityType,
      // A ticket from before stepKey existed has none; the slot cancel then
      // matches on (cr, phase, activityType) alone.
      stepKey: capped.slot.stepKey ?? '',
    },
    reason: capped.message,
  });
  return {
    status: 'blocked',
    activityRecordIds: [],
    outputData: null,
    errorMessage: capped.message,
    ...(capped.reason === 'gate_defect' && {
      parkOutcome: { kind: 'failure' as const, reason: 'gate_defect' as const },
    }),
  };
}
