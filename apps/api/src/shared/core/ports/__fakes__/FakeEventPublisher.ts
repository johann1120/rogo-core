import type { WorkflowEvent } from '../../../../change-requests/core/domain/workflow.js';
import type { IEventPublisher } from '../EventPublisher.port.js';

import type { InMemoryStore } from './store.js';

export class FakeEventPublisher implements IEventPublisher {
  constructor(private readonly store: InMemoryStore) {}

  // Dedupes on `eventId` like the real stream + archiver pair does end to
  // end: a retried publish with the same id leaves one recorded event.
  async publish(event: WorkflowEvent): Promise<void> {
    if (
      event.eventId !== undefined &&
      this.store.publishedEvents.some((e) => e.eventId === event.eventId)
    ) {
      return;
    }
    this.store.publishedEvents.push(event);
  }
}
