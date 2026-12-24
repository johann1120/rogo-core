// A headless step's session across attempts (_plans/mvp-rework/01-session-resume.md, step 8;
// Decisions 1-3), on fakes: the headless agent with a seat on its context drives the seat's
// session through `HeadlessSessionDriver`, over the in-memory lease and anchor stores.
//
//   - attempt 1 aborted by a worker shutdown (`WorkerInterruptedError`) → the anchor is kept,
//     `interrupted`; attempt 2 of the same seat resumes it with the continuation prompt and the
//     agent's full caps
//   - a failed attempt, a cancelled one and a Redo each start the next attempt fresh
//   - an assignment changed between attempts (another model) starts fresh
//   - interrupted after Rogo's tools accepted the submission → `interrupted_submitted`, and the
//     next drive is told to submit the same deliverable again
//   - a lost lease refuses the submit: the submit handler never runs
//   - a run with no seat takes no lease

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  continuationPrompt,
  type SessionSeat,
  seatSessionKey,
} from '../../src/agent-execution/core/domain/session-anchor.js';
import type { SessionLeaseTimings } from '../../src/agent-execution/core/domain/session-lease.js';
import { InMemorySessionLeaseStore } from '../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import type { RunParams } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerHostedSessionStore,
  resetHostedSessionStore,
} from '../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import {
  registerSessionLeaseStore,
  SessionLeaseLostError,
} from '../../src/agent-execution/core/ports/SessionLease.port.js';
import { ClaudeCodeHeadlessAgent } from '../../src/agent-execution/infrastructure/agents/model-agent.js';
import { HeadlessSessionDriver } from '../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  ActivityCancelledError,
  isLeaseLostInterruption,
  LeaseLostInterruptedError,
  WorkerInterruptedError,
} from '../../src/change-requests/core/domain/cancellation.js';
import { roundSessionsFor } from '../../src/change-requests/infrastructure/agents/execution/round-sessions.js';
import { getLogger } from '../../src/logger.js';
import { FakeClaudeCodeRunner } from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakePromptResolver } from '../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeSessionTracker } from '../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const CR = '0c0c0c0c-0000-4000-8000-000000000001';
const SEAT: SessionSeat = {
  changeRequestId: CR,
  stepId: 'design--solution_architect',
  phaseId: null,
  cycle: 1,
  activityType: 'solution_architect',
  member: null,
};
const KEY = seatSessionKey(SEAT);

// Claude Code: the fake runner names its sessions as Claude's runner does.
const config: AgentConfig = agentConfigFromProfile('headless-claude-sonnet-5-5', {
  id: '00000000-0000-4000-8000-000000000011',
  name: 'designer',
  type: 'model',
});

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'solution_architect',
    activityRecordId: 'rec-1',
    changeRequestId: CR,
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'design--solution_architect/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: config,
    seat: SEAT,
    ...over,
  };
}

const round = (cycle: number): SessionSeat => ({ ...SEAT, cycle });

async function attempt(runner: FakeClaudeCodeRunner, cycle: number, recordId: string) {
  const seat = round(cycle);
  const rounds = await roundSessionsFor(seat);
  const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
  return await agent.execute(
    ctx({ seat, activityRecordId: recordId, ...(rounds !== undefined && { rounds }) }),
  );
}

// A run that works until it is aborted, then fails as a real runner does.
function untilAborted(params: RunParams): Promise<never> {
  return new Promise((_resolve, reject) => {
    const signal = params.signal;
    if (signal === undefined) {
      reject(new Error('no signal'));
      return;
    }
    if (signal.aborted) {
      reject(new ActivityCancelledError());
      return;
    }
    signal.addEventListener(
      'abort',
      () => {
        reject(new ActivityCancelledError());
      },
      { once: true },
    );
  });
}

