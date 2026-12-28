// The ISubscriptionStore port CONTRACT (_plans/subscription-fallback/design.md, D1, D8): rows are
// created with the defaults and never rewritten by `ensure`; settings, usage and cooldowns land as
// written; a lease is granted only below `maxConcurrent`, two acquirers at once get one slot, a
// crashed holder's lease expires on its own, a renewal keeps a live one and a released one frees
// its slot. Run against the fake in `pnpm check` (SubscriptionStore.fake.spec.ts) and against
// Prisma on the e2e database (test/e2e/models/subscription-store.contract.e2e.spec.ts).
//
// The harness ids are the contract's own, never a seeded subscription's: the e2e database holds
// the environment's real rows, and the contract must not touch them.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { HarnessId } from '../../src/agent-execution/core/domain/execution-profile.js';
import type { LeaseKind } from '../../src/models/core/domain/subscriptions/subscription.js';
import {
  type ISubscriptionStore,
  SubscriptionNotFoundError,
} from '../../src/models/core/ports/SubscriptionStore.port.js';

export interface SubscriptionStoreContractHarness {
  port: ISubscriptionStore;
  // A harness id no other run of the contract uses.
  harness(): HarnessId;
  // Waits out `ms` of the clock leases expire against.
  elapse(ms: number): Promise<void>;
  teardown?(): Promise<void>;
}

const TTL = 60_000;
// Long enough that a real database's round trips stay well inside it.
const SHORT_TTL = 300;

