// `TemporalAnalysisLauncher` against a scripted client
// (_plans/settings-registry/step-execution-limits.md, 2.5): the timeouts its getter reads at
// launch land on the workflow's input beside the analysis id; with no getter the input is the
// analysis id alone, and the workflow keeps its defaults.

import type { Connection } from '@temporalio/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runAnalysisWorkflow } from '../../../src/change-requests/infrastructure/temporal/workflows/run-analysis/runAnalysisWorkflow.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { ensureInvariantMonitorSchedule } from '../../../src/platform/infrastructure/temporal/invariantMonitorSchedule.js';
import { invariantMonitorWorkflow } from '../../../src/platform/infrastructure/temporal/workflows/invariant-monitor-workflow.js';
import { TemporalAnalysisLauncher } from '../../../src/run-insights/infrastructure/temporal/run-analysis/TemporalAnalysisLauncher.js';

const activity = vi.hoisted(() => ({
  options: [] as { retry: { maximumAttempts: number } }[],
  inputs: [] as unknown[],
}));
vi.mock('@temporalio/workflow', () => ({
  workflowInfo: () => ({ runId: 'test-run' }),
  proxyActivities: (options: { retry: { maximumAttempts: number } }) => {
    activity.options.push(options);
    return {
      runModelAnalysisFn: (input: unknown) => {
        activity.inputs.push(input);
        return Promise.resolve('answered');
      },
      failModelAnalysisFn: () => Promise.resolve(),
      runInvariantSweepFn: () =>
        Promise.resolve({ scanned: 0, crsWithViolations: 0, violations: 0 }),
    };
  },
}));

const client = vi.hoisted(() => ({
  schedules: [] as unknown[],
  updates: [] as unknown[],
  scheduleExists: false,
  starts: [] as {
    type: string;
    options: { workflowId: string; taskQueue: string; args: unknown[] };
  }[],
}));

vi.mock('@temporalio/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@temporalio/client')>();
  class Client {
    readonly schedule = {
      create: (options: unknown): Promise<void> => {
        client.schedules.push(options);
        return client.scheduleExists
          ? Promise.reject(new Error('already exists'))
          : Promise.resolve();
      },
      getHandle: () => ({
        update: (
          change: (previous: { action: { taskQueue: string } }) => unknown,
        ): Promise<void> => {
          client.updates.push(change({ action: { taskQueue: 'old-queue' } }));
          return Promise.resolve();
        },
        delete: () => Promise.resolve(),
      }),
    };
    readonly workflow = {
      start: (
        type: string,
        options: { workflowId: string; taskQueue: string; args: unknown[] },
      ): Promise<void> => {
        client.starts.push({ type, options });
        return Promise.resolve();
      },
    };
  }
  return { ...actual, Client };
});

const BASE = { namespace: 'default', taskQueue: 'rogo-v7' };

