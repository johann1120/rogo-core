// The words the Subscriptions page uses for what the api states as ids and numbers
// (_plans/subscription-fallback/design.md, D5, D7, D8, D11): a subscription's state, a usage
// window's percent left, a lease's kind, and the settings form's checks. Pure: the clock is
// handed in, `null` before the browser has read it (a server render), and then a cooldown
// stands as the api served it.

import {
  type LeaseKind,
  MAX_PLAN_PRICE_USD,
  MAX_SUBSCRIPTION_CONCURRENT,
  planPriceUsdSchema,
  type Subscription,
  type UpdateSubscriptionBody,
  type UsageWindowWire,
} from '@rogo/api-schemas';

export type SubscriptionState =
  | 'available'
  | 'cooling_down'
  | 'exhausted'
  | 'needs_login'
  | 'disabled';

type Cooldown = NonNullable<Subscription['cooldown']>;

export interface SubscriptionStatus {
  readonly state: SubscriptionState;
  /** The cooldown in force, for its time and model; null when none is. */
  readonly cooldown: Cooldown | null;
}

const STATE_LABEL = new Map<SubscriptionState, string>([
  ['available', 'Available'],
  ['cooling_down', 'Cooling down'],
  ['exhausted', 'Exhausted'],
  ['needs_login', 'Needs login'],
  ['disabled', 'Disabled'],
]);

export function stateLabel(state: SubscriptionState): string {
  return STATE_LABEL.get(state) ?? state;
}

/**
 * The cooldown a step still skips the subscription for. One whose time has passed is over (D5
 * skips only while `until` is ahead); before the clock is read it stands as served.
 */
export function activeCooldown(cooldown: Cooldown | null, nowMs: number | null): Cooldown | null {
  if (cooldown === null) return null;
  if (nowMs !== null && Date.parse(cooldown.until) <= nowMs) return null;
  return cooldown;
}

/**
 * Disabled first (the operator's choice), then no login here (a step passes it over, D5 rule 1),
 * then the cooldown in force, else available.
 */
export function subscriptionStatus(
  subscription: Subscription,
  nowMs: number | null,
): SubscriptionStatus {
  const cooldown = activeCooldown(subscription.cooldown, nowMs);
  if (!subscription.enabled) return { state: 'disabled', cooldown };
  if (!subscription.loggedIn) return { state: 'needs_login', cooldown: null };
  if (cooldown === null) return { state: 'available', cooldown: null };
  if (cooldown.reason === 'needs_login') return { state: 'needs_login', cooldown };
  if (cooldown.reason === 'exhausted') return { state: 'exhausted', cooldown };
  return { state: 'cooling_down', cooldown };
}

// What put it there, in a line under the status. `exhausted` needs none: the word says it.
const COOLDOWN_WHY = new Map<Cooldown['reason'], string>([
  ['rate_limited', 'The vendor rate-limited the last run.'],
  ['unavailable', 'The last run found the vendor unreachable, failing or timing out.'],
  ['needs_login', 'Log in again in this environment, then clear the cooldown.'],
]);

export function cooldownWhy(cooldown: Cooldown | null): string | null {
  return cooldown === null ? null : (COOLDOWN_WHY.get(cooldown.reason) ?? null);
}

/** The line under the status: what put it there, or what to do. */
export function statusWhy(status: SubscriptionStatus): string | null {
  if (status.state === 'disabled') return null;
  if (status.state === 'needs_login' && status.cooldown === null) {
    return 'No login in this environment: log in on its api container (_docs/environments.md, “Logging in”).';
  }
  return cooldownWhy(status.cooldown);
}

/** What is left of a window, 0–100, rounded: the api states what is used. */
export function percentLeft(window: UsageWindowWire): number {
  return Math.min(100, Math.max(0, Math.round(100 - window.usedPercent)));
}

/** A window's name, with the model it counts when it counts one only. */
export function windowLabel(window: UsageWindowWire): string {
  return window.model === undefined ? window.name : `${window.name} (${window.model})`;
}

const LEASE_KIND_WORDS = new Map<LeaseKind, string>([
  ['headless', 'Headless run'],
  ['text', 'Text completion'],
  ['usage_probe', 'Usage read'],
  ['question', 'Repository question'],
  ['analysis', 'Run analysis'],
  ['judge', 'Obligation judge'],
]);

export function leaseKindWords(kind: LeaseKind): string {
  return LEASE_KIND_WORDS.get(kind) ?? kind;
}

// What more than one run at a time risks on this harness — its declaration's note, served on
// the subscription; none at one run at a time, or for a harness that declares none.
export function concurrencyWarning(
  subscription: Subscription,
  maxConcurrent: number,
): string | null {
  return maxConcurrent <= 1 ? null : subscription.concurrencyNote;
}

// ── The settings form ───────────────────────────────────────────────────────

