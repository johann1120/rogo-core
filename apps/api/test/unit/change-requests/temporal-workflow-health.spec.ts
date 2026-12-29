// `TemporalWorkflowEngine.health` against a scripted client
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "Temporal").
//
// The in-flight view asks it of every running change request, so it must
// never be slow when Temporal is down: `describe()` gets 2 s, and past it the
// answer is the unreachable one. It also carries the activity the workflow
// waits on — what tells a step no worker picked up from one that runs — and
// that activity's `scheduledAt` is its CURRENT attempt's, so a retry's backoff
// is never counted as waiting for a worker.

import { type Connection, WorkflowNotFoundError } from '@temporalio/client';
import proto from '@temporalio/proto';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLogger } from '../../../src/logger.js';
import {
  type WorkflowHealth,
  WorkflowRunClosedError,
  WorkflowUpdateUnconfirmedError,
} from '../../../src/shared/core/ports/WorkflowEngine.port.js';

import {
  DESCRIBE_DEADLINE_MS,
  LAST_FAILURE_DEADLINE_MS,
  TemporalWorkflowEngine,
} from '../../../src/shared/infrastructure/temporal/TemporalWorkflowEngine.js';

const client = vi.hoisted(() => ({
  executeUpdate: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  describe: vi.fn<() => Promise<unknown>>(),
  historyReverse: vi.fn<(request: unknown) => Promise<unknown>>(),
  terminate: vi.fn<(reason?: string) => Promise<unknown>>(),
  handles: [] as { workflowId: string; runId: string | undefined }[],
  deadlines: [] as number[],
}));

vi.mock('@temporalio/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@temporalio/client')>();
  class Client {
    readonly workflow = {
      getHandle: (workflowId: string, runId?: string) => {
        client.handles.push({ workflowId, runId });
        return {
          executeUpdate: client.executeUpdate,
          describe: client.describe,
          terminate: client.terminate,
        };
      },
    };
    readonly workflowService = { getWorkflowExecutionHistoryReverse: client.historyReverse };
    withDeadline<R>(deadline: number, fn: () => Promise<R>): Promise<R> {
      client.deadlines.push(deadline);
      return fn();
    }
  }
  return { ...actual, Client };
});

const { PendingActivityState } = proto.temporal.api.enums.v1;

// A protobuf Timestamp as it arrives off the wire: `seconds` is a Long.
function ts(iso: string): { seconds: { toNumber(): number }; nanos: number } {
  const ms = Date.parse(iso);
  const seconds = Math.floor(ms / 1000);
  return { seconds: { toNumber: () => seconds }, nanos: (ms % 1000) * 1_000_000 };
}

function described(pendingActivities: Record<string, unknown>[], taskAttempt = 1) {
  return {
    runId: 'run-1',
    status: { name: 'RUNNING' },
    raw: {
      pendingWorkflowTask: taskAttempt > 1 ? { attempt: taskAttempt } : null,
      pendingActivities,
    },
  };
}

const UNREACHABLE = { stuck: false, attempt: 1, reason: null, pending: null, runId: null };

function engine(): TemporalWorkflowEngine {
  return new TemporalWorkflowEngine({} as Connection, { namespace: 'default', taskQueue: 'q' });
}

