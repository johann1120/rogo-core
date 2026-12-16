// The Dispatcher's heartbeat (_plans/dispatcher-keeps-work-moving.md 6.3): the non-blocking
// `dispatch.heartbeat` check reads the sweep loop's record (`DispatchPulse`) — a last successful
// pass older than three sweep intervals fails it; before the first pass the age runs from the
// loop's start (the startup grace); `dispatcher.sweepMs=0` reads as disabled, never stale; no loop
// in this process passes, saying so. The loop records a pass only when the sweep completes:
// one customer's failed evaluation inside it is the sweep's own business, not a stale heartbeat.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DispatchService } from '../../../src/dispatch/core/DispatchService.js';
import { startDispatchLoop } from '../../../src/dispatch/core/loop.js';
import { DispatchPulse } from '../../../src/dispatch/core/pulse.js';
import { aggregateSystemStatus } from '../../../src/platform/core/domain/system-status.js';
import { DispatchHeartbeatReadinessCheck } from '../../../src/platform/core/health/DispatchHeartbeatReadinessCheck.js';

const T0 = Date.parse('2026-11-05T09:00:00.000Z');
const MIN = 60_000;

function checkOf(pulse: DispatchPulse, now: () => number): DispatchHeartbeatReadinessCheck {
  return new DispatchHeartbeatReadinessCheck({ beat: () => pulse.sweep(), now });
}

describe('DispatchHeartbeatReadinessCheck', () => {
  it('is the non-blocking `dispatch.heartbeat` check', () => {
    const subject = checkOf(new DispatchPulse(), () => T0);
    expect(subject.id).toBe('dispatch.heartbeat');
    expect(subject.blocking).toBe(false);
  });

  it('passes, saying so, where no loop runs in this process', async () => {
    const outcome = await checkOf(new DispatchPulse(), () => T0).run();
    expect(outcome).toEqual({
      passed: true,
      detail: 'The Dispatcher’s sweep does not run in this process.',
    });
  });

  it('startup grace: no pass yet passes for three intervals from the loop’s start, then fails', async () => {
    const pulse = new DispatchPulse();
    pulse.loopStarted(MIN, new Date(T0));
    const inGrace = await checkOf(pulse, () => T0 + 3 * MIN).run();
    expect(inGrace.passed).toBe(true);
    expect(inGrace.detail).toContain('No pass yet');

    const late = await checkOf(pulse, () => T0 + 3 * MIN + 1).run();
    expect(late.passed).toBe(false);
    expect(late.detail).toContain('no successful pass since its sweep started');
  });

  it('a stale pass fails it, naming its age and the last failure', async () => {
    const pulse = new DispatchPulse();
    pulse.loopStarted(MIN, new Date(T0));
    pulse.passSucceeded(new Date(T0 + MIN));
    expect((await checkOf(pulse, () => T0 + 2 * MIN).run()).passed).toBe(true);

    pulse.passFailed(new Date(T0 + 2 * MIN), new Error('customers unreadable'));
    const fresh = await checkOf(pulse, () => T0 + 3 * MIN).run();
    expect(fresh.passed).toBe(true);
    expect(fresh.detail).toContain('customers unreadable');

    const stale = await checkOf(pulse, () => T0 + 5 * MIN).run();
    expect(stale.passed).toBe(false);
    expect(stale.detail).toContain('last successful pass was 4 min ago');
    expect(stale.detail).toContain('Its last pass failed 3 min ago: customers unreadable');
    expect(aggregateSystemStatus([{ passed: stale.passed, blocking: false }])).toBe('degraded');

    // A pass after the failure: the failure is no longer the news.
    pulse.passSucceeded(new Date(T0 + 5 * MIN));
    const back = await checkOf(pulse, () => T0 + 5 * MIN).run();
    expect(back.passed).toBe(true);
    expect(back.detail).not.toContain('failed');
  });

  it('sweepMs=0 reads as disabled, not stale, however long ago it started', async () => {
    const pulse = new DispatchPulse();
    pulse.loopStarted(0, new Date(T0));
    const outcome = await checkOf(pulse, () => T0 + 24 * 60 * MIN).run();
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toContain('disabled (dispatcher.sweepMs is 0)');
  });
});

function serviceOf(sweep: () => Promise<void>): DispatchService {
  return {
    sweep,
    evaluate: () => Promise.resolve(),
    invalidate: () => {
      // The loop's wake only.
    },
  } as unknown as DispatchService;
}

describe('the sweep loop’s heartbeat', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records its start, each completed pass and each failed one', async () => {
    vi.useFakeTimers({ now: T0 });
    const pulse = new DispatchPulse();
    let fail = false;
    const warn = vi.fn();
    const loop = startDispatchLoop(
      serviceOf(() => (fail ? Promise.reject(new Error('boom')) : Promise.resolve())),
      MIN,
      warn,
      pulse,
      () => new Date(Date.now()),
    );
    expect(pulse.sweep()).toEqual({
      startedAt: new Date(T0),
      sweepMs: MIN,
      lastPassAt: null,
      lastFailure: null,
    });

    await vi.advanceTimersByTimeAsync(MIN);
    expect(pulse.sweep()?.lastPassAt).toEqual(new Date(T0 + MIN));

    fail = true;
    await vi.advanceTimersByTimeAsync(MIN);
    expect(pulse.sweep()?.lastPassAt).toEqual(new Date(T0 + MIN));
    expect(pulse.sweep()?.lastFailure).toEqual({ at: new Date(T0 + 2 * MIN), error: 'boom' });
    expect(warn).toHaveBeenCalledWith('dispatch.sweep.failed', expect.anything());
    loop.stop();
  });

  it('with sweepMs=0 records the loop as disabled and never sweeps', async () => {
    vi.useFakeTimers({ now: T0 });
    const pulse = new DispatchPulse();
    const sweep = vi.fn(() => Promise.resolve());
    const loop = startDispatchLoop(serviceOf(sweep), 0, vi.fn(), pulse, () => new Date(Date.now()));
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(sweep).not.toHaveBeenCalled();
    expect(pulse.sweep()).toMatchObject({ sweepMs: 0, lastPassAt: null });
    const outcome = await checkOf(pulse, () => Date.now()).run();
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toContain('disabled');
    loop.stop();
  });
});
