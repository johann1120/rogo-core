// A "comes after" edge between two work items, as another domain writes it
// (_plans/plans-in-rogo-work-units.md, 5.3): the published face of `putWorkItemOrder`
// (`core/work-items/order-service.ts`), which checks both ends are the customer's and take an
// order, refuses a cycle under the customer lock and tells the Dashboard. Product's plan filing
// writes a plan's dependencies through it. Written again, an edge keeps one row and its new note.

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';

export interface WorkItemOrders {
  remove(customerId: string, later: string, earlier: string, viewer: Viewer): Promise<void>;
  // `later` comes after `earlier`, with a note to the later one.
  put(
    customerId: string,
    later: string,
    earlier: string,
    note: string | null,
    by: RecordedActor,
    viewer: Viewer,
  ): Promise<void>;
}

let implementation: WorkItemOrders | undefined;
export function registerWorkItemOrders(port: WorkItemOrders): void {
  implementation = port;
}
export function getWorkItemOrders(): WorkItemOrders {
  if (!implementation) throw new Error('WorkItemOrders not wired');
  return implementation;
}
export function resetWorkItemOrders(): void {
  implementation = undefined;
}
