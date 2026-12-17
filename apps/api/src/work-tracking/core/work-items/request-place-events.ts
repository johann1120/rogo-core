import type { InFlightSubject } from '@rogo/api-schemas';
import type { PlaceEvents } from '../../../shared/core/ports/PlaceEvents.port.js';
import type { RequestSignals } from '../ports/RequestSignals.port.js';
import type { IWorkItemStore } from './ports/WorkItemStore.port.js';
import { siteKindOf } from './site-kinds.js';

interface Deps {
  requestId: (customerId: string, id: string) => Promise<string>;
  store: () => Pick<IWorkItemStore, 'findById' | 'workItemsOfChangeRequests'>;
  events: () => PlaceEvents;
  workItemOfIntake: (intakeId: string) => Promise<string | null>;
  warn: (message: string, fields: Record<string, unknown>) => void;
}

export class RequestPlaceEvents implements RequestSignals {
  constructor(private readonly deps: Deps) {}

  async subject(customerId: string, subject: InFlightSubject, created: boolean): Promise<void> {
    try {
      if (subject.type === 'work_item') await this.raise(customerId, subject.id, created);
      if (subject.type === 'change_request') await this.changes([subject.id]);
      if (subject.type === 'intake') {
        const workItemId = await this.deps.workItemOfIntake(subject.id);
        if (workItemId !== null) await this.raise(customerId, workItemId, false);
      }
    } catch (error) {
      this.deps.warn('request_place_events.failed', { err: error, customerId, subject });
    }
  }

  async changes(changeRequestIds: readonly string[]): Promise<void> {
    if (changeRequestIds.length === 0) return;
    try {
      const linked = await this.deps.store().workItemsOfChangeRequests(changeRequestIds);
      const seen = new Map([...linked.values()].map((item) => [item.id, item.customerId]));
      for (const [id, customerId] of seen) await this.raise(customerId, id, false);
    } catch (error) {
      this.deps.warn('request_place_events.failed', { err: error, changeRequestIds });
    }
  }

  private async raise(customerId: string, id: string, created: boolean): Promise<void> {
    const item = await this.deps.store().findById(customerId, id);
    if (!item || siteKindOf(item.kind) === null || item.projectIds.length === 0) return;
    const requestId = await this.deps.requestId(customerId, id);
    this.deps.events().raise({
      customerId,
      productId: null,
      projectIds: [...item.projectIds],
      event: {
        type: created && requestId === id ? 'request.created' : 'request.changed',
        id: requestId,
      },
    });
  }
}
