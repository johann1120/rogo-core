import type { IRealtimeBroadcaster } from '../RealtimeBroadcaster.port.js';

import type { InMemoryStore } from './store.js';

export class FakeRealtimeBroadcaster implements IRealtimeBroadcaster {
  constructor(private readonly store: InMemoryStore) {}

  broadcastToCr(crId: string, name: string, payload: unknown): void {
    this.store.broadcastedEvents.push({ crId, name, payload });
  }

  broadcastToUser(userId: string, name: string, payload: unknown): void {
    this.store.userBroadcasts.push({ userId, name, payload });
  }

  broadcastToCustomer(customerId: string, name: string, payload: unknown): void {
    this.store.customerBroadcasts.push({ customerId, name, payload });
  }

  roomMemberCount(crId: string): number {
    return this.store.roomMemberCounts.get(crId) ?? 0;
  }
}
