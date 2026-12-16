// The bot hooks' store in memory, held to the same contract as the Prisma adapter
// (test/port-contracts/BotHookStore.contract.ts).

import type {
  AttemptOutcome,
  Delivery,
  DueDelivery,
  HookedEventType,
  NewDelivery,
  NewSubscription,
  Subscription,
  SubscriptionPatch,
} from '../../domain.js';
import type { BotHookStore } from '../BotHookStore.port.js';

export class InMemoryBotHookStore implements BotHookStore {
  readonly subscriptions = new Map<string, Subscription>();
  readonly deliveries = new Map<string, Delivery>();
  private lease: { holder: string; until: number } | null = null;
  private seq = 0;
  private readonly order = new Map<string, number>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  createSubscription(subscription: NewSubscription): Promise<Subscription> {
    const created: Subscription = { ...structuredClone(subscription), createdAt: this.now() };
    this.subscriptions.set(created.id, created);
    this.seq += 1;
    this.order.set(created.id, this.seq);
    return Promise.resolve(structuredClone(created));
  }

  subscription(id: string): Promise<Subscription | null> {
    const found = this.subscriptions.get(id);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  subscriptionsOf(systemId: string): Promise<Subscription[]> {
    return Promise.resolve(
      [...this.subscriptions.values()]
        .filter((s) => s.systemId === systemId)
        .toSorted((a, b) => this.rank(b.id) - this.rank(a.id))
        .map((s) => structuredClone(s)),
    );
  }

  activeFor(customerId: string, type: HookedEventType): Promise<Subscription[]> {
    return Promise.resolve(
      [...this.subscriptions.values()]
        .filter(
          (s) =>
            s.active &&
            (s.customerId === customerId || s.customerId === null) &&
            s.events.includes(type),
        )
        .map((s) => structuredClone(s)),
    );
  }

  updateSubscription(id: string, patch: SubscriptionPatch): Promise<Subscription | null> {
    const found = this.subscriptions.get(id);
    if (found === undefined) return Promise.resolve(null);
    const updated: Subscription = {
      ...found,
      ...(patch.url !== undefined && { url: patch.url }),
      ...(patch.events !== undefined && { events: [...patch.events] }),
      ...(patch.active !== undefined && { active: patch.active }),
    };
    this.subscriptions.set(id, updated);
    return Promise.resolve(structuredClone(updated));
  }

  deleteSubscription(id: string): Promise<boolean> {
    const had = this.subscriptions.delete(id);
    for (const [deliveryId, delivery] of this.deliveries) {
      if (delivery.subscriptionId === id) this.deliveries.delete(deliveryId);
    }
    return Promise.resolve(had);
  }

  addDeliveries(deliveries: readonly NewDelivery[]): Promise<number> {
    let written = 0;
    for (const delivery of deliveries) {
      if (!this.subscriptions.has(delivery.subscriptionId)) continue;
      const exists = [...this.deliveries.values()].some(
        (d) =>
          d.subscriptionId === delivery.subscriptionId &&
          d.eventId === delivery.eventId &&
          d.redelivery === 0,
      );
      if (exists || this.deliveries.has(delivery.id)) continue;
      this.put(delivery, 0);
      written += 1;
    }
    return Promise.resolve(written);
  }

  addRedelivery(delivery: NewDelivery): Promise<Delivery> {
    if (!this.subscriptions.has(delivery.subscriptionId)) {
      return Promise.reject(new Error(`no subscription ${delivery.subscriptionId}`));
    }
    const numbers = [...this.deliveries.values()]
      .filter((d) => d.subscriptionId === delivery.subscriptionId && d.eventId === delivery.eventId)
      .map((d) => d.redelivery);
    const next = numbers.length === 0 ? 0 : Math.max(...numbers) + 1;
    return Promise.resolve(structuredClone(this.put(delivery, next)));
  }

  due(now: Date, limit: number): Promise<DueDelivery[]> {
    const due: DueDelivery[] = [];
    for (const delivery of this.deliveries.values()) {
      if (delivery.nextAt === null || delivery.nextAt.getTime() > now.getTime()) continue;
      const subscription = this.subscriptions.get(delivery.subscriptionId);
      if (subscription === undefined) continue;
      due.push({
        ...structuredClone(delivery),
        url: subscription.url,
        secretSealed: subscription.secretSealed,
        subscriptionActive: subscription.active,
      });
    }
    due.sort(
      (a, b) =>
        (a.nextAt?.getTime() ?? 0) - (b.nextAt?.getTime() ?? 0) ||
        this.rank(a.id) - this.rank(b.id),
    );
    return Promise.resolve(due.slice(0, limit));
  }

  recordAttempt(deliveryId: string, outcome: AttemptOutcome): Promise<void> {
    const found = this.deliveries.get(deliveryId);
    if (found !== undefined) this.deliveries.set(deliveryId, { ...found, ...outcome });
    return Promise.resolve();
  }

  deliveriesOf(subscriptionId: string, limit: number): Promise<Delivery[]> {
    return Promise.resolve(
      [...this.deliveries.values()]
        .filter((d) => d.subscriptionId === subscriptionId)
        .toSorted((a, b) => this.rank(b.id) - this.rank(a.id))
        .slice(0, limit)
        .map((d) => structuredClone(d)),
    );
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    const now = this.now().getTime();
    if (this.lease !== null && this.lease.holder !== holder && this.lease.until > now) {
      return Promise.resolve(false);
    }
    this.lease = { holder, until: now + ttlMs };
    return Promise.resolve(true);
  }

  releaseLease(holder: string): Promise<void> {
    if (this.lease?.holder === holder) this.lease = null;
    return Promise.resolve();
  }

  private put(delivery: NewDelivery, redelivery: number): Delivery {
    const created: Delivery = {
      ...structuredClone(delivery),
      redelivery,
      attempts: 0,
      deliveredAt: null,
      givenUpAt: null,
      lastAttemptAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: this.now(),
    };
    this.deliveries.set(created.id, created);
    this.seq += 1;
    this.order.set(created.id, this.seq);
    return created;
  }

  private rank(id: string): number {
    return this.order.get(id) ?? 0;
  }
}