export interface SettingsDraft {
  readonly enabled: boolean;
  /** As typed. */
  readonly maxConcurrent: string;
  /** As typed. */
  readonly minPercentLeft: string;
  /** As typed. */
  readonly maxAnalysis: string;
  readonly maxQuestions: string;
  /** As typed, in USD a month; empty clears it (tokens-and-cost-everywhere 6.2). */
  readonly planPrice: string;
}

export interface SettingsCheck {
  /** Only what differs from the subscription as served; empty when nothing does. */
  readonly body: UpdateSubscriptionBody;
  readonly problems: {
    readonly maxConcurrent?: string;
    readonly minPercentLeft?: string;
    readonly maxAnalysis?: string;
    readonly maxQuestions?: string;
    readonly planPrice?: string;
  };
}

export function draftOf(subscription: Subscription): SettingsDraft {
  return {
    enabled: subscription.enabled,
    maxConcurrent: String(subscription.maxConcurrent),
    minPercentLeft: String(subscription.minPercentLeft),
    maxAnalysis: String(subscription.maxAnalysis),
    maxQuestions: String(subscription.maxQuestions),
    planPrice:
      subscription.planPriceUsdMonthly === null ? '' : String(subscription.planPriceUsdMonthly),
  };
}

// The leases a step's slot counts: every kind but a run analysis, which is counted apart
// against `maxAnalysis` (_plans/cr-retro/run-analysis-service.md, 6.7), and the obligation
// judge, which counts against nothing.
export function slotLeases<T extends { readonly kind: LeaseKind }>(leases: readonly T[]): T[] {
  return leases.filter(
    (lease) => lease.kind !== 'question' && lease.kind !== 'analysis' && lease.kind !== 'judge',
  );
}

const WHOLE_NUMBER = /^\d{1,3}$/;

// A whole number from `min` to `max`, or null.
function wholeIn(typed: string, min: number, max: number): number | null {
  const trimmed = typed.trim();
  if (!WHOLE_NUMBER.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}

const DIGITS = /^\d+$/;

// A typed monthly price: empty is null (no price set), else USD to the cent within the cap the
// api holds (`planPriceUsdSchema`); undefined when it is neither.
function priceOf(typed: string): number | null | undefined {
  const trimmed = typed.trim();
  if (trimmed === '') return null;
  const [whole = '', cents, ...rest] = trimmed.split('.');
  const wellFormed =
    rest.length === 0 &&
    DIGITS.test(whole) &&
    (cents === undefined || (DIGITS.test(cents) && cents.length <= 2));
  if (!wellFormed) return undefined;
  const parsed = planPriceUsdSchema.safeParse(Number(trimmed));
  return parsed.success ? parsed.data : undefined;
}

/** The PATCH body a save sends — the changed settings only — or why it cannot be sent. */
export function checkSettings(subscription: Subscription, draft: SettingsDraft): SettingsCheck {
  const max = wholeIn(draft.maxConcurrent, 1, MAX_SUBSCRIPTION_CONCURRENT);
  const min = wholeIn(draft.minPercentLeft, 0, 100);
  const analyses = wholeIn(draft.maxAnalysis, 0, MAX_SUBSCRIPTION_CONCURRENT);
  const questions = wholeIn(draft.maxQuestions, 0, MAX_SUBSCRIPTION_CONCURRENT);
  const price = priceOf(draft.planPrice);
  return {
    body: {
      ...(draft.enabled !== subscription.enabled && { enabled: draft.enabled }),
      ...(max !== null && max !== subscription.maxConcurrent && { maxConcurrent: max }),
      ...(min !== null && min !== subscription.minPercentLeft && { minPercentLeft: min }),
      ...(analyses !== null && analyses !== subscription.maxAnalysis && { maxAnalysis: analyses }),
      ...(questions !== null &&
        questions !== subscription.maxQuestions && { maxQuestions: questions }),
      ...(price !== undefined &&
        price !== subscription.planPriceUsdMonthly && { planPriceUsdMonthly: price }),
    },
    problems: {
      ...(max === null && {
        maxConcurrent: `A whole number from 1 to ${String(MAX_SUBSCRIPTION_CONCURRENT)}.`,
      }),
      ...(min === null && { minPercentLeft: 'A whole number from 0 to 100.' }),
      ...(analyses === null && {
        maxAnalysis: `A whole number from 0 to ${String(MAX_SUBSCRIPTION_CONCURRENT)}.`,
      }),
      ...(questions === null && {
        maxQuestions: `A whole number from 0 to ${String(MAX_SUBSCRIPTION_CONCURRENT)}.`,
      }),
      ...(price === undefined && {
        planPrice: `USD to the cent, from 0 to ${MAX_PLAN_PRICE_USD.toLocaleString('en-US')} — or empty for none.`,
      }),
    },
  };
}