export function describeSubscriptionStoreContract(
  name: string,
  factory: () => Promise<SubscriptionStoreContractHarness>,
): void {
  describe(`ISubscriptionStore contract — ${name}`, () => {
    let h: SubscriptionStoreContractHarness;
    beforeAll(async () => {
      h = await factory();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('ensure creates the defaults once and never rewrites a row', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      expect(await h.port.get(harness)).toMatchObject({
        harness,
        enabled: true,
        maxConcurrent: 6,
        minPercentLeft: 10,
        maxAnalysis: 1,
        maxQuestions: 4,
        planPriceUsdMonthly: null,
        cooldown: null,
        usage: null,
        leases: [],
      });
      await h.port.updateSettings(harness, {
        maxConcurrent: 3,
        minPercentLeft: 25,
        enabled: false,
      });
      await h.port.ensure([harness]);
      expect(await h.port.get(harness)).toMatchObject({
        maxConcurrent: 3,
        minPercentLeft: 25,
        enabled: false,
      });
    });

    it('a harness with no row reads as none and refuses a settings change', async () => {
      const harness = h.harness();
      expect(await h.port.get(harness)).toBeNull();
      await expect(h.port.updateSettings(harness, { enabled: false })).rejects.toBeInstanceOf(
        SubscriptionNotFoundError,
      );
      expect(
        await h.port.acquireLease(harness, { kind: 'headless', holder: 'r', ttlMs: TTL }),
      ).toBeNull();
    });

    it('a patch changes only what it names; list carries the row', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      const updated = await h.port.updateSettings(harness, { minPercentLeft: 5 });
      expect(updated).toMatchObject({ enabled: true, maxConcurrent: 6, minPercentLeft: 5 });
      const listed = (await h.port.list()).find((s) => s.harness === harness);
      expect(listed).toMatchObject({ minPercentLeft: 5 });
    });

    // tokens-and-cost-everywhere 6.2: the plan's monthly price — set, kept, cleared, and a 0.
    it('a plan price is set to the cent, kept when a patch omits it, and cleared with null', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      expect(await h.port.updateSettings(harness, { planPriceUsdMonthly: 200 })).toMatchObject({
        planPriceUsdMonthly: 200,
      });
      expect(await h.port.updateSettings(harness, { planPriceUsdMonthly: 19.99 })).toMatchObject({
        planPriceUsdMonthly: 19.99,
      });
      // A patch that does not name it keeps it.
      expect(await h.port.updateSettings(harness, { maxConcurrent: 2 })).toMatchObject({
        planPriceUsdMonthly: 19.99,
      });
      // A 0 is stored as 0 (readers say "no price set").
      expect(await h.port.updateSettings(harness, { planPriceUsdMonthly: 0 })).toMatchObject({
        planPriceUsdMonthly: 0,
      });
      await h.port.updateSettings(harness, { planPriceUsdMonthly: null });
      await h.port.updateSettings(harness, { planPriceUsdMonthly: null });
      expect(await h.port.get(harness)).toMatchObject({ planPriceUsdMonthly: null });
    });

    it('usage and cooldowns land as written', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      const observedAt = new Date('2026-10-03T07:00:00.000Z');
      const resetsAt = new Date('2026-10-03T12:00:00.000Z');
      await h.port.recordUsage(harness, {
        windows: [
          { name: 'five_hour', usedPercent: 12, resetsAt },
          { name: 'seven_day_opus', usedPercent: 90, resetsAt: null, model: 'claude-opus-5-5' },
        ],
        source: 'rate_limit_event',
        observedAt,
        overage: false,
      });
      const until = new Date('2026-10-03T13:00:00.000Z');
      await h.port.setCooldown(harness, { until, reason: 'exhausted', model: 'claude-opus-5-5' });
      expect(await h.port.get(harness)).toMatchObject({
        usage: {
          windows: [
            { name: 'five_hour', usedPercent: 12, resetsAt },
            { name: 'seven_day_opus', usedPercent: 90, resetsAt: null, model: 'claude-opus-5-5' },
          ],
          source: 'rate_limit_event',
          observedAt,
          overage: false,
        },
        cooldown: { until, reason: 'exhausted', model: 'claude-opus-5-5' },
      });
      await h.port.setCooldown(harness, { until, reason: 'rate_limited' });
      expect((await h.port.get(harness))?.cooldown).toEqual({
        until,
        reason: 'rate_limited',
        model: null,
      });
      await h.port.clearCooldown(harness);
      expect((await h.port.get(harness))?.cooldown).toBeNull();
    });

    it('grants a lease only below maxConcurrent, of every kind, and a release frees it', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      await h.port.updateSettings(harness, { maxConcurrent: 3 });
      const kinds: LeaseKind[] = ['headless', 'text', 'usage_probe'];
      const held = [];
      for (const kind of kinds) {
        const lease = await h.port.acquireLease(harness, {
          kind,
          holder: `holder-${kind}`,
          ttlMs: TTL,
        });
        expect(lease).toMatchObject({ harness, kind, holder: `holder-${kind}` });
        held.push(lease);
      }
      expect(
        await h.port.acquireLease(harness, { kind: 'headless', holder: 'x', ttlMs: TTL }),
      ).toBeNull();
      expect((await h.port.get(harness))?.leases.map((l) => l.kind)).toEqual(kinds);
      const first = held[0];
      if (first == null) throw new Error('expected a lease');
      await h.port.releaseLease(first.id);
      expect(
        await h.port.acquireLease(harness, { kind: 'headless', holder: 'y', ttlMs: TTL }),
      ).not.toBeNull();
    });

    // run-analysis-service 6.7: an analysis is outside the slot count (operator decision).
    it('counts questions independently of steps and analyses', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      await h.port.updateSettings(harness, { maxConcurrent: 1, maxAnalysis: 1, maxQuestions: 1 });
      for (const kind of ['analysis', 'headless', 'question'] as const) {
        expect(
          await h.port.acquireLease(harness, { kind, holder: kind, ttlMs: TTL }),
        ).toMatchObject({ kind });
      }
      expect(
        await h.port.acquireLease(harness, { kind: 'question', holder: 'second', ttlMs: TTL }),
      ).toBeNull();
    });
    it("counts an analysis apart: it never takes a step's slot, and maxAnalysis caps it alone", async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      await h.port.updateSettings(harness, { maxConcurrent: 1 });
      const analysis = await h.port.acquireLease(harness, {
        kind: 'analysis',
        holder: 'an-1',
        ttlMs: TTL,
      });
      expect(analysis).toMatchObject({ kind: 'analysis' });
      // The step still gets the one slot maxConcurrent 1 gives.
      const step = await h.port.acquireLease(harness, {
        kind: 'headless',
        holder: 'step',
        ttlMs: TTL,
      });
      expect(step).not.toBeNull();
      expect(
        await h.port.acquireLease(harness, { kind: 'headless', holder: 'step-2', ttlMs: TTL }),
      ).toBeNull();
      // A second analysis waits on maxAnalysis 1, whatever the steps hold.
      expect(
        await h.port.acquireLease(harness, { kind: 'analysis', holder: 'an-2', ttlMs: TTL }),
      ).toBeNull();
      await h.port.updateSettings(harness, { maxAnalysis: 2 });
      expect(
        await h.port.acquireLease(harness, { kind: 'analysis', holder: 'an-2', ttlMs: TTL }),
      ).not.toBeNull();
      // Analyses switched off.
      await h.port.updateSettings(harness, { maxAnalysis: 0 });
      expect(
        await h.port.acquireLease(harness, { kind: 'analysis', holder: 'an-3', ttlMs: TTL }),
      ).toBeNull();
    });

    // The obligation judge is asked from inside a step that holds its slot: counted with the
    // steps, it would wait on its asker at maxConcurrent 1 (CR-9 on local, 2026-10-20).
    it('grants a judge whatever is held, and a judge takes no step or analysis slot', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      await h.port.updateSettings(harness, { maxConcurrent: 1, maxAnalysis: 1 });
      expect(
        await h.port.acquireLease(harness, { kind: 'headless', holder: 'step', ttlMs: TTL }),
      ).not.toBeNull();
      expect(
        await h.port.acquireLease(harness, { kind: 'analysis', holder: 'an', ttlMs: TTL }),
      ).not.toBeNull();
      const judge = await h.port.acquireLease(harness, {
        kind: 'judge',
        holder: 'judge-1',
        ttlMs: TTL,
      });
      expect(judge).toMatchObject({ kind: 'judge' });
      expect(
        await h.port.acquireLease(harness, { kind: 'judge', holder: 'judge-2', ttlMs: TTL }),
      ).not.toBeNull();
      // The judges free nothing up and use nothing up: the step and analysis slots stay full.
      expect(
        await h.port.acquireLease(harness, { kind: 'headless', holder: 'step-2', ttlMs: TTL }),
      ).toBeNull();
      expect(
        await h.port.acquireLease(harness, { kind: 'analysis', holder: 'an-2', ttlMs: TTL }),
      ).toBeNull();
    });

    it('two acquirers at once at maxConcurrent 1 get one slot between them', async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      await h.port.updateSettings(harness, { maxConcurrent: 1 });
      const both = await Promise.all([
        h.port.acquireLease(harness, { kind: 'headless', holder: 'a', ttlMs: TTL }),
        h.port.acquireLease(harness, { kind: 'headless', holder: 'b', ttlMs: TTL }),
      ]);
      expect(both.filter((lease) => lease !== null)).toHaveLength(1);
    });

    it("a crashed holder's lease expires; a renewed one does not; a gone one cannot be renewed", async () => {
      const harness = h.harness();
      await h.port.ensure([harness]);
      await h.port.updateSettings(harness, { maxConcurrent: 1 });
      const crashed = await h.port.acquireLease(harness, {
        kind: 'headless',
        holder: 'dead',
        ttlMs: SHORT_TTL,
      });
      expect(crashed).not.toBeNull();
      await h.elapse(SHORT_TTL * 2);
      const next = await h.port.acquireLease(harness, {
        kind: 'headless',
        holder: 'next',
        ttlMs: SHORT_TTL,
      });
      expect(next).not.toBeNull();
      if (next === null || crashed === null) return;
      expect(await h.port.renewLease(crashed.id, TTL)).toBe(false);
      expect(await h.port.renewLease(next.id, TTL)).toBe(true);
      await h.elapse(SHORT_TTL * 2);
      // Renewed past the short ttl: still held.
      expect(
        await h.port.acquireLease(harness, { kind: 'text', holder: 'z', ttlMs: TTL }),
      ).toBeNull();
      await h.port.clearLeases(harness);
      expect((await h.port.get(harness))?.leases).toEqual([]);
      expect(
        await h.port.acquireLease(harness, { kind: 'text', holder: 'z', ttlMs: TTL }),
      ).not.toBeNull();
    });
  });
}
