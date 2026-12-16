// A person at a gate, in a sim: the run reaches a step a person owes, waits on its ticket, and the
// test decides it — approve, reject (with the comments a person writes) or abandon — then reads the
// next cycle. The real `crWorkflow` runs under @temporalio/testing with mock activities, as every
// sim does; what this file adds is the person's half and one place to run a scenario.
//
// The executor says a person owes a step by answering `waiting` with the ticket it opened
// (`ticketFor`): the workflow parks `verdict_wait` on that ticket and waits. A person's verdict is a
// `crInput` Update (`decide`, through `_v9.ts`'s `signalV9`), and the gate reads it as the
// validator's result: approved passes, rejected sends the comments to the producer's revise turn,
// abandoned is no verdict. Every call gets its own ticket (`ticket-<recordId>`), so a gate's second
// cycle opens a new one — `untilTicket(handle, type, { after })` waits for exactly that.
//
//   const run = await runCr(bundle, {
//     input: crInput(definition),
//     execute: (call) =>
//       call.activityType === 'cr_reviewer' ? ticketFor(call) : delivered(call),
//     drive: async (handle) => {
//       const first = await untilTicket(handle, 'cr_reviewer');
//       await decide(handle, 'cr_reviewer', 'rejected', { comments: 'src/a.ts:1 is wrong' });
//       const second = await untilTicket(handle, 'cr_reviewer', { after: first.ticketId });
//       await decide(handle, 'cr_reviewer', 'approved');
//     },
//   });
//   expect(run.result.finalStatus).toBe('completed');
//
// `runCr` owns the environment (a fresh time-skipping test server per run, the pattern of
// design-panel.sim / worker-interrupted.sim; `timeSkipping: false` for a plain local dev server),
// the worker and the recorders — every `executeActivityFn` call, every projected state, every
// published event. No sleeps: every wait polls the run and gives up after a bound.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkerOptions, WorkflowBundleWithSourceMap } from '@temporalio/worker';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type { CrInputReceipt } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import type { DesignCorrectionEvidenceInput } from '../../src/change-requests/core/review-protocol/design-correction-evidence-read.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { mockDesignCorrectionEvidence } from './_evidence.js';
import { untilWaiting } from './_parked.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

export type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

// The workflow bundle, built once per spec file (`beforeAll`, ~5–10 s).
export function bundleCr(): Promise<WorkflowBundleWithSourceMap> {
  return bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
}

// ── The run's input ──────────────────────────────────────────────────────────

export function scopeOf(changeRequestId: string): ScopeContext {
  return {
    changeRequestId,
    repositoryId: `${changeRequestId}-repo`,
    repositoryName: `${changeRequestId}-repo`,
    projectId: 'project',
    projectName: 'project',
    productId: 'product',
    productName: 'product',
    customerId: 'customer',
    customerName: 'customer',
    clientId: 'client',
    clientName: 'client',
  };
}

// A CR's input on these definitions (the phase definition defaults to one with no steps).
export function crInput(
  changeRequestId: string,
  definition: WorkflowDefinitionRow,
  phaseDefinition?: WorkflowDefinitionRow,
  extra?: Partial<CrWorkflowInput>,
): CrWorkflowInput {
  return {
    changeRequestId,
    correlationId: `corr-${changeRequestId}`,
    definition,
    phaseDefinition: phaseDefinition ?? { ...definition, kind: 'phase', steps: [] },
    scopeContext: scopeOf(changeRequestId),
    // A frozen definition's identity: the plan review's design correction names it.
    definitionHash: 'c'.repeat(64),
    ...extra,
  };
}

// ── What a mock executor answers ─────────────────────────────────────────────

// A step that delivered: `success` with this output (default: an approving decision, which a
// producer ignores and a reviewer passes on). Any keys: past the Temporal payload boundary the
// workflow reads an output's keys, never its typed union.
export function delivered(
  call: ExecuteActivityFnInput,
  outputData?: Record<string, unknown>,
): ExecuteActivityFnResult {
  const output = outputData ?? { decision: 'approved' };
  return {
    activityRecordId: call.recordId ?? `rec-${call.activityType}`,
    result: {
      status: 'success',
      outputData: output as unknown as ExecuteActivityFnResult['result']['outputData'],
      artifacts: [],
    },
  };
}

// A reviewer that rejected, with the comments its revise turn is handed.
export function rejected(call: ExecuteActivityFnInput, comments: string): ExecuteActivityFnResult {
  return delivered(call, { decision: 'rejected', comments });
}

