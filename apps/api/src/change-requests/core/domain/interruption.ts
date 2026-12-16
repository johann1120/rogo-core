// An interrupted step (_plans/mvp-rework/01-session-resume.md, Decision 7): its run stopped
// because the worker under it went away, not because the run failed. Two places tell it apart —
// the activity itself, when Temporal cancels it for a worker shutdown (`execute-activity.ts`),
// and the workflow's catch around the activity call, when the attempt died on its heartbeat or
// the worker missed its force time (`shared-steps.ts`). Both name the seat from the call's own
// input, so the two agree and the workflow never reads anything off a clock or a port.
//
// Pure and bundle-safe: the workflow imports it.

import { LEASE_LOST_MESSAGE } from './cancellation.js';
import type { ExecuteActivityInput } from './inputs.js';
import type { StepInterruption, StepInterruptionCause, StepInterruptionSeat } from './workflow.js';

// What the operator reads on the park. One line per cause.
export function interruptionMessage(cause: StepInterruptionCause): string {
  switch (cause) {
    case 'worker_shutdown': {
      return 'Interrupted: the worker shut down while the step ran';
    }
    case 'heartbeat': {
      return 'Interrupted: the worker stopped answering while the step ran (heartbeat timeout)';
    }
    case 'lease_lost': {
      return LEASE_LOST_MESSAGE;
    }
  }
}

// What of an activity call's input names its seat.
export type InterruptedCall = Pick<
  ExecuteActivityInput,
  'stepId' | 'phaseId' | 'cycle' | 'activityType' | 'panel'
>;

// The seat of one activity call, from the input the workflow scheduled it with.
export function interruptionSeatOf(input: InterruptedCall): StepInterruptionSeat {
  return {
    stepId: input.stepId ?? null,
    phaseId: input.phaseId ?? null,
    cycle: input.cycle ?? null,
    activityType: input.activityType,
    member: input.panel?.role === 'member' ? input.panel.key : null,
  };
}

export function interruptionOf(
  cause: StepInterruptionCause,
  input: InterruptedCall,
): StepInterruption {
  return { cause, seat: interruptionSeatOf(input) };
}
