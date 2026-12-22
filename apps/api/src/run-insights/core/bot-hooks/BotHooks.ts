// Bot hooks (_plans/cr-retro/improvement-bot.md, Phase 2; arch.bot-integration): a person hooks a
// System to some event types; each event becomes one delivery per active subscription in its
// scope, written to the outbox for the dispatcher (rule.bot-hooks-signed-and-scoped). The event's
// customer is its change request's, read on the server. A customer's System receives its
// customer's events only; the operations System (no customer) receives every customer's
// (_plans/change-request-agent-interface.md, 5.5); an inactive System, or one now of another
// customer, receives nothing — `deliversTo`, the one check live delivery and a redelivery make. A
// redelivery a person asks for re-sends past events from the event log, each as a new delivery the
// bot has not seen.

import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import type { ChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import type { SecretBox } from '../../../shared/core/domain/secrets.js';
import {
  type Delivery,
  type DueDelivery,
  deliversTo,
  HOOKED_EVENT_TYPES,
  type HookBody,
  type HookChangeRequest,
  type HookedEventType,
  isHooked,
  linksOf,
  type NewDelivery,
  type Subscription,
  type SubscriptionPatch,
  scalarsOf,
} from './domain.js';
import type { BotHookStore } from './ports/BotHookStore.port.js';
import type { PastEvents } from './ports/PastEvents.port.js';
import { newHookSecret } from './secrets.js';

const ROGO = Viewer.rogo('run insights read the runs they analyse');

export type HookRefusal = 'NOT_FOUND' | 'SYSTEM_INACTIVE' | 'BUILT_IN' | 'BAD_URL';

export class HookRefusedError extends Error {
  constructor(
    readonly code: HookRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'HookRefusedError';
  }
}

// A System as the hooks read it.
export interface HookedSystem {
  systemId: string;
  name: string;
  customerId: string | null;
  // Rogo's own Systems (the Dispatcher): no hook, since one of no customer would cross customers.
  builtIn: boolean;
  active: boolean;
}

export interface BotHooksDeps {
  store: BotHookStore;
  crs: Pick<ChangeRequestGateway, 'summaries'>;
  customerOfRepository: (repositoryId: string) => Promise<string | null>;
  systemOf: (systemId: string) => Promise<HookedSystem | null>;
  pastEvents: PastEvents;
  secrets: SecretBox;
  logger: Logger;
  now?: () => Date;
  newId?: () => string;
}

// A subscription as a person reads it: never its secret.
export type SubscriptionView = Omit<Subscription, 'secretSealed'> & {
  // Its latest deliveries, newest first.
  recent: Delivery[];
};

// A redelivery re-sends at most this many events; `truncated` says there were more.
export const REDELIVER_LIMIT = 100;
const RECENT = 10;

interface Target {
  customerId: string;
  changeRequest: HookChangeRequest | null;
}

export class BotHooks {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: BotHooksDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // ── the fold ──

  // One delivery per active subscription of the event's customer that hooks its type. Safe to
  // repeat: a subscription gets one delivery of an event.
  async fold(event: WorkflowEvent): Promise<number> {
    if (!isHooked(event.type)) return 0;
    const changeRequestId = event.changeRequestId === '' ? null : event.changeRequestId;
    const target = await this.targetOf(changeRequestId, event.data);
    if (target === null) return 0;
    const subscriptions = await this.inScope(
      await this.deps.store.activeFor(target.customerId, event.type),
      target.customerId,
    );
    if (subscriptions.length === 0) return 0;
    const eventId = eventIdOf(event);
    const body = this.bodyOf(
      event.type,
      eventId,
      event.occurredAt,
      changeRequestId,
      target,
      event.data,
    );
    const written = await this.deps.store.addDeliveries(
      subscriptions.map((s) => this.deliveryOf(s.id, eventId, body)),
    );
    if (written > 0) {
      this.deps.logger.info(
        { type: event.type, eventId, changeRequestId, written },
        'bot_hooks.folded',
      );
    }
    return written;
  }

  // The event's customer: its change request's, or (no such CR) the `customerId` it names.
  private async targetOf(
    changeRequestId: string | null,
    data: Record<string, unknown>,
  ): Promise<Target | null> {
    if (changeRequestId !== null) {
      const [summary] = await this.deps.crs.summaries([changeRequestId], ROGO);
      if (summary !== undefined) {
        const customerId = await this.deps.customerOfRepository(summary.repositoryId);
        return customerId === null
          ? null
          : {
              customerId,
              changeRequest: { displayNumber: summary.displayNumber, status: summary.status },
            };
      }
    }
    const named = data['customerId'];
    return typeof named === 'string' && named !== ''
      ? { customerId: named, changeRequest: null }
      : null;
  }

  // The subscriptions that receive an event of `customerId` (`deliversTo`).
  private async inScope(
    subscriptions: readonly Subscription[],
    customerId: string,
  ): Promise<Subscription[]> {
    const live: Subscription[] = [];
    for (const subscription of subscriptions) {
      const system = await this.deps.systemOf(subscription.systemId);
      if (deliversTo(subscription, system, customerId)) live.push(subscription);
    }
    return live;
  }

  private bodyOf(
    type: HookedEventType,
    eventId: string,
    occurredAt: string,
    changeRequestId: string | null,
    target: Target,
    data: Record<string, unknown>,
  ): HookBody {
    return {
      id: eventId,
      type,
      occurredAt,
      changeRequestId,
      customerId: target.customerId,
      changeRequest: target.changeRequest,
      data: scalarsOf(data),
      links: linksOf(type, target.customerId, changeRequestId, data),
    };
  }

  private deliveryOf(subscriptionId: string, eventId: string, body: HookBody): NewDelivery {
    return {
      id: this.newId(),
      subscriptionId,
      eventId,
      type: body.type,
      body,
      nextAt: this.now(),
    };
  }

  // ── a person's hooks of a System ──

  // A new hook; its secret is returned this once. It takes its System's customer: none for the
  // operations System, whose hook receives every customer's events. A built-in System (the
  // Dispatcher) takes none: it is of no customer too, and is not the operations System.
  async create(
    systemId: string,
    input: { url: string; events: readonly HookedEventType[] },
    by: string,
  ): Promise<{ subscription: SubscriptionView; secret: string }> {
    const system = await this.deps.systemOf(systemId);
    if (system === null) throw new HookRefusedError('NOT_FOUND', `no system ${systemId}`);
    if (!system.active) {
      throw new HookRefusedError('SYSTEM_INACTIVE', `${system.name} is deactivated`);
    }
    if (system.builtIn) {
      throw new HookRefusedError('BUILT_IN', `${system.name} is built in and takes no hooks`);
    }
    const secret = newHookSecret();
    const created = await this.deps.store.createSubscription({
      id: this.newId(),
      systemId,
      customerId: system.customerId,
      url: urlOrThrow(input.url),
      events: hookedOnly(input.events),
      secretSealed: this.deps.secrets.seal(secret),
      active: true,
      createdBy: by,
    });
    this.deps.logger.info(
      { systemId, subscriptionId: created.id, events: created.events },
      'bot_hooks.created',
    );
    return { subscription: viewOf(created, []), secret };
  }

  async list(systemId: string): Promise<SubscriptionView[]> {
    const views: SubscriptionView[] = [];
    for (const subscription of await this.deps.store.subscriptionsOf(systemId)) {
      views.push(viewOf(subscription, await this.deps.store.deliveriesOf(subscription.id, RECENT)));
    }
    return views;
  }

  async update(
    systemId: string,
    subscriptionId: string,
    patch: SubscriptionPatch,
  ): Promise<SubscriptionView> {
    await this.ownedOrThrow(systemId, subscriptionId);
    const updated = await this.deps.store.updateSubscription(subscriptionId, {
      ...(patch.url !== undefined && { url: urlOrThrow(patch.url) }),
      ...(patch.events !== undefined && { events: hookedOnly(patch.events) }),
      ...(patch.active !== undefined && { active: patch.active }),
    });
    if (updated === null) throw notFound(subscriptionId);
    return viewOf(updated, await this.deps.store.deliveriesOf(subscriptionId, RECENT));
  }

  async remove(systemId: string, subscriptionId: string): Promise<void> {
    await this.ownedOrThrow(systemId, subscriptionId);
    await this.deps.store.deleteSubscription(subscriptionId);
  }

  // A `ping`, written for the dispatcher to send at once (it is not due: no pass picks it up).
  async ping(systemId: string, subscriptionId: string): Promise<DueDelivery> {
    const subscription = await this.ownedOrThrow(systemId, subscriptionId);
    const eventId = `ping:${this.newId()}`;
    const delivery = await this.deps.store.addRedelivery({
      id: this.newId(),
      subscriptionId,
      eventId,
      type: 'ping',
      body: {
        id: eventId,
        type: 'ping',
        occurredAt: this.now().toISOString(),
        changeRequestId: null,
        customerId: subscription.customerId,
        changeRequest: null,
        data: { systemId, subscriptionId },
        links: {},
      },
      nextAt: null,
    });
    return {
      ...delivery,
      url: subscription.url,
      secretSealed: subscription.secretSealed,
      subscriptionActive: subscription.active,
    };
  }

  // Re-sends the events in the subscription's scope since a time, from the event log — those from
  // before the hook was made too — each as a new delivery. The scope is live delivery's
  // (`deliversTo`), read against the System as it is now.
  async redeliver(
    systemId: string,
    subscriptionId: string,
    input: { since: Date; eventTypes?: readonly HookedEventType[]; changeRequestId?: string },
  ): Promise<{ queued: number; truncated: boolean }> {
    const subscription = await this.ownedOrThrow(systemId, subscriptionId);
    const system = await this.deps.systemOf(subscription.systemId);
    const types = subscription.events.filter(
      (type) => input.eventTypes === undefined || input.eventTypes.includes(type),
    );
    if (types.length === 0) return { queued: 0, truncated: false };
    const events = await this.deps.pastEvents.since({
      types,
      since: input.since,
      ...(input.changeRequestId !== undefined && { changeRequestId: input.changeRequestId }),
      limit: REDELIVER_LIMIT + 1,
    });
    const targets = new Map<string, Target | null>();
    let queued = 0;
    for (const event of events.slice(0, REDELIVER_LIMIT)) {
      const key = event.changeRequestId ?? '';
      if (!targets.has(key))
        targets.set(key, await this.targetOf(event.changeRequestId, event.data));
      const target = targets.get(key) ?? null;
      if (target === null || !deliversTo(subscription, system, target.customerId)) continue;
      const occurredAt = event.occurredAt.toISOString();
      const eventId =
        event.eventId ??
        eventIdOf({
          type: event.type,
          changeRequestId: event.changeRequestId ?? '',
          occurredAt,
          data: event.data,
        });
      const body = this.bodyOf(
        event.type,
        eventId,
        occurredAt,
        event.changeRequestId,
        target,
        event.data,
      );
      await this.deps.store.addRedelivery(this.deliveryOf(subscriptionId, eventId, body));
      queued += 1;
    }
    this.deps.logger.info(
      { systemId, subscriptionId, queued, types },
      'bot_hooks.redelivery_queued',
    );
    return { queued, truncated: events.length > REDELIVER_LIMIT };
  }

  private async ownedOrThrow(systemId: string, subscriptionId: string): Promise<Subscription> {
    const subscription = await this.deps.store.subscription(subscriptionId);
    if (subscription?.systemId !== systemId) throw notFound(subscriptionId);
    return subscription;
  }
}

function notFound(subscriptionId: string): HookRefusedError {
  return new HookRefusedError('NOT_FOUND', `no hook ${subscriptionId} of this system`);
}

function viewOf(subscription: Subscription, recent: Delivery[]): SubscriptionView {
  return {
    id: subscription.id,
    systemId: subscription.systemId,
    customerId: subscription.customerId,
    url: subscription.url,
    events: subscription.events,
    active: subscription.active,
    createdBy: subscription.createdBy,
    createdAt: subscription.createdAt,
    recent,
  };
}

function urlOrThrow(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HookRefusedError('BAD_URL', `not a URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new HookRefusedError('BAD_URL', 'a hook URL is http or https');
  }
  return url.toString();
}

function hookedOnly(events: readonly string[]): HookedEventType[] {
  return HOOKED_EVENT_TYPES.filter((type) => events.includes(type));
}

// An event's id: the one it was published with, or one derived from what it says — the same
// event read back from the log derives the same.
export function eventIdOf(
  event: Pick<WorkflowEvent, 'eventId' | 'type' | 'changeRequestId' | 'occurredAt' | 'data'>,
): string {
  if (event.eventId !== undefined && event.eventId !== '') return event.eventId;
  const occurredAt = new Date(event.occurredAt).toISOString();
  const digest = shortDigest(
    [event.type, event.changeRequestId, occurredAt, canonical(event.data)].join('|'),
    40,
  );
  return `derived:${digest}`;
}

// JSON with its keys sorted, at every depth: a jsonb column gives keys back in its own order.
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return `[${items.map((item) => canonical(item)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).toSorted(([a], [b]) =>
      a.localeCompare(b, 'en'),
    );
    const members = entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonical(inner)}`);
    return `{${members.join(',')}}`;
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

let _hooks: BotHooks | undefined;

export function registerBotHooks(hooks: BotHooks): void {
  _hooks = hooks;
}

export function getBotHooks(): BotHooks {
  if (!_hooks) throw new Error('BotHooks not wired. Call wireApiPorts() first.');
  return _hooks;
}

export function resetBotHooks(): void {
  _hooks = undefined;
}
