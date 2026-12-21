// Bot hooks (_plans/cr-retro/improvement-bot.md, "Hooks"; arch.bot-integration): a customer's System
// subscribes a URL to some event types; each event of its customer becomes one delivery, posted
// signed and retried until it is delivered or given up. The operations System's subscription has
// no customer and receives every customer's events of its types
// (_plans/change-request-agent-interface.md, 5.5). A hook carries ids, states and API links, never
// record content (rule.bot-hooks-signed-and-scoped).

import type { WorkflowEventType } from '../../../change-requests/core/domain/workflow.js';

// The events a bot may hook.
export const HOOKED_EVENT_TYPES = [
  'cr.run_record.sealed',
  'cr.run_audit.audited',
  'cr.retrospective.finished',
  'cr.retrospective.answered',
  'cr.finding.decided',
  'run_analysis.answered',
  // A change request's signal (_plans/change-request-agent-interface.md, 5.4): `CrSignalData`.
  'cr.signal.needs_you',
  'cr.signal.stuck',
  'cr.signal.failed',
  'cr.signal.stranded',
  'cr.signal.ready',
  'cr.signal.ended',
  'cr.signal.finished',
  // A work item's signal (_plans/work-tracking-agent-interface.md, 4.5): `WorkSignalData`.
  'work.signal.ready_to_close',
  'work.signal.plan_moved',
  'work.signal.stale',
  'work.signal.proposal_decided',
  'work.signal.proposal_created',
] as const satisfies readonly WorkflowEventType[];

export type HookedEventType = (typeof HOOKED_EVENT_TYPES)[number];

// A delivery's type: a hooked event, or a person's test.
export type DeliveryType = HookedEventType | 'ping';

export function isHooked(type: string): type is HookedEventType {
  return (HOOKED_EVENT_TYPES as readonly string[]).includes(type);
}

// A change request's signal. The operations System's seeded hook takes these
// (`prisma/seed-ops-hook.ts`).
export function isSignal(type: string): boolean {
  return type.startsWith('cr.signal.');
}

// A work item's signal (_plans/work-tracking-agent-interface.md, 4.5); the seeded operations hook
// takes them beside `cr.signal.*` (that plan's 5.4).
export function isWorkSignal(type: string): boolean {
  return type.startsWith('work.signal.');
}

export interface Subscription {
  id: string;
  systemId: string;
  // The System's customer, copied when the hook is made: a delivery goes only to the event's.
  // Null only for the operations System's (a System of no customer): every customer's events.
  customerId: string | null;
  url: string;
  events: HookedEventType[];
  // The secret, sealed (AES-256-GCM); shown once, when the hook is made.
  secretSealed: string;
  active: boolean;
  createdBy: string | null;
  createdAt: Date;
}

export type NewSubscription = Omit<Subscription, 'createdAt'>;

export interface SubscriptionPatch {
  url?: string;
  events?: HookedEventType[];
  active?: boolean;
}

// A value a hook's `data` may carry: never an object or a list.
export type HookScalar = string | number | boolean | null;

// What a hook body says about the change request, besides its id.
export interface HookChangeRequest {
  // `CR-4`
  displayNumber: string;
  status: string;
}

// The JSON a bot receives. `data` holds the event's ids, states and counts only.
export interface HookBody {
  // The event's id: the same in every delivery of it.
  id: string;
  type: DeliveryType;
  occurredAt: string;
  changeRequestId: string | null;
  // The event's customer; null on a `ping` to the operations System's hook.
  customerId: string | null;
  changeRequest: HookChangeRequest | null;
  data: Record<string, HookScalar>;
  // API paths to read what the event names, through the guard.
  links: Record<string, string>;
}

export interface Delivery {
  // The bot's idempotency key (`X-Rogo-Delivery`).
  id: string;
  subscriptionId: string;
  eventId: string;
  // 0 for the event's own delivery; a person's redelivery is the next number, with a new id.
  redelivery: number;
  type: DeliveryType;
  body: HookBody;
  attempts: number;
  // When the dispatcher posts it next; null once delivered or given up.
  nextAt: Date | null;
  deliveredAt: Date | null;
  givenUpAt: Date | null;
  lastAttemptAt: Date | null;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: Date;
}

