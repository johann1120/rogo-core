/* eslint-disable @typescript-eslint/require-await -- Async port fakes keep thrown errors as rejected promises. */
// The session's save after a run (_plans/cr-diagnosis-finds-the-cause.md, Phases 1 and 1b): the
// `budget_continuation` anchor the driver must write once the run returned.
//
//   - 1.1–1.3: a write that throws on every try is a `SessionAnchorWriteError` whose cause is the
//     store's error, logged once; the run's result rides on the error that leaves the driver
//   - 1b.2: a thrown write is retried with backoff while the lease is ours; a fenced write (false)
//     is a lost lease at once, never retried
//   - 1b.3: a run whose submit was accepted delivers when its save still fails — the anchor is
//     written as an ordinary `interrupted`, the failure noted for the step's record — and the next
//     drive of the seat never resumes from an end that was never written

import { MockActivityEnvironment } from '@temporalio/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seatSessionKey } from '../../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import type {
  RunParams,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { runPartialOf } from '../../../src/agent-execution/core/ports/run-partial.js';
import {
  anchorWriteErrorOf,
  SessionAnchorWriteError,
  SessionLeaseLostError,
} from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import { takeSessionSaveFailure } from '../../../src/agent-execution/core/ports/session-save-failures.js';
import { HeadlessSessionDriver } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  ANCHOR_WRITE_ERROR_NAME,
  anchorWriteFailureOf,
  LEASE_LOST_MESSAGE,
  LeaseLostInterruptedError,
} from '../../../src/change-requests/core/domain/cancellation.js';
import type { IActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import {
  type ExecuteActivityFnResult,
  makeExecuteActivityFn,
} from '../../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';

vi.mock('../../../src/shared/infrastructure/temporal/heartbeat.js', () => ({
  safeHeartbeat: vi.fn(),
}));

const SUBMIT = 'submit_work';
const SEAT = {
  changeRequestId: 'cr',
  stepId: 'physical--developer',
  phaseId: null,
  cycle: 1,
  activityType: 'developer',
  member: null,
};
const KEY = seatSessionKey(SEAT);
const STORE_ERROR = 'new row violates check constraint "hosted_sessions_end_reason_known"';

interface Line {
  level: 'info' | 'warn' | 'debug';
  fields: Record<string, unknown>;
  msg: string;
}

type Handler = ConstructorParameters<typeof FakeClaudeCodeRunner>[0];

// The run CR-12's developer step was: it ran to the end of its turn with its budget pending.
const RUN = {
  finalText: 'done for this segment',
  numTurns: 61,
  turns: [{ index: 1, text: 'worked', toolCalls: [] }],
  totalCostUsd: 3.7,
} as unknown as Partial<RunResult> & Pick<RunResult, 'finalText'>;

function fixture(options: {
  submit: boolean;
  delays?: number[];
  onSleep?: (leash: RunParams['leash']) => Promise<void>;
}) {
  const leases = new InMemorySessionLeaseStore();
  const anchors = new InMemoryHostedSessionStore(() => leases);
  const lines: Line[] = [];
  const at =
    (level: Line['level']) =>
    (fields: Record<string, unknown>, msg: string): void => {
      lines.push({ level, fields, msg });
    };
  const slept: number[] = [];
  let leash: RunParams['leash'];
  const driver = new HeadlessSessionDriver({
    anchors: () => anchors,
    leases: () => leases,
    logger: { info: at('info'), warn: at('warn'), debug: at('debug') } as never,
    sleep: async (ms) => {
      slept.push(ms);
      await options.onSleep?.(leash);
    },
    ...(options.delays !== undefined && { anchorWriteRetryDelaysMs: options.delays }),
  });
  const handler: Handler = async (params, run) => {
    leash = params.leash;
    if (options.submit) await run.invokeTool(SUBMIT, { done: 'partial' });
    return RUN;
  };
  const runner = new FakeClaudeCodeRunner(handler);
  const params: RunParams = {
    prompt: 'go',
    cwd: '/w',
    model: 'model',
    authMode: 'none',
    submitTool: SUBMIT,
    sessionTools: {
      serverName: 'rogo',
      tools: [
        {
          name: SUBMIT,
          description: 'submit',
          inputSchema: {},
          handler: async () => ({ content: [{ type: 'text', text: 'accepted' }] }),
        },
      ],
    },
    continuationBrief: { message: 'carry on, segment two', freshSection: 'fresh segment two' },
    sessionEndReason: async () => 'budget_continuation',
  };
  const drive = {
    seat: SEAT,
    agentId: 'agent',
    harness: 'claude_code' as const,
    activityRecordId: 'rec',
  };
  const running = driver.runner(runner, drive);
  const ends = vi.spyOn(
    driver as unknown as { end: (...args: unknown[]) => Promise<unknown> },
    'end',
  );
  const write = anchors.writeAnchor.bind(anchors);
  // How each write of the continuation end goes: `throw`, `fence`, or through.
  const continuationWrites: ('throw' | 'fence' | 'through')[] = [];
  let interruptedWrite: 'throw' | 'through' = 'through';
  const writes = vi.spyOn(anchors, 'writeAnchor').mockImplementation(async (key, epoch, patch) => {
    if (patch.endReason === 'budget_continuation') {
      const how = continuationWrites.shift() ?? 'through';
      if (how === 'throw') throw new Error(STORE_ERROR);
      if (how === 'fence') return false;
    }
    if (patch.endReason === 'interrupted' && interruptedWrite === 'throw')
      throw new Error('database gone');
    return write(key, epoch, patch);
  });
  const named = (msg: string) => lines.filter((line) => line.msg === msg);
  return {
    leases,
    anchors,
    lines,
    named,
    slept,
    runner,
    params,
    running,
    ends,
    writes,
    continuationWrites,
    failInterruptedWrite: () => {
      interruptedWrite = 'throw';
    },
    healInterruptedWrite: () => {
      interruptedWrite = 'through';
    },
  };
}

let audit: FakeAuditEmitter;
beforeEach(() => {
  audit = new FakeAuditEmitter();
  registerAuditEmitter(audit);
  takeSessionSaveFailure('rec');
});
afterEach(() => {
  resetAuditEmitter();
  vi.restoreAllMocks();
});

const continuationWritesOf = (f: ReturnType<typeof fixture>) =>
  f.writes.mock.calls.filter((call) => call[2].endReason === 'budget_continuation');

describe('a continuation write that throws on every try, no submit accepted (1.1–1.3, 1b.2)', () => {
  it('parks interrupted with the store error kept as the cause, logged once, the run on the error', async () => {
    const f = fixture({ submit: false });
    f.continuationWrites.push('throw', 'throw', 'throw', 'throw');

    const error = await f.running.run(f.params).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(LeaseLostInterruptedError);
    const anchorError = anchorWriteErrorOf(error);
    expect(anchorError).toBeInstanceOf(SessionAnchorWriteError);
    expect(anchorError).toBeInstanceOf(SessionLeaseLostError);
    expect((anchorError?.cause as Error).message).toBe(STORE_ERROR);
    // Tried four times: the first, then the three retries, each logged with its error.
    expect(continuationWritesOf(f)).toHaveLength(4);
    expect(f.named('session.anchor_write_retry')).toHaveLength(3);
    expect(f.slept).toEqual([250, 1000, 3000]);
    // One line carries the wrapped error, whose cause is the store's.
    const failed = f.named('session.continuation_write_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.fields['err']).toBe(anchorError);
    expect(failed[0]?.fields['activityRecordId']).toBe('rec');
    // The anchor ends interrupted; `end()` ran twice: the continuation, then `interrupted`.
    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: 'interrupted',
      status: 'parked',
      providerSessionId: 'fake-session',
    });
    expect(f.ends.mock.calls.map((call) => call[2])).toEqual([
      'budget_continuation',
      'interrupted',
    ]);
    // The run returned before the save failed: what it did rides on the error (1.3).
    expect(runPartialOf(error)).toMatchObject({ numTurns: 61, totalCostUsd: 3.7 });
    expect(runPartialOf(error)?.turns).toHaveLength(1);
    // The interruption says why, in words (1.5's `reason`).
    const [interrupted] = audit.ofType('session.interrupted');
    expect(interrupted?.payload).toMatchObject({ cause: 'lease_lost', submitted: false });
    expect(interrupted?.payload.reason).toContain(STORE_ERROR);
    expect(takeSessionSaveFailure('rec')).toBeUndefined();
  });

  it("the step's interrupted result names the save and the store's error; the cause stays lease_lost", async () => {
    const f = fixture({ submit: false });
    f.continuationWrites.push('throw', 'throw', 'throw', 'throw');
    const executor: IActivityExecutor = {
      execute: async () => {
        await f.running.run(f.params);
        throw new Error('unreachable');
      },
    };
    const env = new MockActivityEnvironment({
      activityId: '7',
      workflowExecution: { workflowId: 'cr-int-1', runId: '00000000-0000-0000-0000-000000000001' },
    });
    const ran: unknown = await env.run(makeExecuteActivityFn({ executor }), {
      correlationId: 'c',
      activityType: 'developer',
      changeRequestId: 'cr',
      stepId: 'physical--developer',
    });
    const out = ran as ExecuteActivityFnResult;

    expect(out.interrupted?.cause).toBe('lease_lost');
    // The activity reads the chain by the class's name (it may not import the port): the two agree.
    expect(new SessionAnchorWriteError('k', 1).name).toBe(ANCHOR_WRITE_ERROR_NAME);
    expect(
      anchorWriteFailureOf(
        new LeaseLostInterruptedError({ cause: new SessionAnchorWriteError('k', 1) }),
      ),
    ).toBeInstanceOf(SessionAnchorWriteError);
    expect(out.result.errorMessage).toBe(
      `Interrupted: the run's session could not be saved after it ran: ${STORE_ERROR}`,
    );
  });
});

