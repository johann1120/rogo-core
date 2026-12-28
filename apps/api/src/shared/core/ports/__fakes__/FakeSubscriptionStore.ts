// In-memory ISubscriptionStore. `now` is the clock leases expire against, so
// a test can move time instead of waiting for it.

import { randomUUID } from 'node:crypto';
import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  type CooldownReason,
  DEFAULT_SUBSCRIPTION,
  type LeaseKind,
  type SubscriptionLease,
  type SubscriptionRecord,
  type SubscriptionSettings,
  type UsageSnapshot,
} from '../../../../models/core/domain/subscriptions/subscription.js';
import {
  type ISubscriptionStore,
  SubscriptionNotFoundError,
  type SubscriptionStateView,
} from '../../../../models/core/ports/SubscriptionStore.port.js';

export class FakeSubscriptionStore implements ISubscriptionStore {
  readonly rows = new Map<HarnessId, SubscriptionRecord>();
  readonly leases = new Map<string, SubscriptionLease>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  ensure(harnesses: readonly HarnessId[]): Promise<void> {
    for (const harness of harnesses) {
      if (this.rows.has(harness)) continue;
      this.rows.set(harness, { harness, ...DEFAULT_SUBSCRIPTION, cooldown: null, usage: null });
    }
    return Promise.resolve();
  }

  list(): Promise<SubscriptionStateView[]> {
    const harnesses = [...this.rows.keys()].toSorted((a, b) => a.localeCompare(b));
    return Promise.resolve(harnesses.map((harness) => this.view(harness)));
  }

  get(harness: HarnessId): Promise<SubscriptionStateView | null> {
    return Promise.resolve(this.rows.has(harness) ? this.view(harness) : null);
  }

  updateSettings(
    harness: HarnessId,
    patch: Partial<SubscriptionSettings>,
  ): Promise<SubscriptionStateView> {
    const row = this.rows.get(harness);
    if (row === undefined) return Promise.reject(new SubscriptionNotFoundError(harness));
    this.rows.set(harness, {
      ...row,
      ...(patch.enabled !== undefined && { enabled: patch.enabled }),
      ...(patch.maxConcurrent !== undefined && { maxConcurrent: patch.maxConcurrent }),
      ...(patch.minPercentLeft !== undefined && { minPercentLeft: patch.minPercentLeft }),
      ...(patch.maxAnalysis !== undefined && { maxAnalysis: patch.maxAnalysis }),
      ...(patch.maxQuestions !== undefined && { maxQuestions: patch.maxQuestions }),
      ...(patch.planPriceUsdMonthly !== undefined && {
        planPriceUsdMonthly: patch.planPriceUsdMonthly,
      }),
    });
    return Promise.resolve(this.view(harness));
  }

  recordUsage(harness: HarnessId, usage: UsageSnapshot): Promise<void> {
    const row = this.rows.get(harness);
    if (row !== undefined) this.rows.set(harness, { ...row, usage });
    return Promise.resolve();
  }

  setCooldown(
    harness: HarnessId,
    cooldown: { until: Date; reason: CooldownReason; model?: string | null },
  ): Promise<void> {
    const row = this.rows.get(harness);
    if (row !== undefined) {
      this.rows.set(harness, {
        ...row,
        cooldown: { until: cooldown.until, reason: cooldown.reason, model: cooldown.model ?? null },
      });
    }
    return Promise.resolve();
  }

  clearCooldown(harness: HarnessId): Promise<void> {
    const row = this.rows.get(harness);
    if (row !== undefined) this.rows.set(harness, { ...row, cooldown: null });
    return Promise.resolve();
  }

  acquireLease(
    harness: HarnessId,
    lease: { kind: LeaseKind; holder: string; ttlMs: number },
  ): Promise<SubscriptionLease | null> {
    const row = this.rows.get(harness);
    if (row === undefined) return Promise.resolve(null);
    this.dropExpired();
    if (lease.kind !== 'judge' && this.countedWith(harness, lease.kind) >= capOf(row, lease.kind))
      return Promise.resolve(null);
    const acquiredAt = this.now();
    const held: SubscriptionLease = {
      id: randomUUID(),
      harness,
      kind: lease.kind,
      holder: lease.holder,
      acquiredAt,
      expiresAt: new Date(acquiredAt.getTime() + lease.ttlMs),
    };
    this.leases.set(held.id, held);
    return Promise.resolve(held);
  }

  renewLease(id: string, ttlMs: number): Promise<boolean> {
    this.dropExpired();
    const lease = this.leases.get(id);
    if (lease === undefined) return Promise.resolve(false);
    this.leases.set(id, { ...lease, expiresAt: new Date(this.now().getTime() + ttlMs) });
    return Promise.resolve(true);
  }

  releaseLease(id: string): Promise<void> {
    this.leases.delete(id);
    return Promise.resolve();
  }

  clearLeases(harness: HarnessId): Promise<void> {
    for (const [id, lease] of this.leases) {
      if (lease.harness === harness) this.leases.delete(id);
    }
    return Promise.resolve();
  }

  // The live leases a new one of `kind` counts against: the analyses apart from the rest, and
  // the judges against nothing.
  private countedWith(harness: HarnessId, kind: LeaseKind): number {
    return this.live(harness).filter(
      (held) =>
        held.kind !== 'judge' &&
        (held.kind === 'question') === (kind === 'question') &&
        (held.kind === 'analysis') === (kind === 'analysis'),
    ).length;
  }

  private live(harness: HarnessId): SubscriptionLease[] {
    const now = this.now().getTime();
    return [...this.leases.values()]
      .filter((lease) => lease.harness === harness && lease.expiresAt.getTime() > now)
      .toSorted((a, b) => a.acquiredAt.getTime() - b.acquiredAt.getTime());
  }

  private dropExpired(): void {
    const now = this.now().getTime();
    for (const [id, lease] of this.leases) {
      if (lease.expiresAt.getTime() <= now) this.leases.delete(id);
    }
  }

  private view(harness: HarnessId): SubscriptionStateView {
    const row = this.rows.get(harness);
    if (row === undefined) throw new SubscriptionNotFoundError(harness);
    return { ...row, leases: this.live(harness) };
  }
}

function capOf(row: SubscriptionRecord, kind: LeaseKind): number {
  if (kind === 'question') return row.maxQuestions;
  return kind === 'analysis' ? row.maxAnalysis : row.maxConcurrent;
}
