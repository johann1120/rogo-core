// step-execution-limits 2.6 — the attempt's heartbeat timer follows the
// attempt's own heartbeat timeout: a quarter of it, capped at 2 s (the beat is
// how a cancel reaches the attempt, so the cap bounds how late it stops). Outside
// an activity context, or with no heartbeat timeout on the attempt, it is 2 s.
//
// The context cases run the real wrapper inside @temporalio/testing's
// MockActivityEnvironment, which supplies the attempt's Info. Beats are counted
// on a mocked `safeHeartbeat`: fake timers fire their callbacks outside the
// activity's AsyncLocalStorage frame, so the real one would no-op there (a real
// setInterval keeps the frame; the cadence is what is under test here).

import type { Info } from '@temporalio/activity';
import type { Logger } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import {
  heartbeatIntervalMs,
  makeExecuteActivityFn,
} from '../../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import { getLogger } from '../../../src/logger.js';
import { safeHeartbeat } from '../../../src/shared/infrastructure/temporal/heartbeat.js';

vi.mock('../../../src/shared/infrastructure/temporal/heartbeat.js', () => ({
  safeHeartbeat: vi.fn(),
}));

const INPUT = {
  correlationId: 'corr-1',
  activityType: 'solution_architect',
  changeRequestId: 'cr-1',
};

const RESULT = {
  activityRecordId: 'rec-1',
  result: { status: 'success' as const, outputData: null, artifacts: [] },
};

// An executor that stays in flight until `finish()` is called, so fake time can
// be advanced while the attempt is running.
function pendingExecutor(): { executor: IActivityExecutor; finish: () => void } {
  let resolve: (() => void) | undefined;
  const done = new Promise<void>((r) => {
    resolve = r;
  });
  return {
    executor: { execute: () => done.then(() => RESULT) },
    finish: () => resolve?.(),
  };
}

const MIN = 60_000;

// The SDK's own activity logger is silenced; the wrapper logs through pino.
const noop = (): void => undefined;
const SILENT: Logger = { log: noop, trace: noop, debug: noop, info: noop, warn: noop, error: noop };

function mockEnv(info: Partial<Info>): MockActivityEnvironment {
  return new MockActivityEnvironment(info, { logger: SILENT });
}

describe('heartbeatIntervalMs — the guarded helper', () => {
  it('is 2 s with no activity context', () => {
    expect(heartbeatIntervalMs()).toBe(2000);
  });

  it.each([
    ['the 90 s default', 90_000, 2000],
    ['a 30 s override (the floor)', 30_000, 2000],
    ['an 8 s heartbeat timeout', 8000, 2000],
    ['a 4 s heartbeat timeout', 4000, 1000],
    ['a 10 min override', 10 * MIN, 2000],
    ['no heartbeat timeout', undefined, 2000],
    ['a zero heartbeat timeout', 0, 2000],
    ['a non-finite heartbeat timeout', Number.POSITIVE_INFINITY, 2000],
  ])('with %s', async (_label, heartbeatTimeoutMs, expected) => {
    // The SDK's default Info carries no heartbeat timeout; omit the key for that case.
    const env = mockEnv(heartbeatTimeoutMs === undefined ? {} : { heartbeatTimeoutMs });
    await expect(env.run(() => Promise.resolve(heartbeatIntervalMs()))).resolves.toBe(expected);
  });
});

// Runs one attempt for `elapsedMs` of fake time and returns the beats seen.
async function beatsOver(info: Partial<Info>, elapsedMs: number): Promise<number> {
  vi.useFakeTimers();
  vi.mocked(safeHeartbeat).mockClear();
  const env = mockEnv(info);
  const { executor, finish } = pendingExecutor();
  const fn = makeExecuteActivityFn({ executor });
  const timersBefore = vi.getTimerCount();

  const run = env.run(fn, INPUT);
  await vi.advanceTimersByTimeAsync(elapsedMs);
  const seen = vi.mocked(safeHeartbeat).mock.calls.length;
  finish();
  await expect(run).resolves.toEqual(RESULT);

  // The interval is cleared in `finally` once the attempt settles.
  expect(vi.getTimerCount()).toBe(timersBefore);
  return seen;
}