describe('a continuation write that throws, then lands (1b.2)', () => {
  it('no error, one retry line, the continuation anchored', async () => {
    const f = fixture({ submit: true });
    f.continuationWrites.push('throw');

    await expect(f.running.run(f.params)).resolves.toMatchObject({ numTurns: 61 });

    const retries = f.named('session.anchor_write_retry');
    expect(retries).toHaveLength(1);
    expect((retries[0]?.fields['err'] as Error).message).toBe(STORE_ERROR);
    expect(f.slept).toEqual([250]);
    expect(f.named('session.continuation_write_failed')).toHaveLength(0);
    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: 'budget_continuation',
      providerSessionId: 'fake-session',
    });
    expect(takeSessionSaveFailure('rec')).toBeUndefined();
  });
});

describe('a continuation write that throws on every try, with a submit accepted (1b.3)', () => {
  it('delivers: the anchor written as an ordinary interrupted end, the failure logged and noted', async () => {
    const f = fixture({ submit: true, delays: [0, 0, 0] });
    f.continuationWrites.push('throw', 'throw', 'throw', 'throw');

    await expect(f.running.run(f.params)).resolves.toMatchObject({ numTurns: 61 });

    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: 'interrupted',
      status: 'parked',
      providerSessionId: 'fake-session',
    });
    const failed = f.named('session.continuation_write_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.fields['submitted']).toBe(true);
    const noted = takeSessionSaveFailure('rec');
    expect(noted).toBeInstanceOf(SessionAnchorWriteError);
    expect((noted as Error).cause).toMatchObject({ message: STORE_ERROR });
    // Nothing interrupted: nothing parks, nothing is emitted.
    expect(audit.ofType('session.interrupted')).toHaveLength(0);
    // The next segment resumes from the end that was written.
    await f.running.run(f.params);
    expect(f.runner.calls[1]).toMatchObject({
      resume: 'fake-session',
      prompt: 'carry on, segment two',
    });
  });

  it('when no end can be written at all, the next drive starts fresh instead of resuming', async () => {
    const f = fixture({ submit: true, delays: [] });
    f.continuationWrites.push('throw');
    f.failInterruptedWrite();

    await expect(f.running.run(f.params)).resolves.toMatchObject({ numTurns: 61 });
    // The anchor still says the drive is live: nothing it says was written by this drive's end.
    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: null,
      providerSessionId: 'fake-session',
    });
    expect(f.named('session.end_write_failed')).toHaveLength(1);
    expect(takeSessionSaveFailure('rec')).toBeInstanceOf(SessionAnchorWriteError);

    f.healInterruptedWrite();
    await f.running.run(f.params);
    expect(f.runner.calls[1]?.resume).toBeUndefined();
    expect(f.runner.calls[1]?.prompt).toContain('fresh segment two');
    expect(
      f
        .named('session.resume_skipped')
        .map((line) => [line.fields['reason'], line.fields['unwritten']]),
    ).toEqual([
      // The first drive: nothing anchored yet.
      ['no_anchor', undefined],
      ['not_resumable', true],
    ]);
  });
});

