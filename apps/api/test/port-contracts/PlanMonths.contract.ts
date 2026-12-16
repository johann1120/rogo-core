// The IPlanMonths port CONTRACT (tokens-and-cost-everywhere 6.3): a plan's month, one row per
// subscription and model over the sessions stamped with a subscription, each session once, in the
// month its own start falls in. Run against the fake (`PlanMonths.fake.spec.ts`, in `pnpm check`),
// which adds sessions up through `sessionCostOf`, and against the published view on the e2e
// database (`test/e2e/models/plan-month.contract.e2e.spec.ts`), so the view's SQL and the TS rule
// answer the same.
//
// The cases the plan names: a redo (two sessions of one step, both counted), a month boundary, an
// unfinished run, a failover across plans, an unstamped (old) session, and a missing and a zero
// price.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { IPlanMonths } from '../../src/models/core/ports/PlanMonths.port.js';

// One session as a spec seeds it.
export interface SeedSession {
  readonly subscriptionId: string | null;
  readonly startedAt: Date;
  readonly status?: 'active' | 'success' | 'failed';
  readonly model: string;
  readonly apiCostUsd: number | null;
  readonly tokensInput: number;
  readonly tokensOutput: number;
  readonly tokensCachedInput: number | null;
  // Its model requests' costs and cached counts.
  readonly requests?: readonly { costUsd: number | null; tokensCachedInput: number }[];
}