describe('executeActivityFn — heartbeat cadence from the attempt', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('beats every 2 s at the default 90 s heartbeat timeout', async () => {
    expect(await beatsOver({ heartbeatTimeoutMs: 90_000 }, 60_000)).toBe(30);
  });

  it('beats every second under a 4 s heartbeat timeout', async () => {
    expect(await beatsOver({ heartbeatTimeoutMs: 4000 }, 60_000)).toBe(60);
  });

  it('stays at 2 s under a 10 min override', async () => {
    expect(await beatsOver({ heartbeatTimeoutMs: 10 * MIN }, 60_000)).toBe(30);
  });

  it('beats every 2 s when the attempt has no heartbeat timeout', async () => {
    // The SDK's default Info carries `heartbeatTimeoutMs: undefined`.
    expect(await beatsOver({}, 60_000)).toBe(30);
  });

  it('runs and clears a timer with no activity context', async () => {
    vi.useFakeTimers();
    const { executor, finish } = pendingExecutor();
    const fn = makeExecuteActivityFn({ executor });
    const timersBefore = vi.getTimerCount();

    const run = fn(INPUT);
    await vi.advanceTimersByTimeAsync(0);
    // One interval is live while the attempt runs (heartbeats no-op outside a worker).
    expect(vi.getTimerCount()).toBe(timersBefore + 1);
    finish();
    await expect(run).resolves.toEqual(RESULT);
    expect(vi.getTimerCount()).toBe(timersBefore);
  });

  it('clears the timer when the executor rejects inside an activity', async () => {
    vi.useFakeTimers();
    const env = mockEnv({ heartbeatTimeoutMs: 40_000 });
    const fn = makeExecuteActivityFn({
      executor: { execute: () => Promise.reject(new Error('boom')) },
    });
    const timersBefore = vi.getTimerCount();

    await expect(env.run(fn, INPUT)).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(timersBefore);
  });

  it('logs the attempt timeouts once at attempt start', async () => {
    // getLogger() is the base logger in and out of a frame (the mixin adds the frame's ids).
    const info = vi.fn();
    vi.spyOn(getLogger(), 'info').mockImplementation(info as never);
    const env = mockEnv({
      heartbeatTimeoutMs: 40_000,
      startToCloseTimeoutMs: 2 * 60 * MIN,
    });

    await env.run(
      makeExecuteActivityFn({ executor: { execute: () => Promise.resolve(RESULT) } }),
      INPUT,
    );

    const lines = info.mock.calls.filter(([, msg]) => msg === 'activity.attempt.timeouts');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.[0]).toMatchObject({
      changeRequestId: 'cr-1',
      activityType: 'solution_architect',
      startToCloseTimeoutMs: 2 * 60 * MIN,
      heartbeatTimeoutMs: 40_000,
      heartbeatIntervalMs: 2000,
    });
  });

  it('logs nothing with no activity context', async () => {
    const info = vi.fn();
    vi.spyOn(getLogger(), 'info').mockImplementation(info as never);

    await makeExecuteActivityFn({ executor: { execute: () => Promise.resolve(RESULT) } })(INPUT);

    expect(info.mock.calls.filter(([, msg]) => msg === 'activity.attempt.timeouts')).toHaveLength(
      0,
    );
  });
});

it('persists the workflow preallocated record across activity retries', async () => {
  const recordId = 'b4abf44c-7164-42ba-86b9-a7fe0950d87c';
  const execute = vi
    .fn<IActivityExecutor['execute']>()
    .mockImplementation((input) =>
      Promise.resolve({ ...RESULT, activityRecordId: input.recordId ?? 'missing' }),
    );
  const fn = makeExecuteActivityFn({ executor: { execute } });
  for (const attempt of [1, 2]) {
    const env = mockEnv({
      activityId: 'activity',
      attempt,
      workflowExecution: { workflowId: 'cr-1', runId: 'run' },
    });
    await expect(env.run(fn, { ...INPUT, recordId })).resolves.toMatchObject({
      activityRecordId: recordId,
    });
    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({ recordId, attempt }),
      expect.anything(),
    );
  }
});
