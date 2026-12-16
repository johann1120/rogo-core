// Every open intake of a customer, as the Dashboard shows it at Intake
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): change request
// intake's published read. Implemented by `core/cr-intake/` over its store.
//
// Yours is `asking` or `submitted`, the rule the Work Items pane used; the rest
// are moving. A closed intake (approved, closed, cancelled, failed) is not in
// flight; its work item's pane keeps showing it.

import type { IntakeInFlightStatus } from '@rogo/api-schemas';

export interface IntakeInFlight {
  intakeId: string;
  workItemId: string;
  number: number;
  status: IntakeInFlightStatus;
  state: 'yours' | 'moving';
  // When it took this status.
  since: string;
  // When it started.
  createdAt: string;
  // `asking`: the open batch's size.
  questionsWaiting: number;
  // `submitted`: the proposal's change requests.
  proposes: number | null;
  // `/work-items/<displayNumber>/intake/<n>`
  href: string;
}

export interface IntakesInFlight {
  open(customerId: string): Promise<IntakeInFlight[]>;
}

let _impl: IntakesInFlight | undefined;

export function registerIntakesInFlight(impl: IntakesInFlight): void {
  _impl = impl;
}

export function getIntakesInFlight(): IntakesInFlight {
  if (!_impl) {
    throw new Error('IntakesInFlight not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetIntakesInFlight(): void {
  _impl = undefined;
}
