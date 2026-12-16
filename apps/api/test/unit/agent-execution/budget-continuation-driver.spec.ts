/* eslint-disable @typescript-eslint/require-await -- Async port fakes keep thrown errors as rejected promises. */
import { expect, it, vi } from 'vitest';
import { seatSessionKey } from '../../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import { FollowUpConversation } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/follow-up-conversation.js';
import { HeadlessSessionDriver } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { LeaseLostInterruptedError } from '../../../src/change-requests/core/domain/cancellation.js';
import { getLogger } from '../../../src/logger.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

function fixture() {
  const leases = new InMemorySessionLeaseStore();
  const anchors = new InMemoryHostedSessionStore(() => leases);
  const driver = new HeadlessSessionDriver({
    anchors: () => anchors,
    leases: () => leases,
    logger: getLogger(),
    // A thrown anchor write is retried with backoff (cr-diagnosis-finds-the-cause 1b.2): no sleep here.
    sleep: () => Promise.resolve(),
  });
  const drive = {
    seat: {
      changeRequestId: 'cr',
      stepId: 'physical--developer',
      phaseId: null,
      cycle: 1,
      activityType: 'developer',
      member: null,
    },
    agentId: 'agent',
    harness: 'claude_code' as const,
    activityRecordId: 'rec',
    continuation: { message: 'static carry-on', freshSection: 'static fresh' },
  };
  const runner = new FakeClaudeCodeRunner();
  const params = { prompt: 'initial', cwd: '/w', model: 'model', authMode: 'none' as const };
  return { leases, anchors, driver, drive, runner, params, key: seatSessionKey(drive.seat) };
}
it('each approved segment acquires a fresh lease and resumes the same provider ID with its own brief', async () => {
  const f = fixture();
  const running = f.driver.runner(f.runner, f.drive);
  await running.run({ ...f.params, sessionEndReason: async () => 'budget_continuation' });
  expect(f.anchors.rows.get(f.key)).toMatchObject({
    endReason: 'budget_continuation',
    providerSessionId: 'fake-session',
  });
  const firstEpoch = (await f.leases.read(f.key))?.epoch;
  await running.run({
    ...f.params,
    continuationBrief: { message: 'segment two', freshSection: 'fresh segment two' },
  });
  expect(f.runner.calls[1]).toMatchObject({ resume: 'fake-session', prompt: 'segment two' });
  expect((await f.leases.read(f.key))?.epoch).toBe((firstEpoch ?? 0) + 1);
  expect(f.anchors.rows.get(f.key)).toMatchObject({
    endReason: 'delivered',
    providerSessionId: null,
  });
});
it('a refused session tuple starts fresh with the same approved segment brief', async () => {
  const f = fixture();
  const running = f.driver.runner(f.runner, f.drive);
  await running.run({ ...f.params, sessionEndReason: async () => 'budget_continuation' });
  await running.run({
    ...f.params,
    model: 'changed',
    continuationBrief: {
      message: 'resumed segment two',
      freshSection: 'fresh approved segment two',
    },
  });
  expect(f.runner.calls[1]?.resume).toBeUndefined();
  expect(f.runner.calls[1]?.prompt).toContain('fresh approved segment two');
  expect(f.runner.calls[1]?.prompt).not.toContain('static fresh');
});
it.each([
  'fenced',
  'unavailable',
] as const)('a %s required continuation anchor write fails closed', async (failure) => {
  const f = fixture();
  const write = f.anchors.writeAnchor.bind(f.anchors);
  vi.spyOn(f.anchors, 'writeAnchor').mockImplementation(async (key, epoch, patch) => {
    if (patch.endReason === 'budget_continuation') {
      if (failure === 'unavailable') throw new Error('database unavailable');
      return false;
    }
    return write(key, epoch, patch);
  });
  await expect(
    f.driver
      .runner(f.runner, f.drive)
      .run({ ...f.params, sessionEndReason: async () => 'budget_continuation' }),
  ).rejects.toBeInstanceOf(LeaseLostInterruptedError);
  expect(f.runner.calls).toHaveLength(1);
});
it('exact-session recovery cannot close a newer attempt sharing the activity record and is idempotent', async () => {
  const store = createInMemoryStore();
  const sessions = new FakeSessionTracker(store);
  const old = await sessions.startSession({ activityRecordId: 'rec', agentId: 'agent' });
  const current = await sessions.startSession({ activityRecordId: 'rec', agentId: 'agent' });
  const spend = {
    usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
    knownCostUsd: 0.2,
    segments: [{ segment: 1 }],
  };
  expect(await sessions.repairContinuationSession(old.id, 'wrong-record', spend)).toBe(false);
  expect(await sessions.repairContinuationSession(old.id, 'rec', spend)).toBe(true);
  expect(await sessions.repairContinuationSession(old.id, 'rec', spend)).toBe(false);
  expect(store.agentSessions.get(current.id)?.status).toBe('active');
  expect(store.agentSessions.get(old.id)).toMatchObject({
    status: 'failed',
    tokensInput: 5,
    apiCostUsd: null,
    metadata: { continuationRecovery: { complete: false, knownCostUsd: 0.2 } },
  });
});

it('suffix cleanup validates its preparation guard under the lease and cannot clear a newer anchor on refusal', async () => {
  const f = fixture();
  await f.driver
    .runner(f.runner, f.drive)
    .run({ ...f.params, sessionEndReason: () => Promise.resolve('budget_continuation') });
  const guard = vi.fn(async () => {
    expect((await f.leases.read(f.key))?.releasedAt).toBeNull();
    throw new Error('preparation is superseded');
  });
  await expect(f.driver.clearSteps('cr', ['physical'], guard)).rejects.toThrow('superseded');
  expect(guard).toHaveBeenCalledOnce();
  expect(f.anchors.rows.get(f.key)?.providerSessionId).toBe('fake-session');
  expect((await f.leases.read(f.key))?.releasedAt).not.toBeNull();
});

it('a budget nudge finished after its turn ended acknowledges dropped and is never counted as sent', async () => {
  let offer!: (value: string) => void;
  const pending = new Promise<string>((resolve) => {
    offer = resolve;
  });
  let observed!: () => void;
  const acknowledged = new Promise<void>((resolve) => {
    observed = resolve;
  });
  const dispositions: string[] = [];
  const conversation = new FollowUpConversation(
    {
      prompt: 'go',
      cwd: '/w',
      model: 'm',
      authMode: 'none',
      softMaxTurns: 0,
      onTurnEnd: (snapshot) =>
        snapshot.trigger === 'turn_budget' ? pending : Promise.resolve(null),
      onFollowUpDisposition: (_snapshot, disposition) => {
        dispositions.push(disposition);
        observed();
        return Promise.resolve();
      },
    },
    { sessionId: 's', turns: [], modelTurns: 0, stopReason: 'end_turn', finalText: '' },
    (error) => {
      throw error;
    },
  );
  await conversation.after({ type: 'assistant' });
  await conversation.after({ type: 'result' });
  offer('too late');
  await acknowledged;
  expect(dispositions).toEqual(['dropped']);
  expect(conversation.followUps()).toBe(0);
});
