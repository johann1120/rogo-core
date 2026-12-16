// The bot hooks' store on Postgres (_plans/cr-retro/improvement-bot.md, 2.2): schema `run_insights`.
// The event's own delivery is an `INSERT … ON CONFLICT DO NOTHING` on (subscription, event,
// redelivery); a person's redelivery takes the next number in one statement. A lease row in
// `settings` lets one dispatcher pass run at a time across processes (a pooled connection cannot
// hold a session lock).

import type { BotHookDelivery, BotHookSubscription, Prisma, PrismaClient } from '@prisma/client';
import type { ISweepLeases } from '../../../../../shared/core/ports/SweepLeases.port.js';
import type {
  AttemptOutcome,
  Delivery,
  DeliveryType,
  DueDelivery,
  HookBody,
  HookedEventType,
  NewDelivery,
  NewSubscription,
  Subscription,
  SubscriptionPatch,
} from '../../../../core/bot-hooks/domain.js';
import type { BotHookStore } from '../../../../core/bot-hooks/ports/BotHookStore.port.js';

const LEASE_KEY = 'dispatcher_lease';

function subscriptionOf(row: BotHookSubscription): Subscription {
  return {
    id: row.id,
    systemId: row.systemId,
    customerId: row.customerId,
    url: row.url,
    events: row.events as HookedEventType[],
    secretSealed: row.secretSealed,
    active: row.active,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

function deliveryOf(row: BotHookDelivery): Delivery {
  return {
    id: row.id,
    subscriptionId: row.subscriptionId,
    eventId: row.eventId,
    redelivery: row.redelivery,
    type: row.type as DeliveryType,
    body: row.body as unknown as HookBody,
    attempts: row.attempts,
    nextAt: row.nextAt,
    deliveredAt: row.deliveredAt,
    givenUpAt: row.givenUpAt,
    lastAttemptAt: row.lastAttemptAt,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    createdAt: row.createdAt,
  };
}

export class PrismaBotHookStore implements BotHookStore {
  private readonly leaseKey: string;

  // `leaseKey` lets a contract suite take its own lease beside the running api's.
  constructor(
    private readonly prisma: PrismaClient,
    private readonly leases: ISweepLeases,
    options: { leaseKey?: string } = {},
  ) {
    this.leaseKey = options.leaseKey ?? LEASE_KEY;
  }

  async createSubscription(subscription: NewSubscription): Promise<Subscription> {
    const row = await this.prisma.botHookSubscription.create({
      data: {
        id: subscription.id,
        systemId: subscription.systemId,
        customerId: subscription.customerId,
        url: subscription.url,
        events: [...subscription.events],
        secretSealed: subscription.secretSealed,
        active: subscription.active,
        createdBy: subscription.createdBy,
      },
    });
    return subscriptionOf(row);
  }

  async subscription(id: string): Promise<Subscription | null> {
    const row = await this.prisma.botHookSubscription.findUnique({ where: { id } });
    return row === null ? null : subscriptionOf(row);
  }

  async subscriptionsOf(systemId: string): Promise<Subscription[]> {
    const rows = await this.prisma.botHookSubscription.findMany({
      where: { systemId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => subscriptionOf(row));
  }

  async activeFor(customerId: string, type: HookedEventType): Promise<Subscription[]> {
    const rows = await this.prisma.botHookSubscription.findMany({
      where: {
        OR: [{ customerId }, { customerId: null }],
        active: true,
        events: { has: type },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => subscriptionOf(row));
  }

  async updateSubscription(id: string, patch: SubscriptionPatch): Promise<Subscription | null> {
    const updated = await this.prisma.botHookSubscription.updateMany({
      where: { id },
      data: {
        ...(patch.url !== undefined && { url: patch.url }),
        ...(patch.events !== undefined && { events: [...patch.events] }),
        ...(patch.active !== undefined && { active: patch.active }),
      },
    });
    return updated.count === 0 ? null : this.subscription(id);
  }

  async deleteSubscription(id: string): Promise<boolean> {
    const deleted = await this.prisma.botHookSubscription.deleteMany({ where: { id } });
    return deleted.count > 0;
  }

  async addDeliveries(deliveries: readonly NewDelivery[]): Promise<number> {
    if (deliveries.length === 0) return 0;
    const subscriptionIds = [...new Set(deliveries.map((d) => d.subscriptionId))];
    const existing = await this.prisma.botHookSubscription.findMany({
      where: { id: { in: subscriptionIds } },
      select: { id: true },
    });
    const known = new Set(existing.map((row) => row.id));
    const created = await this.prisma.botHookDelivery.createMany({
      skipDuplicates: true,
      data: deliveries
        .filter((d) => known.has(d.subscriptionId))
        .map((d) => ({
          id: d.id,
          subscriptionId: d.subscriptionId,
          eventId: d.eventId,
          redelivery: 0,
          type: d.type,
          body: d.body as unknown as Prisma.InputJsonValue,
          nextAt: d.nextAt,
        })),
    });
    return created.count;
  }

  async addRedelivery(delivery: NewDelivery): Promise<Delivery> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO run_insights.deliveries (id, subscription_id, event_id, redelivery, type, body, next_at)
      SELECT ${delivery.id}::uuid, ${delivery.subscriptionId}::uuid, ${delivery.eventId},
             COALESCE((SELECT max(redelivery) + 1 FROM run_insights.deliveries
                       WHERE subscription_id = ${delivery.subscriptionId}::uuid
                         AND event_id = ${delivery.eventId}), 0),
             ${delivery.type}, ${JSON.stringify(delivery.body)}::jsonb, ${delivery.nextAt}
      RETURNING id`;
    const [row] = rows;
    if (row === undefined) throw new Error('the redelivery was not written');
    const written = await this.prisma.botHookDelivery.findUniqueOrThrow({ where: { id: row.id } });
    return deliveryOf(written);
  }

  async due(now: Date, limit: number): Promise<DueDelivery[]> {
    const rows = await this.prisma.botHookDelivery.findMany({
      where: { nextAt: { lte: now } },
      orderBy: [{ nextAt: 'asc' }, { seq: 'asc' }],
      take: limit,
      include: { subscription: { select: { url: true, secretSealed: true, active: true } } },
    });
    return rows.map((row) => ({
      ...deliveryOf(row),
      url: row.subscription.url,
      secretSealed: row.subscription.secretSealed,
      subscriptionActive: row.subscription.active,
    }));
  }

  async recordAttempt(deliveryId: string, outcome: AttemptOutcome): Promise<void> {
    await this.prisma.botHookDelivery.updateMany({
      where: { id: deliveryId },
      data: {
        attempts: outcome.attempts,
        lastAttemptAt: outcome.lastAttemptAt,
        lastStatus: outcome.lastStatus,
        lastError: outcome.lastError,
        nextAt: outcome.nextAt,
        deliveredAt: outcome.deliveredAt,
        givenUpAt: outcome.givenUpAt,
      },
    });
  }

  async deliveriesOf(subscriptionId: string, limit: number): Promise<Delivery[]> {
    const rows = await this.prisma.botHookDelivery.findMany({
      where: { subscriptionId },
      orderBy: { seq: 'desc' },
      take: limit,
    });
    return rows.map((row) => deliveryOf(row));
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(`run_insights.bot_hook_settings:${this.leaseKey}`, holder, ttlMs);
  }

  releaseLease(holder: string): Promise<void> {
    return this.leases.release(`run_insights.bot_hook_settings:${this.leaseKey}`, holder);
  }
}
