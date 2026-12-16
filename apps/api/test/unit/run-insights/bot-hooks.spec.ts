// Bot hooks on fakes (_plans/cr-retro/improvement-bot.md, 2.3–2.5): an event becomes one delivery
// per active subscription of its customer and none for another's; the dispatcher signs the exact
// body it posts, retries at 30 s, 2 min, 10 min, then hourly, and gives up at 24 h; a secret the key
// cannot open gives up at once; a person's redelivery re-sends past events as new deliveries; a
// ping goes at once. The operations System's hook has no customer and receives every customer's
// events; a customer's System still receives only its own customer's
// (_plans/change-request-agent-interface.md, 5.4–5.5).

import { createHmac, randomUUID } from 'node:crypto';

import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import type { ChangeRequestSummary } from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  BotHooks,
  eventIdOf,
  type HookedSystem,
} from '../../../src/run-insights/core/bot-hooks/BotHooks.js';
import { BotHookDispatcher } from '../../../src/run-insights/core/bot-hooks/Dispatcher.js';
import {
  deliversTo,
  type HookBody,
  type HookedEventType,
} from '../../../src/run-insights/core/bot-hooks/domain.js';
import { InMemoryBotHookStore } from '../../../src/run-insights/core/bot-hooks/ports/__fakes__/InMemoryBotHookStore.js';
import type { HookRequest } from '../../../src/run-insights/core/bot-hooks/ports/HookSender.port.js';
import type { PastEvent } from '../../../src/run-insights/core/bot-hooks/ports/PastEvents.port.js';
import {
  SecretBox,
  SecretUnreadableError,
} from '../../../src/run-insights/core/bot-hooks/secrets.js';
import { BotHookConsumer } from '../../../src/run-insights/infrastructure/events/bot-hooks/BotHookConsumer.js';

const logger = pino({ level: 'silent' });
const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const OTHER = '6f1d1c1e-0000-4000-8000-000000000002';
const REPO = 'repo-1';
const OTHER_REPO = 'repo-2';
const MINUTE = 60_000;
const CUSTOMER_OF = new Map([
  [REPO, CUSTOMER],
  [OTHER_REPO, OTHER],
]);

