// The base run on the real v9 workflow (_plans/early-lint-and-lint-limits.md 3.4, 3.5, 3.7): it
// starts when the run begins, runs beside the design steps, and the Planner's step waits for it; a
// redo and a cancel stop it and wait for it first; continue-as-new waits for it.
// _plans/base-verification-runs-the-developer-gate-checks.md Phases 2–3: its own failure is
// recorded unavailable and parks the change request for Resume, which runs it again.
import type { CrProgressState } from '@rogo/api-schemas';
import { activityInfo, Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { unavailableBasePark } from '../../src/change-requests/core/verification/base-park.js';
import type {
  BaseVerificationFnInput,
  RecordBaseVerificationUnavailableFnInput,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { bundleCr, crInput, delivered, runCr } from './_human.js';
import { createV9Worker, signalV9 } from './_v9.js';

const activity = (id: string, stepIndex: number): WorkflowStepRow => ({
  id,
  stepIndex,
  kind: 'activity',
  activityType: id,
  nextStepIndex: null,
  config: {},
});
const definition: WorkflowDefinitionRow = {
  id: 'base-run-cr',
  name: 'Base run',
  kind: 'cr',
  version: 1,
  scopeLevel: 'global',
  scopeId: null,
  steps: [activity('solution_architect', 0), activity('release_planner', 1)],
};

function noop(): void {
  // Replaced by the gate's resolver.
}

// A base run held open until `release()`, heartbeating so a cancel reaches it, logging what happened.
function heldBase(log: string[]) {
  let release: () => void = noop;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: BaseVerificationFnInput[] = [];
  const fn = async (input: BaseVerificationFnInput) => {
    calls.push(input);
    log.push('base:start');
    const context = Context.current();
    const beat = setInterval(() => {
      context.heartbeat();
    }, 50);
    try {
      await Promise.race([gate, context.cancelled]);
      log.push('base:done');
      return { kind: 'not_run' as const, reason: 'sim' };
    } catch (error) {
      log.push('base:cancelled');
      throw error;
    } finally {
      clearInterval(beat);
    }
  };
  return {
    fn,
    calls,
    release: () => {
      release();
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, withinMs = 8000): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not reached');
    await sleep(20);
  }
}

describe('the base run beside the design steps (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleCr();
  }, 120_000);

  it("starts with the run, and the Planner's step waits for it to settle", async () => {
    const log: string[] = [];
    const base = heldBase(log);
    const run = await runCr(bundle, {
      input: crInput('base-run-wait', definition),
      timeSkipping: false,
      activities: { baseVerificationFn: base.fn },
      execute(call) {
        log.push(call.activityType);
        if (call.activityType === 'solution_architect') {
          expect(log).toContain('base:start');
          // The design step finishes first; the base run a little later.
          setTimeout(() => {
            base.release();
          }, 300);
        }
        if (call.activityType === 'release_planner') expect(log).toContain('base:done');
        return delivered(call);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(log).toEqual(['base:start', 'solution_architect', 'base:done', 'release_planner']);
    expect(base.calls).toEqual([
      expect.objectContaining({
        changeRequestId: 'base-run-wait',
        plannerStepKey: 'cr/release_planner',
      }),
    ]);
  });

  it('its own failure is recorded unavailable and parks the change request; Resume runs the checks again, then the Planner', async () => {
    const recorded: RecordBaseVerificationUnavailableFnInput[] = [];
    let attempts = 0;
    const run = await runCr(bundle, {
      input: crInput('base-run-fails', definition),
      timeSkipping: false,
      activities: {
        baseVerificationFn: () => {
          attempts += 1;
          return attempts === 1
            ? Promise.reject(ApplicationFailure.nonRetryable('the worker died', 'Crash'))
            : Promise.resolve({ activityRecordId: 'rec-base-2', outcome: 'passed', park: null });
        },
        recordBaseVerificationUnavailableFn: (input: RecordBaseVerificationUnavailableFnInput) => {
          recorded.push(input);
          return Promise.resolve({
            outcome: 'unavailable',
            park: unavailableBasePark(input.reason),
          });
        },
      },
      execute: (call) => delivered(call),
      async drive(handle, r) {
        await until(() => r.states.some((state) => state.park?.cause.code === 'base_unavailable'));
        const receipt = await signalV9(handle, 'resume');
        expect(receipt.accepted).toBe(true);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(run.calls.map((call) => call.activityType)).toEqual([
      'solution_architect',
      'release_planner',
    ]);
    expect(recorded).toEqual([
      expect.objectContaining({
        changeRequestId: 'base-run-fails',
        reason: expect.stringContaining('the worker died') as unknown,
      }),
    ]);
    // Parked for Resume or Restart, between the design and the Planner; Resume ran the checks again.
    const parked = run.states.find((state) => state.park?.cause.code === 'base_unavailable');
    expect(parked?.park).toMatchObject({
      kind: 'error',
      cause: { kind: 'infrastructure', code: 'base_unavailable' },
      allowedInputs: ['resume', 'redo'],
    });
    expect(attempts).toBe(2);
  });

  // base-verification-runs-the-developer-gate-checks 3.2: what the base's answer does to the run.
  const threeSteps: WorkflowDefinitionRow = {
    ...definition,
    id: 'base-gate-cr',
    steps: [activity('design_a', 0), activity('design_b', 1), activity('release_planner', 2)],
  };
  const RED_PARK = {
    reason: 'base_red' as const,
    message:
      'The base `base-1` fails `pnpm run test`:\n- src/a.spec.ts > adds\n\nFix this on `main`, then restart this change request.',
    recordId: 'rec-base-1',
  };

  it('green: the run carries on to the Planner, unparked', async () => {
    const run = await runCr(bundle, {
      input: crInput('base-gate-green', threeSteps),
      activities: {
        baseVerificationFn: () =>
          Promise.resolve({ activityRecordId: 'rec-base-1', outcome: 'passed', park: null }),
      },
      execute: (call) => delivered(call),
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(run.calls.map((call) => call.activityType)).toEqual([
      'design_a',
      'design_b',
      'release_planner',
    ]);
    expect(run.states.every((state) => state.park === null)).toBe(true);
  });

  it('red: parked at the first step boundary after it settles, Restart only, naming what failed; a restart on a fixed target runs the checks again and goes on (3.3)', async () => {
    let answers = 0;
    let settleRed: () => void = noop;
    const redSettled = new Promise<void>((resolve) => {
      settleRed = resolve;
    });
    let parkedCalls: string[] = [];
    const run = await runCr(bundle, {
      input: crInput('base-gate-red', threeSteps),
      timeSkipping: false,
      activities: {
        baseVerificationFn: async () => {
          answers += 1;
          if (answers > 1)
            // The target was fixed: the restart's new base passes.
            return { activityRecordId: 'rec-base-2', outcome: 'passed', park: null };
          await redSettled;
          return { activityRecordId: 'rec-base-1', outcome: 'red', park: RED_PARK };
        },
      },
      async execute(call) {
        // The base settles red while the first design step still runs.
        if (call.activityType === 'design_a' && answers === 1) {
          settleRed();
          await sleep(300);
        }
        return delivered(call);
      },
      async drive(handle, r) {
        await until(() => r.states.some((state) => state.park?.cause.code === 'base_red'));
        parkedCalls = r.calls.map((call) => call.activityType);
        // Restart: redo from the first step.
        const receipt = await signalV9(handle, 'redoFromStep', { stepIndex: 0, phaseId: null });
        expect(receipt.accepted).toBe(true);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    // The design step that ran beside it finished; the next one waited for the park.
    expect(parkedCalls).toEqual(['design_a']);
    const parked = run.states.find((state) => state.park?.cause.code === 'base_red')?.park;
    expect(parked).toMatchObject({
      kind: 'error',
      cause: { kind: 'validation', code: 'base_red' },
      allowedInputs: ['redo'],
      sourceRef: { kind: 'activity_record', id: 'rec-base-1' },
    });
    // After the restart: the checks ran again on the new base, then every step and the Planner.
    expect(answers).toBe(2);
    expect(run.calls.map((call) => call.activityType)).toEqual([
      'design_a',
      'design_a',
      'design_b',
      'release_planner',
    ]);
  });

  it('a restart on an unmoved target finds the base red again and parks again, before the Planner (3.3)', async () => {
    let answers = 0;
    const run = await runCr(bundle, {
      input: crInput('base-gate-unmoved', threeSteps),
      timeSkipping: false,
      awaitResult: false,
      activities: {
        baseVerificationFn: () => {
          answers += 1;
          return Promise.resolve({ activityRecordId: null, outcome: 'red', park: RED_PARK });
        },
      },
      execute: (call) => delivered(call),
      async drive(handle, r) {
        await until(() => r.states.some((state) => state.park?.cause.code === 'base_red'));
        await signalV9(handle, 'redoFromStep', { stepIndex: 0, phaseId: null });
        await until(() => answers >= 2);
        await until(() => r.states.at(-1)?.park?.cause.code === 'base_red');
        const calls = r.calls.map((call) => call.activityType);
        await handle.terminate('done');
        return calls;
      },
    });
    expect(run.driven).not.toContain('release_planner');
    expect(answers).toBe(2);
  });

  it.each([
    [
      'a time out',
      () =>
        Promise.reject(ApplicationFailure.nonRetryable('activity StartToClose timeout', 'Timeout')),
    ],
    [
      'no slot before the plan (the activity recorded it unavailable)',
      () =>
        Promise.resolve({
          activityRecordId: null,
          outcome: 'unavailable',
          park: unavailableBasePark('no base-verification slot was free on the worker'),
        }),
    ],
  ])('%s: a base_unavailable park; Resume runs the checks again', async (_label, first) => {
    let attempts = 0;
    const run = await runCr(bundle, {
      input: crInput(`base-gate-unavail-${_label.length}`, definition),
      timeSkipping: false,
      activities: {
        baseVerificationFn: () => {
          attempts += 1;
          return attempts === 1
            ? first()
            : Promise.resolve({ activityRecordId: 'rec-base-2', outcome: 'passed', park: null });
        },
        recordBaseVerificationUnavailableFn: (input: RecordBaseVerificationUnavailableFnInput) =>
          Promise.resolve({ outcome: 'unavailable', park: unavailableBasePark(input.reason) }),
      },
      execute: (call) => delivered(call),
      async drive(handle, r) {
        await until(() => r.states.some((state) => state.park?.cause.code === 'base_unavailable'));
        await signalV9(handle, 'resume');
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(attempts).toBe(2);
    const reasons = run.states.flatMap((state) =>
      state.park?.cause.code === 'base_unavailable' ? [state.park.allowedInputs] : [],
    );
    expect(reasons[0]).toEqual(['resume', 'redo']);
  });

  it('a cancel during the run cancels it and waits for it before the run ends', async () => {
    const log: string[] = [];
    const base = heldBase(log);
    let architectStarted = false;
    const run = await runCr(bundle, {
      input: crInput('base-run-cancel', definition),
      timeSkipping: false,
      activities: { baseVerificationFn: base.fn },
      execute(call) {
        architectStarted = true;
        log.push(call.activityType);
        // The design step never finishes on its own: it runs until the cancel reaches it.
        const context = Context.current();
        const beat = setInterval(() => {
          context.heartbeat();
        }, 50);
        return context.cancelled.finally(() => {
          clearInterval(beat);
        });
      },
      async drive(handle) {
        await until(() => architectStarted && log.includes('base:start'));
        await handle.cancel();
      },
    });
    expect(run.result?.finalStatus ?? 'cancelled').toBe('cancelled');
    expect(log).toContain('base:cancelled');
    expect(log).not.toContain('base:done');
  });

  it('a redo during the run stops it first, then runs it again for the next attempt', async () => {
    const log: string[] = [];
    const base = heldBase(log);
    let redone = false;
    const run = await runCr(bundle, {
      input: crInput('base-run-redo', definition),
      timeSkipping: false,
      activities: {
        baseVerificationFn: base.fn,
        prepareRedoFn: () => {
          log.push('prepareRedo');
          return Promise.resolve({ outcome: 'none', number: null });
        },
      },
      async execute(call, r) {
        log.push(call.activityType);
        if (call.activityType === 'solution_architect' && !redone) {
          redone = true;
          // The redo is accepted while the architect still runs and the base run is held.
          const handle = r.env.client.workflow.getHandle('cr-base-run-redo');
          const receipt = await signalV9(handle, 'redoFromStep', { stepIndex: 0, phaseId: null });
          expect(receipt.accepted).toBe(true);
        }
        if (call.activityType === 'release_planner') expect(log).toContain('base:done');
        if (
          call.activityType === 'solution_architect' &&
          log.filter((e) => e === 'base:start').length > 1
        )
          base.release();
        return delivered(call);
      },
    });
    expect(run.error).toBeNull();
    const cancelled = log.indexOf('base:cancelled');
    expect(cancelled).toBeGreaterThan(-1);
    expect(log.indexOf('prepareRedo')).toBeGreaterThan(cancelled);
    expect(log.filter((entry) => entry === 'base:start')).toHaveLength(2);
    expect(log.at(-1)).toBe('release_planner');
  });
});

it('continue-as-new waits while the base run is still running', async () => {
  const env = await TestWorkflowEnvironment.createLocal({
    server: { extraArgs: ['--dynamic-config-value', 'limit.historyCount.suggestContinueAsNew=70'] },
  });
  const bundle = await bundleCr();
  const steps: WorkflowStepRow[] = [
    ...Array.from({ length: 10 }, (_, i) => activity(`design_${String(i)}`, i)),
    activity('release_planner', 10),
  ];
  const can: WorkflowDefinitionRow = { ...definition, id: 'base-run-can', steps };
  const input: CrWorkflowInput = crInput('base-run-can', can);
  const log: string[] = [];
  const base = heldBase(log);
  const calls: { activityType: string; epoch: number; baseDone: boolean }[] = [];
  const states: CrProgressState[] = [];
  const worker = await createV9Worker({
    connection: env.nativeConnection,
    taskQueue: 'base-run-can',
    workflowBundle: bundle,
    activities: {
      publishEventFn: () => Promise.resolve(),
      cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
      cleanupCrWorktreeFn: () => Promise.resolve(),
      projectCrStateFn: ({ state }: { state: CrProgressState }) => {
        states.push(structuredClone(state));
        return Promise.resolve();
      },
      baseVerificationFn: base.fn,
      executeActivityFn: (call: { activityType: string; workflowExecutionEpoch: number }) => {
        calls.push({
          activityType: call.activityType,
          epoch: call.workflowExecutionEpoch,
          baseDone: log.includes('base:done'),
        });
        // Halfway through the design steps the base run finishes.
        if (call.activityType === 'design_6') base.release();
        return Promise.resolve({
          activityRecordId: `record-${String(call.workflowExecutionEpoch)}-${activityInfo().activityId}`,
          result: { status: 'success', outputData: null, artifacts: [] },
        });
      },
    },
  });
  try {
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        taskQueue: 'base-run-can',
        workflowId: 'cr-base-run-can',
        args: [input],
      });
      expect((await handle.result()).finalStatus).toBe('completed');
    });
    // Every step of a new execution came after the base run settled; and one did happen.
    expect(calls.filter((call) => call.epoch > 0).every((call) => call.baseDone)).toBe(true);
    expect(Math.max(...calls.map((call) => call.epoch))).toBeGreaterThan(0);
    // One run in the first execution; each later one asks once more and is answered at once (the
    // activity's "already recorded" — here the held gate, long open).
    expect(base.calls.length).toBeGreaterThanOrEqual(2);
    expect(log.indexOf('base:done')).toBe(1);
    expect(states.at(-1)?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
  } finally {
    await env.teardown();
  }
}, 60_000);