// One attempt that works until it is aborted with `reason`.
async function interruptedAttempt(
  runner: FakeClaudeCodeRunner,
  reason: Error = new WorkerInterruptedError(),
): Promise<void> {
  const controller = new AbortController();
  runner.setHandler((params) => {
    setTimeout(() => {
      controller.abort(reason);
    }, 10);
    return untilAborted(params);
  });
  const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
  await expect(
    agent.execute(ctx({ activityRecordId: 'rec-1', signal: controller.signal })),
  ).rejects.toBeInstanceOf(ActivityCancelledError);
}

// A drive that died hard: it took the seat's lease, anchored its session under it, and never
// ended or renewed, so its lease ran out. The anchor is written while the lease is held, then the
// lease is expired: a 1 ms lease could run out before the fenced write (a GC pause, a loaded
// worker), which would then write nothing and leave the next drive no anchor to take over.
async function anchorDeadDrive(
  leases: InMemorySessionLeaseStore,
  anchors: InMemoryHostedSessionStore,
  write: Parameters<InMemoryHostedSessionStore['writeAnchor']>[2],
): Promise<void> {
  const grant = await leases.acquire(KEY, 'worker:dead-host:boot-0:run', 60_000);
  if (grant === null) throw new Error('no grant');
  if (!(await anchors.writeAnchor(KEY, grant.epoch, write))) {
    throw new Error('the dead drive’s anchor write was fenced out');
  }
  const row = leases.rows.get(KEY);
  if (row === undefined) throw new Error('no lease row');
  row.expiresAt = 0;
}

