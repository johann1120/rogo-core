// The ISessionTracker port CONTRACT: one agent_sessions row per logical agent run, opened active
// and closed with what the run spent. Run once against the fake (in `pnpm check`,
// SessionTracker.fake.spec.ts) and once against PrismaSessionTracker on the e2e database (in
// `check:all`, test/e2e/agent-execution/session-tracker.contract.e2e.spec.ts).
//
// The money column is the reason this contract exists: tokens coalesce to 0 (P4-D11), the cost
// does NOT — `null` is "billed, amount not reported", `0` is "free", and a sub-micro-dollar charge
// must survive DECIMAL(14,10) (DECIMAL(10,6) floored one to 0.000000, the free/unpriced
// conflation the widening removed). Only the Prisma twin can show the column keeps it.
//
// The cached-input count and the auth mode (CR-17, D4) are the same kind of fact: NULL is "not
// reported / recorded before", never a measured 0 or a guessed route. The end write keys on the
// row's primary key; the interrupted-spend and continuation-repair writes are fenced on
// `status = active`, so a late one after the row closed changes nothing.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ISessionTracker } from '../../src/agent-execution/core/ports/SessionTracker.port.js';
import type { EndSessionParams } from '../../src/change-requests/core/domain/inputs.js';
import type { FeatureRunOwner } from '../../src/change-requests/core/domain/run-owner.js';

// The feature label of the owner-scoped sessions the contract opens; a harness's reset removes
// the rows under it and no others.
export const CONTRACT_OWNER_FEATURE = 'port-contract-session';

// A session row as the adapter's own storage holds it, the cost read back as a number.
export interface SessionView {
  status: string;
  tokensInput: number;
  tokensOutput: number;
  apiCostUsd: number | null;
  model: string | null;
  answeredModel: string | null;
  errorMessage: string | null;
  // How the harness run ended and its turn count (cr-diagnosis-finds-the-cause 2.1).
  stopReason: string | null;
  numTurns: number | null;
  // CR-17: the cached share of tokensInput and the link's auth mode, NULL when not recorded.
  tokensCachedInput: number | null;
  authMode: string | null;
  // tokens-and-cost-everywhere 6.1: the subscription its spend counts against, NULL when none.
  subscriptionId: string | null;
  startedAt: Date;
  ended: boolean;
}

