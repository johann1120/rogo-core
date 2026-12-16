// A session a feature owns (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4b): the fake tracker mirrors the Prisma one — the owner in place of
// an activity record, and a change request's session written as it always was.
// The Prisma tracker's twin of this is test/e2e/agent-execution/trace-owner-checks.e2e.spec.ts.

import { describe, expect, it } from 'vitest';

import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

describe('FakeSessionTracker — the run owner', () => {
  it("starts a feature's session under its owner, with no activity record", async () => {
    const store = createInMemoryStore();
    const owner = featureOwner('cr-intake', 'intake-1', 'customer-1');
    const { id } = await new FakeSessionTracker(store).startSession({ agentId: 'agent-1', owner });

    expect(store.agentSessions.get(id)).toMatchObject({
      activityRecordId: null,
      owner,
      agentId: 'agent-1',
      status: 'active',
    });
  });

  it("starts a change request's session exactly as before: its activity, no owner", async () => {
    const store = createInMemoryStore();
    const { id } = await new FakeSessionTracker(store).startSession({
      agentId: 'agent-1',
      activityRecordId: 'record-1',
    });

    const row = store.agentSessions.get(id);
    expect(row?.activityRecordId).toBe('record-1');
    expect(row && 'owner' in row).toBe(false);
  });

  // CR-17 (D4): a feature's hosted or headless run opens its row with the run's auth mode and
  // ends it with the cached count its usage reported, as a change request's run does.
  it("a feature run's row carries the run's auth mode and cached count", async () => {
    const store = createInMemoryStore();
    const tracker = new FakeSessionTracker(store);
    const { id } = await tracker.startSession({
      agentId: 'agent-1',
      owner: featureOwner('cr-intake', 'intake-1', 'customer-1'),
      authMode: 'subscription',
    });
    expect(store.agentSessions.get(id)).toMatchObject({
      authMode: 'subscription',
      tokensCachedInput: null,
    });
    await tracker.endSession(id, {
      status: 'success',
      durationMs: 5,
      tokenUsage: { inputTokens: 900, outputTokens: 30, totalTokens: 930, cachedInputTokens: 800 },
      estimatedCost: 0.8,
      model: 'claude-sonnet-5-5',
      errorMessage: null,
    });
    expect(store.agentSessions.get(id)).toMatchObject({
      authMode: 'subscription',
      tokensCachedInput: 800,
      apiCostUsd: 0.8,
      owner: { feature: 'cr-intake', id: 'intake-1' },
    });
  });

  it('a feature run with no recorded auth mode or cache keeps both NULL', async () => {
    const store = createInMemoryStore();
    const tracker = new FakeSessionTracker(store);
    const { id } = await tracker.startSession({
      agentId: 'agent-1',
      owner: featureOwner('cr-intake', 'intake-2', 'customer-1'),
    });
    await tracker.endSession(id, {
      status: 'success',
      durationMs: 5,
      tokenUsage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
      estimatedCost: 0.0001,
      model: 'qwen/qwen3.8',
      errorMessage: null,
    });
    expect(store.agentSessions.get(id)).toMatchObject({ authMode: null, tokensCachedInput: null });
  });

  it('ends a feature session the way it ends any other', async () => {
    const store = createInMemoryStore();
    const tracker = new FakeSessionTracker(store);
    const { id } = await tracker.startSession({
      agentId: 'agent-1',
      owner: featureOwner('cr-intake', 'intake-1', 'customer-1'),
    });
    await tracker.endSession(id, {
      status: 'success',
      durationMs: 5,
      tokenUsage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
      estimatedCost: 0.0001,
      model: 'qwen/qwen3.8',
      errorMessage: null,
    });

    expect(store.agentSessions.get(id)).toMatchObject({
      status: 'success',
      tokensInput: 10,
      apiCostUsd: 0.0001,
      owner: { feature: 'cr-intake', id: 'intake-1' },
    });
  });
});
