// An agent step whose result is over Temporal's blob limit (failure-logging-and-diagnosis 3.1):
// what the CR workflow receives when `RespondActivityTaskCompleted` carries ~3 MB.
//
// It runs on `TestWorkflowEnvironment.createLocal()` — the dev server enforces the 2 MB blob
// limit; the time-skipping server does not — with the REAL CR workflow and a scripted
// `executeActivityFn` that returns a 3 MB `outputData.summary`. The assertions pin what was
// observed, so the inference CR-12 rested on is a fact (Temporal CLI 1.9.1, server 1.32.0):
//
//   - the server does not refuse the RPC: it logs "Blob data size exceeds the warning limit"
//     (frontend, operation RespondActivityTaskCompleted) and records the attempt FAILED instead —
//     `ActivityTaskFailed` with a `ServerFailure` "Complete result exceeds size limit.",
//     nonRetryable, retry state NON_RETRYABLE_FAILURE. No completion is recorded and the worker
//     sees no error (no SDK or core line on the worker side);
//   - the workflow receives `ActivityFailure` → cause `ServerFailure` with that message
//     (failureKind `server`); the step does not retry, and the CR parks it as an `error`
//     (blocked, resume/redo allowed) whose reason evidence carries the message and
//     `failure: { type: 'ServerFailure', failureKind: 'server', nonRetryable: true }`;
//   - Resume runs the step again (a new activity, so a new record); this time its result is under
//     the limit, and the pipeline runs on to its end: completed, in the same generation.
//
// Run alone with
// `pnpm --filter @rogo/api exec vitest run --project sim test/sim/oversize-result.sim.spec.ts`;
// `pnpm check` does not run the sim project.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { resumeSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { untilWaiting } from './_parked.js';
import {
  bundleV9WorkflowCode,
  createV9Worker,
  queryStatus,
  readV9Evidence,
  signalV9,
} from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const TASK_QUEUE = 'oversize-result-sim';
const STEP = 'design_triage';
// Over Temporal's 2 MB blob error limit, under gRPC's 4 MB message limit — CR-12's 3.1 MB.
const OVERSIZE_BYTES = 3_000_000;
// The server's text when it refuses the completion (temporal server
// `FailureReasonCompleteResultExceedsLimits`).
const SIZE_MESSAGE = 'Complete result exceeds size limit.';

const SCOPE: ScopeContext = {
  changeRequestId: 'os-cr',
  repositoryId: 'os-repo',
  repositoryName: 'os-repo-name',
  projectId: 'os-project',
  projectName: 'os-project-name',
  productId: 'os-product',
  productName: 'os-product-name',
  customerId: 'os-customer',
  customerName: 'os-customer-name',
  clientId: 'os-client',
  clientName: 'os-client-name',
};