describe('a headless step’s session across attempts', () => {
  let anchors: InMemoryHostedSessionStore;
  let leases: InMemorySessionLeaseStore;
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
    leases = new InMemorySessionLeaseStore();
    registerSessionLeaseStore(leases);
    anchors = new InMemoryHostedSessionStore(() => leases);
    registerHostedSessionStore(anchors);
  });
  afterEach(() => {
    resetHostedSessionStore();
    resetAllPorts();
  });

  it('an interrupted attempt keeps the anchor; the next attempt of the seat resumes it, with full caps', async () => {
    const runner = new FakeClaudeCodeRunner();
    await interruptedAttempt(runner);
    expect(anchors.rows.get(KEY)).toMatchObject({
      providerSessionId: 'fake-session',
      endReason: 'interrupted',
      status: 'parked',
      driver: 'worker',
      activityRecordId: 'rec-1',
      seat: SEAT,
      changeRequestId: CR,
    });
    expect(leases.rows.get(KEY)?.releasedAt).not.toBeNull();

    runner.setHandler(() => ({ finalText: '# Design' }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
    const second = await agent.execute(ctx({ activityRecordId: 'rec-2' }));
    expect(second.status).toBe('success');

    const [first, resumed] = runner.calls;
    expect(resumed?.resume).toBe('fake-session');
    expect(resumed?.resumeLink).toEqual({ harness: config.harness, model: config.model });
    expect(resumed?.prompt).toBe(continuationPrompt('interrupted'));
    // Full limits again: the same caps as the first drive, nothing carried.
    expect(resumed?.maxTurns).toBe(first?.maxTurns);
    expect(resumed?.maxBudgetUsd).toBe(first?.maxBudgetUsd);
    // Delivered: the anchor is cleared, the next seat is a new key anyway.
    expect(anchors.rows.get(KEY)).toMatchObject({
      endReason: 'delivered',
      providerSessionId: null,
      activityRecordId: 'rec-2',
    });
  });

  // The record (step 11): the interruption and the resume, each a fact on the change request.
  it('says so on the record: session.interrupted (worker_shutdown), then session.resumed', async () => {
    const runner = new FakeClaudeCodeRunner();
    h.audit.clear();
    await interruptedAttempt(runner);
    runner.setHandler(() => ({ finalText: '# Design' }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
    await agent.execute(ctx({ activityRecordId: 'rec-2' }));

    const facts = h.audit.events.filter((e) => e.type.startsWith('session.'));
    const seat = {
      stepId: SEAT.stepId,
      phaseId: null,
      cycle: 1,
      activityType: 'solution_architect',
      member: null,
    };
    expect(facts).toEqual([
      {
        type: 'session.interrupted',
        subject: {
          changeRequestId: CR,
          activityRecordId: 'rec-1',
          activityType: 'solution_architect',
        },
        payload: {
          key: KEY,
          seat,
          cause: 'worker_shutdown',
          providerSessionId: 'fake-session',
          activityRecordId: 'rec-1',
          submitted: false,
          // What stopped the drive, in words (cr-diagnosis-finds-the-cause 1.5).
          reason: 'activity cancelled',
        },
      },
      {
        type: 'session.resumed',
        subject: {
          changeRequestId: CR,
          activityRecordId: 'rec-2',
          activityType: 'solution_architect',
        },
        payload: {
          key: KEY,
          seat,
          providerSessionId: 'fake-session',
          previousActivityRecordId: 'rec-1',
          harness: config.harness,
          model: config.model,
          fork: false,
          endReason: 'interrupted',
        },
      },
    ]);
  });

  it('a drive that died hard is said interrupted (heartbeat) by the next drive that takes its expired lease', async () => {
    // The dead drive: it took the lease, anchored its session, and never ended or renewed.
    await anchorDeadDrive(leases, anchors, {
      status: 'live',
      providerSessionId: 'fake-session',
      tuple: {
        agentId: '00000000-0000-4000-8000-000000000011',
        harness: config.harness,
        model: config.model,
        cwd: '/wt',
        lookOnly: false,
      },
      changeRequestId: CR,
      seat: SEAT,
      activityRecordId: 'rec-dead',
      driver: 'worker',
      endReason: null,
    });
    h.audit.clear();

    const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
    await agent.execute(ctx({ activityRecordId: 'rec-2' }));

    const facts = h.audit.events.filter((e) => e.type.startsWith('session.'));
    expect(facts.map((f) => f.type)).toEqual(['session.interrupted', 'session.resumed']);
    expect(facts[0]).toMatchObject({
      subject: { activityRecordId: 'rec-dead' },
      payload: {
        cause: 'heartbeat',
        providerSessionId: 'fake-session',
        activityRecordId: 'rec-dead',
      },
    });
    expect(runner.calls[0]?.resume).toBe('fake-session');
  });

  it('a failed attempt starts the next one fresh', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({
      finalText: 'partial',
      stopReason: 'max_turns',
    }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
    expect((await agent.execute(ctx())).status).toBe('failed');
    expect(anchors.rows.get(KEY)).toMatchObject({ endReason: 'failed', providerSessionId: null });

    runner.setHandler(() => ({ finalText: '# Design' }));
    await agent.execute(ctx({ activityRecordId: 'rec-2' }));
    expect(runner.calls[1]?.resume).toBeUndefined();
    expect(runner.calls[1]?.prompt).toBe(runner.calls[0]?.prompt);
  });

  it('a cancelled attempt starts the next one fresh', async () => {
    const runner = new FakeClaudeCodeRunner();
    await interruptedAttempt(runner, new Error('a person cancelled'));
    expect(anchors.rows.get(KEY)).toMatchObject({
      endReason: 'cancelled',
      providerSessionId: null,
    });

    runner.setHandler(() => ({ finalText: '# Design' }));
    await new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner).execute(
      ctx({ activityRecordId: 'rec-2' }),
    );
    expect(runner.calls[1]?.resume).toBeUndefined();
  });

  it('a scoped redo preserves earlier anchors and clears only its step seats under a new lease', async () => {
    const runner = new FakeClaudeCodeRunner();
    await interruptedAttempt(runner);
    const anchor = anchors.rows.get(KEY);
    if (anchor?.seat == null) throw new Error('missing seat');
    const earlierKey = 'step:earlier-anchor';
    anchors.rows.set(earlierKey, {
      ...structuredClone(anchor),
      key: earlierKey,
      seat: { ...anchor.seat, stepId: 'earlier--solution_architect' },
      providerSessionId: 'keep-earlier',
    });
    const driver = new HeadlessSessionDriver({
      anchors: () => anchors,
      leases: () => leases,
      logger: getLogger(),
    });
    const prefix = anchor.seat.stepId.slice(0, anchor.seat.stepId.indexOf('--'));
    expect(await driver.clearSteps(CR, [prefix])).toBe(1);
    expect(anchors.rows.get(KEY)?.providerSessionId).toBeNull();
    expect(anchors.rows.get(earlierKey)?.providerSessionId).toBe('keep-earlier');
    expect(leases.rows.has(earlierKey)).toBe(false);
  });

  it('a Redo clears the anchor under its own lease; the next attempt starts fresh', async () => {
    const runner = new FakeClaudeCodeRunner();
    await interruptedAttempt(runner);
    const driver = new HeadlessSessionDriver({
      anchors: () => anchors,
      leases: () => leases,
      logger: getLogger(),
    });
    const epoch = leases.rows.get(KEY)?.epoch ?? 0;
    expect(await driver.clearChangeRequest(CR)).toBe(1);
    expect(anchors.rows.get(KEY)).toMatchObject({
      providerSessionId: null,
      endReason: 'cancelled',
    });
    expect(leases.rows.get(KEY)?.epoch).toBe(epoch + 1);
    expect(leases.rows.get(KEY)?.releasedAt).not.toBeNull();

    runner.setHandler(() => ({ finalText: '# Design' }));
    await new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner).execute(
      ctx({ activityRecordId: 'rec-2' }),
    );
    expect(runner.calls[1]?.resume).toBeUndefined();
  });

  it('an assignment changed between attempts starts fresh', async () => {
    const runner = new FakeClaudeCodeRunner();
    await interruptedAttempt(runner);
    const other: AgentConfig = { ...config, model: 'claude-opus-5-5' };
    runner.setHandler(() => ({ finalText: '# Design' }));
    await new ClaudeCodeHeadlessAgent(other, new FakePromptResolver(), runner).execute(
      ctx({ activityRecordId: 'rec-2', agentConfig: other }),
    );
    expect(runner.calls[1]?.resume).toBeUndefined();
    expect(anchors.rows.get(KEY)?.tuple.model).toBe('claude-opus-5-5');
  });

  const freeze = (values: Record<string, string>): void => {
    h.frozenSettings.snapshots.set(CR, values);
  };

  describe('a role frozen to resume its session from round to round', () => {
    const NOW = new Date('2026-12-23T10:00:00.000Z');
    const record = (id: string, status: string): void => {
      h.store.activityRecords.set(id, {
        id,
        changeRequestId: CR,
        phaseId: null,
        activityType: 'solution_architect',
        agentId: null,
        status,
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: { activityType: 'solution_architect' },
        outputData: null,
        errorMessage: null,
        correlationId: 'corr-1',
        deliveredSha: null,
        startedAt: NOW,
        completedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      });
    };

    it('the doer frozen resume: round 2 carries round 1’s accepted session on, forked, on the full brief', async () => {
      freeze({ 'review-and-ship.sessions.architect.doer': 'resume' });
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      await attempt(runner, 1, 'rec-1');
      record('rec-1', 'success');
      expect(anchors.rows.get(KEY)).toMatchObject({
        providerSessionId: 'fake-session',
        endReason: 'delivered',
      });
      await attempt(runner, 2, 'rec-2');
      const [first, second] = runner.calls;
      expect(first?.resume).toBeUndefined();
      expect(second).toMatchObject({ resume: 'fake-session', forkSession: true });
      expect(second?.freshPrompt).toBe(first?.prompt);
      expect(second?.prompt.endsWith(first?.prompt ?? '?')).toBe(true);
      expect(second?.systemPromptAppend).toBe(first?.systemPromptAppend);
      expect(second?.maxTurns).toBe(first?.maxTurns);
    });

    it('frozen fresh, frozen for the reviewer only, or never frozen: the doer starts every round fresh', async () => {
      for (const values of [
        { 'review-and-ship.sessions.architect.doer': 'fresh' },
        { 'review-and-ship.sessions.architect.reviewer': 'resume' },
        null,
      ]) {
        anchors.rows.clear();
        h.frozenSettings.snapshots.delete(CR);
        if (values !== null) freeze(values);
        const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
        await attempt(runner, 1, 'rec-1');
        record('rec-1', 'success');
        await attempt(runner, 2, 'rec-2');
        expect(runner.calls.map((call) => call.resume)).toEqual([undefined, undefined]);
        expect(anchors.rows.get(KEY)?.providerSessionId).toBeNull();
      }
    });

    it('a round whose record did not succeed is not carried on', async () => {
      freeze({ 'review-and-ship.sessions.architect.doer': 'resume' });
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      await attempt(runner, 1, 'rec-1');
      record('rec-1', 'failure');
      await attempt(runner, 2, 'rec-2');
      expect(runner.calls[1]?.resume).toBeUndefined();
    });

    it('the session the provider lost: one fresh run, one delivery', async () => {
      freeze({ 'review-and-ship.sessions.architect.doer': 'resume' });
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      await attempt(runner, 1, 'rec-1');
      record('rec-1', 'success');
      runner.forget('fake-session');
      const second = await attempt(runner, 2, 'rec-2');
      expect(second.status).toBe('success');
      expect(runner.calls.map((call) => call.resume)).toEqual([
        undefined,
        'fake-session',
        undefined,
      ]);
      expect(runner.calls[2]?.prompt).toBe(runner.calls[0]?.prompt);
    });
  });

  it('a run with no seat takes no lease and writes no anchor', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
    const context = ctx();
    delete context.seat;
    await new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner).execute(context);
    expect(leases.calls).toEqual([]);
    expect(anchors.rows.size).toBe(0);
  });
});

