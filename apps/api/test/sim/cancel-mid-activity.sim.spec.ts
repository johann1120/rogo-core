// Cancellation is real (architecture-review Phase 5), on the REAL `crWorkflow` and the REAL default
// CR definition: the first activity (design triage) sits in flight — the REAL `executeActivityFn`
// over an executor that would run for two minutes — and the change request is cancelled under it.
// The api asks Temporal to cancel; the running attempt hears of it through the activity's own
// heartbeat, under the production worker's heartbeat throttle (nothing here shortens either), and
// stops within a few seconds; the workflow closes `cancelled` and no step succeeded or ran after
// the cancel.
//
// Moved from test/e2e/cancel-mid-activity (_plans/e2e-to-integration-tests/inventory.md). The e2e
// held the attempt with a worker fault (`_faults.ts`); here the mock is the attempt.

import { Context } from '@temporalio/activity';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  ActivityCancelledError,
  WorkerInterruptedError,
} from '../../src/change-requests/core/domain/cancellation.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { freezeGateValidatorRoles } from '../../src/change-requests/core/pipeline/freeze-gate-validator-roles.js';
import type { IActivityExecutor } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { makeExecuteActivityFn } from '../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import { bundleCr, crInput, delivered, runCr, stateOf, typesOf } from './_human.js';

// How long the in-flight attempt would run if nothing cancelled it.
const ATTEMPT_MS = 120_000;
// How soon after the cancel the running attempt must have stopped: the activity's 2 s beat plus the
// worker's 2 s heartbeat throttle, and room for a loaded box. The SDK's defaults (a 20 s beat, a
// throttle of up to 60 s) miss it.
const STOP_BOUND_MS = 8000;
// The cancel comes after this many of the attempt's heartbeats: the first beat reaches the server
// at once whatever the throttle, so a cancel before the second would not show what holds the later
// ones back — and a long step is cancelled long after its first beat.
const BEATS_BEFORE_CANCEL = 2;

// A promise and the function that resolves it, for a moment the run reaches.
function latch<T = void>(): { promise: Promise<T>; settle: (value: T) => void } {
  let resolveFn: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, settle: (value: T) => resolveFn?.(value) };
}

// Resolves with the promise's value, or with `late` once `ms` has passed.
function within<T>(promise: Promise<T>, ms: number): Promise<T | 'late'> {
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => {
      resolve('late');
    }, ms);
  });
  return Promise.race([promise, bound]).finally(() => {
    clearTimeout(timer);
  });
}

describe('cancel mid-activity (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleCr();
  }, 120_000);

  it('a cancel during a running attempt stops it within seconds and closes the workflow cancelled', async () => {
    // `heardAs`: the reason Temporal stopped the attempt with, as its heartbeat heard it —
    // `CANCELLED`, or `NOT_FOUND` once the cancelled run has closed (a cancel does not wait for the
    // attempt to acknowledge it) — never `WORKER_SHUTDOWN`, which would mean nothing reached it
    // while the run was open. `abortedWith`: what the activity aborted the executor with.
    const seen: { heardAs: string | null; abortedWith: unknown; finished: boolean } = {
      heardAs: null,
      abortedWith: null,
      finished: false,
    };
    const started = latch();
    const beaten = latch();
    const stopped = latch<number>();

    // Runs until the activity aborts it, or delivers after ATTEMPT_MS. It never heartbeats itself:
    // the activity's own timer beat is what carries the cancel to it. It counts those beats by
    // wrapping the attempt context's heartbeat sink (`Context.heartbeat` calls it), which the
    // SDK offers no hook for.
    const executor: IActivityExecutor = {
      execute: (input, opts) => {
        const context = Context.current();
        const temporal = context.cancellationSignal;
        const send = Reflect.get(context, 'heartbeatFn') as (details?: unknown) => void;
        let beats = 0;
        Reflect.set(context, 'heartbeatFn', (details?: unknown) => {
          beats += 1;
          if (beats === BEATS_BEFORE_CANCEL) beaten.settle();
          send(details);
        });
        return new Promise((resolve, reject) => {
          const signal = opts?.signal;
          const done = setTimeout(() => {
            seen.finished = true;
            resolve(delivered(input, { summary: 'late' }));
          }, ATTEMPT_MS);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(done);
              stopped.settle(Date.now());
              const reason: unknown = temporal.reason;
              seen.heardAs = reason instanceof Error ? reason.message : String(reason);
              seen.abortedWith = signal.reason;
              reject(signal.reason as Error);
            },
            { once: true },
          );
          started.settle();
        });
      },
    };
    const executeActivityFn = makeExecuteActivityFn({ executor });

    const startedAt = Date.now();
    const run = await runCr(bundle, {
      input: crInput(
        'cancel-mid-activity',
        freezeGateValidatorRoles(buildDefaultDefinition('cr')),
        freezeGateValidatorRoles(buildDefaultDefinition('phase')),
      ),
      execute: (call) =>
        call.activityType === 'design_triage'
          ? executeActivityFn(call)
          : Promise.resolve(delivered(call)),
      drive: async (handle) => {
        // The first activity is in flight: this is "mid-activity".
        expect(await within(started.promise, 15_000)).not.toBe('late');
        const running = await stateOf(handle);
        expect(running.lifecycle.kind).toBe('active');
        expect(running.position.activityType).toBe('design_triage');
        // Long enough to see a beat held back: under the SDK's 20 s beat this waits 40 s.
        expect(await within(beaten.promise, 60_000)).not.toBe('late');
        await handle.cancel();
        const cancelledAt = Date.now();
        // The cancel reaches the running attempt — before the run is over and its worker stops.
        const stoppedAt = await within(stopped.promise, STOP_BOUND_MS);
        return stoppedAt === 'late' ? null : stoppedAt - cancelledAt;
      },
    });
    const elapsed = Date.now() - startedAt;

    // The attempt stopped within the bound of the cancel, through its heartbeat — not the worker
    // stopping under it — and as a cancel, not an interruption.
    expect(run.driven).not.toBeNull();
    expect(run.driven).toBeLessThan(STOP_BOUND_MS);
    expect(['CANCELLED', 'NOT_FOUND']).toContain(seen.heardAs);
    expect(seen.abortedWith).toBeInstanceOf(ActivityCancelledError);
    expect(seen.abortedWith).not.toBeInstanceOf(WorkerInterruptedError);
    expect(seen.finished).toBe(false);
    expect(elapsed).toBeLessThan(ATTEMPT_MS / 4);
    // The workflow closed cancelled.
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('cancelled');
    expect(run.states.at(-1)?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'cancelled' });
    // Nothing succeeded and nothing ran after the cancel.
    expect(typesOf(run.calls)).toEqual(['design_triage']);
    const steps = run.states.flatMap((state) => Object.values(state.steps));
    expect(steps.filter((step) => step.status === 'success')).toEqual([]);
  });
});