beforeEach(() => {
  client.executeUpdate.mockReset();
  client.describe.mockReset();
  client.historyReverse.mockReset();
  client.terminate.mockReset();
  client.handles.length = 0;
  client.deadlines.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

// The lines `health` writes, read off the base logger's own stream (failure-logging-and-diagnosis
// 2.6). Outside a correlation frame getLogger() is the base logger itself.
type Line = Record<string, unknown>;
const baseLogger = getLogger();
const baseSymbols = baseLogger as unknown as Record<symbol, unknown>;

function captureLines(): { lines: Line[]; restore: () => void } {
  const lines: Line[] = [];
  const stream = baseSymbols[pino.symbols.streamSym];
  const level = baseLogger.level;
  baseLogger.level = 'debug';
  baseSymbols[pino.symbols.streamSym] = {
    write: (chunk: string) => {
      lines.push(JSON.parse(chunk) as Line);
    },
  };
  return {
    lines,
    restore: () => {
      baseSymbols[pino.symbols.streamSym] = stream;
      baseLogger.level = level;
    },
  };
}

describe('TemporalWorkflowEngine.health — the deadline', () => {
  it('a describe past its deadline answers as an unreachable workflow', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-09-28T12:00:00.000Z') });
    // Temporal never answers.
    client.describe.mockReturnValue(
      new Promise(() => {
        /* never settles */
      }),
    );

    const answer = engine().health('cr-1');
    await vi.advanceTimersByTimeAsync(DESCRIBE_DEADLINE_MS);

    await expect(answer).resolves.toEqual(UNREACHABLE);
    // The call itself carries the same deadline, so it is cancelled too.
    expect(client.deadlines).toEqual([Date.parse('2026-09-28T12:00:02.000Z')]);
  });

  it('a describe that fails answers as an unreachable workflow', async () => {
    client.describe.mockRejectedValue(new Error('14 UNAVAILABLE: connection refused'));

    await expect(engine().health('cr-1')).resolves.toEqual(UNREACHABLE);
  });

  it('an answer inside the deadline is used', async () => {
    client.describe.mockResolvedValue(described([]));

    await expect(engine().health('cr-1')).resolves.toEqual({
      stuck: false,
      attempt: 1,
      reason: null,
      pending: null,
      runId: 'run-1',
    });
  });
});

describe('TemporalWorkflowEngine.health — the pending activity', () => {
  it('a scheduled activity: its state, attempt and scheduled time, no heartbeat', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          activityId: '12',
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 1,
          scheduledTime: ts('2026-09-28T11:58:00.250Z'),
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending).toEqual({
      state: 'scheduled',
      scheduledAt: '2026-09-28T11:58:00.250Z',
      attempt: 1,
      lastHeartbeatAt: null,
    });
  });

  // failure-logging-and-diagnosis 6.4: `explain_cr` names the activity it waits on.
  it('names the activity type Temporal scheduled', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          activityType: { name: 'executeStep' },
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 2,
          scheduledTime: ts('2026-09-28T11:58:00.250Z'),
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending).toMatchObject({ activityType: 'executeStep', attempt: 2 });
  });

  it('a started activity carries its last heartbeat', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_STARTED,
          attempt: 1,
          lastStartedTime: ts('2026-09-28T11:50:00.000Z'),
          lastHeartbeatTime: ts('2026-09-28T11:59:40.000Z'),
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending).toEqual({
      state: 'started',
      // No scheduled time on a started attempt: its start is the nearest.
      scheduledAt: '2026-09-28T11:50:00.000Z',
      attempt: 1,
      lastHeartbeatAt: '2026-09-28T11:59:40.000Z',
    });
  });

  it("a retried activity's scheduledAt is its current attempt's, never the first", async () => {
    // Attempt 3, dispatched after the last attempt ended and its 30 s backoff
    // ran out — even from a server that reported the first attempt's time.
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 3,
          scheduledTime: ts('2026-09-28T11:00:00.000Z'),
          lastAttemptCompleteTime: ts('2026-09-28T11:57:30.000Z'),
          currentRetryInterval: { seconds: { toNumber: () => 30 }, nanos: 0 },
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending).toMatchObject({
      state: 'scheduled',
      attempt: 3,
      scheduledAt: '2026-09-28T11:58:00.000Z',
    });
  });

  it('a retry still in its backoff is scheduled for when the backoff ends', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 2,
          scheduledTime: ts('2026-09-28T11:00:00.000Z'),
          nextAttemptScheduleTime: ts('2026-09-28T12:05:00.000Z'),
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending?.scheduledAt).toBe('2026-09-28T12:05:00.000Z');
  });

  it('a gate round: the activity waiting longest for a worker, before any running one', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_STARTED,
          attempt: 1,
          lastStartedTime: ts('2026-09-28T11:00:00.000Z'),
        },
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 1,
          scheduledTime: ts('2026-09-28T11:59:00.000Z'),
        },
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 1,
          scheduledTime: ts('2026-09-28T11:55:00.000Z'),
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending).toMatchObject({
      state: 'scheduled',
      scheduledAt: '2026-09-28T11:55:00.000Z',
    });
  });

  it('an activity paused from Temporal is not waiting for a worker', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_PAUSED,
          attempt: 1,
          scheduledTime: ts('2026-09-28T11:00:00.000Z'),
        },
      ]),
    );

    expect((await engine().health('cr-1')).pending).toBeNull();
  });

  it('a stuck workflow keeps its pending activity beside the failure', async () => {
    client.describe.mockResolvedValue(
      described(
        [
          {
            state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
            attempt: 1,
            scheduledTime: ts('2026-09-28T11:00:00.000Z'),
          },
        ],
        4,
      ),
    );
    client.historyReverse.mockResolvedValue({
      history: {
        events: [{ workflowTaskFailedEventAttributes: { failure: { message: 'nondeterminism' } } }],
      },
      nextPageToken: new Uint8Array([1]),
    });

    const health = await engine().health('cr-1');

    expect(health).toMatchObject({ stuck: true, attempt: 4, reason: 'nondeterminism' });
    expect(health.pending?.state).toBe('scheduled');
  });

  it('reads the reason from the newest events, a page at a time, and stops when it finds it', async () => {
    client.describe.mockResolvedValue(described([], 4));
    client.historyReverse
      .mockResolvedValueOnce({
        history: { events: [{ workflowExecutionSignaledEventAttributes: {} }] },
        nextPageToken: new Uint8Array([7]),
      })
      .mockResolvedValueOnce({
        history: {
          events: [
            { workflowTaskFailedEventAttributes: { failure: { message: 'newest' } } },
            { workflowTaskFailedEventAttributes: { failure: { message: 'older' } } },
          ],
        },
        nextPageToken: new Uint8Array([8]),
      });

    await expect(engine().health('cr-1')).resolves.toMatchObject({ stuck: true, reason: 'newest' });

    const request = {
      namespace: 'default',
      execution: { workflowId: 'cr-1', runId: 'run-1' },
      maximumPageSize: 10,
    };
    expect(client.historyReverse.mock.calls).toEqual([
      [request],
      [{ ...request, nextPageToken: new Uint8Array([7]) }],
    ]);
  });

  it('a history that never answers ends at the deadline, still stuck, with no reason', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-09-28T12:00:00.000Z') });
    client.describe.mockResolvedValue(described([], 4));
    client.historyReverse.mockReturnValue(
      new Promise(() => {
        /* never settles */
      }),
    );

    const health = engine().health('cr-1');
    await vi.advanceTimersByTimeAsync(LAST_FAILURE_DEADLINE_MS);

    await expect(health).resolves.toMatchObject({ stuck: true, attempt: 4, reason: null });
  });
});

