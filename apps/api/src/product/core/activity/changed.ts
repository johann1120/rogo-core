import { getLogger } from '../../../logger.js';
import { getPlaceEvents, type PlaceEvent } from '../../../shared/core/ports/PlaceEvents.port.js';
import { getRealtimeBroadcaster } from '../../../shared/core/ports/RealtimeBroadcaster.port.js';
import type { Idea } from '../domain/types.js';

export function productChanged(customerId: string): void {
  try {
    getRealtimeBroadcaster().broadcastToCustomer(customerId, 'product.changed', { customerId });
  } catch (error) {
    getLogger().warn({ err: error, customerId }, 'product.changed.failed');
  }
}
export async function productChange<T>(customerId: string, change: Promise<T>): Promise<T> {
  const result = await change;
  productChanged(customerId);
  return result;
}

function placeChanged(event: PlaceEvent): void {
  try {
    getPlaceEvents().raise(event);
  } catch (error) {
    getLogger().warn({ err: error, customerId: event.customerId }, 'place_event.failed');
  }
}

function productOf(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || !('productId' in result)) return null;
  return typeof result.productId === 'string' ? result.productId : null;
}

export async function areasChange<T>(customerId: string, change: Promise<T>): Promise<T> {
  const result = await productChange(customerId, change);
  placeChanged({
    customerId,
    productId: productOf(result),
    projectIds: null,
    event: { type: 'areas.changed' },
  });
  return result;
}

export function ideaChanged(
  idea: Pick<Idea, 'customerId' | 'id' | 'projectId'>,
  type: 'request.created' | 'request.changed',
): void {
  placeChanged({
    customerId: idea.customerId,
    productId: null,
    projectIds: [idea.projectId],
    event: { type, id: idea.id },
  });
}

export async function ideaChange(
  type: 'request.created' | 'request.changed',
  change: Promise<Idea>,
): Promise<Idea> {
  const idea = await change;
  productChanged(idea.customerId);
  ideaChanged(idea, type);
  return idea;
}
