// A subscription: the operator's own plan on a harness that reaches its vendor
// itself (_plans/subscription-fallback/design.md, D1). Claude Code on Claude,
// Codex on ChatGPT, Grok Build on SuperGrok. The harness is code; the
// subscription is data — whether it is used, how many runs it takes at once,
// where its usage stands and whether it is cooling down. The login is never
// data (D12).

import {
  allHarnessCapabilities,
  type HarnessCapabilities,
  type HarnessId,
  ownsModelAccess,
} from '../../../../agent-execution/core/domain/execution-profile.js';

// Why a subscription is not chosen until `cooldownUntil` (D7).
export type CooldownReason = 'exhausted' | 'rate_limited' | 'unavailable' | 'needs_login';

// What holds a slot (D8): a headless run, one text completion, a usage probe.
// `analysis`: a model analysis of runs (_plans/cr-retro/run-analysis-service.md, 6.7). It is
// outside the slot count: `maxConcurrent` never counts it, and `maxAnalysis` caps it on its own,
// so an analysis never takes or waits on a step's slot (operator decision, 2026-10-04).
// `judge`: the obligation judge's run, asked from inside a step's session while that step holds
// its slot. It is outside every count and never waits: on a harness at `maxConcurrent` 1 a judge
// counted with the steps waits on the step that asked it, which waits on the judge. Its number is
// bounded by the steps' — a step asks one judge at a time.
export type LeaseKind = 'headless' | 'text' | 'usage_probe' | 'analysis' | 'judge' | 'question';

// One usage window as the vendor reports it: how much of it is used, in
// percent, and when it resets. `model` when the window counts one model only
// (Claude's weekly Opus window).
export interface UsageWindow {
  readonly name: string;
  readonly usedPercent: number;
  readonly resetsAt: Date | null;
  readonly model?: string;
}

export interface UsageSnapshot {
  readonly windows: readonly UsageWindow[];
  // Where it was read: `rate_limit_event`, `account/rateLimits/read`, …
  readonly source: string;
  readonly observedAt: Date;
  // Paid usage beyond the plan is in use (Q12): counted as exhausted.
  readonly overage?: boolean;
}

export interface SubscriptionSettings {
  readonly enabled: boolean;
  readonly maxConcurrent: number;
  readonly minPercentLeft: number;
  // How many model analyses may hold an `analysis` lease at once, outside `maxConcurrent`.
  readonly maxAnalysis: number;
  readonly maxQuestions: number;
  // What the plan costs a month in USD, as an admin set it (tokens-and-cost-everywhere 6.2): the
  // plan value's denominator. Null — and 0 — read "no price set".
  readonly planPriceUsdMonthly: number | null;
}

export interface Cooldown {
  readonly until: Date;
  readonly reason: CooldownReason;
  // The model it holds back; null: the whole subscription.
  readonly model: string | null;
}

export interface SubscriptionRecord extends SubscriptionSettings {
  readonly harness: HarnessId;
  readonly cooldown: Cooldown | null;
  readonly usage: UsageSnapshot | null;
}

export interface SubscriptionLease {
  readonly id: string;
  readonly harness: HarnessId;
  readonly kind: LeaseKind;
  readonly holder: string;
  readonly acquiredAt: Date;
  readonly expiresAt: Date;
}

// The defaults every new row takes (D1, D8).
export const DEFAULT_SUBSCRIPTION: SubscriptionSettings = {
  enabled: true,
  maxConcurrent: 6,
  minPercentLeft: 10,
  maxAnalysis: 1,
  maxQuestions: 4,
  planPriceUsdMonthly: null,
};

// A lease lives 90 s unless its holder renews it, every 30 s (D8).
export const LEASE_TTL_MS = 90_000;
export const LEASE_RENEW_MS = 30_000;
// How long a caller waits for a free slot, and how often it asks (D5).
export const SLOT_WAIT_MS = 5 * 60_000;
export const SLOT_POLL_MS = 15_000;
// A failover restarts the step only with this much of the attempt left (D6);
// otherwise the step parks, naming the next link, and Resume starts there.
export const MIN_RESTART_MS = 12 * 60_000;

// Whether a harness runs on a subscription: it owns its model access and signs
// in with the operator's plan. Read off the declaration, never a list of ids
// (D1; `code-harness-architecture.md`, the one rule).
export function isSubscriptionHarness(
  caps: Pick<HarnessCapabilities, 'modelApis' | 'modes' | 'authModes'>,
): boolean {
  return ownsModelAccess(caps) && caps.authModes.includes('subscription');
}

// Every harness that gets a subscription row, in declaration order.
export function subscriptionHarnesses(): HarnessId[] {
  return allHarnessCapabilities()
    .filter((caps) => isSubscriptionHarness(caps))
    .map((caps) => caps.id);
}

// A usage snapshot as stored (JSON: dates as ISO strings), and back. Reading
// is forgiving: a window that does not parse is left out, and a snapshot with
// no readable `observedAt` reads as none.
export function usageToJson(usage: UsageSnapshot): Record<string, unknown> {
  return {
    windows: usage.windows.map((w) => ({
      name: w.name,
      usedPercent: w.usedPercent,
      resetsAt: w.resetsAt?.toISOString() ?? null,
      ...(w.model !== undefined && { model: w.model }),
    })),
    source: usage.source,
    observedAt: usage.observedAt.toISOString(),
    ...(usage.overage !== undefined && { overage: usage.overage }),
  };
}

function dateOf(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

function windowOf(value: unknown): UsageWindow | null {
  if (typeof value !== 'object' || value === null) return null;
  const w = value as Record<string, unknown>;
  if (typeof w['name'] !== 'string' || typeof w['usedPercent'] !== 'number') return null;
  return {
    name: w['name'],
    usedPercent: w['usedPercent'],
    resetsAt: dateOf(w['resetsAt']),
    ...(typeof w['model'] === 'string' && { model: w['model'] }),
  };
}

export function usageFromJson(value: unknown): UsageSnapshot | null {
  if (typeof value !== 'object' || value === null) return null;
  const u = value as Record<string, unknown>;
  const observedAt = dateOf(u['observedAt']);
  if (observedAt === null) return null;
  const windows = Array.isArray(u['windows']) ? u['windows'] : [];
  return {
    windows: windows.map((w) => windowOf(w)).filter((w): w is UsageWindow => w !== null),
    source: typeof u['source'] === 'string' ? u['source'] : 'unknown',
    observedAt,
    ...(typeof u['overage'] === 'boolean' && { overage: u['overage'] }),
  };
}
