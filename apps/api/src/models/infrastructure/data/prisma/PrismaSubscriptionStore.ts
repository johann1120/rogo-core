// `subscriptions` and `subscription_leases` over Prisma
// (_plans/subscription-fallback/design.md, D1, D8). A lease is taken in one
// transaction under the subscription row's lock (`SELECT … FOR UPDATE`): drop
// the expired, count the live, insert one when the count is below
// `maxConcurrent`. Two acquirers at the same moment queue on the lock, so the
// second counts the first's lease. An `analysis` lease is counted apart, against
// `max_analysis` (run-analysis-service 6.7): it never takes a step's slot.

import {
  type SubscriptionLease as LeaseRow,
  Prisma,
  type PrismaClient,
  type Subscription as SubscriptionRow,
} from '@prisma/client';

import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  type CooldownReason,
  type LeaseKind,
  type SubscriptionLease,
  type SubscriptionSettings,
  type UsageSnapshot,
  usageFromJson,
  usageToJson,
} from '../../../core/domain/subscriptions/subscription.js';
import {
  type ISubscriptionStore,
  SubscriptionNotFoundError,
  type SubscriptionStateView,
} from '../../../core/ports/SubscriptionStore.port.js';

const COOLDOWN_REASONS: ReadonlySet<string> = new Set([
  'exhausted',
  'rate_limited',
  'unavailable',
  'needs_login',
]);

function leaseOf(row: LeaseRow): SubscriptionLease {
  return {
    id: row.id,
    harness: row.harness as HarnessId,
    kind: row.kind as LeaseKind,
    holder: row.holder,
    acquiredAt: row.acquiredAt,
    expiresAt: row.expiresAt,
  };
}

function viewOf(row: SubscriptionRow & { leases: LeaseRow[] }): SubscriptionStateView {
  const reason = row.cooldownReason;
  return {
    harness: row.harness as HarnessId,
    enabled: row.enabled,
    maxConcurrent: row.maxConcurrent,
    minPercentLeft: row.minPercentLeft,
    maxAnalysis: row.maxAnalysis,
    maxQuestions: row.maxQuestions,
    planPriceUsdMonthly:
      row.planPriceUsdMonthly === null ? null : row.planPriceUsdMonthly.toNumber(),
    cooldown:
      row.cooldownUntil === null || reason === null || !COOLDOWN_REASONS.has(reason)
        ? null
        : {
            until: row.cooldownUntil,
            reason: reason as CooldownReason,
            model: row.cooldownModel,
          },
    usage: usageFromJson(row.usage),
    leases: row.leases.map((lease) => leaseOf(lease)),
  };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2025'
  );
}

export class PrismaSubscriptionStore implements ISubscriptionStore {
  constructor(private readonly prisma: PrismaClient) {}

  async ensure(harnesses: readonly HarnessId[]): Promise<void> {
    if (harnesses.length === 0) return;
    await this.prisma.subscription.createMany({
      data: harnesses.map((harness) => ({ harness })),
      skipDuplicates: true,
    });
  }

  async list(): Promise<SubscriptionStateView[]> {
    const rows = await this.prisma.subscription.findMany({
      include: this.liveLeases(),
      orderBy: { harness: 'asc' },
    });
    return rows.map((row) => viewOf(row));
  }

  async get(harness: HarnessId): Promise<SubscriptionStateView | null> {
    const row = await this.prisma.subscription.findUnique({
      where: { harness },
      include: this.liveLeases(),
    });
    return row === null ? null : viewOf(row);
  }

  async updateSettings(
    harness: HarnessId,
    patch: Partial<SubscriptionSettings>,
  ): Promise<SubscriptionStateView> {
    try {
      const row = await this.prisma.subscription.update({
        where: { harness },
        data: {
          ...(patch.enabled !== undefined && { enabled: patch.enabled }),
          ...(patch.maxConcurrent !== undefined && { maxConcurrent: patch.maxConcurrent }),
          ...(patch.minPercentLeft !== undefined && { minPercentLeft: patch.minPercentLeft }),
          ...(patch.maxAnalysis !== undefined && { maxAnalysis: patch.maxAnalysis }),
          ...(patch.maxQuestions !== undefined && { maxQuestions: patch.maxQuestions }),
          // Set, or cleared with null; absent keeps it (6.2).
          ...(patch.planPriceUsdMonthly !== undefined && {
            planPriceUsdMonthly:
              patch.planPriceUsdMonthly === null
                ? null
                : new Prisma.Decimal(patch.planPriceUsdMonthly),
          }),
        },
        include: this.liveLeases(),
      });
      return viewOf(row);
    } catch (error) {
      if (isNotFound(error)) throw new SubscriptionNotFoundError(harness);
      throw error;
    }
  }

  async recordUsage(harness: HarnessId, usage: UsageSnapshot): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: { harness },
      data: {
        usage: usageToJson(usage) as Prisma.InputJsonObject,
        usageObservedAt: usage.observedAt,
      },
    });
  }

  async setCooldown(
    harness: HarnessId,
    cooldown: { until: Date; reason: CooldownReason; model?: string | null },
  ): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: { harness },
      data: {
        cooldownUntil: cooldown.until,
        cooldownReason: cooldown.reason,
        cooldownModel: cooldown.model ?? null,
      },
    });
  }

  async clearCooldown(harness: HarnessId): Promise<void> {
    await this.prisma.subscription.updateMany({
      where: { harness },
      data: { cooldownUntil: null, cooldownReason: null, cooldownModel: null },
    });
  }

  async acquireLease(
    harness: HarnessId,
    lease: { kind: LeaseKind; holder: string; ttlMs: number },
  ): Promise<SubscriptionLease | null> {
    return await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { max_concurrent: number; max_questions: number; max_analysis: number }[]
      >`
        SELECT max_concurrent, max_questions, max_analysis FROM models.subscriptions WHERE harness = ${harness} FOR UPDATE`;
      const row = locked.at(0);
      if (row === undefined) return null;
      const now = new Date();
      await tx.subscriptionLease.deleteMany({ where: { harness, expiresAt: { lte: now } } });
      if (lease.kind !== 'judge') {
        const separate = lease.kind === 'analysis' || lease.kind === 'question';
        const live = await tx.subscriptionLease.count({
          where: {
            harness,
            kind: separate ? lease.kind : { notIn: ['analysis', 'judge', 'question'] },
          },
        });
        const standard = lease.kind === 'analysis' ? row.max_analysis : row.max_concurrent;
        if (live >= (lease.kind === 'question' ? row.max_questions : standard)) return null;
      }
      const created = await tx.subscriptionLease.create({
        data: {
          harness,
          kind: lease.kind,
          holder: lease.holder,
          acquiredAt: now,
          expiresAt: new Date(now.getTime() + lease.ttlMs),
        },
      });
      return leaseOf(created);
    });
  }

  async renewLease(id: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const renewed = await this.prisma.subscriptionLease.updateMany({
      where: { id, expiresAt: { gt: now } },
      data: { expiresAt: new Date(now.getTime() + ttlMs) },
    });
    return renewed.count > 0;
  }

  async releaseLease(id: string): Promise<void> {
    await this.prisma.subscriptionLease.deleteMany({ where: { id } });
  }

  async clearLeases(harness: HarnessId): Promise<void> {
    await this.prisma.subscriptionLease.deleteMany({ where: { harness } });
  }

  // The leases a view lists: the ones not yet expired, oldest first.
  private liveLeases() {
    return {
      leases: {
        where: { expiresAt: { gt: new Date() } },
        orderBy: { acquiredAt: 'asc' as const },
      },
    };
  }
}
