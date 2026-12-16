import type { CrStateView } from '../../state/view.js';
// What a park's triage reads (_plans/jev/jev-pilots-implementation.md 4.1): the change request,
// its parks and status changes, its activity records, the definitions it froze at its start and
// its phases — everything the page's problem is derived from, so the triage and the page read the
// same park — and, for the boot backstop, every change request blocked now.
//
// Facts only: which park is current, whether it is triaged, its state and its legal actions are
// core's (`park-triage/`). The production adapter composes the existing ports
// (`park-triage/facts.ts`) and asks the database only for the blocked list.

import type { EventLogRow } from '../../../../shared/core/domain/event-log.js';
import type { ProblemRecord } from '../../../../shared/core/domain/problem.js';
import type { DefinitionSnapshot } from '../../domain/definition-snapshot.js';

export interface ParkFactsChangeRequest {
  readonly id: string;
  readonly status: string;
  readonly title: string;
  // The brief kept on the row; null when none is.
  readonly requirements: string | null;
}

export interface ParkFactsPhase {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly description: string | null;
}

export interface ParkFacts {
  readonly view: CrStateView;
  readonly changeRequest: ParkFactsChangeRequest;
  // Whom a decision about it is for, on its row.
  readonly scope: {
    readonly clientId: string | null;
    readonly customerId: string | null;
    readonly repositoryId: string;
  };
  // Its `cr.blocked`, `cr.gate.max_cycles` and `cr.state.changed` events, any order.
  readonly events: readonly EventLogRow[];
  // Every activity record, as the problem reads them.
  readonly records: readonly ProblemRecord[];
  // The definitions frozen at its start; null before it started.
  readonly definition: DefinitionSnapshot | null;
  // Its phases, not superseded.
  readonly phases: readonly ParkFactsPhase[];
}

export interface IParkFacts {
  // Null for a change request that does not exist.
  of(changeRequestId: string): Promise<ParkFacts | null>;
  // The text of a record's last `limit` turns that kept their text, oldest first: empty unless
  // agent content is captured (CAPTURE_AGENT_CONTENT), which is the only time a turn keeps it.
  lastTurns(activityRecordId: string, limit: number): Promise<string[]>;
  // Every change request whose status is `blocked` now.
  blocked(): Promise<string[]>;
}

let _impl: IParkFacts | undefined;

export function registerParkFacts(impl: IParkFacts): void {
  _impl = impl;
}

export function getParkFacts(): IParkFacts {
  if (!_impl) {
    throw new Error('IParkFacts not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetParkFacts(): void {
  _impl = undefined;
}