describe('bot hooks', () => {
  let clock: number;
  const now = (): Date => new Date(clock);
  let store: InMemoryBotHookStore;
  let secrets: SecretBox;
  let systems: Map<string, HookedSystem>;
  let crs: Map<
    string,
    Pick<ChangeRequestSummary, 'id' | 'displayNumber' | 'status' | 'repositoryId'>
  >;
  let past: PastEvent[];
  let hooks: BotHooks;
  let sent: HookRequest[];
  let answer: (request: HookRequest) => Promise<{ status: number }>;
  let dispatcher: BotHookDispatcher;

  beforeEach(() => {
    clock = Date.parse('2026-10-05T12:00:00.000Z');
    store = new InMemoryBotHookStore(now);
    secrets = new SecretBox('a key of the right length');
    systems = new Map([
      [
        'bot',
        { systemId: 'bot', name: 'Analyst', customerId: CUSTOMER, builtIn: false, active: true },
      ],
      [
        'other-bot',
        { systemId: 'other-bot', name: 'Theirs', customerId: OTHER, builtIn: false, active: true },
      ],
      [
        'rogo',
        { systemId: 'rogo', name: 'Rogo ops bots', customerId: null, builtIn: false, active: true },
      ],
      // Rogo's built-in Dispatcher: of no customer, yet not the operations System.
      [
        'dispatcher',
        {
          systemId: 'dispatcher',
          name: 'Dispatcher',
          customerId: null,
          builtIn: true,
          active: true,
        },
      ],
    ]);
    crs = new Map();
    past = [];
    sent = [];
    answer = () => Promise.resolve({ status: 204 });
    hooks = new BotHooks({
      store,
      crs: {
        summaries: (ids) =>
          Promise.resolve(
            ids.flatMap((id) => {
              const cr = crs.get(id);
              return cr === undefined ? [] : [cr as ChangeRequestSummary];
            }),
          ),
      },
      customerOfRepository: (id) => Promise.resolve(CUSTOMER_OF.get(id) ?? null),
      systemOf: (id) => Promise.resolve(systems.get(id) ?? null),
      pastEvents: {
        since: (input) =>
          Promise.resolve(
            past
              .filter(
                (e) =>
                  input.types.includes(e.type) &&
                  e.occurredAt >= input.since &&
                  (input.changeRequestId === undefined ||
                    e.changeRequestId === input.changeRequestId),
              )
              .slice(0, input.limit),
          ),
      },
      secrets,
      logger,
      now,
    });
    dispatcher = new BotHookDispatcher({
      store,
      secrets,
      logger,
      now,
      sender: {
        send: (request) => {
          sent.push(request);
          return answer(request);
        },
      },
    });
  });

  function aCr(repositoryId = REPO, status = 'completed'): string {
    const id = randomUUID();
    crs.set(id, {
      id,
      displayNumber: `CR-${String(crs.size + 4)}`,
      status: status as never,
      repositoryId,
    });
    return id;
  }

  function sealed(changeRequestId: string, eventId = `run-record:${randomUUID()}`): WorkflowEvent {
    return {
      type: 'cr.run_record.sealed',
      correlationId: 'c',
      changeRequestId,
      occurredAt: now().toISOString(),
      eventId,
      data: { recordId: randomUUID() },
    };
  }

  async function aHook(
    systemId = 'bot',
    events: readonly HookedEventType[] = ['cr.run_record.sealed'],
  ) {
    return hooks.create(
      systemId,
      { url: 'https://bot.example/hooks/rogo', events: [...events] },
      'auth0|op',
    );
  }

  it('an event becomes one delivery per active subscription of its customer', async () => {
    const mine = await aHook();
    const second = await aHook();
    await hooks.update('bot', second.subscription.id, { active: false });
    const theirs = await aHook('other-bot');
    const consumer = new BotHookConsumer(hooks);
    const cr = aCr();
    const event = sealed(cr);
    await consumer.consume(event);
    await consumer.consume(event);

    const deliveries = [...store.deliveries.values()];
    expect(deliveries.map((d) => d.subscriptionId)).toEqual([mine.subscription.id]);
    expect(await store.deliveriesOf(theirs.subscription.id, 10)).toEqual([]);
    const [delivery] = deliveries;
    const expected: HookBody = {
      id: event.eventId ?? '',
      type: 'cr.run_record.sealed',
      occurredAt: event.occurredAt,
      changeRequestId: cr,
      customerId: CUSTOMER,
      changeRequest: { displayNumber: crs.get(cr)?.displayNumber ?? '', status: 'completed' },
      data: { recordId: event.data['recordId'] as string },
      links: { runAudit: `/api/change-requests/${cr}/run-audit` },
    };
    expect(delivery?.body).toEqual(expected);
  });

  it('none for a type it does not hook, a deactivated System, or an unhooked event', async () => {
    await aHook('bot', ['cr.retrospective.finished']);
    await hooks.fold(sealed(aCr()));
    expect(store.deliveries.size).toBe(0);

    await aHook();
    systems.set('bot', {
      systemId: 'bot',
      name: 'Analyst',
      customerId: CUSTOMER,
      builtIn: false,
      active: false,
    });
    await hooks.fold(sealed(aCr()));
    expect(store.deliveries.size).toBe(0);

    systems.set('bot', {
      systemId: 'bot',
      name: 'Analyst',
      customerId: CUSTOMER,
      builtIn: false,
      active: true,
    });
    expect(await hooks.fold({ ...sealed(aCr()), type: 'cr.changed' })).toBe(0);
  });

  it('keeps record content out: only the scalars of the event go in a hook', async () => {
    await aHook('bot', ['cr.retrospective.finished']);
    await hooks.fold({
      type: 'cr.retrospective.finished',
      correlationId: 'c',
      changeRequestId: aCr(),
      occurredAt: now().toISOString(),
      data: {
        retrospectiveId: 'r-1',
        typeId: 'workflow_improvement@1',
        state: 'finished',
        findings: [{ title: 'x' }],
      },
    });
    const [delivery] = [...store.deliveries.values()];
    expect(delivery?.body.data).toEqual({
      retrospectiveId: 'r-1',
      typeId: 'workflow_improvement@1',
      state: 'finished',
    });
    expect(delivery?.body.links['retrospective']).toBe('/api/run-retrospectives/r-1');
    expect(delivery?.eventId).toMatch(/^derived:/);
  });

  it('the System of no customer gets a hook of no customer', async () => {
    const { subscription } = await aHook('rogo');
    expect(subscription.customerId).toBeNull();
    await expect(
      hooks.create('bot', { url: 'ftp://bot.example', events: ['cr.run_record.sealed'] }, 'p'),
    ).rejects.toMatchObject({ code: 'BAD_URL' });
  });

  it('signs the exact body it posts, and a 2xx is delivered', async () => {
    const { secret } = await aHook();
    await hooks.fold(sealed(aCr()));
    expect(await dispatcher.tick()).toEqual({ delivered: 1, failed: 0, givenUp: 0 });
    const [request] = sent;
    const expected = `sha256=${createHmac('sha256', secret)
      .update(request?.body ?? '')
      .digest('hex')}`;
    const [delivery] = [...store.deliveries.values()];
    expect(request?.headers).toMatchObject({
      'content-type': 'application/json',
      'x-rogo-event': 'cr.run_record.sealed',
      'x-rogo-delivery': delivery?.id,
      'x-rogo-signature': expected,
    });
    expect(JSON.parse(request?.body ?? '{}')).toEqual(delivery?.body);
    expect(delivery).toMatchObject({ attempts: 1, lastStatus: 204, nextAt: null });
    expect(delivery?.deliveredAt).toEqual(now());
    expect(await dispatcher.tick()).toEqual({ delivered: 0, failed: 0, givenUp: 0 });
  });

  it('retries at 30 s, 2 min, 10 min, then hourly, and gives up at 24 h', async () => {
    await aHook();
    await hooks.fold(sealed(aCr()));
    answer = () => Promise.resolve({ status: 503 });
    const start = clock;
    const gaps: number[] = [];
    for (;;) {
      await dispatcher.tick();
      const [delivery] = [...store.deliveries.values()];
      if (delivery?.nextAt === null || delivery === undefined) break;
      gaps.push(delivery.nextAt.getTime() - clock);
      clock = delivery.nextAt.getTime();
    }
    expect(gaps.slice(0, 4)).toEqual([30_000, 2 * MINUTE, 10 * MINUTE, 60 * MINUTE]);
    const [delivery] = [...store.deliveries.values()];
    expect(delivery).toMatchObject({ lastStatus: 503, lastError: 'HTTP 503', deliveredAt: null });
    expect(delivery?.givenUpAt).not.toBeNull();
    expect(clock - start).toBeLessThanOrEqual(24 * 60 * MINUTE);
    expect(clock - start).toBeGreaterThan(22 * 60 * MINUTE);
  });

  it('a network error is retried, and a secret the key cannot open gives up at once', async () => {
    await aHook();
    await hooks.fold(sealed(aCr()));
    answer = () => Promise.reject(new Error('ECONNREFUSED'));
    expect(await dispatcher.tick()).toEqual({ delivered: 0, failed: 1, givenUp: 0 });
    expect([...store.deliveries.values()][0]).toMatchObject({ lastError: 'ECONNREFUSED' });

    const rotated = new BotHookDispatcher({
      store,
      secrets: new SecretBox('another key, after a rotation'),
      logger,
      now,
      sender: { send: () => Promise.resolve({ status: 204 }) },
    });
    clock += MINUTE;
    expect(await rotated.tick()).toEqual({ delivered: 0, failed: 0, givenUp: 1 });
  });

  it('one dispatcher pass at a time', async () => {
    await store.takeLease('someone-else', MINUTE);
    expect(await dispatcher.tick()).toBeNull();
  });

  it('a ping goes at once and no pass sends it again', async () => {
    const { subscription } = await aHook();
    const ping = await hooks.ping('bot', subscription.id);
    const outcome = await dispatcher.attempt(ping);
    expect(outcome.deliveredAt).not.toBeNull();
    expect(sent.map((r) => r.headers['x-rogo-event'])).toEqual(['ping']);
    expect(await dispatcher.tick()).toEqual({ delivered: 0, failed: 0, givenUp: 0 });
    await expect(hooks.ping('other-bot', subscription.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it("a redelivery re-sends its customer's past events as new deliveries", async () => {
    const { subscription } = await aHook('bot', ['cr.retrospective.finished']);
    const mine = aCr();
    const theirs = aCr(OTHER_REPO);
    const finished = (changeRequestId: string, minutesAgo: number): PastEvent => ({
      eventId: null,
      type: 'cr.retrospective.finished',
      changeRequestId,
      occurredAt: new Date(clock - minutesAgo * MINUTE),
      data: { retrospectiveId: randomUUID(), typeId: 'workflow_improvement@1', state: 'finished' },
    });
    past = [finished(mine, 50), finished(theirs, 40), finished(mine, 30)];
    const since = new Date(clock - 60 * MINUTE);
    expect(await hooks.redeliver('bot', subscription.id, { since })).toEqual({
      queued: 2,
      truncated: false,
    });
    expect(await hooks.redeliver('bot', subscription.id, { since, changeRequestId: mine })).toEqual(
      {
        queued: 2,
        truncated: false,
      },
    );
    const deliveries = await store.deliveriesOf(subscription.id, 10);
    expect(deliveries.map((d) => d.redelivery).toSorted((a, b) => a - b)).toEqual([0, 0, 1, 1]);
    expect(new Set(deliveries.map((d) => d.id)).size).toBe(4);
    // The same derivation as the live fold, so the bot sees one event id either way.
    const [first] = past;
    expect(
      deliveries.some(
        (d) =>
          d.eventId ===
          eventIdOf({
            type: 'cr.retrospective.finished',
            changeRequestId: mine,
            occurredAt: first?.occurredAt.toISOString() ?? '',
            data: first?.data ?? {},
          }),
      ),
    ).toBe(true);
    expect(
      await hooks.redeliver('bot', subscription.id, { since, eventTypes: ['cr.finding.decided'] }),
    ).toEqual({
      queued: 0,
      truncated: false,
    });
  });

  // ── the operations System's hook (_plans/change-request-agent-interface.md, 5.4–5.5) ──

  function signal(
    changeRequestId: string,
    type: HookedEventType = 'cr.signal.needs_you',
    over: Record<string, unknown> = {},
  ): WorkflowEvent {
    return {
      type,
      correlationId: 'c',
      changeRequestId,
      occurredAt: now().toISOString(),
      eventId: `signal:${randomUUID()}`,
      data: {
        signalId: randomUUID(),
        changeRequestId,
        state: 'yours',
        causeKind: 'ticket_review',
        causeKey: 'ticket_review:t-1',
        suggestedTool: 'approve',
        approvalRequestId: null,
        outcome: null,
        prUrl: null,
        ...over,
      },
    };
  }

  it("the operations System's hook receives every customer's events; a customer's, its own only", async () => {
    const ops = await aHook('rogo', ['cr.signal.needs_you', 'cr.run_record.sealed']);
    const mine = await aHook('bot', ['cr.signal.needs_you']);
    const theirs = await aHook('other-bot', ['cr.signal.needs_you']);
    const consumer = new BotHookConsumer(hooks);
    const myCr = aCr();
    const theirCr = aCr(OTHER_REPO);
    const approvalRequestId = randomUUID();
    await consumer.consume(signal(myCr, 'cr.signal.needs_you', { approvalRequestId }));
    await consumer.consume(signal(theirCr));
    await consumer.consume(sealed(theirCr));

    const opsDeliveries = await store.deliveriesOf(ops.subscription.id, 10);
    expect(
      opsDeliveries
        .map((d) => d.body.changeRequestId ?? '')
        .toSorted((a, b) => a.localeCompare(b, 'en')),
    ).toEqual([myCr, theirCr, theirCr].toSorted((a, b) => a.localeCompare(b, 'en')));
    expect(
      (await store.deliveriesOf(mine.subscription.id, 10)).map((d) => d.body.changeRequestId),
    ).toEqual([myCr]);
    expect(
      (await store.deliveriesOf(theirs.subscription.id, 10)).map((d) => d.body.changeRequestId),
    ).toEqual([theirCr]);

    // The body names the event's customer, links the CR and the pending approval, and keeps the
    // signal's scalars.
    const mySignal = opsDeliveries.find(
      (d) => d.body.changeRequestId === myCr && d.type === 'cr.signal.needs_you',
    );
    expect(mySignal?.body).toMatchObject({
      type: 'cr.signal.needs_you',
      customerId: CUSTOMER,
      data: {
        state: 'yours',
        causeKind: 'ticket_review',
        suggestedTool: 'approve',
        approvalRequestId,
      },
      links: {
        changeRequest: `/api/change-requests/${myCr}`,
        approvals: `/api/agent-approvals/${approvalRequestId}`,
      },
    });
    expect(mySignal?.body.links['runAudit']).toBeUndefined();
  });

  it('a null-customer hook on a customer System, or an ops hook whose System gained a customer, receives nothing', async () => {
    // Written straight to the store: the service never makes one.
    const stray = await store.createSubscription({
      id: randomUUID(),
      systemId: 'bot',
      customerId: null,
      url: 'https://bot.example/hooks/rogo',
      events: ['cr.signal.needs_you'],
      secretSealed: secrets.seal('s'),
      active: true,
      createdBy: null,
    });
    const ops = await aHook('rogo', ['cr.signal.needs_you']);
    systems.set('rogo', {
      systemId: 'rogo',
      name: 'Rogo ops bots',
      customerId: OTHER,
      builtIn: false,
      active: true,
    });
    expect(await hooks.fold(signal(aCr()))).toBe(0);
    expect(await hooks.fold(signal(aCr(OTHER_REPO)))).toBe(0);
    expect(await store.deliveriesOf(stray.id, 10)).toEqual([]);
    expect(await store.deliveriesOf(ops.subscription.id, 10)).toEqual([]);

    const theirCr = aCr(OTHER_REPO);
    past = [
      {
        eventId: null,
        type: 'cr.signal.needs_you',
        changeRequestId: theirCr,
        occurredAt: new Date(clock - MINUTE),
        data: signal(theirCr).data,
      },
    ];
    const since = new Date(clock - 60 * MINUTE);
    expect(await hooks.redeliver('bot', stray.id, { since })).toEqual({
      queued: 0,
      truncated: false,
    });
    expect(await hooks.redeliver('rogo', ops.subscription.id, { since })).toEqual({
      queued: 0,
      truncated: false,
    });
  });

  it("a redelivery to the operations System's hook crosses customers, a customer's does not", async () => {
    const ops = await aHook('rogo', ['cr.signal.stuck']);
    const mine = await aHook('bot', ['cr.signal.stuck']);
    const myCr = aCr();
    const theirCr = aCr(OTHER_REPO);
    const stuck = (changeRequestId: string, minutesAgo: number): PastEvent => ({
      eventId: `signal:${randomUUID()}`,
      type: 'cr.signal.stuck',
      changeRequestId,
      occurredAt: new Date(clock - minutesAgo * MINUTE),
      data: signal(changeRequestId, 'cr.signal.stuck', { state: 'stuck', causeKind: 'quiet' }).data,
    });
    past = [stuck(myCr, 30), stuck(theirCr, 20)];
    const since = new Date(clock - 60 * MINUTE);
    expect(await hooks.redeliver('rogo', ops.subscription.id, { since })).toEqual({
      queued: 2,
      truncated: false,
    });
    expect(await hooks.redeliver('bot', mine.subscription.id, { since })).toEqual({
      queued: 1,
      truncated: false,
    });
    const opsBodies = (await store.deliveriesOf(ops.subscription.id, 10)).map((d) => d.body);
    expect(
      opsBodies.map((b) => b.customerId ?? '').toSorted((a, b) => a.localeCompare(b, 'en')),
    ).toEqual([CUSTOMER, OTHER].toSorted((a, b) => a.localeCompare(b, 'en')));
    const [myBody] = (await store.deliveriesOf(mine.subscription.id, 10)).map((d) => d.body);
    expect(myBody?.changeRequestId).toBe(myCr);
  });

  it("a ping to the operations System's hook names no customer", async () => {
    const { subscription } = await aHook('rogo', ['cr.signal.finished']);
    const ping = await hooks.ping('rogo', subscription.id);
    expect(ping.body.customerId).toBeNull();
    await dispatcher.attempt(ping);
    expect(JSON.parse(sent[0]?.body ?? '{}')).toMatchObject({ type: 'ping', customerId: null });
  });

  it('deliversTo: the one scope check', () => {
    const ops = { customerId: null, builtIn: false, active: true };
    const customer = { customerId: CUSTOMER, builtIn: false, active: true };
    const builtIn = { customerId: null, builtIn: true, active: true };
    expect(deliversTo({ customerId: null }, ops, CUSTOMER)).toBe(true);
    expect(deliversTo({ customerId: null }, ops, OTHER)).toBe(true);
    expect(deliversTo({ customerId: null }, { ...ops, active: false }, CUSTOMER)).toBe(false);
    expect(deliversTo({ customerId: null }, customer, CUSTOMER)).toBe(false);
    expect(deliversTo({ customerId: CUSTOMER }, customer, CUSTOMER)).toBe(true);
    expect(deliversTo({ customerId: CUSTOMER }, customer, OTHER)).toBe(false);
    expect(deliversTo({ customerId: CUSTOMER }, ops, CUSTOMER)).toBe(false);
    expect(deliversTo({ customerId: CUSTOMER }, null, CUSTOMER)).toBe(false);
    // Only the operations System crosses customers: a built-in System of no customer does not.
    expect(deliversTo({ customerId: null }, builtIn, CUSTOMER)).toBe(false);
    expect(deliversTo({ customerId: null }, builtIn, OTHER)).toBe(false);
  });

  it('a built-in System takes no hook, and one written straight to the store receives nothing', async () => {
    await expect(aHook('dispatcher', ['cr.signal.needs_you'])).rejects.toMatchObject({
      name: 'HookRefusedError',
      code: 'BUILT_IN',
    });
    expect(await store.subscriptionsOf('dispatcher')).toEqual([]);

    // Written straight to the store, as a hook made before the check would be.
    const stray = await store.createSubscription({
      id: randomUUID(),
      systemId: 'dispatcher',
      customerId: null,
      url: 'https://bot.example/hooks/rogo',
      events: ['cr.signal.needs_you'],
      secretSealed: secrets.seal('s'),
      active: true,
      createdBy: null,
    });
    expect(await hooks.fold(signal(aCr()))).toBe(0);
    expect(await hooks.fold(signal(aCr(OTHER_REPO)))).toBe(0);
    expect(await store.deliveriesOf(stray.id, 10)).toEqual([]);

    const theirCr = aCr(OTHER_REPO);
    past = [
      {
        eventId: null,
        type: 'cr.signal.needs_you',
        changeRequestId: theirCr,
        occurredAt: new Date(clock - MINUTE),
        data: signal(theirCr).data,
      },
    ];
    expect(
      await hooks.redeliver('dispatcher', stray.id, { since: new Date(clock - 60 * MINUTE) }),
    ).toEqual({ queued: 0, truncated: false });
  });

  it('a secret opens with its key only', () => {
    const sealedSecret = secrets.seal('rhs_secret');
    expect(sealedSecret).not.toContain('rhs_secret');
    expect(secrets.open(sealedSecret)).toBe('rhs_secret');
    expect(() => new SecretBox('a different key entirely').open(sealedSecret)).toThrow(
      SecretUnreadableError,
    );
  });
});