// The ticket a person owes for this call: one per call (the call's preallocated record), so a
// gate's next cycle asks on a new one.
export function ticketIdOf(call: ExecuteActivityFnInput): string {
  const id = call.recordId ?? `${call.activityType}-${String(call.cycle ?? 1)}`;
  return `ticket-${id}`;
}

// The executor's answer for a step a person owes: `waiting` on its ticket.
export function ticketFor(
  call: ExecuteActivityFnInput,
  ticketId = ticketIdOf(call),
): ExecuteActivityFnResult {
  return {
    activityRecordId: call.recordId ?? ticketId,
    result: {
      status: 'waiting',
      outputData: null,
      artifacts: [],
      waiting: {
        ticketId,
        slot: {
          changeRequestId: call.changeRequestId,
          phaseId: call.phaseId ?? null,
          activityType: call.activityType,
          stepKey: call.stepId ?? call.activityType,
        },
      },
    },
  };
}

// ── Reading the run ──────────────────────────────────────────────────────────

export async function stateOf(handle: Handle): Promise<CrProgressState> {
  return (await handle.query<{ state: CrProgressState }>('getState')).state;
}

// Resolves with the run's state once `predicate` holds AND the run has taken in everything
// (`untilWaiting`): what it returns is what the run sits on, not a state in passing. Throws after
// `withinMs` of real time, naming where the run is.
export async function untilState(
  handle: Handle,
  predicate: (state: CrProgressState) => boolean,
  withinMs = 8000,
): Promise<CrProgressState> {
  const deadline = Date.now() + withinMs;
  for (;;) {
    const state = await stateOf(handle);
    if (predicate(state)) {
      await untilWaiting(handle, Math.max(1000, deadline - Date.now()));
      const settled = await stateOf(handle);
      if (predicate(settled)) return settled;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `the run never reached the expected state: ${JSON.stringify({ position: state.position, park: state.park })}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export interface OpenTicket {
  state: CrProgressState;
  ticketId: string;
}

// Resolves once the run waits on a person's verdict for `activityType` on a ticket other than
// `after` (the previous cycle's): the run's settled state and the ticket it waits on.
export async function untilTicket(
  handle: Handle,
  activityType: string,
  options: { after?: string; withinMs?: number } = {},
): Promise<OpenTicket> {
  const open = (state: CrProgressState): string | undefined => {
    if (state.park?.kind !== 'verdict_wait') return undefined;
    const refs = [state.park.sourceRef, ...(state.park.sourceRefs ?? [])];
    return refs.find(
      (ref) =>
        ref?.kind === 'ticket' &&
        ref.id !== options.after &&
        state.position.activityType === activityType,
    )?.id;
  };
  const state = await untilState(handle, (s) => open(s) !== undefined, options.withinMs);
  const ticketId = open(state);
  if (ticketId === undefined) throw new Error('the ticket closed while it was read');
  return { state, ticketId };
}

// ── The person ───────────────────────────────────────────────────────────────

export type PersonOutcome = 'approved' | 'rejected' | 'abandoned';

// What a person's verdict carries beside its outcome: a reject's `comments`, and the `routing` the
// ticket's resolve route adds to the validator's output (e.g. `gateFailedList`, the gate's own
// send-back reasons a person's rejection leaves standing).
export interface PersonSays {
  comments?: string;
  routing?: Record<string, unknown>;
}

// A person's verdict on the ticket the run waits on for `activityType`, as the ticket's resolve
// route sends it. Throws when the run refuses it.
export async function decide(
  handle: Handle,
  activityType: string,
  outcome: PersonOutcome,
  says: PersonSays = {},
): Promise<CrInputReceipt> {
  const receipt = await signalV9(handle, 'submitHumanVerdict', { activityType, outcome, ...says });
  if (!receipt.accepted) {
    throw new Error(`the run refused the ${outcome} verdict: ${JSON.stringify(receipt)}`);
  }
  return receipt;
}

// ── One run ──────────────────────────────────────────────────────────────────

export interface PublishedEvent {
  type: string;
  data: Record<string, unknown>;
}

export interface CrRun {
  env: TestWorkflowEnvironment;
  // Every executor call, in order, as the workflow sent it.
  calls: ExecuteActivityFnInput[];
  // Every state the workflow projected, in order.
  states: CrProgressState[];
  // Every event the workflow published (`publishEventFn`), in order.
  events: PublishedEvent[];
}

export interface RunCrOptions<T> {
  input: CrWorkflowInput;
  // The mock executor. A call that throws fails its activity as the real one would.
  execute: (
    call: ExecuteActivityFnInput,
    run: CrRun,
  ) => Promise<ExecuteActivityFnResult> | ExecuteActivityFnResult;
  // Activities beside the executor (they override the defaults below); a function is handed the
  // run's recorders, for an activity that reads what the run has done so far.
  activities?: WorkerOptions['activities'] | ((run: CrRun) => WorkerOptions['activities']);
  // The environment: time-skipping (the default) — a workflow timer fires as soon as the run waits
  // on nothing else, and the dev server's own delays between tasks go with it — or `false`, a
  // plain local dev server on real time.
  timeSkipping?: boolean;
  workflowId?: string;
  // Worker options beside the connection, queue, bundle and activities. The heartbeat throttle is
  // the production worker's (`createV9Worker`) unless a scenario sets its own.
  worker?: Partial<
    Omit<WorkerOptions, 'connection' | 'taskQueue' | 'workflowBundle' | 'activities'>
  >;
  // Drives the run (decide its tickets, cancel it, …) and returns what the test asserts on; the run's
  // result is awaited after it.
  drive?: (handle: Handle, run: CrRun) => Promise<T>;
  // Await the workflow's result after `drive` (default true). False for a run left parked.
  awaitResult?: boolean;
}

export interface CrOutcome<T> extends CrRun {
  // The workflow's result, or the error it closed with, or null when not awaited.
  result: CrWorkflowResult | null;
  error: unknown;
  driven: T;
}

// Runs one CR on a fresh environment and tears it down. The defaults answer what every run asks
// beside its executor: the event sink, open tickets' cancel, the worktree cleanup, no panels, no
// redo to prepare, phases from `synthesizePhasesFn` (none), the plan review's design capture, no preview
// lease.
export async function runCr<T = void>(
  bundle: WorkflowBundleWithSourceMap,
  options: RunCrOptions<T>,
): Promise<CrOutcome<T>> {
  const env =
    options.timeSkipping === false
      ? await TestWorkflowEnvironment.createLocal()
      : await TestWorkflowEnvironment.createTimeSkipping();
  const run: CrRun = { env, calls: [], states: [], events: [] };
  const taskQueue = `sim-${options.input.changeRequestId}`;
  const own =
    typeof options.activities === 'function' ? options.activities(run) : options.activities;
  try {
    const worker = await createV9Worker({
      ...options.worker,
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle: bundle,
      activities: {
        publishEventFn: (event: PublishedEvent) => {
          run.events.push(structuredClone(event));
          return Promise.resolve();
        },
        cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
        cleanupCrWorktreeFn: () => Promise.resolve(),
        resolvePanelsFn: () => Promise.resolve({}),
        prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
        synthesizePhasesFn: () => Promise.resolve([]),
        transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
        // The repository deploys no preview: the preview step needs no lease.
        acquirePreviewLeaseFn: () => Promise.resolve({ kind: 'not_needed' }),
        // The plan review's capture of the design deliveries its reviewers see: every one, digested.
        captureAcceptedDesignDeliveriesFn: ({
          deliveries,
        }: {
          deliveries: { stepKey: string; activityType: string; recordId: string }[];
        }) =>
          Promise.resolve({
            ok: true,
            deliveries: deliveries.map((delivery) => ({
              ...delivery,
              payloadDigest: 'a'.repeat(64),
              ledgerDigest: 'b'.repeat(64),
            })),
          }),
        // On a definition whose rows carry their level, the plan round's correction evidence off
        // its reviewer records (3.3), in place of the capture: the real identity read, no escapes.
        designCorrectionEvidenceFn: (requested: DesignCorrectionEvidenceInput) =>
          mockDesignCorrectionEvidence(options.input, requested, run.calls),
        ...own,
        projectCrStateFn: async (projected: { state: CrProgressState }) => {
          run.states.push(structuredClone(projected.state));
          const project: unknown = Reflect.get(own ?? {}, 'projectCrStateFn');
          if (typeof project === 'function')
            await (project as (p: unknown) => Promise<unknown>)(projected);
        },
        executeActivityFn: async (call: ExecuteActivityFnInput) => {
          run.calls.push(structuredClone(call));
          return options.execute(call, run);
        },
      },
    });
    return await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        args: [options.input],
        workflowId: options.workflowId ?? `cr-${options.input.changeRequestId}`,
        taskQueue,
      });
      const driven = (await options.drive?.(handle, run)) as T;
      let result: CrWorkflowResult | null = null;
      let error: unknown = null;
      if (options.awaitResult !== false) {
        try {
          result = await handle.result();
        } catch (failure) {
          error = failure;
        }
      }
      return { ...run, result, error, driven };
    });
  } finally {
    await env.teardown();
  }
}

// The activity types the run's executor was called for, in order (`calls`, mapped).
export function typesOf(calls: readonly ExecuteActivityFnInput[]): string[] {
  return calls.map((call) => call.activityType);
}