describe('the submit under the session lease', () => {
  const TIMINGS: SessionLeaseTimings = {
    ttlMs: 1500,
    renewMs: 150,
    grantMs: 600,
    ladderMs: 300,
    acquireWaitMs: 2000,
    hostedOpenWaitMs: 300,
    acquirePollMs: 50,
    takeoverSettleMs: 50,
  };
  let anchors: InMemoryHostedSessionStore;
  let leases: InMemorySessionLeaseStore;
  let driver: HeadlessSessionDriver;
  let delivered: Record<string, unknown>[];

  const drive = {
    seat: SEAT,
    agentId: config.id,
    harness: config.harness,
    activityRecordId: 'rec-1',
  };

  function params(signal?: AbortSignal): RunParams {
    return {
      prompt: 'design it',
      cwd: '/wt',
      model: config.model ?? 'claude-sonnet-5-5',
      maxTurns: 50,
      authMode: 'subscription',
      submitTool: 'submit_design',
      sessionTools: {
        serverName: 'rogo',
        tools: [
          {
            name: 'submit_design',
            description: 'the deliverable',
            inputSchema: { design: z.string() },
            handler: (input) => {
              delivered.push(input);
              return Promise.resolve({ accepted: true });
            },
          },
        ],
      },
      ...(signal !== undefined && { signal }),
    };
  }

  beforeEach(() => {
    delivered = [];
    leases = new InMemorySessionLeaseStore();
    anchors = new InMemoryHostedSessionStore(() => leases);
    driver = new HeadlessSessionDriver({
      anchors: () => anchors,
      leases: () => leases,
      logger: getLogger(),
      timings: TIMINGS,
    });
  });

  it('interrupted after an accepted submit: interrupted_submitted, and the next drive submits again', async () => {
    const runner = new FakeClaudeCodeRunner();
    const controller = new AbortController();
    let submitted: unknown;
    runner.setHandler(async (p, run) => {
      submitted = await run.invokeTool('submit_design', { design: '# D' });
      controller.abort(new WorkerInterruptedError());
      return untilAborted(p);
    });
    await expect(
      driver.runner(runner, drive).run(params(controller.signal)),
    ).rejects.toBeInstanceOf(ActivityCancelledError);
    expect(submitted).toEqual({ outcome: 'result', value: { accepted: true } });
    expect(delivered).toEqual([{ design: '# D' }]);
    expect(anchors.rows.get(KEY)).toMatchObject({
      endReason: 'interrupted_submitted',
      providerSessionId: 'fake-session',
    });

    runner.setHandler(() => ({ finalText: 'submitted again' }));
    await driver.runner(runner, { ...drive, activityRecordId: 'rec-2' }).run(params());
    expect(runner.calls[1]?.resume).toBe('fake-session');
    expect(runner.calls[1]?.prompt).toBe(continuationPrompt('interrupted_submitted'));
    expect(runner.calls[1]?.prompt).toContain('submit the same deliverable again, unchanged');
  });

  it('a lost lease refuses the submit: its handler never runs, and the drive writes nothing more', async () => {
    const runner = new FakeClaudeCodeRunner();
    let refusal: unknown;
    let lostSeen = false;
    runner.setHandler(async (p, run) => {
      // The drive's lease runs out under it (another driver may take the key now).
      const row = leases.rows.get(KEY);
      if (row !== undefined) row.expiresAt = 0;
      refusal = await run.invokeTool('submit_design', { design: '# late' });
      lostSeen = p.signal?.aborted === true;
      return { finalText: 'tried' };
    });
    await driver.runner(runner, drive).run(params());
    expect(delivered).toEqual([]);
    expect(refusal).toEqual({
      outcome: 'error',
      message: expect.stringContaining('session lease lost') as unknown,
    });
    // The lost lease aborts the run like a cancel.
    expect(lostSeen).toBe(true);
    // The end of the drive was fenced: the anchor still says what the start wrote.
    expect(anchors.rows.get(KEY)).toMatchObject({ endReason: null, status: 'live' });
    expect(leases.rows.get(KEY)?.releasedAt).toBeNull();
    expect(SessionLeaseLostError.name).toBe('SessionLeaseLostError');
  });

  // 01's by-hand run, step 6: a park after a lost lease read "activity cancelled" with no
  // `cause: 'interrupted'`, so the Dispatcher's act 3 would never resume it.
  it('a lease lost mid-run rejects as a lease-lost interruption, still a cancel, with the run error as cause', async () => {
    const runner = new FakeClaudeCodeRunner();
    runner.setHandler((p) => {
      const row = leases.rows.get(KEY);
      if (row !== undefined) row.expiresAt = 0;
      return untilAborted(p);
    });
    const failure: unknown = await driver
      .runner(runner, drive)
      .run(params())
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(LeaseLostInterruptedError);
    expect(failure).toBeInstanceOf(ActivityCancelledError);
    expect(isLeaseLostInterruption(failure)).toBe(true);
    expect((failure as Error).message).toBe(
      'Interrupted: the run lost its session lease while the step ran',
    );
    expect((failure as Error).cause).toBeInstanceOf(ActivityCancelledError);
  });

  it('a cancel someone asked for is not a lease-lost interruption', async () => {
    const runner = new FakeClaudeCodeRunner();
    const controller = new AbortController();
    runner.setHandler((p) => {
      controller.abort(new ActivityCancelledError());
      return untilAborted(p);
    });
    const failure: unknown = await driver
      .runner(runner, drive)
      .run(params(controller.signal))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(ActivityCancelledError);
    expect(isLeaseLostInterruption(failure)).toBe(false);
  });
});

