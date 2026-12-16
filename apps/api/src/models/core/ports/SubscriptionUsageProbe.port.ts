// Reading where a subscription's plan stands, on demand
// (_plans/subscription-fallback/design.md, D7). One per harness that has a way
// to ask (Codex: `account/rateLimits/read` on its app server); a harness with
// none reports usage only from its runs, or not at all (Grok). Registered
// beside the harness in the composition root.
//
// A probe may refresh the harness's login (Codex's tokens are single-use, with
// no cross-process lock), so it runs only under a lease on the subscription —
// the run's own, or a `usage_probe` one (D8).

import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import type { UsageSnapshot } from '../domain/subscriptions/subscription.js';

export interface ISubscriptionUsageProbe {
  // Throws when the read fails; the caller keeps the snapshot it had.
  read(): Promise<UsageSnapshot>;
}

// How old a snapshot may be before a run starting on it asks again.
export const USAGE_STALE_MS = 10 * 60_000;

const _byHarness = new Map<HarnessId, ISubscriptionUsageProbe>();

export function registerSubscriptionUsageProbe(
  harness: HarnessId,
  impl: ISubscriptionUsageProbe,
): void {
  _byHarness.set(harness, impl);
}

export function getSubscriptionUsageProbe(harness: HarnessId): ISubscriptionUsageProbe | null {
  return _byHarness.get(harness) ?? null;
}

export function resetSubscriptionUsageProbes(): void {
  _byHarness.clear();
}
