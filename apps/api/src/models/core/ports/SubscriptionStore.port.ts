// The subscriptions of this environment and the slots held on them
// (_plans/subscription-fallback/design.md, D1, D8). One store per environment:
// the api and the worker share its database, so one count of leases covers
// both processes, and prod, develop and local each count their own (Q4).

import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import type {
  CooldownReason,
  LeaseKind,
  SubscriptionLease,
  SubscriptionRecord,
  SubscriptionSettings,
  UsageSnapshot,
} from '../domain/subscriptions/subscription.js';

export interface SubscriptionStateView extends SubscriptionRecord {
  // The leases not yet expired, oldest first.
  readonly leases: readonly SubscriptionLease[];
}

export class SubscriptionNotFoundError extends Error {
  constructor(harness: string) {
    super(`No subscription for harness '${harness}' in this environment.`);
    this.name = 'SubscriptionNotFoundError';
  }
}

export interface ISubscriptionStore {
  // Creates a row with the defaults for each harness that has none. Never
  // changes a row that exists: its settings are the operator's (D1).
  ensure(harnesses: readonly HarnessId[]): Promise<void>;
  // Every subscription with its live leases, in harness order.
  list(): Promise<SubscriptionStateView[]>;
  get(harness: HarnessId): Promise<SubscriptionStateView | null>;
  // Throws `SubscriptionNotFoundError` for a harness with no row.
  updateSettings(
    harness: HarnessId,
    patch: Partial<SubscriptionSettings>,
  ): Promise<SubscriptionStateView>;
  recordUsage(harness: HarnessId, usage: UsageSnapshot): Promise<void>;
  // A later cooldown replaces an earlier one.
  setCooldown(
    harness: HarnessId,
    cooldown: { until: Date; reason: CooldownReason; model?: string | null },
  ): Promise<void>;
  clearCooldown(harness: HarnessId): Promise<void>;
  // A slot when one is free (fewer live leases than `maxConcurrent`), else
  // null — in one transaction under the row's lock, after dropping the
  // expired. Null too for a harness with no row. An `analysis` lease is
  // counted apart: against `maxAnalysis`, never against `maxConcurrent`, and
  // no other kind counts it (run-analysis-service 6.7). A `judge` lease is
  // granted whatever is held, and counts against nothing.
  acquireLease(
    harness: HarnessId,
    lease: { kind: LeaseKind; holder: string; ttlMs: number },
  ): Promise<SubscriptionLease | null>;
  // Pushes the expiry out by `ttlMs`; false when the lease is gone (expired and
  // dropped, or released).
  renewLease(id: string, ttlMs: number): Promise<boolean>;
  releaseLease(id: string): Promise<void>;
  // Drops every lease on the subscription, live or not (a reset, e2e setup).
  clearLeases(harness: HarnessId): Promise<void>;
}

let _impl: ISubscriptionStore | undefined;

export function registerSubscriptionStore(impl: ISubscriptionStore): void {
  _impl = impl;
}

export function getSubscriptionStore(): ISubscriptionStore {
  if (!_impl) {
    throw new Error('ISubscriptionStore not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetSubscriptionStore(): void {
  _impl = undefined;
}