// 01-session-resume, Decision 4, "The interrupted drive's own spend", and its by-hand run (step 4):
// a drive that died hard never ended its session row — `active`, 0 tokens. The next drive of the
// session reads the harness's cumulative record before its first prompt (baseline(now)); the dead
// drive's start left baseline(then) on the anchor; the difference is filed on the dead record.
describe('a drive that died hard gets its spend filed by the next drive', () => {
  const DEAD = 'rec-dead';
  const THEN = {
    usage: { inputTokens: 100_000, outputTokens: 2000, totalTokens: 102_000 },
    maxRequestIndex: 9,
    costUsd: null,
  };
  const NOW = {
    usage: { inputTokens: 160_000, outputTokens: 2900, totalTokens: 162_900 },
    maxRequestIndex: 11,
    costUsd: null,
  };
  let anchors: InMemoryHostedSessionStore;
  let leases: InMemorySessionLeaseStore;
  let tracker: FakeSessionTracker;
  let store: ReturnType<typeof createInMemoryStore>;
  let driver: HeadlessSessionDriver;

  beforeEach(() => {
    leases = new InMemorySessionLeaseStore();
    anchors = new InMemoryHostedSessionStore(() => leases);
    store = createInMemoryStore();
    tracker = new FakeSessionTracker(store);
    driver = new HeadlessSessionDriver({
      anchors: () => anchors,
      leases: () => leases,
      logger: getLogger(),
      sessions: () => tracker,
    });
  });

  // The dead drive: its session row opened, its lease taken and never renewed, its anchor
  // started (with the baseline it resumed from) and never ended.
  async function deadDrive(baseline: typeof THEN | null): Promise<string> {
    const { id } = await tracker.startSession({ activityRecordId: DEAD, agentId: 'agent-1' });
    await anchorDeadDrive(leases, anchors, {
      status: 'live',
      providerSessionId: 'dsh-session',
      tuple: { agentId: 'agent-1', harness: 'dsh', model: 'm', cwd: '/wt', lookOnly: false },
      changeRequestId: CR,
      seat: SEAT,
      activityRecordId: DEAD,
      driver: 'worker',
      endReason: null,
      baseline,
    });
    return id;
  }

  // The next drive, on an ACP harness: it resumes the session and reports baseline(now).
  function resumingRunner(afterStart?: () => void) {
    const providerSessionId = 'dsh-session';
    const calls: RunParams[] = [];
    const runner = {
      async run(p: RunParams) {
        calls.push(p);
        await p.onSessionStarted?.({
          providerSessionId: p.resume ?? providerSessionId,
          link: { harness: 'dsh' as const, model: p.model, cwd: p.cwd, lookOnly: false },
          ...(p.resume !== undefined && { baseline: NOW }),
        });
        afterStart?.();
        return {
          finalText: 'done',
          sessionId: p.resume ?? providerSessionId,
          model: p.model,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          totalCostUsd: 0,
          numTurns: 1,
          durationMs: 1,
          stopReason: 'end_turn' as const,
          transcript: [],
          turns: [],
        };
      },
    };
    return { runner, calls };
  }

  const drive = {
    seat: SEAT,
    agentId: 'agent-1',
    harness: 'dsh' as const,
    activityRecordId: 'rec-next',
  };
  const params: RunParams = { prompt: 'p', cwd: '/wt', model: 'm', authMode: 'none' };

  it('files baseline(now) − baseline(then) on the dead record and closes its row', async () => {
    const rowId = await deadDrive(THEN);
    const next = resumingRunner();
    await driver.runner(next.runner, drive).run(params);

    expect(next.calls[0]?.resume).toBe('dsh-session');
    expect(store.agentSessions.get(rowId)).toMatchObject({
      status: 'failed',
      tokensInput: 60_000,
      tokensOutput: 900,
      errorMessage:
        'Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
    });
  });

  it('a dead drive that started fresh started from zero', async () => {
    const rowId = await deadDrive(null);
    await driver.runner(resumingRunner().runner, drive).run(params);
    expect(store.agentSessions.get(rowId)).toMatchObject({
      status: 'failed',
      tokensInput: 160_000,
      tokensOutput: 2900,
    });
  });

  it('the drive’s own start keeps its baseline on the anchor, for the next takeover', async () => {
    await deadDrive(THEN);
    let atStart: unknown;
    const next = resumingRunner(() => {
      atStart = anchors.rows.get(KEY)?.baseline;
    });
    await driver.runner(next.runner, drive).run(params);
    expect(atStart).toEqual(NOW);
  });
});
