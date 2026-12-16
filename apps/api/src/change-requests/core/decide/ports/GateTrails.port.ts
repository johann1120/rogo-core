// A gate's trail on a change request's branch, for the ledger's outcome labels
// (_plans/jev/jev-pilots-implementation.md 5.3): the step folders the gate's producer and
// reviewers delivered into — headless, hosted or from a person's own editor alike — read from the
// change request's accepted retained documents the way the gate history reads them (`readGateTrail`). Which folders
// belong to the gate's current run, and what they say, is the core's (`buildGateTrail`).

import type { GatePosition } from '../../gate-history/gate.js';
import type { StepFolder } from '../../gate-history/trail.js';

export interface IGateTrails {
  // The folders through the round before `position.cycle`, or through it with
  // `withRoundInFlight`. Rejects when the change request or its durable history cannot be read.
  read(
    changeRequestId: string,
    position: GatePosition,
    withRoundInFlight: boolean,
  ): Promise<StepFolder[]>;
}

let _impl: IGateTrails | undefined;

export function registerGateTrails(impl: IGateTrails): void {
  _impl = impl;
}

export function getGateTrails(): IGateTrails {
  if (!_impl) {
    throw new Error('IGateTrails not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetGateTrails(): void {
  _impl = undefined;
}
