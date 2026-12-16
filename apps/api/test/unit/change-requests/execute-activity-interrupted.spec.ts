// A worker shutdown under an agent step (_plans/mvp-rework/01-session-resume.md, Decision 7,
// intended baseline change 4). Temporal cancels the running activity with `workerShutdown` once
// the worker's `shutdownGraceTime` passes; `executeActivityFn` aborts the executor with a
// `WorkerInterruptedError` and, once the executor has stopped, RETURNS a `failed` result marked
// `interrupted` (cause and seat) instead of throwing — so the attempt completes and the workflow
// parks the step as interrupted. A cancel someone asked for is unchanged: it throws.

import type { Logger } from '@temporalio/common';
import { ActivityCancellationDetails } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import { describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import {
  ActivityCancelledError,
  LeaseLostInterruptedError,
  WorkerInterruptedError,
} from '../../../src/change-requests/core/domain/cancellation.js';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import type {
  ExecuteActivityOptions,
  IActivityExecutor,
} from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import {
  type ExecuteActivityFnResult,
  makeExecuteActivityFn,
} from '../../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import { activityRecordIdFor } from '../../../src/change-requests/infrastructure/temporal/activity-record-id.js';

vi.mock('../../../src/shared/infrastructure/temporal/heartbeat.js', () => ({
  safeHeartbeat: vi.fn(),
}));

const noop = (): void => undefined;
const SILENT: Logger = { log: noop, trace: noop, debug: noop, info: noop, warn: noop, error: noop };

const INFO = {
  activityId: '7',
  workflowExecution: { workflowId: 'cr-int-1', runId: '00000000-0000-0000-0000-000000000001' },
};
const RECORD_ID = activityRecordIdFor(INFO) ?? 'no record id';

// A gate's reviewer, as the workflow schedules it: its step, phase, cycle and panel seat.
const INPUT: ExecuteActivityInput = {
  correlationId: 'corr-1',
  activityType: 'code_review_l1',
  changeRequestId: 'cr-1',
  stepId: 'gate-4',
  phaseId: 'phase-2',
  cycle: 2,
  panel: { role: 'member', key: 'm1', agentId: 'agent-1' },
};

interface Held {
  executor: IActivityExecutor;
  // Resolves once the executor holds the run.
  started: Promise<void>;
  // Every abort reason the executor saw, and every input it ran.
  reasons: unknown[];
  inputs: ExecuteActivityInput[];
}

// An executor that holds its run until the signal aborts, then rejects with the abort reason, as
// `ActivityExecutor` does once the agent has stopped (and the session's driver has written the
// anchor and released the lease).
function holdingExecutor(): Held {
  const reasons: unknown[] = [];
  const inputs: ExecuteActivityInput[] = [];
  let ready: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const executor: IActivityExecutor = {
    execute: (input: ExecuteActivityInput, opts?: ExecuteActivityOptions) =>
      new Promise((_resolve, reject) => {
        inputs.push(input);
        const signal = opts?.signal;
        if (signal === undefined) {
          reject(new Error('no signal'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            reasons.push(signal.reason);
            reject(signal.reason as Error);
          },
          { once: true },
        );
        ready?.();
      }),
  };
  return { executor, started, reasons, inputs };
}

describe('executeActivityFn: a worker shutdown interrupts the step', () => {
  it('returns a `failed` result marked interrupted, with the seat and the record the executor closed', async () => {
    const held = holdingExecutor();
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const attempt = env.run(makeExecuteActivityFn({ executor: held.executor }), INPUT);
    await held.started;

    env.cancel('WORKER_SHUTDOWN', new ActivityCancellationDetails({ workerShutdown: true }));

    const out = (await attempt) as ExecuteActivityFnResult;
    expect(out).toEqual({
      activityRecordId: RECORD_ID,
      result: {
        status: 'failed',
        outputData: null,
        artifacts: [],
        errorMessage: 'Interrupted: the worker shut down while the step ran',
      },
      interrupted: {
        cause: 'worker_shutdown',
        seat: {
          stepId: 'gate-4',
          phaseId: 'phase-2',
          cycle: 2,
          activityType: 'code_review_l1',
          member: 'm1',
        },
      },
    });
    // The executor ran under that same record id, and stopped on the interruption itself.
    expect(held.inputs[0]?.recordId).toBe(RECORD_ID);
    expect(held.reasons).toHaveLength(1);
    expect(held.reasons[0]).toBeInstanceOf(WorkerInterruptedError);
  });

  it('a plain step with no gate cycle or panel names its seat with nulls', async () => {
    const held = holdingExecutor();
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const plain: ExecuteActivityInput = {
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: 'cr-1',
      stepId: 'act-2',
    };
    const attempt = env.run(makeExecuteActivityFn({ executor: held.executor }), plain);
    await held.started;
    env.cancel('WORKER_SHUTDOWN', new ActivityCancellationDetails({ workerShutdown: true }));

    const out = (await attempt) as ExecuteActivityFnResult;
    expect(out.interrupted).toEqual({
      cause: 'worker_shutdown',
      seat: {
        stepId: 'act-2',
        phaseId: null,
        cycle: null,
        activityType: 'solution_architect',
        member: null,
      },
    });
  });

  it('a cancel someone asked for still throws an ActivityCancelledError, never an interruption', async () => {
    const held = holdingExecutor();
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const attempt = env.run(makeExecuteActivityFn({ executor: held.executor }), INPUT);
    await held.started;

    env.cancel('CANCELLED', new ActivityCancellationDetails({ cancelRequested: true }));

    await expect(attempt).rejects.toBeInstanceOf(ActivityCancelledError);
    expect(held.reasons[0]).toBeInstanceOf(ActivityCancelledError);
    expect(held.reasons[0]).not.toBeInstanceOf(WorkerInterruptedError);
  });

  // The cancelled run closed before the attempt's heartbeat heard of the cancel (the workflow does
  // not wait for it): Temporal answers that heartbeat `NOT_FOUND`. It is the same cancel.
  it('a NOT_FOUND heartbeat (the run already closed) is a cancel: aborted, thrown, never interrupted', async () => {
    const held = holdingExecutor();
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const attempt = env.run(makeExecuteActivityFn({ executor: held.executor }), INPUT);
    await held.started;

    env.cancel('NOT_FOUND', new ActivityCancellationDetails({ notFound: true }));

    await expect(attempt).rejects.toBeInstanceOf(ActivityCancelledError);
    await expect(attempt).rejects.toMatchObject({ name: 'AbortError' });
    expect(held.reasons).toHaveLength(1);
    expect(held.reasons[0]).toBeInstanceOf(ActivityCancelledError);
    expect(held.reasons[0]).not.toBeInstanceOf(WorkerInterruptedError);
  });

  it('a run that finished is returned as it is: nothing marks it interrupted', async () => {
    const result: AgentResult = {
      status: 'success',
      outputData: { shape: 'raw', summary: 'done' } as never,
      artifacts: [],
    };
    const executor: IActivityExecutor = {
      execute: () => Promise.resolve({ activityRecordId: RECORD_ID, result }),
    };
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const out = await env.run(makeExecuteActivityFn({ executor }), INPUT);
    expect(out).toEqual({ activityRecordId: RECORD_ID, result });
    expect(out).not.toHaveProperty('interrupted');
  });

  it('a run that fails on its own during a shutdown is the failure it is, not an interruption', async () => {
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const executor: IActivityExecutor = {
      execute: () => Promise.reject(new Error('provider refused the request')),
    };
    await expect(env.run(makeExecuteActivityFn({ executor }), INPUT)).rejects.toThrow(
      'provider refused the request',
    );
  });
});

// 01's by-hand run, step 6: the session's driver lost its lease and the run stopped, but the step
// parked as a plain "activity cancelled" with no interruption, so the Dispatcher never resumed it.
describe('executeActivityFn: a lost session lease interrupts the step', () => {
  it('returns a `failed` result marked interrupted, cause lease_lost', async () => {
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const executor: IActivityExecutor = {
      execute: () =>
        Promise.reject(new LeaseLostInterruptedError({ cause: new ActivityCancelledError() })),
    };
    const attempt = env.run(makeExecuteActivityFn({ executor }), INPUT);
    const out = (await attempt) as ExecuteActivityFnResult;
    expect(out).toEqual({
      activityRecordId: RECORD_ID,
      result: {
        status: 'failed',
        outputData: null,
        artifacts: [],
        errorMessage: 'Interrupted: the run lost its session lease while the step ran',
      },
      interrupted: {
        cause: 'lease_lost',
        seat: {
          stepId: 'gate-4',
          phaseId: 'phase-2',
          cycle: 2,
          activityType: 'code_review_l1',
          member: 'm1',
        },
      },
    });
  });

  it('reads the interruption anywhere in the cause chain', async () => {
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const executor: IActivityExecutor = {
      execute: () =>
        Promise.reject(new Error('wrapped', { cause: new LeaseLostInterruptedError() })),
    };
    const attempt = env.run(makeExecuteActivityFn({ executor }), INPUT);
    const out = (await attempt) as ExecuteActivityFnResult;
    expect(out.interrupted?.cause).toBe('lease_lost');
  });
});