// An activity in endless retries says why (failure-logging-and-diagnosis 2.6): the pending
// activity carries its last attempt's failure, decoded and bounded.
describe('TemporalWorkflowEngine.health — the last failure', () => {
  it('an application failure: its message, type, retryability and the worker that ran it', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 7,
          scheduledTime: ts('2026-09-28T11:58:00.000Z'),
          lastWorkerIdentity: '4711@mac02',
          lastFailure: {
            message: 'splash at https://mac01 is unreachable',
            source: 'TypeScriptSDK',
            applicationFailureInfo: { type: 'ProviderUnavailableError', nonRetryable: false },
          },
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending?.lastFailure).toEqual({
      message: 'splash at https://mac01 is unreachable',
      type: 'ProviderUnavailableError',
      failureKind: 'application',
      nonRetryable: false,
      lastWorkerIdentity: '4711@mac02',
    });
  });

  it('the innermost message of a wrapped failure', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 2,
          scheduledTime: ts('2026-09-28T11:58:00.000Z'),
          lastFailure: {
            message: 'step could not start',
            applicationFailureInfo: { type: 'Error' },
            cause: { message: 'ECONNREFUSED 127.0.0.1:5432', applicationFailureInfo: {} },
          },
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending?.lastFailure).toMatchObject({
      message: 'ECONNREFUSED 127.0.0.1:5432',
      failureKind: 'application',
    });
  });

  it('a timeout: its kind and timeout type', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 3,
          scheduledTime: ts('2026-09-28T11:58:00.000Z'),
          lastFailure: {
            message: 'activity Heartbeat timeout',
            timeoutFailureInfo: {
              timeoutType: proto.temporal.api.enums.v1.TimeoutType.TIMEOUT_TYPE_HEARTBEAT,
            },
          },
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending?.lastFailure).toMatchObject({
      message: 'activity Heartbeat timeout',
      failureKind: 'timeout',
      timeoutType: 'HEARTBEAT',
    });
  });

  it('a long message is bounded', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_SCHEDULED,
          attempt: 2,
          scheduledTime: ts('2026-09-28T11:58:00.000Z'),
          lastFailure: { message: 'x'.repeat(5000), applicationFailureInfo: { type: 'Error' } },
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending?.lastFailure?.message.length).toBe(1024);
  });

  it('a first attempt has no last failure', async () => {
    client.describe.mockResolvedValue(
      described([
        {
          state: PendingActivityState.PENDING_ACTIVITY_STATE_STARTED,
          attempt: 1,
          lastStartedTime: ts('2026-09-28T11:50:00.000Z'),
        },
      ]),
    );

    const health = await engine().health('cr-1');

    expect(health.pending).not.toHaveProperty('lastFailure');
  });
});

