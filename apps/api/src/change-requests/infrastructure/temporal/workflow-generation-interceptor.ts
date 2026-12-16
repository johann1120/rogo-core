// The workflow generation, carried to every activity (_plans/change-request-agent-interface.md 4.4).
// A workflow interceptor module, bundled into the worker beside the workflows: on a run started
// with a generation in its memo (`recover_cr`'s restart), every activity it schedules gets the
// generation on its first argument, so the executor and the audit interceptor derive the run's
// activity record ids under `cr-<id>~g<n>` instead of repeating the replaced run's.
//
// It adds no command and changes no command: a first run (no memo) passes every activity through
// untouched, so every history recorded before it replays exactly as before, and a restarted run's
// arguments are payloads, which replay does not compare.

import type {
  ActivityInput,
  LocalActivityInput,
  Next,
  WorkflowInterceptorsFactory,
  WorkflowOutboundCallsInterceptor,
} from '@temporalio/workflow';
import { workflowInfo } from '@temporalio/workflow';

import {
  GENERATION_ARG,
  GENERATION_MEMO_KEY,
  memberOf,
} from '../../core/domain/workflow-generation.js';
import {
  installActivityDispatchObserver,
  observeActivitySchedule,
} from './workflows/activity-dispatch.js';

function withGeneration<T extends { args: unknown[] }>(input: T): T {
  const generation = memberOf(workflowInfo().memo, GENERATION_MEMO_KEY);
  const [first, ...rest] = input.args;
  if (generation === undefined || typeof first !== 'object' || first === null) return input;
  if (Array.isArray(first)) return input;
  return { ...input, args: [{ ...first, [GENERATION_ARG]: generation }, ...rest] };
}

class GenerationOutbound implements WorkflowOutboundCallsInterceptor {
  scheduleActivity(
    input: ActivityInput,
    next: Next<WorkflowOutboundCallsInterceptor, 'scheduleActivity'>,
  ): Promise<unknown> {
    return observeActivitySchedule(withGeneration(input), next);
  }

  scheduleLocalActivity(
    input: LocalActivityInput,
    next: Next<WorkflowOutboundCallsInterceptor, 'scheduleLocalActivity'>,
  ): Promise<unknown> {
    return next(withGeneration(input));
  }
}

export const interceptors: WorkflowInterceptorsFactory = () => {
  installActivityDispatchObserver();
  return { outbound: [new GenerationOutbound()] };
};