export interface SessionTrackerContractHarness {
  port: ISessionTracker;
  // An activity record (and the agent) a session can be opened under.
  seedRecord(): Promise<{ activityRecordId: string; agentId: string }>;
  readSession(id: string): Promise<SessionView | null>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

const ENDED: Omit<EndSessionParams, 'tokenUsage' | 'estimatedCost' | 'model'> = {
  status: 'success',
  durationMs: 5,
  errorMessage: null,
};

// A feature's run owner under the contract's own label.
function owner(): FeatureRunOwner {
  return {
    kind: 'feature',
    feature: CONTRACT_OWNER_FEATURE,
    id: randomUUID(),
    customerId: randomUUID(),
  };
}

export function describeSessionTrackerContract(
  name: string,
  factory: () => Promise<SessionTrackerContractHarness>,
): void {
  describe(`ISessionTracker contract — ${name}`, () => {
    let h: SessionTrackerContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    async function opened(): Promise<{ id: string; activityRecordId: string }> {
      const seeded = await h.seedRecord();
      const { id } = await h.port.startSession(seeded);
      return { id, activityRecordId: seeded.activityRecordId };
    }

    it('startSession opens an active row: nothing spent, nothing priced, not ended', async () => {
      const { id } = await opened();
      await expect(h.readSession(id)).resolves.toEqual({
        status: 'active',
        tokensInput: 0,
        tokensOutput: 0,
        apiCostUsd: null,
        model: null,
        answeredModel: null,
        errorMessage: null,
        stopReason: null,
        numTurns: null,
        tokensCachedInput: null,
        authMode: null,
        subscriptionId: null,
        startedAt: expect.any(Date) as Date,
        ended: false,
      });
    });

    // tokens-and-cost-everywhere 6.1: the session's subscription, from the chosen link.
    it('startSession writes the subscription an opener knows, and a start time it gives', async () => {
      const seeded = await h.seedRecord();
      const began = new Date('2026-10-31T23:59:00.000Z');
      const { id: known } = await h.port.startSession({
        ...seeded,
        authMode: 'subscription',
        subscriptionId: 'codex',
      });
      const { id: feature } = await h.port.startSession({
        agentId: seeded.agentId,
        owner: owner(),
        authMode: 'subscription',
        subscriptionId: 'claude_code',
        startedAt: began,
      });
      const { id: absent } = await h.port.startSession({ ...seeded, authMode: 'subscription' });
      await expect(h.readSession(known)).resolves.toMatchObject({ subscriptionId: 'codex' });
      await expect(h.readSession(feature)).resolves.toMatchObject({
        subscriptionId: 'claude_code',
        startedAt: began,
      });
      await expect(h.readSession(absent)).resolves.toMatchObject({ subscriptionId: null });
    });

    it('stampSubscription stamps, re-stamps and clears an active row, and never its spend', async () => {
      const { id } = await opened();
      const { id: sibling } = await opened();
      await expect(h.port.stampSubscription(id, 'claude_code')).resolves.toBe(true);
      // A failover moves it to the next link's plan; repeating a stamp changes nothing.
      await expect(h.port.stampSubscription(id, 'codex')).resolves.toBe(true);
      await expect(h.port.stampSubscription(id, 'codex')).resolves.toBe(true);
      await expect(h.readSession(id)).resolves.toMatchObject({
        subscriptionId: 'codex',
        status: 'active',
        tokensInput: 0,
        apiCostUsd: null,
      });
      // A key-route link clears it.
      await expect(h.port.stampSubscription(id, null)).resolves.toBe(true);
      await expect(h.readSession(id)).resolves.toMatchObject({ subscriptionId: null });
      await expect(h.readSession(sibling)).resolves.toMatchObject({ subscriptionId: null });
    });

    it('stampSubscription leaves an ended row alone; end, interrupt and repair keep the stamp', async () => {
      const { id: ended } = await opened();
      await h.port.stampSubscription(ended, 'codex');
      await h.port.endSession(ended, {
        ...ENDED,
        tokenUsage: null,
        estimatedCost: 0.2,
        model: 'm',
      });
      await expect(h.readSession(ended)).resolves.toMatchObject({
        subscriptionId: 'codex',
        ended: true,
      });
      await expect(h.port.stampSubscription(ended, 'claude_code')).resolves.toBe(false);
      await expect(h.readSession(ended)).resolves.toMatchObject({ subscriptionId: 'codex' });
      await expect(h.port.stampSubscription(randomUUID(), 'codex')).resolves.toBe(false);

      const fileSpend = h.port.fileInterruptedSpend?.bind(h.port);
      if (fileSpend === undefined) throw new Error(`${name} does not file an interrupted spend`);
      const dead = await opened();
      await h.port.stampSubscription(dead.id, 'claude_code');
      await fileSpend(dead.activityRecordId, {
        usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 },
        errorMessage: 'the drive died',
      });
      await expect(h.readSession(dead.id)).resolves.toMatchObject({
        subscriptionId: 'claude_code',
        status: 'failed',
      });

      const repair = h.port.repairContinuationSession?.bind(h.port);
      if (repair === undefined) throw new Error(`${name} does not repair continuations`);
      const cut = await opened();
      await h.port.stampSubscription(cut.id, 'codex');
      await repair(cut.id, cut.activityRecordId, { usage: null, knownCostUsd: null, segments: [] });
      await expect(h.readSession(cut.id)).resolves.toMatchObject({
        subscriptionId: 'codex',
        status: 'failed',
      });
    });

    it('startSession records the auth mode on both ownership arms; absent and null file NULL', async () => {
      const seeded = await h.seedRecord();
      const { id: activity } = await h.port.startSession({ ...seeded, authMode: 'subscription' });
      const { id: feature } = await h.port.startSession({
        agentId: seeded.agentId,
        owner: owner(),
        authMode: 'api_key',
      });
      const { id: none } = await h.port.startSession({ ...seeded, authMode: 'none' });
      const { id: nulled } = await h.port.startSession({ ...seeded, authMode: null });
      const { id: absent } = await h.port.startSession({ agentId: seeded.agentId, owner: owner() });
      await expect(h.readSession(activity)).resolves.toMatchObject({ authMode: 'subscription' });
      await expect(h.readSession(feature)).resolves.toMatchObject({ authMode: 'api_key' });
      await expect(h.readSession(none)).resolves.toMatchObject({ authMode: 'none' });
      await expect(h.readSession(nulled)).resolves.toMatchObject({ authMode: null });
      await expect(h.readSession(absent)).resolves.toMatchObject({
        authMode: null,
        tokensCachedInput: null,
      });
    });

    it('endSession files the cached count: absent stays NULL, 0 stays 0, a count is kept', async () => {
      const cases = [
        { usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 }, cached: null },
        {
          usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11, cachedInputTokens: 0 },
          cached: 0,
        },
        {
          usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11, cachedInputTokens: 7 },
          cached: 7,
        },
        { usage: null, cached: null },
      ];
      for (const { usage, cached } of cases) {
        const seeded = await h.seedRecord();
        const { id } = await h.port.startSession({ ...seeded, authMode: 'subscription' });
        await h.port.endSession(id, {
          ...ENDED,
          tokenUsage: usage,
          estimatedCost: 0.8,
          model: 'm',
        });
        // The end leaves the route the row opened with.
        await expect(h.readSession(id)).resolves.toMatchObject({
          tokensCachedInput: cached,
          authMode: 'subscription',
          ended: true,
        });
      }
    });

    it('endSession updates its own row only; a late end of one attempt never touches the retry', async () => {
      const seeded = await h.seedRecord();
      const { id: first } = await h.port.startSession({ ...seeded, authMode: 'api_key' });
      const { id: retry } = await h.port.startSession({ ...seeded, authMode: 'api_key' });
      await h.port.endSession(first, {
        ...ENDED,
        status: 'failed',
        tokenUsage: { inputTokens: 50, outputTokens: 5, totalTokens: 55, cachedInputTokens: 20 },
        estimatedCost: 0.1,
        model: 'm',
      });
      await expect(h.readSession(first)).resolves.toMatchObject({
        status: 'failed',
        tokensCachedInput: 20,
      });
      await expect(h.readSession(retry)).resolves.toMatchObject({
        status: 'active',
        tokensInput: 0,
        tokensCachedInput: null,
        ended: false,
      });
    });

    it('continuation repair files the cached count under its active fence, once', async () => {
      const repair = h.port.repairContinuationSession?.bind(h.port);
      if (repair === undefined) throw new Error(`${name} does not repair continuations`);
      const seeded = await h.seedRecord();
      const { id } = await h.port.startSession({ ...seeded, authMode: 'subscription' });
      const { id: sibling } = await h.port.startSession({ ...seeded, authMode: 'subscription' });
      const spend = {
        usage: { inputTokens: 900, outputTokens: 30, totalTokens: 930, cachedInputTokens: 600 },
        knownCostUsd: 0.4,
        segments: [{ n: 1 }],
      };
      await expect(repair(id, seeded.activityRecordId, spend)).resolves.toBe(true);
      await expect(h.readSession(id)).resolves.toMatchObject({
        status: 'failed',
        tokensInput: 900,
        tokensCachedInput: 600,
        authMode: 'subscription',
        ended: true,
      });
      // A repeated repair matches no active row and changes nothing.
      await expect(
        repair(id, seeded.activityRecordId, {
          ...spend,
          usage: { ...spend.usage, cachedInputTokens: 1 },
        }),
      ).resolves.toBe(false);
      await expect(h.readSession(id)).resolves.toMatchObject({ tokensCachedInput: 600 });
      // Another session of the same record is untouched.
      await expect(h.readSession(sibling)).resolves.toMatchObject({
        status: 'active',
        tokensCachedInput: null,
      });
      // A repair whose usage reports no cache files NULL, not 0.
      await expect(
        repair(sibling, seeded.activityRecordId, {
          ...spend,
          usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 },
        }),
      ).resolves.toBe(true);
      await expect(h.readSession(sibling)).resolves.toMatchObject({ tokensCachedInput: null });
    });

    it('a late repair or interrupted spend after the row ended matches nothing', async () => {
      const repair = h.port.repairContinuationSession?.bind(h.port);
      const fileSpend = h.port.fileInterruptedSpend?.bind(h.port);
      if (repair === undefined || fileSpend === undefined) {
        throw new Error(`${name} does not repair or file interrupted spend`);
      }
      const seeded = await h.seedRecord();
      const { id } = await h.port.startSession({ ...seeded, authMode: 'api_key' });
      await h.port.endSession(id, {
        ...ENDED,
        tokenUsage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 4 },
        estimatedCost: 0.2,
        model: 'm',
      });
      const late = { inputTokens: 99, outputTokens: 9, totalTokens: 108, cachedInputTokens: 50 };
      await expect(
        repair(id, seeded.activityRecordId, { usage: late, knownCostUsd: null, segments: [] }),
      ).resolves.toBe(false);
      await expect(
        fileSpend(seeded.activityRecordId, { usage: late, errorMessage: 'late' }),
      ).resolves.toBe(0);
      await expect(h.readSession(id)).resolves.toMatchObject({
        status: 'success',
        tokensInput: 10,
        tokensCachedInput: 4,
        authMode: 'api_key',
      });
    });

    it('endSession with null usage coalesces tokens to zero, and leaves the cost NULL', async () => {
      const { id } = await opened();
      await h.port.endSession(id, {
        ...ENDED,
        tokenUsage: null,
        estimatedCost: null,
        model: null,
      });
      const row = await h.readSession(id);
      expect(row).toMatchObject({ tokensInput: 0, tokensOutput: 0, ended: true });
      // `null` says the run was not priced, which a `0` would misreport as free.
      expect(row?.apiCostUsd).toBeNull();
    });

    it('a sub-micro-dollar charge survives the column, with the model that answered', async () => {
      const { id } = await opened();
      await h.port.endSession(id, {
        ...ENDED,
        tokenUsage: { inputTokens: 63, outputTokens: 5, totalTokens: 68 },
        estimatedCost: 0.000_011_8,
        model: '@preset/rogo-qwen3-8-flash',
        answeredModel: 'qwen/qwen3-8b',
      });
      const row = await h.readSession(id);
      expect(row?.apiCostUsd).not.toBeNull();
      expect(row?.apiCostUsd).toBeCloseTo(0.000_011_8, 10);
      expect(row).toMatchObject({
        model: '@preset/rogo-qwen3-8-flash',
        answeredModel: 'qwen/qwen3-8b',
      });
    });

    it('0 stays a real zero — free is not the same fact as unpriced', async () => {
      const { id } = await opened();
      await h.port.endSession(id, {
        ...ENDED,
        tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        estimatedCost: 0,
        model: 'qwen3.8:27b',
      });
      const row = await h.readSession(id);
      expect(row?.apiCostUsd).toBe(0);
    });

    it('endSession writes populated usage, status and error verbatim', async () => {
      const { id } = await opened();
      await h.port.endSession(id, {
        status: 'failed',
        durationMs: 5,
        tokenUsage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        estimatedCost: 0.123_456,
        model: 'claude-opus-4-7',
        errorMessage: 'the model went away',
      });
      const row = await h.readSession(id);
      expect(row).toMatchObject({
        status: 'failed',
        tokensInput: 10,
        tokensOutput: 20,
        model: 'claude-opus-4-7',
        errorMessage: 'the model went away',
        ended: true,
      });
      expect(row?.apiCostUsd).toBeCloseTo(0.123_456, 10);
    });

    // cr-diagnosis-finds-the-cause 2.1: how the run ended is a column, not a guess from its turns.
    it("endSession files the run's stop reason and turn count; absent leaves both NULL", async () => {
      const { id } = await opened();
      await h.port.endSession(id, {
        ...ENDED,
        tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        estimatedCost: 3.7,
        model: 'claude-opus-4-7',
        stopReason: 'end_turn',
        numTurns: 61,
      });
      await expect(h.readSession(id)).resolves.toMatchObject({
        stopReason: 'end_turn',
        numTurns: 61,
      });

      const { id: unknown } = await opened();
      await h.port.endSession(unknown, {
        ...ENDED,
        tokenUsage: null,
        estimatedCost: 0,
        model: null,
      });
      await expect(h.readSession(unknown)).resolves.toMatchObject({
        stopReason: null,
        numTurns: null,
      });
    });

    it("fileInterruptedSpend closes the record's active rows as failed, with what they spent", async () => {
      const { id: dead, activityRecordId } = await opened();
      const seeded = await h.seedRecord();
      const { id: elsewhere } = await h.port.startSession(seeded);
      const fileSpend = h.port.fileInterruptedSpend?.bind(h.port);
      if (fileSpend === undefined) throw new Error(`${name} does not file an interrupted spend`);

      const closed = await fileSpend(activityRecordId, {
        usage: { inputTokens: 700, outputTokens: 40, totalTokens: 740, cachedInputTokens: 500 },
        errorMessage: 'the drive died',
      });
      expect(closed).toBe(1);
      await expect(h.readSession(dead)).resolves.toMatchObject({
        status: 'failed',
        tokensInput: 700,
        tokensOutput: 40,
        tokensCachedInput: 500,
        // The route stays as the row opened (here: none recorded).
        authMode: null,
        errorMessage: 'the drive died',
        ended: true,
      });
      // Another record's session is not touched, and a row already closed is not closed twice.
      await expect(h.readSession(elsewhere)).resolves.toMatchObject({ status: 'active' });
      await expect(
        fileSpend(activityRecordId, {
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          errorMessage: 'again',
        }),
      ).resolves.toBe(0);
    });
  });
}
