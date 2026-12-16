// The bot hooks' store CONTRACT (_plans/cr-retro/improvement-bot.md, 2.2): a subscription is found
// by its System and, while active, by its customer and a type it hooks; an event's own delivery is
// written once per subscription; a redelivery takes the next number and a new id; due deliveries
// come oldest first with where they go, and an attempt's outcome is kept; a subscription's
// deliveries go with it; one dispatcher at a time. A subscription of no customer (the operations
// System's, _plans/change-request-agent-interface.md 5.5) is found for every customer. Run against the in-memory store in `pnpm check`
// (BotHookStore.fake.spec.ts) and against Prisma on the e2e database
// (test/e2e/run-insights/bot-hook-store.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  HookBody,
  NewDelivery,
  NewSubscription,
  Subscription,
} from '../../src/run-insights/core/bot-hooks/domain.js';
import type { BotHookStore } from '../../src/run-insights/core/bot-hooks/ports/BotHookStore.port.js';

export interface BotHookStoreHarness {
  store: BotHookStore;
  // Removes what the suite wrote for these subscriptions (a shared database).
  forget?(subscriptionIds: readonly string[]): Promise<void>;
  teardown?(): Promise<void>;
}

const MINUTE = 60_000;

function bodyOf(eventId: string, customerId: string): HookBody {
  return {
    id: eventId,
    type: 'cr.run_record.sealed',
    occurredAt: '2026-10-05T12:00:00.000Z',
    changeRequestId: randomUUID(),
    customerId,
    changeRequest: { displayNumber: 'CR-4', status: 'completed' },
    data: { recordId: randomUUID() },
    links: {},
  };
}

function deliveryOf(
  subscriptionId: string,
  eventId: string,
  customerId: string,
  nextAt: Date | null = new Date(Date.now() - MINUTE),
): NewDelivery {
  return {
    id: randomUUID(),
    subscriptionId,
    eventId,
    type: 'cr.run_record.sealed',
    body: bodyOf(eventId, customerId),
    nextAt,
  };
}

