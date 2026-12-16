// `TemporalHeadlessIntakeLauncher` against a scripted client
// (_plans/settings-registry/step-execution-limits.md, 2.4): the timeouts its getter reads at
// launch land on the workflow's input beside the intake's own fields; with no getter the input
// carries none, and the workflow keeps its defaults.

import type { Connection } from '@temporalio/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HeadlessIntakeInput } from '../../../src/change-requests/core/cr-intake/headless-run.js';
import { TemporalHeadlessIntakeLauncher } from '../../../src/change-requests/infrastructure/temporal/cr-intake/TemporalHeadlessIntakeLauncher.js';
import { crIntakeHeadlessWorkflow } from '../../../src/change-requests/infrastructure/temporal/workflows/cr-intake/crIntakeHeadlessWorkflow.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';

const activity = vi.hoisted(() => ({
  options: [] as { retry: { maximumAttempts: number } }[],
  inputs: [] as HeadlessIntakeInput[],
}));
vi.mock('@temporalio/workflow', () => ({
  proxyActivities: (options: { retry: { maximumAttempts: number } }) => {
    activity.options.push(options);
    return {
      runHeadlessIntakeFn: (input: HeadlessIntakeInput) => {
        activity.inputs.push(input);
        return Promise.resolve({ status: 'submitted' });
      },
    };
  },
}));

const client = vi.hoisted(() => ({
  starts: [] as {
    type: string;
    options: { workflowId: string; taskQueue: string; args: unknown[] };
  }[],
}));

vi.mock('@temporalio/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@temporalio/client')>();
  class Client {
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

// The readiness check asks the whole system's status; here the system is up.
vi.mock('../../../src/platform/core/health/guard.js', () => ({
  refuseIfSystemDown: () => Promise.resolve(),
}));

const INPUT: HeadlessIntakeInput = {
  intakeId: 'intake-1',
  agentId: 'agent-null',
  stepParameters: { nullScenario: 'one_cr' },
};

const BASE = { namespace: 'default', taskQueue: 'rogo-v7', version: 'test' };

describe('TemporalHeadlessIntakeLauncher', () => {
  beforeEach(() => {
    client.starts.length = 0;
    activity.options.length = 0;
    activity.inputs.length = 0;
  });

  it('puts the getter’s timeouts on the workflow’s input', async () => {
    const launcher = new TemporalHeadlessIntakeLauncher({} as Connection, {
      ...BASE,
      timeouts: () =>
        Promise.resolve({ startToCloseTimeoutMs: 10_800_000, heartbeatTimeoutMs: 180_000 }),
    });
    await launcher.launch(INPUT);
    expect(client.starts).toEqual([
      {
        type: 'crIntakeHeadlessWorkflow',
        options: {
          workflowId: 'cr-intake-intake-1',
          taskQueue: 'rogo-v7',
          args: [{ ...INPUT, startToCloseTimeoutMs: 10_800_000, heartbeatTimeoutMs: 180_000 }],
        },
      },
    ]);
  });

  it('reads the getter at each launch, so a changed setting reaches the next run', async () => {
    let startToCloseTimeoutMs = 2_700_000;
    const launcher = new TemporalHeadlessIntakeLauncher({} as Connection, {
      ...BASE,
      timeouts: () => Promise.resolve({ startToCloseTimeoutMs, heartbeatTimeoutMs: 90_000 }),
    });
    await launcher.launch(INPUT);
    startToCloseTimeoutMs = 5_400_000;
    await launcher.launch({ ...INPUT, intakeId: 'intake-2' });
    expect(client.starts.map((s) => s.options.args[0])).toEqual([
      expect.objectContaining({ startToCloseTimeoutMs: 2_700_000 }),
      expect.objectContaining({ intakeId: 'intake-2', startToCloseTimeoutMs: 5_400_000 }),
    ]);
  });

  it('with no getter the input carries no timeouts', async () => {
    const launcher = new TemporalHeadlessIntakeLauncher({} as Connection, BASE);
    await launcher.launch(INPUT);
    expect(client.starts.map((s) => s.options.args)).toEqual([[INPUT]]);
    expect(client.starts[0]?.options.args[0]).not.toHaveProperty('startToCloseTimeoutMs');
    expect(client.starts[0]?.options.args[0]).not.toHaveProperty('heartbeatTimeoutMs');
  });
  it('captures scoped caps and attempts once per launch, preserving earlier runs after a change', async () => {
    const caps = { ...defaultHeadlessRunCaps() };
    const seen: string[] = [];
    let maximumAttempts = 4;
    const launcher = new TemporalHeadlessIntakeLauncher({} as Connection, {
      ...BASE,
      limits: (input) => {
        seen.push(input.intakeId);
        return Promise.resolve({ caps, maximumAttempts });
      },
    });
    await launcher.launch(INPUT);
    caps.maxFollowUps = 9;
    maximumAttempts = 6;
    await launcher.launch({ ...INPUT, intakeId: 'intake-2' });
    expect(seen).toEqual(['intake-1', 'intake-2']);
    expect(client.starts.map((s) => s.options.args[0])).toMatchObject([
      { maximumAttempts: 4, caps: { maxFollowUps: 5 } },
      { maximumAttempts: 6, caps: { maxFollowUps: 9 } },
    ]);
  });

  it('uses captured attempts and forwards captured caps to the activity', async () => {
    const caps = defaultHeadlessRunCaps();
    await crIntakeHeadlessWorkflow({ ...INPUT, maximumAttempts: 7, caps });
    expect(activity.options[0]?.retry.maximumAttempts).toBe(7);
    expect(activity.inputs[0]?.caps).toEqual(caps);
  });

  it('keeps one attempt for an older workflow input', async () => {
    await crIntakeHeadlessWorkflow(INPUT);
    expect(activity.options[0]?.retry.maximumAttempts).toBe(1);
  });
});
