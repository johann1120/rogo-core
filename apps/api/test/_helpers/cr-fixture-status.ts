import { randomUUID } from 'node:crypto';
import { crStatusSchema } from '@rogo/api-schemas';
import { projectionEvent } from '../../src/change-requests/core/state/projection.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { installStoredCrFixture } from './projected-cr-fixture.js';

// Explicit scenario setup only. Production status is written by the CrState projector.
export function setCrFixtureStatus(
  store: InMemoryStore,
  crId: string,
  status: string,
  reason?: string,
): Promise<ChangeRequest> {
  const current = store.changeRequests.get(crId);
  if (current === undefined) throw new Error(`Missing fixture change request ${crId}`);
  const prior = store.crProjections.get(crId);
  const updated = { ...current, status: crStatusSchema.parse(status), updatedAt: new Date() };
  store.changeRequests.set(crId, updated);
  const { projection } = installStoredCrFixture(store, crId);
  projection.state.definitionHash = store.crDefinitions.get(crId)?.hash ?? null;
  projection.generation = prior?.generation ?? 0;
  projection.state.generation = projection.generation;
  projection.seq = (prior?.seq ?? 0) + 1;
  projection.state.seq = projection.seq;
  if (reason !== undefined) {
    const event = projectionEvent(
      projection.state,
      current.status,
      status,
      projection.updatedAt,
      'fixture',
      reason,
      prior?.state,
    );
    const at = new Date(projection.updatedAt);
    store.eventLog.push({
      id: randomUUID(),
      eventId: event.eventId ?? null,
      eventType: event.type,
      changeRequestId: crId,
      correlationId: 'fixture',
      occurredAt: at,
      createdAt: at,
      entityType: 'change_request',
      entityId: crId,
      eventData: event.data,
    });
  }
  return Promise.resolve(updated);
}
