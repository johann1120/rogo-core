// Wakes the Dispatcher for the customer whose work changed
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c, "When it evaluates"): a change
// request that changed (`cr.changed`) or finished a step (`cr.activity.completed`, the closer's
// included), resolved to its customer through its repository; and a work signal, addressed to its
// customer already, except the Dispatcher's own (`dispatch`), so it never wakes itself.
//
// A lost wake-up costs a delay: the sweep evaluates every customer each `DISPATCH_SWEEP_MS`.

import type { InFlightSubject } from '@rogo/api-schemas';

import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import { crLogger } from '../../../logger.js';
import type { IEventConsumer } from '../../../shared/infrastructure/events/IEventConsumer.js';

const WAKING: ReadonlySet<string> = new Set(['cr.changed', 'cr.activity.completed']);

export interface DispatchWakeDeps {
  // Null for a change request that no longer exists.
  repositoryOf(changeRequestId: string): Promise<string | null>;
  customerOf(repositoryId: string): Promise<string | null>;
  wake(customerId: string): void;
}

export class DispatchWakeConsumer implements IEventConsumer {
  constructor(private readonly deps: DispatchWakeDeps) {}

  async consume(event: WorkflowEvent): Promise<void> {
    if (!WAKING.has(event.type)) return;
    try {
      const repositoryId = await this.deps.repositoryOf(event.changeRequestId);
      if (repositoryId === null) return;
      const customerId = await this.deps.customerOf(repositoryId);
      if (customerId !== null) this.deps.wake(customerId);
    } catch (error) {
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, eventId: event.eventId },
        'dispatch.wake.failed',
      );
    }
  }

  signal(customerId: string, subject: InFlightSubject): void {
    if (subject.type === 'dispatch') return;
    this.deps.wake(customerId);
  }
}