describe('TemporalAnalysisLauncher', () => {
  beforeEach(() => {
    client.starts.length = 0;
    client.schedules.length = 0;
    client.updates.length = 0;
    client.scheduleExists = false;
    activity.options.length = 0;
    activity.inputs.length = 0;
  });

  it('puts the getter’s timeouts on the workflow’s input', async () => {
    const launcher = new TemporalAnalysisLauncher({} as Connection, {
      ...BASE,
      timeouts: () =>
        Promise.resolve({ startToCloseTimeoutMs: 10_800_000, heartbeatTimeoutMs: 180_000 }),
    });
    await launcher.launch('an-1');
    expect(client.starts).toEqual([
      {
        type: 'runAnalysisWorkflow',
        options: {
          workflowId: 'run-analysis-an-1',
          taskQueue: 'rogo-v7',
          args: [
            { analysisId: 'an-1', startToCloseTimeoutMs: 10_800_000, heartbeatTimeoutMs: 180_000 },
          ],
        },
      },
    ]);
  });

  it('reads the getter at each launch, so a changed setting reaches the next analysis', async () => {
    let heartbeatTimeoutMs = 90_000;
    const launcher = new TemporalAnalysisLauncher({} as Connection, {
      ...BASE,
      timeouts: () => Promise.resolve({ startToCloseTimeoutMs: 3_600_000, heartbeatTimeoutMs }),
    });
    await launcher.launch('an-1');
    heartbeatTimeoutMs = 300_000;
    await launcher.launch('an-2');
    expect(client.starts.map((s) => s.options.args[0])).toEqual([
      { analysisId: 'an-1', startToCloseTimeoutMs: 3_600_000, heartbeatTimeoutMs: 90_000 },
      { analysisId: 'an-2', startToCloseTimeoutMs: 3_600_000, heartbeatTimeoutMs: 300_000 },
    ]);
  });

  it('with no getter the input is the analysis id alone', async () => {
    const launcher = new TemporalAnalysisLauncher({} as Connection, BASE);
    await launcher.launch('an-1');
    expect(client.starts.map((s) => s.options.args)).toStrictEqual([[{ analysisId: 'an-1' }]]);
  });
  it('captures scoped caps and both retry allowances once per launch', async () => {
    const caps = { ...defaultHeadlessRunCaps() };
    const seen: string[] = [];
    let maximumAttempts = 7;
    const launcher = new TemporalAnalysisLauncher({} as Connection, {
      ...BASE,
      limits: (analysisId) => {
        seen.push(analysisId);
        return Promise.resolve({ caps, maximumAttempts, failureMaximumAttempts: 3 });
      },
    });
    await launcher.launch('an-1');
    caps.maxFollowUps = 9;
    maximumAttempts = 8;
    await launcher.launch('an-2');
    expect(seen).toEqual(['an-1', 'an-2']);
    expect(client.starts.map((s) => s.options.args[0])).toMatchObject([
      { maximumAttempts: 7, failureMaximumAttempts: 3, caps: { maxFollowUps: 5 } },
      { maximumAttempts: 8, failureMaximumAttempts: 3, caps: { maxFollowUps: 9 } },
    ]);
  });

  it('uses both captured attempts and forwards the captured caps to the activity', async () => {
    const caps = defaultHeadlessRunCaps();
    await runAnalysisWorkflow({
      analysisId: 'an-1',
      maximumAttempts: 8,
      failureMaximumAttempts: 9,
      retryInitialIntervalMs: 37,
      retryBackoffCoefficient: 3,
      retryMaximumIntervalMs: 91,
      caps,
    });
    expect(activity.options.map((o) => o.retry.maximumAttempts)).toEqual([9, 8]);
    expect(activity.options[1]?.retry).toMatchObject({
      initialInterval: 37,
      backoffCoefficient: 3,
      maximumInterval: 91,
    });
    expect(activity.inputs).toEqual([{ analysisId: 'an-1', caps }]);
  });

  it('keeps both original retry allowances for older analysis inputs', async () => {
    await runAnalysisWorkflow({ analysisId: 'an-1' });
    expect(activity.options.map((o) => o.retry.maximumAttempts)).toEqual([5, 12]);
    expect(activity.inputs).toEqual([{ analysisId: 'an-1' }]);
  });

  it('uses the invariant monitor’s captured allowance, preserving its old default', async () => {
    await invariantMonitorWorkflow({ maximumAttempts: 7 });
    await invariantMonitorWorkflow();
    expect(activity.options.map((o) => o.retry.maximumAttempts)).toEqual([7, 2]);
  });
  it('places the monitor retry allowance in new and existing schedule actions', async () => {
    const options = { ...BASE, intervalMs: 60_000, maximumAttempts: 7 };
    await ensureInvariantMonitorSchedule({} as Connection, options);
    expect(client.schedules[0]).toMatchObject({ action: { args: [{ maximumAttempts: 7 }] } });
    client.scheduleExists = true;
    await ensureInvariantMonitorSchedule({} as Connection, { ...options, maximumAttempts: 8 });
    expect(client.updates[0]).toMatchObject({
      action: { taskQueue: BASE.taskQueue, args: [{ maximumAttempts: 8 }] },
    });
  });
});