// A describe that fails is logged (failure-logging-and-diagnosis 2.6): a closed or unknown
// workflow is a normal read, at debug; anything else is Temporal not answering, at warn.
describe('TemporalWorkflowEngine.health — what a failed describe logs', () => {
  it('a workflow Temporal does not know: debug', async () => {
    const { WorkflowNotFoundError } = await import('@temporalio/client');
    client.describe.mockRejectedValue(new WorkflowNotFoundError('gone', 'cr-1', undefined));
    const capture = captureLines();
    try {
      await expect(engine().health('cr-1')).resolves.toEqual(UNREACHABLE);
    } finally {
      capture.restore();
    }
    expect(capture.lines).toHaveLength(1);
    expect(capture.lines[0]).toMatchObject({
      level: 'debug',
      msg: 'temporal.health.not_found',
      workflowId: 'cr-1',
    });
  });

  it('Temporal not answering: warn, with the error', async () => {
    client.describe.mockRejectedValue(new Error('14 UNAVAILABLE: connection refused'));
    const capture = captureLines();
    try {
      await expect(engine().health('cr-1')).resolves.toEqual(UNREACHABLE);
    } finally {
      capture.restore();
    }
    expect(capture.lines).toHaveLength(1);
    expect(capture.lines[0]).toMatchObject({
      level: 'warn',
      msg: 'temporal.health.describe_failed',
      workflowId: 'cr-1',
    });
    expect((capture.lines[0]?.['err'] as { message?: string } | undefined)?.message).toBe(
      '14 UNAVAILABLE: connection refused',
    );
  });

  it('a stuck workflow whose history cannot be read: warn, and the reason is null', async () => {
    client.describe.mockResolvedValue(described([], 3));
    client.historyReverse.mockRejectedValue(new Error('history unavailable'));
    const capture = captureLines();
    let health: WorkflowHealth | undefined;
    try {
      health = await engine().health('cr-1');
    } finally {
      capture.restore();
    }
    expect(health).toMatchObject({ stuck: true, attempt: 3, reason: null });
    expect(capture.lines).toEqual([
      expect.objectContaining({ level: 'warn', msg: 'temporal.health.history_failed' }),
    ]);
  });
});

