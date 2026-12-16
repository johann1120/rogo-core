// Characterization of the timer policies being migrated by freeze plan 7.pre.
// Domain leases stay behind the supplied ports; these tests never start a process.
import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWorkspaceSweep } from '../../../src/agent-execution/core/conversations/workspaces.js';
import type { DispatchService } from '../../../src/dispatch/core/DispatchService.js';
import { startDispatchLoop } from '../../../src/dispatch/core/loop.js';
import type { IFunctionalAreaStore } from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { startFunctionalAreaRefresh } from '../../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import { startApprovalSweep } from '../../../src/platform/core/agent-approvals/sweep.js';
import { startAnalysisCheckoutSweep } from '../../../src/run-insights/core/run-analysis/model/checkout-sweep.js';
import { startBotHookDispatch } from '../../../src/run-insights/infrastructure/events/bot-hooks/dispatch-loop.js';
import { startRetrospectiveReconcile } from '../../../src/run-insights/infrastructure/events/run-retrospectives/reconcile-loop.js';
import { startAttachmentSweep } from '../../../src/work-tracking/core/attachments/sweep.js';
import { startTargetChatSweep } from '../../../src/work-tracking/core/target-chat/sweep.js';

const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
const INTERVAL = 100;
function held(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
interface TimerCase {
  name: string;
  boot: boolean;
  guarded: boolean;
  start: (run: () => Promise<void>, interval: number) => () => void;
  disabled?: boolean;
}
const cases: TimerCase[] = [
  {
    name: 'attachments',
    boot: true,
    guarded: true,
    disabled: true,
    start: (run, interval) =>
      startAttachmentSweep({ sweep: () => run().then(() => null) }, interval, 24, logger),
  },
  {
    name: 'target chats',
    boot: false,
    guarded: true,
    disabled: true,
    start: (run, interval) =>
      startTargetChatSweep({ sweep: () => run().then(() => null) }, interval, 30, logger),
  },
  {
    name: 'approvals',
    boot: false,
    guarded: true,
    disabled: true,
    start: (run, interval) =>
      startApprovalSweep({ sweep: () => run().then(() => null) }, interval, logger),
  },
  {
    name: 'bot hooks',
    boot: false,
    guarded: true,
    disabled: true,
    start: (run, interval) =>
      startBotHookDispatch({ tick: () => run().then(() => null) }, interval, logger),
  },
  {
    name: 'retrospectives',
    boot: false,
    guarded: true,
    disabled: true,
    start: (run, interval) =>
      startRetrospectiveReconcile({ tick: () => run().then(() => false) }, interval, logger),
  },
  {
    name: 'conversation workspaces',
    boot: true,
    guarded: false,
    start: (run, interval) =>
      startWorkspaceSweep({ sweep: () => run().then(() => 0) }, logger, interval),
  },
  {
    name: 'analysis checkouts',
    boot: true,
    guarded: false,
    start: (run, interval) =>
      startAnalysisCheckoutSweep(
        { sweep: () => run().then(() => []) },
        { list: () => Promise.resolve([]) },
        logger,
        interval,
      ),
  },
  {
    name: 'functional areas',
    boot: false,
    guarded: false,
    disabled: true,
    start: (run, interval) =>
      startFunctionalAreaRefresh({ refreshAll: run } as unknown as IFunctionalAreaStore, interval),
  },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(cases)('$name preservation policy', (registration) => {
  it('retries on the next interval after a rejected pass rather than retaining a running guard', async () => {
    const run = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error('baseline failure'));
    const stop = registration.start(run, INTERVAL);
    await vi.advanceTimersByTimeAsync(registration.boot ? 0 : INTERVAL);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it('retains its boot choice, overlap policy and timer-only stop behavior', async () => {
    const running = held();
    const run = vi.fn(() => running.promise);
    const stop = registration.start(run, INTERVAL);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(registration.boot ? 1 : 0);
    await vi.advanceTimersByTimeAsync(2 * INTERVAL);
    const expected = registration.guarded ? 1 : 2 + Number(registration.boot);
    expect(run).toHaveBeenCalledTimes(expected);
    // The current stop clears scheduling; it neither waits for nor cancels this work.
    stop();
    await vi.advanceTimersByTimeAsync(3 * INTERVAL);
    expect(run).toHaveBeenCalledTimes(expected);
    running.release();
    await vi.advanceTimersByTimeAsync(0);
  });
  if (registration.disabled === true)
    it('starts no work when its interval is explicitly zero', async () => {
      const run = vi.fn(() => Promise.resolve());
      const stop = registration.start(run, 0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(run).not.toHaveBeenCalled();
      stop();
    });
});

function service() {
  const sweep = vi.fn(() => Promise.resolve());
  const evaluate = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());
  const invalidate = vi.fn();
  return {
    sweep,
    evaluate,
    invalidate,
    port: { sweep, evaluate, invalidate } as unknown as DispatchService,
  };
}

describe('Dispatcher scheduling distinctions', () => {
  it('does not sweep at boot and a disabled periodic sweep still allows debounced wakes', async () => {
    const fake = service();
    const loop = startDispatchLoop(fake.port, 0, vi.fn());
    await vi.advanceTimersByTimeAsync(5000);
    expect(fake.sweep).not.toHaveBeenCalled();
    loop.wake('customer');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.evaluate).toHaveBeenCalledWith('customer');
    loop.stop();
  });
  it('runs wake evaluations independently while a periodic sweep is still active', async () => {
    const running = held();
    const fake = service();
    fake.sweep.mockImplementation(() => running.promise);
    const loop = startDispatchLoop(fake.port, 100, vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    loop.wake('customer');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.sweep).toHaveBeenCalledOnce();
    expect(fake.evaluate).toHaveBeenCalledOnce();
    loop.stop();
    running.release();
    await vi.advanceTimersByTimeAsync(0);
  });
  it('refuses a new wake after stop, including invalidation', async () => {
    const fake = service();
    const loop = startDispatchLoop(fake.port, 100, vi.fn());
    loop.stop();
    loop.wake('late');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.evaluate).not.toHaveBeenCalled();
    expect(fake.invalidate).not.toHaveBeenCalled();
    expect(fake.sweep).not.toHaveBeenCalled();
    loop.stop();
  });
});