function activityStep(stepIndex: number, activityType: string): WorkflowStepRow {
  return {
    id: `act-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: {},
  };
}

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `os-${kind}`,
    name: `os-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

function crInput(crId: string): CrWorkflowInput {
  return {
    changeRequestId: crId,
    correlationId: `corr-${crId}`,
    definition: definition('cr', [activityStep(0, STEP), activityStep(1, 'after')]),
    phaseDefinition: definition('phase', []),
    scopeContext: { ...SCOPE, changeRequestId: crId },
  };
}

interface World {
  calls: string[];
  recordIds: string[];
  events: { type: string; data: Record<string, unknown> }[];
  states: CrProgressState[];
}

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  withinMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting until ${what}`);
}

describe('an agent step result over the blob limit (sim, dev server)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('the server fails the attempt; the workflow parks the step as an error naming the size; Resume completes', async () => {
    const w: World = { calls: [], recordIds: [], events: [], states: [] };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities: {
          executeActivityFn: (input: ExecuteActivityFnInput) => {
            w.calls.push(input.activityType);
            const activityRecordId = input.recordId ?? 'unallocated';
            w.recordIds.push(activityRecordId);
            // Only the step's first run is over the limit: the run Resume starts is not.
            const oversize = input.activityType === STEP && !w.calls.slice(0, -1).includes(STEP);
            const summary = oversize ? 'x'.repeat(OVERSIZE_BYTES) : 'ok';
            return Promise.resolve({
              activityRecordId,
              result: { status: 'success', outputData: { shape: 'raw', summary }, artifacts: [] },
            });
          },
          publishEventFn: (event: { type: string; data: Record<string, unknown> }) => {
            w.events.push({ type: event.type, data: event.data });
            return Promise.resolve();
          },
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            w.states.push(structuredClone(state));
            return Promise.resolve();
          },
          transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
          synthesizePhasesFn: () => Promise.resolve([]),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          resolvePanelsFn: () => Promise.resolve({}),
          prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
        },
      });
      await worker.runUntil(async () => {
        const input = crInput(`os-${String(Date.now())}`);
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `cr-${input.changeRequestId}`,
          taskQueue: TASK_QUEUE,
        });
        await until('the step parks', () => w.states.some((s) => s.park?.kind === 'error'));
        await untilWaiting(handle);

        // What the server recorded for the attempt: the completion never landed — the history
        // holds an ActivityTaskFailed with a non-retryable ServerFailure, never a Completed.
        const events = (await handle.fetchHistory()).events ?? [];
        const executeIds = new Set(
          events
            .filter(
              (e) =>
                e.activityTaskScheduledEventAttributes?.activityType?.name === 'executeActivityFn',
            )
            .map((e) => String(e.eventId)),
        );
        expect(executeIds.size).toBe(1);
        const completedExecute = events.filter((e) =>
          executeIds.has(String(e.activityTaskCompletedEventAttributes?.scheduledEventId)),
        );
        expect(completedExecute).toHaveLength(0);
        const failed = events.flatMap((e) =>
          e.activityTaskFailedEventAttributes == null ? [] : [e.activityTaskFailedEventAttributes],
        );
        expect(failed).toHaveLength(1);
        expect(executeIds.has(String(failed[0]?.scheduledEventId))).toBe(true);
        expect(failed[0]?.failure?.message).toBe(SIZE_MESSAGE);
        expect(failed[0]?.failure?.serverFailureInfo?.nonRetryable).toBe(true);
        expect(failed[0]?.failure?.applicationFailureInfo ?? null).toBeNull();
        // RETRY_STATE_NON_RETRYABLE_FAILURE: no retry, whatever the proxy's maximumAttempts.
        expect(failed[0]?.retryState).toBe(2);

        // The step ran once and the CR parks it as an error (never fails): blocked, resumable.
        expect(w.calls).toEqual([STEP]);
        expect((await queryStatus(handle)).status).toBe('blocked');
        const park = w.states.find((s) => s.park?.kind === 'error')?.park;
        expect(park).toMatchObject({
          kind: 'error',
          stepKey: 'cr/act-0',
          allowedInputs: ['resume', 'redo'],
          reasonRef: { kind: 'event' },
        });

        // The park's reason names the size failure, and its `failure` the class (2.2).
        const reasonId = park?.reasonRef?.id;
        if (reasonId === undefined) throw new Error('the park has no reason evidence');
        const evidence = readV9Evidence(env.nativeConnection, reasonId);
        expect(JSON.stringify(evidence)).toContain(SIZE_MESSAGE);
        expect(evidence).toMatchObject({
          failure: {
            type: 'ServerFailure',
            failureKind: 'server',
            nonRetryable: true,
            activityType: STEP,
          },
        });

        // Resume: the step runs again, on a new record, under the limit this time; the pipeline
        // runs on and completes, in the generation it parked in.
        expect((await signalV9(handle, resumeSignal)).accepted).toBe(true);
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
        expect(w.calls).toEqual([STEP, STEP, 'after']);
        expect(w.recordIds[1]).not.toBe(w.recordIds[0]);
        const final = w.states.at(-1);
        expect(final?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
        expect(final?.generation).toBe(0);
        expect(final?.steps['cr/act-0']).toMatchObject({ status: 'success' });
      });
    } finally {
      await env.teardown();
    }
  }, 120_000);
});
