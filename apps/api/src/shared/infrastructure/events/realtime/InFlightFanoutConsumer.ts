// Tells a customer's Dashboard that something it shows changed
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6c): every
// `cr.changed` becomes `in-flight.changed` in the room `in-flight:<customerId>`
// of the change request's customer, and every work signal (an intake or a work
// item, from the api or the worker) is forwarded to its customer's room.
//
// Small on purpose: the page re-reads. A lost event costs a delay, never a
// wrong screen — the page also re-reads every minute.

import type { InFlightChangedEvent, InFlightSubject } from '@rogo/api-schemas';

import type { WorkflowEvent } from '../../../../change-requests/core/domain/workflow.js';
import { crLogger } from '../../../../logger.js';
import type { IRealtimeBroadcaster } from '../../../core/ports/RealtimeBroadcaster.port.js';

import type { IEventConsumer } from '../IEventConsumer.js';

export const IN_FLIGHT_CHANGED = 'in-flight.changed';

// A change request's repository never changes; its customer is the org
// directory's, cached there.
const REPOSITORY_CACHE_LIMIT = 10_000;

export interface InFlightFanoutDeps {
  broadcaster: IRealtimeBroadcaster;
  // Null for a change request that no longer exists.
  repositoryOf(changeRequestId: string): Promise<string | null>;
  // Null for a repository no customer has.
  customerOf(repositoryId: string): Promise<string | null>;
  // Told first, so the room's re-reads never get a view cached from before
  // the change.
  changed?: (customerId: string) => void;
  subject?: (customerId: string, subject: InFlightSubject, created: boolean) => void;
}

export class InFlightFanoutConsumer implements IEventConsumer {
  private readonly repositories = new Map<string, string>();

  constructor(private readonly deps: InFlightFanoutDeps) {}

  async consume(event: WorkflowEvent): Promise<void> {
    if (event.type !== 'cr.changed') return;
    try {
      const repositoryId = await this.repositoryOf(event.changeRequestId);
      if (repositoryId === null) return;
      const customerId = await this.deps.customerOf(repositoryId);
      if (customerId === null) return;
      this.send(customerId, { type: 'change_request', id: event.changeRequestId });
    } catch (error) {
      // Never stalls the group: the page's minute re-read covers a miss.
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, eventId: event.eventId },
        'in_flight.fanout.failed',
      );
    }
  }

  // A work signal: already addressed to its customer.
  signal(customerId: string, subject: InFlightSubject, created = false): void {
    this.send(customerId, subject, created);
  }

  private send(customerId: string, subject: InFlightSubject, created = false): void {
    this.deps.changed?.(customerId);
    this.deps.subject?.(customerId, subject, created);
    const payload: InFlightChangedEvent = { subject };
    this.deps.broadcaster.broadcastToCustomer(customerId, IN_FLIGHT_CHANGED, payload);
  }

  private async repositoryOf(changeRequestId: string): Promise<string | null> {
    const cached = this.repositories.get(changeRequestId);
    if (cached !== undefined) return cached;
    const repositoryId = await this.deps.repositoryOf(changeRequestId);
    if (repositoryId === null) return null;
    if (this.repositories.size >= REPOSITORY_CACHE_LIMIT) this.repositories.clear();
    this.repositories.set(changeRequestId, repositoryId);
    return repositoryId;
  }
}