// `recover_cr` (_plans/change-request-agent-interface.md 4.4): the run a recovery names, and the
// terminate that ends exactly that run.
describe('TemporalWorkflowEngine.describeRun and terminate', () => {
  it('describes the latest run: its id and whether it is open', async () => {
    client.describe.mockResolvedValue({ ...described([]), status: { name: 'TERMINATED' } });
    await expect(engine().describeRun('cr-1')).resolves.toEqual({
      runId: 'run-1',
      status: 'terminated',
      generation: null,
      restartOf: null,
    });
  });

  it('a restarted run: its generation and the run it replaced, from the memo', async () => {
    client.describe.mockResolvedValue({
      ...described([]),
      memo: { rogoGeneration: 2, rogoRestartOf: 'run-0' },
    });
    await expect(engine().describeRun('cr-1')).resolves.toEqual({
      runId: 'run-1',
      status: 'running',
      generation: 2,
      restartOf: 'run-0',
    });
  });

  it('an unknown workflow is null; Temporal not answering throws', async () => {
    const { WorkflowNotFoundError } = await import('@temporalio/client');
    client.describe.mockRejectedValueOnce(new WorkflowNotFoundError('gone', 'cr-1', undefined));
    await expect(engine().describeRun('cr-1')).resolves.toBeNull();
    client.describe.mockRejectedValueOnce(new Error('UNAVAILABLE'));
    await expect(engine().describeRun('cr-1')).rejects.toThrow('UNAVAILABLE');
  });

  it('terminates the named run only, with the reason', async () => {
    client.terminate.mockResolvedValue({});
    await engine().terminate('cr-1', 'recover_cr: cannot_replay', 'run-1');
    expect(client.handles).toEqual([{ workflowId: 'cr-1', runId: 'run-1' }]);
    expect(client.terminate).toHaveBeenCalledWith('recover_cr: cannot_replay');
  });

  it('a run already closed is WorkflowRunClosedError', async () => {
    const { WorkflowNotFoundError } = await import('@temporalio/client');
    const { WorkflowRunClosedError } = await import(
      '../../../src/shared/core/ports/WorkflowEngine.port.js'
    );
    client.terminate.mockRejectedValue(new WorkflowNotFoundError('closed', 'cr-1', 'run-1'));
    await expect(engine().terminate('cr-1', 'r', 'run-1')).rejects.toBeInstanceOf(
      WorkflowRunClosedError,
    );
  });
});

describe('TemporalWorkflowEngine.update acknowledgement deadline', () => {
  it.each([
    'workflow execution already completed',
    'workflow execution not found',
  ])('normalizes %s without losing its cause or leaving a timer', async (message) => {
    vi.useFakeTimers();
    const cause = new WorkflowNotFoundError(message, 'cr-1', undefined);
    client.executeUpdate.mockRejectedValue(cause);
    const answer = engine().update({
      workflowId: 'cr-1',
      update: 'crInput',
      updateId: 'input-1',
      args: [{ id: 'input-1' }],
      deadlineMs: 3000,
    });
    await expect(answer).rejects.toBeInstanceOf(WorkflowRunClosedError);
    await expect(answer).rejects.toMatchObject({ workflowId: 'cr-1', cause });
    expect(client.executeUpdate).toHaveBeenCalledTimes(1);
    expect(client.handles).toEqual([{ workflowId: 'cr-1', runId: undefined }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves an unrelated Update failure', async () => {
    const cause = new Error('Temporal is unavailable');
    client.executeUpdate.mockRejectedValue(cause);
    await expect(
      engine().update({
        workflowId: 'cr-1',
        update: 'crInput',
        updateId: 'input-1',
        args: [],
        deadlineMs: 3000,
      }),
    ).rejects.toBe(cause);
  });

  it('bounds a worker-down Update and identifies its outcome as unconfirmed', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-10-23T12:00:00.000Z') });
    client.executeUpdate.mockReturnValue(
      new Promise(() => {
        /* Simulate an unavailable worker. */
      }),
    );
    const answer = engine().update({
      workflowId: 'cr-1',
      update: 'crInput',
      updateId: 'input-1',
      args: [{ id: 'input-1' }],
      deadlineMs: 3000,
    });
    const rejection = expect(answer).rejects.toBeInstanceOf(WorkflowUpdateUnconfirmedError);
    await vi.advanceTimersByTimeAsync(3000);
    await rejection;
    expect(client.deadlines).toEqual([Date.parse('2026-10-23T12:00:03.000Z')]);
    expect(client.executeUpdate).toHaveBeenCalledWith('crInput', {
      args: [{ id: 'input-1' }],
      updateId: 'input-1',
    });
  });
  it('returns the workflow acknowledgement and clears the deadline timer', async () => {
    vi.useFakeTimers();
    const receipt = { accepted: true, inputId: 'input-1', generation: 2, seq: 40 };
    client.executeUpdate.mockResolvedValue(receipt);
    await expect(
      engine().update({
        workflowId: 'cr-1',
        update: 'crInput',
        updateId: 'input-1',
        args: [],
        deadlineMs: 3000,
      }),
    ).resolves.toEqual(receipt);
    expect(vi.getTimerCount()).toBe(0);
  });
});