export type NewDelivery = Pick<
  Delivery,
  'id' | 'subscriptionId' | 'eventId' | 'type' | 'body' | 'nextAt'
>;

// A due delivery with where it goes.
export interface DueDelivery extends Delivery {
  url: string;
  secretSealed: string;
  subscriptionActive: boolean;
}

// What one attempt left on a delivery.
export interface AttemptOutcome {
  attempts: number;
  lastAttemptAt: Date;
  lastStatus: number | null;
  lastError: string | null;
  nextAt: Date | null;
  deliveredAt: Date | null;
  givenUpAt: Date | null;
}

// ── the scope (rule.bot-hooks-signed-and-scoped) ──

// The System a subscription belongs to, as the scope reads it.
export interface ScopedSystem {
  customerId: string | null;
  // Rogo's own Systems (the Dispatcher): of no customer, yet not the operations System.
  builtIn: boolean;
  active: boolean;
}

// Whether a subscription receives an event of `customerId`: its System is active and still of the
// subscription's customer, and either the subscription is the operations System's (no customer on
// both, and the System not built in) or its customer is the event's. A null-customer subscription
// on a customer's System, or on a built-in System, receives nothing. The one check live delivery
// and a redelivery both make.
export function deliversTo(
  subscription: Pick<Subscription, 'customerId'>,
  system: ScopedSystem | null,
  customerId: string,
): boolean {
  if (system?.active !== true) return false;
  if (system.customerId !== subscription.customerId) return false;
  if (subscription.customerId === null) return !system.builtIn;
  return subscription.customerId === customerId;
}

// ── retries ──

// 30 s, 2 min, 10 min, then hourly; given up once the next try would be 24 h after the first.
const BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000] as const;
const HOURLY_MS = 60 * 60_000;
export const GIVE_UP_AFTER_MS = 24 * HOURLY_MS;

// When a delivery that failed its `attempts`-th try is tried next; null when it is given up.
export function nextTryAt(attempts: number, createdAt: Date, now: Date): Date | null {
  const delay = BACKOFF_MS[attempts - 1] ?? HOURLY_MS;
  const next = new Date(now.getTime() + delay);
  return next.getTime() - createdAt.getTime() > GIVE_UP_AFTER_MS ? null : next;
}

// ── the body ──

// The event's data, scalars only: whatever else an event carries stays out of a hook.
export function scalarsOf(data: Record<string, unknown>): Record<string, HookScalar> {
  return Object.fromEntries(
    Object.entries(data).filter(
      (entry): entry is [string, HookScalar] =>
        entry[1] === null ||
        typeof entry[1] === 'string' ||
        typeof entry[1] === 'number' ||
        typeof entry[1] === 'boolean',
    ),
  );
}

// The API paths a bot reads what an event names at.
export function linksOf(
  type: DeliveryType,
  customerId: string | null,
  changeRequestId: string | null,
  data: Record<string, unknown>,
): Record<string, string> {
  const named = new Map(Object.entries(data));
  const id = (key: string): string | null => {
    const value = named.get(key);
    return typeof value === 'string' && value !== '' ? value : null;
  };
  const links: Record<string, string> = {};
  // A signal's subject CR is linked as the change request, not as a run audit.
  if (changeRequestId !== null && (isSignal(type) || isWorkSignal(type))) {
    links['changeRequest'] = `/api/change-requests/${changeRequestId}`;
  } else if (changeRequestId !== null) {
    links['runAudit'] = `/api/change-requests/${changeRequestId}/run-audit`;
  }
  const approvalRequestId = id('approvalRequestId');
  if (approvalRequestId !== null) {
    links['approvals'] = `/api/agent-approvals/${approvalRequestId}`;
  }
  const retrospectiveId = id('retrospectiveId');
  if (retrospectiveId !== null)
    links['retrospective'] = `/api/run-retrospectives/${retrospectiveId}`;
  const analysisId = id('analysisId');
  if (analysisId !== null && type !== 'cr.retrospective.finished') {
    links['answer'] = `/api/runs/questions/${analysisId}`;
  }
  const workItemId = id('workItemId');
  if (workItemId !== null) {
    links['workItem'] =
      customerId === null
        ? `/api/work-items/${workItemId}`
        : `/api/work-items/${workItemId}?customerId=${customerId}`;
  }
  return links;
}
