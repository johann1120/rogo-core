// The bot hooks' store (_plans/cr-retro/improvement-bot.md, 2.2): schema `run_insights`, held to one
// contract by its fake and its Prisma adapter (test/port-contracts/BotHookStore.contract.ts). A
// delivery is unique per subscription, event and redelivery, so an event folded twice is written
// once; the dispatcher's passes run one at a time under a lease row.

import type {
  AttemptOutcome,
  Delivery,
  DueDelivery,
  HookedEventType,
  NewDelivery,
  NewSubscription,
  Subscription,
  SubscriptionPatch,
} from '../domain.js';

export interface BotHookStore {
  // ── subscriptions ──
  createSubscription(subscription: NewSubscription): Promise<Subscription>;
  subscription(id: string): Promise<Subscription | null>;
  // A System's, newest first.
  subscriptionsOf(systemId: string): Promise<Subscription[]>;
  // The active ones that hook the type and are of the customer or of no customer (the operations
  // System's, which receive every customer's events). The caller still checks each one's System
  // (`deliversTo`).
  activeFor(customerId: string, type: HookedEventType): Promise<Subscription[]>;
  // Null when there is no such subscription.
  updateSubscription(id: string, patch: SubscriptionPatch): Promise<Subscription | null>;
  // Its deliveries go with it. False when there was none.
  deleteSubscription(id: string): Promise<boolean>;

  // ── deliveries ──
  // Each the event's own delivery (redelivery 0); one already written for the subscription and
  // event is left as it is. The number written.
  addDeliveries(deliveries: readonly NewDelivery[]): Promise<number>;
  // A person's redelivery: the next redelivery number of its subscription and event, a new id.
  addRedelivery(delivery: NewDelivery): Promise<Delivery>;
  // Deliveries whose next try is due by `now`, oldest due first, with where they go.
  due(now: Date, limit: number): Promise<DueDelivery[]>;
  // What an attempt left.
  recordAttempt(deliveryId: string, outcome: AttemptOutcome): Promise<void>;
  // A subscription's, newest first.
  deliveriesOf(subscriptionId: string, limit: number): Promise<Delivery[]>;

  // ── the dispatcher ──
  // One pass at a time across processes; a lease that expires frees itself.
  takeLease(holder: string, ttlMs: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;
}