export function describeBotHookStoreContract(
  name: string,
  makeHarness: () => Promise<BotHookStoreHarness>,
): void {
  describe(`BotHookStore contract — ${name}`, () => {
    let harness: BotHookStoreHarness;
    let store: BotHookStore;
    const made: string[] = [];

    beforeAll(async () => {
      harness = await makeHarness();
      store = harness.store;
    });

    afterAll(async () => {
      await harness.forget?.(made);
      await harness.teardown?.();
    });

    // A customer's subscription.
    async function aSubscription(
      over: Partial<NewSubscription> & { customerId?: string } = {},
    ): Promise<Subscription & { customerId: string }> {
      const created = await aSubscriptionOf(over);
      if (created.customerId === null) throw new Error('a customer subscription has a customer');
      return { ...created, customerId: created.customerId };
    }

    async function aSubscriptionOf(over: Partial<NewSubscription> = {}): Promise<Subscription> {
      const created = await store.createSubscription({
        id: randomUUID(),
        systemId: randomUUID(),
        customerId: randomUUID(),
        url: 'https://bot.example/hooks/rogo',
        events: ['cr.run_record.sealed', 'cr.retrospective.finished'],
        secretSealed: 'sealed',
        active: true,
        createdBy: 'auth0|operator',
        ...over,
      });
      made.push(created.id);
      return created;
    }

    it('finds a subscription by its System, and while active by customer and type', async () => {
      const subscription = await aSubscription();
      expect(await store.subscription(subscription.id)).toMatchObject({
        id: subscription.id,
        url: 'https://bot.example/hooks/rogo',
        events: ['cr.run_record.sealed', 'cr.retrospective.finished'],
        secretSealed: 'sealed',
        active: true,
        createdBy: 'auth0|operator',
      });
      expect((await store.subscriptionsOf(subscription.systemId)).map((s) => s.id)).toEqual([
        subscription.id,
      ]);
      const found = await store.activeFor(subscription.customerId, 'cr.run_record.sealed');
      expect(found.map((s) => s.id)).toEqual([subscription.id]);
      expect(await store.activeFor(subscription.customerId, 'cr.finding.decided')).toEqual([]);
      expect(await store.activeFor(randomUUID(), 'cr.run_record.sealed')).toEqual([]);

      await store.updateSubscription(subscription.id, { active: false });
      expect(await store.activeFor(subscription.customerId, 'cr.run_record.sealed')).toEqual([]);
      const changed = await store.updateSubscription(subscription.id, {
        active: true,
        url: 'https://bot.example/v2',
        events: ['cr.finding.decided'],
      });
      expect(changed).toMatchObject({
        url: 'https://bot.example/v2',
        events: ['cr.finding.decided'],
        active: true,
      });
      expect(await store.updateSubscription(randomUUID(), { active: false })).toBeNull();
      expect(await store.subscription(randomUUID())).toBeNull();
    });

    it('finds a subscription of no customer for every customer, while active', async () => {
      // Hooked only on a signal type, and switched off at the end: on a shared database it would
      // otherwise be every customer's.
      const type = 'cr.signal.needs_you' as const;
      const everyone = await aSubscriptionOf({ customerId: null, events: [type] });
      const mine = await aSubscription({ events: [type] });
      expect(everyone.customerId).toBeNull();
      expect((await store.subscription(everyone.id))?.customerId).toBeNull();

      const forMine = (await store.activeFor(mine.customerId, type)).map((s) => s.id);
      expect(forMine).toContain(everyone.id);
      expect(forMine).toContain(mine.id);
      const forAnother = (await store.activeFor(randomUUID(), type)).map((s) => s.id);
      expect(forAnother).toContain(everyone.id);
      expect(forAnother).not.toContain(mine.id);
      expect(
        (await store.activeFor(randomUUID(), 'cr.finding.decided')).map((s) => s.id),
      ).not.toContain(everyone.id);

      await store.updateSubscription(everyone.id, { active: false });
      expect((await store.activeFor(mine.customerId, type)).map((s) => s.id)).not.toContain(
        everyone.id,
      );
      expect(await store.deleteSubscription(everyone.id)).toBe(true);
    });

    it("writes an event's own delivery once per subscription", async () => {
      const subscription = await aSubscription();
      const other = await aSubscription({ customerId: subscription.customerId });
      const eventId = `run-record:${randomUUID()}`;
      const c = subscription.customerId;
      expect(
        await store.addDeliveries([
          deliveryOf(subscription.id, eventId, c),
          deliveryOf(other.id, eventId, c),
        ]),
      ).toBe(2);
      expect(await store.addDeliveries([deliveryOf(subscription.id, eventId, c)])).toBe(0);
      // A subscription that is gone takes nothing.
      expect(await store.addDeliveries([deliveryOf(randomUUID(), eventId, c)])).toBe(0);
      const [delivery] = await store.deliveriesOf(subscription.id, 10);
      expect(delivery).toMatchObject({
        eventId,
        redelivery: 0,
        type: 'cr.run_record.sealed',
        attempts: 0,
        deliveredAt: null,
        givenUpAt: null,
        lastStatus: null,
      });
      expect(delivery?.body.changeRequest).toEqual({ displayNumber: 'CR-4', status: 'completed' });
      expect(await store.deliveriesOf(subscription.id, 10)).toHaveLength(1);
    });

    it('a redelivery takes the next number and a new id', async () => {
      const subscription = await aSubscription();
      const eventId = `run-record:${randomUUID()}`;
      const c = subscription.customerId;
      // An event that had no delivery for this subscription is redelivered as its first.
      const first = await store.addRedelivery(deliveryOf(subscription.id, eventId, c));
      const second = await store.addRedelivery(deliveryOf(subscription.id, eventId, c));
      expect([first.redelivery, second.redelivery]).toEqual([0, 1]);
      expect(second.id).not.toBe(first.id);
      expect((await store.deliveriesOf(subscription.id, 10)).map((d) => d.id)).toEqual([
        second.id,
        first.id,
      ]);
      expect((await store.deliveriesOf(subscription.id, 1)).map((d) => d.id)).toEqual([second.id]);
    });

    it('gives due deliveries oldest first with where they go, and keeps an attempt', async () => {
      const subscription = await aSubscription({ url: 'https://bot.example/due' });
      const c = subscription.customerId;
      const later = deliveryOf(subscription.id, randomUUID(), c, new Date(Date.now() - MINUTE));
      const earlier = deliveryOf(
        subscription.id,
        randomUUID(),
        c,
        new Date(Date.now() - 2 * MINUTE),
      );
      const notYet = deliveryOf(subscription.id, randomUUID(), c, new Date(Date.now() + MINUTE));
      const done = deliveryOf(subscription.id, randomUUID(), c, null);
      await store.addDeliveries([later, earlier, notYet, done]);
      const mine = (await store.due(new Date(), 1000)).filter(
        (d) => d.subscriptionId === subscription.id,
      );
      expect(mine.map((d) => d.id)).toEqual([earlier.id, later.id]);
      expect(mine[0]).toMatchObject({
        url: 'https://bot.example/due',
        secretSealed: 'sealed',
        subscriptionActive: true,
      });

      const at = new Date('2026-10-05T12:00:00.000Z');
      await store.recordAttempt(earlier.id, {
        attempts: 1,
        lastAttemptAt: at,
        lastStatus: 503,
        lastError: 'HTTP 503',
        nextAt: new Date(Date.now() + 10 * MINUTE),
        deliveredAt: null,
        givenUpAt: null,
      });
      await store.recordAttempt(later.id, {
        attempts: 1,
        lastAttemptAt: at,
        lastStatus: 204,
        lastError: null,
        nextAt: null,
        deliveredAt: at,
        givenUpAt: null,
      });
      const after = (await store.due(new Date(), 1000)).filter(
        (d) => d.subscriptionId === subscription.id,
      );
      expect(after).toEqual([]);
      const kept = await store.deliveriesOf(subscription.id, 10);
      expect(kept.find((d) => d.id === earlier.id)).toMatchObject({
        attempts: 1,
        lastStatus: 503,
        lastError: 'HTTP 503',
        deliveredAt: null,
      });
      expect(kept.find((d) => d.id === later.id)?.deliveredAt?.toISOString()).toBe(
        at.toISOString(),
      );
    });

    it("a subscription's deliveries go with it", async () => {
      const subscription = await aSubscription();
      await store.addDeliveries([
        deliveryOf(subscription.id, randomUUID(), subscription.customerId),
      ]);
      expect(await store.deleteSubscription(subscription.id)).toBe(true);
      expect(await store.deleteSubscription(subscription.id)).toBe(false);
      expect(await store.subscription(subscription.id)).toBeNull();
      expect(await store.deliveriesOf(subscription.id, 10)).toEqual([]);
    });

    it('lets one dispatcher hold the lease, until it is released or expires', async () => {
      const a = `a-${randomUUID()}`;
      const b = `b-${randomUUID()}`;
      expect(await store.takeLease(a, MINUTE)).toBe(true);
      expect(await store.takeLease(b, MINUTE)).toBe(false);
      expect(await store.takeLease(a, MINUTE)).toBe(true);
      await store.releaseLease(b);
      expect(await store.takeLease(b, MINUTE)).toBe(false);
      await store.releaseLease(a);
      expect(await store.takeLease(b, 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await store.takeLease(a, MINUTE)).toBe(true);
      await store.releaseLease(a);
    });
  });
}
