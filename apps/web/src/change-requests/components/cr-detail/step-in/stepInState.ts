// What the step-in bar shows for one run (_plans/mvp-rework/04-join-any-session.md, "Web"): pure,
// from the run's record, the change request's status and its step-ins.
//
//   offer        the run runs and nobody has stepped in: "Step in", "Ask a copy"
//   stopping     a step-in asked, the run not at a boundary yet: "Stopping after the current tool
//                call…", Withdraw
//   waiting      stopped, but the change request is not parked on it yet (a gate round still
//                runs): "Stopped; waiting for the other reviewers", Carry on disabled
//   parked       stopped and parked: the chat is open, Carry on with an optional message
//   carrying_on  carried on, the step running again
//   none         nothing to offer (the run ended, or it is not this person's to see)

import type { StepInWire } from '@rogo/api-schemas';

export type StepInBarState =
  | { readonly kind: 'offer' }
  | { readonly kind: 'stopping'; readonly stepIn: StepInWire }
  | { readonly kind: 'waiting'; readonly stepIn: StepInWire }
  | { readonly kind: 'parked'; readonly stepIn: StepInWire }
  | { readonly kind: 'carrying_on'; readonly stepIn: StepInWire }
  | { readonly kind: 'none' };

// The run's open steer: on this record, or on its slot (a successor record takes an interrupted
// one's row over, and the stopped record is the latest of its slot).
function steerOf(stepIns: readonly StepInWire[], recordId: string): StepInWire | null {
  const open = stepIns.filter(
    (s) =>
      s.mode === 'steer' &&
      (s.outcome === 'pending' || s.outcome === 'stopped' || s.outcome === 'carried_on') &&
      s.activityRecordId === recordId,
  );
  return open.at(-1) ?? null;
}

export function stepInBarState(input: {
  readonly recordId: string;
  readonly recordStatus: string;
  readonly crStatus: string;
  readonly stepIns: readonly StepInWire[];
}): StepInBarState {
  const steer = steerOf(input.stepIns, input.recordId);
  if (steer?.outcome === 'pending') return { kind: 'stopping', stepIn: steer };
  if (steer?.outcome === 'stopped') {
    const parked = input.crStatus === 'stepped_in' || input.crStatus === 'paused';
    return parked ? { kind: 'parked', stepIn: steer } : { kind: 'waiting', stepIn: steer };
  }
  if (steer?.outcome === 'carried_on' && steer.carryOnRecordId === null) {
    return { kind: 'carrying_on', stepIn: steer };
  }
  return input.recordStatus === 'in_progress' ? { kind: 'offer' } : { kind: 'none' };
}

// The person's open copies of this run.
export function openCopiesOf(
  stepIns: readonly StepInWire[],
  recordId: string,
  me: string | null,
): StepInWire[] {
  return stepIns.filter(
    (s) =>
      s.mode === 'copy' &&
      s.outcome === 'open' &&
      s.activityRecordId === recordId &&
      s.conversationId !== null &&
      (me === null || s.requestedBy === me),
  );
}