describe('a continuation write the fence refused (1b.2)', () => {
  it('is a lost lease at once: no retry, no anchor-write error in the chain', async () => {
    const f = fixture({ submit: true });
    f.continuationWrites.push('fence');

    const error = await f.running.run(f.params).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(LeaseLostInterruptedError);
    expect((error as Error).message).toBe(LEASE_LOST_MESSAGE);
    expect((error as Error).cause).toBeInstanceOf(SessionLeaseLostError);
    expect(anchorWriteErrorOf(error)).toBeNull();
    expect(continuationWritesOf(f)).toHaveLength(1);
    expect(f.named('session.anchor_write_retry')).toHaveLength(0);
    expect(f.named('session.continuation_write_failed')).toHaveLength(0);
    expect(takeSessionSaveFailure('rec')).toBeUndefined();
  });
});

describe('a lease lost between tries (1b.2)', () => {
  it('stops retrying: a lost lease, the store error its cause, never an anchor-write error', async () => {
    const f = fixture({
      submit: false,
      // The lease is lost while the first retry waits: another driver took the session.
      onSleep: async (leash) => {
        f.leases.failNext('isHeld', 'zero_rows');
        await leash?.assertHeld().catch(() => 'lost');
      },
    });
    f.continuationWrites.push('throw', 'throw', 'throw', 'throw');

    const error = await f.running.run(f.params).then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(LeaseLostInterruptedError);
    const lost = (error as Error).cause;
    expect(lost).toBeInstanceOf(SessionLeaseLostError);
    expect(anchorWriteErrorOf(error)).toBeNull();
    expect((lost as Error).cause).toMatchObject({ message: STORE_ERROR });
    expect(continuationWritesOf(f)).toHaveLength(2);
    expect(f.named('session.anchor_write_retry')).toHaveLength(1);
    expect(f.named('session.continuation_write_failed')).toHaveLength(0);
  });
});
