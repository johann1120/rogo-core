// The boot values reach the consumers the composition roots build (_plans/settings-registry/
// settings-registry.md, 6.2; decision 7): `wireSharedPorts` reads every restart-effect setting once
// over the real declaration list, and `index.ts` / `wireApiPorts` hand `boot.get(<DECLARATION>)` to
// the timers they start. A global database override wins over the env variable, which wins over the
// code default; a later override waits for a restart.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DispatchService } from '../../src/dispatch/core/DispatchService.js';
import { startDispatchLoop } from '../../src/dispatch/core/loop.js';
import { DISPATCH_SWEEP_MS } from '../../src/platform/core/domain/settings/dispatcher.js';
import { SETTINGS } from '../../src/platform/core/domain/settings/index.js';
import { RUN_AUDIT_SWEEP_INTERVAL_MS } from '../../src/platform/core/domain/settings/run-audit.js';
import { readBootValues } from '../../src/platform/core/settings/boot.js';
import { startRunAuditSweep } from '../../src/run-insights/infrastructure/events/run-audit/sweep-loop.js';
import { FakeSettings } from '../../src/shared/core/ports/__fakes__/FakeSettings.js';

// The process env of a stack that sets both sweeps (the e2e stack's 5 s sweeps, say).
const STACK_ENV = { DISPATCH_SWEEP_MS: '30000', RUN_AUDIT_SWEEP_INTERVAL_MS: '120000' };

function quietLogger(): Logger {
  return { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
}

// As `wireSharedPorts` reads them: the real list, the settings reader, the process env.
async function bootOver(settings: FakeSettings) {
  return readBootValues(settings, SETTINGS, { env: settings.env, log: quietLogger() });
}

function dispatchService() {
  const sweep = vi.fn(() => Promise.resolve());
  const service = {
    sweep,
    invalidate: vi.fn(),
    evaluate: vi.fn(() => Promise.resolve()),
  } as unknown as DispatchService;
  return { service, sweep };
}

describe('boot values reach the consumers the composition roots build', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("the Dispatcher's sweep runs at a global override's interval, not the env's", async () => {
    const settings = new FakeSettings({ env: STACK_ENV });
    await settings.override(DISPATCH_SWEEP_MS, 5000);
    const boot = await bootOver(settings);
    const { service, sweep } = dispatchService();

    const loop = startDispatchLoop(service, boot.get(DISPATCH_SWEEP_MS), vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(5000);
      expect(sweep).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(sweep).toHaveBeenCalledTimes(6);
    } finally {
      loop.stop();
    }
  });

  it('with no override, the env variable sets the interval over the code default', async () => {
    const settings = new FakeSettings({ env: STACK_ENV });
    const boot = await bootOver(settings);
    const { service, sweep } = dispatchService();

    const loop = startDispatchLoop(service, boot.get(DISPATCH_SWEEP_MS), vi.fn());
    try {
      // The declaration's default is 60 s; the env's 30 s runs twice in a minute.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sweep).toHaveBeenCalledTimes(2);
    } finally {
      loop.stop();
    }
  });

  it("a global override of 0 turns the run audit's sweep off, over the env's interval", async () => {
    const settings = new FakeSettings({ env: STACK_ENV });
    await settings.override(RUN_AUDIT_SWEEP_INTERVAL_MS, 0);
    const boot = await bootOver(settings);
    const tick = vi.fn(() => Promise.resolve(null));
    const logger = quietLogger();

    const stop = startRunAuditSweep({ tick }, boot.get(RUN_AUDIT_SWEEP_INTERVAL_MS), logger);
    try {
      await vi.advanceTimersByTimeAsync(600_000);
      expect(tick).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ intervalMs: 0 }, 'run_audit.sweep.disabled');
    } finally {
      stop();
    }
  });

  it('an override saved after boot waits for a restart', async () => {
    const settings = new FakeSettings({ env: STACK_ENV });
    const boot = await bootOver(settings);
    await settings.override(RUN_AUDIT_SWEEP_INTERVAL_MS, 1000);

    expect(boot.get(RUN_AUDIT_SWEEP_INTERVAL_MS)).toBe(120_000);
    // The next boot reads it.
    expect((await bootOver(settings)).get(RUN_AUDIT_SWEEP_INTERVAL_MS)).toBe(1000);
  });
});