export interface PlanMonthsContractHarness {
  port: IPlanMonths;
  // Subscriptions the contract may stamp sessions with: unique to this run, so a real database's
  // other rows never land in its months.
  readonly plans: readonly [string, string];
  seedSession(session: SeedSession): Promise<void>;
  setPrice(subscriptionId: string, usd: number | null): Promise<void>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

const at = (iso: string): Date => new Date(iso);

export function describePlanMonthsContract(
  name: string,
  factory: () => Promise<PlanMonthsContractHarness>,
): void {
  describe(`IPlanMonths contract — ${name}`, () => {
    let h: PlanMonthsContractHarness;
    let A: string;
    let B: string;

    beforeAll(async () => {
      h = await factory();
      [A, B] = h.plans;
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    const mine = async (month: string) =>
      (await h.port.readMonth(month)).filter(
        (r) => r.subscriptionId === A || r.subscriptionId === B,
      );

    it('adds a month’s sessions once each by their own start; a redo’s two sessions both count', async () => {
      await h.setPrice(A, 200);
      // A step and its redo: two sessions, both spent, both counted.
      for (const cost of [0.4, 0.6]) {
        await h.seedSession({
          subscriptionId: A,
          startedAt: at('2026-11-10T10:00:00.000Z'),
          status: 'success',
          model: 'claude-opus-5-5',
          apiCostUsd: cost,
          tokensInput: 1000,
          tokensOutput: 100,
          tokensCachedInput: 600,
        });
      }
      // Started in October a minute before midnight UTC: October's, even if it ended in November.
      await h.seedSession({
        subscriptionId: A,
        startedAt: at('2026-10-31T23:59:00.000Z'),
        status: 'success',
        model: 'claude-opus-5-5',
        apiCostUsd: 5,
        tokensInput: 9000,
        tokensOutput: 900,
        tokensCachedInput: 0,
      });
      const november = await mine('2026-11');
      expect(november).toEqual([
        {
          month: '2026-11',
          subscriptionId: A,
          model: 'claude-opus-5-5',
          planPriceUsdMonthly: 200,
          sessions: 2,
          runningSessions: 0,
          unpricedSessions: 0,
          estimatedUsd: 1,
          unpricedKnownUsd: 0,
          tokensIn: 2000,
          tokensOut: 200,
          tokensCached: 1200,
          cacheKnownTokensIn: 2000,
          cacheUnknownSessions: 0,
          pricedTokensIn: 2000,
          pricedTokensOut: 200,
        },
      ]);
      const october = await mine('2026-10');
      expect(october).toHaveLength(1);
      // A measured zero cache is 0, known.
      expect(october[0]).toMatchObject({
        estimatedUsd: 5,
        tokensCached: 0,
        cacheKnownTokensIn: 9000,
      });
    });

    it('counts an unfinished and an unpriced session, the latter with its priced requests as known', async () => {
      await h.seedSession({
        subscriptionId: A,
        startedAt: at('2026-11-12T08:00:00.000Z'),
        status: 'active',
        model: 'gpt-6.1-sol',
        apiCostUsd: null,
        tokensInput: 500,
        tokensOutput: 50,
        tokensCachedInput: null,
        requests: [
          { costUsd: 0.02, tokensCachedInput: 100 },
          { costUsd: null, tokensCachedInput: 200 },
        ],
      });
      const [row] = await mine('2026-11');
      expect(row).toMatchObject({
        model: 'gpt-6.1-sol',
        sessions: 1,
        runningSessions: 1,
        unpricedSessions: 1,
        estimatedUsd: 0,
        unpricedKnownUsd: 0.02,
        tokensIn: 500,
        // Its own count unknown: its requests' sum stands in.
        tokensCached: 300,
        cacheKnownTokensIn: 500,
        cacheUnknownSessions: 0,
        // An unpriced session's tokens are in no $-per-1M denominator.
        pricedTokensIn: 0,
        pricedTokensOut: 0,
      });
    });

    it('a failover across plans counts each attempt on its own plan; an unstamped session on none', async () => {
      await h.setPrice(A, 200);
      await h.setPrice(B, 0);
      // The failed-over attempt on plan A, the run that finished on plan B.
      await h.seedSession({
        subscriptionId: A,
        startedAt: at('2026-11-20T09:00:00.000Z'),
        status: 'failed',
        model: 'claude-opus-5-5',
        apiCostUsd: 0.1,
        tokensInput: 100,
        tokensOutput: 10,
        tokensCachedInput: null,
      });
      await h.seedSession({
        subscriptionId: B,
        startedAt: at('2026-11-20T09:05:00.000Z'),
        status: 'success',
        model: 'gpt-6.1-sol',
        apiCostUsd: 0.3,
        tokensInput: 300,
        tokensOutput: 30,
        tokensCachedInput: 150,
      });
      // An old row, never stamped: in no plan.
      await h.seedSession({
        subscriptionId: null,
        startedAt: at('2026-11-20T09:10:00.000Z'),
        status: 'success',
        model: 'gpt-6.1-sol',
        apiCostUsd: 9,
        tokensInput: 1,
        tokensOutput: 1,
        tokensCachedInput: null,
      });
      const rows = await mine('2026-11');
      expect(
        rows.map((r) => [r.subscriptionId, r.model, r.estimatedUsd, r.planPriceUsdMonthly]),
      ).toEqual([
        [A, 'claude-opus-5-5', 0.1, 200],
        [B, 'gpt-6.1-sol', 0.3, 0],
      ]);
      // A cache nobody reported is unknown, never 0.
      expect(rows[0]).toMatchObject({
        cacheUnknownSessions: 1,
        cacheKnownTokensIn: 0,
        tokensCached: 0,
      });
    });

    it('a plan with no price set reads null; a month with nothing is empty', async () => {
      await h.setPrice(A, null);
      await h.seedSession({
        subscriptionId: A,
        startedAt: at('2026-09-05T00:00:00.000Z'),
        status: 'success',
        model: 'claude-opus-5-5',
        apiCostUsd: 0.5,
        tokensInput: 10,
        tokensOutput: 1,
        tokensCachedInput: 0,
      });
      expect(await mine('2026-09')).toMatchObject([{ planPriceUsdMonthly: null }]);
      expect(await mine('2026-08')).toEqual([]);
    });
  });
}
