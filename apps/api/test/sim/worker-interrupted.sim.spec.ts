import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { bundleV9WorkflowCode, createV9Worker, readV9Evidence, signalV9 } from './_v9.js';

// A worker that goes away under an agent step (_plans/mvp-rework/01-session-resume.md, Decision 7;
// intended baseline changes 4, 5 and 9), under @temporalio/testing against the REAL CR workflow:
//
//   - a heartbeat-timed-out attempt (the hard death: SIGKILL, OOM, host loss) parks with
//     `cause: 'interrupted'`, and Resume re-runs the step;
//   - a start-to-close timeout (the step's ceiling) parks as the error it is, with no cause;
//   - a worker shut down mid-attempt: the REAL `executeActivityFn` returns the interrupted result
//     once Temporal cancels the run with `workerShutdown`; the next worker parks it interrupted;
//   - an `ApplicationFailure` of type `WorkerShutdown` (how Temporal's core reports an attempt the
//     worker did not finish by its force time) parks interrupted;
//   - inside a review gate, at CR level and in a phase: an interrupted reviewer, and a producer
//     interrupted in its revise turn after cycle 1, each park interrupted, and Resume re-enters
//     the gate at that cycle running only the seats with no decision (`interrupted-gate-reentry`).
//
// A heartbeat timeout is a real one, on the test server's real clock (it does not skip an activity's
// timeouts): the change request freezes the setting's floor, 30 seconds, so two cases cost that
// much wall clock each; the others interrupt through a `WorkerShutdown` failure, at once. A real
// start-to-close timeout is out of reach here (the setting's floor is 30 minutes), so that case's
// activity reports the failure the server reports — an `ActivityFailure` whose cause is a
// `TimeoutFailure` of type `START_TO_CLOSE`. Reviewers of one round run in parallel, so a round's
// calls are compared as a set (`expectCalls`).
//
// Run with `CAPTURE_WORKER_INTERRUPTED_HISTORY=1` it writes the CR-level interrupted reviewer's
// history to `test/fixtures/histories/gate-interrupted-reentry.json` (fixtures README).

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState, CrStateInput } from '@rogo/api-schemas';

import { Context } from '@temporalio/activity';
import { ApplicationFailure, TimeoutFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type { IActivityExecutor } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import type { CrInputReceipt } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { makeExecuteActivityFn } from '../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { resumeSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import type { FrozenSettings } from '../../src/platform/core/domain/settings/frozen.js';
import { AGENT_STEP_HEARTBEAT_TIMEOUT_MS } from '../../src/platform/core/domain/settings/workflow.js';
import { untilWaiting } from './_parked.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const FIXTURE = fileURLToPath(
  new URL('../fixtures/histories/gate-interrupted-reentry.json', import.meta.url),
);
const CAPTURE = process.env['CAPTURE_WORKER_INTERRUPTED_HISTORY'] === '1';

const TASK_QUEUE = 'wi-sim';
const MARKER = 'interrupted-gate-reentry';

const SCOPE: ScopeContext = {
  changeRequestId: 'wi-cr',
  repositoryId: 'wi-repo',
  repositoryName: 'wi-repo-name',
  projectId: 'wi-project',
  projectName: 'wi-project-name',
  productId: 'wi-product',
  productName: 'wi-product-name',
  customerId: 'wi-customer',
  customerName: 'wi-customer-name',
  clientId: 'wi-client',
  clientName: 'wi-client-name',
};

// ── the scripted world ─────────────────────────────────────────────────────

// What one call of `<activityType>@<cycle>` does: deliver, or be interrupted one of three ways.
type Answer =
  | 'ok'
  | 'approve'
  | 'reject'
  // Never heartbeats and never returns until the case releases it: its heartbeat times out.
  | 'hang'
  // Throws what Temporal's core reports for an attempt a shutting-down worker did not finish.
  | 'shutdown_failure'
  // Throws the failure the server reports for a start-to-close timeout.
  | 'start_to_close';

interface World {
  script: Map<string, Answer[]>;
  // Every call, `<activityType>@<cycle>` (cycle 0 outside a gate).
  calls: string[];
  events: { type: string; phaseId?: string; data: Record<string, unknown> }[];
  // The hung activities, released at the end of a case.
  hung: (() => void)[];
  states: CrProgressState[];
  connection?: object;
}

function world(script: Record<string, Answer[]>): World {
  return { script: new Map(Object.entries(script)), calls: [], events: [], hung: [], states: [] };
}

const keyOf = (input: { activityType: string; cycle?: number }): string =>
  `${input.activityType}@${String(input.cycle ?? 0)}`;

function delivered(answer: 'ok' | 'approve' | 'reject', n: number) {
  return {
    activityRecordId: `rec-${String(n)}`,
    result: {
      status: 'success',
      outputData:
        answer === 'ok'
          ? { shape: 'raw', summary: 'ok' }
          : {
              shape: 'review_decision',
              decision: answer === 'approve' ? 'approved' : 'rejected',
              comments: answer === 'reject' ? 'needs changes' : '',
            },
      artifacts: [],
    },
  };
}

function hang(w: World): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    const stop = (): void => {
      reject(new Error('released'));
    };
    w.hung.push(stop);
    Context.current().cancellationSignal.addEventListener('abort', stop, { once: true });
  });
}

function scriptedExecute(w: World) {
  return async (input: ExecuteActivityFnInput): Promise<unknown> => {
    const key = keyOf(input);
    w.calls.push(key);
    const answer = input.activityType === 'release_planner' ? 'ok' : w.script.get(key)?.shift();
    if (answer === undefined) throw ApplicationFailure.nonRetryable(`unscripted call ${key}`);
    if (answer === 'hang') return hang(w);
    if (answer === 'shutdown_failure') {
      throw ApplicationFailure.create({
        message: 'Worker is shutting down and this activity did not complete in time',
        type: 'WorkerShutdown',
        nonRetryable: true,
      });
    }
    if (answer === 'start_to_close') {
      throw new TimeoutFailure('activity StartToClose timeout', undefined, 'START_TO_CLOSE');
    }
    return delivered(answer, w.calls.length);
  };
}

function otherActivities(w: World): Record<string, (...args: never[]) => unknown> {
  return {
    publishEventFn: (event: { type: string; phaseId?: string; data: Record<string, unknown> }) => {
      w.events.push({
        type: event.type,
        data: event.data,
        ...(event.phaseId !== undefined && { phaseId: event.phaseId }),
      });
      return Promise.resolve();
    },
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      w.states.push(structuredClone(state));
      return Promise.resolve();
    },
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    synthesizePhasesFn: () =>
      Promise.resolve([
        {
          id: 'phase-1',
          changeRequestId: 'wi-cr',
          phaseNumber: 1,
          phaseName: 'P1',
          status: 'pending',
          description: null,
          commitSha: null,
        },
      ]),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    resolvePanelsFn: () => Promise.resolve({}),
    prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
  };
}

// ── definitions ────────────────────────────────────────────────────────────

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

function gateStep(stepIndex: number): WorkflowStepRow {
  return {
    id: `gate-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['rev_a', 'rev_b'],
      validatorRoles: fixtureValidatorRoles(['rev_a', 'rev_b']),
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

const PHASES_STEP: WorkflowStepRow = {
  id: 'phases',
  stepIndex: 1,
  nextStepIndex: null,
  kind: 'child_workflow',
  activityType: null,
  config: { workflowKind: 'phase', iterateOver: 'phases' },
};

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `wi-${kind}`,
    name: `wi-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

// The heartbeat timeout the change request froze: the setting's floor, so a hung attempt dies in
// 30 seconds rather than 90.
const HEARTBEAT_TIMEOUT_MS = 30_000;
const SETTINGS: FrozenSettings = { [AGENT_STEP_HEARTBEAT_TIMEOUT_MS.key]: HEARTBEAT_TIMEOUT_MS };

function crInput(crId: string, cr: WorkflowStepRow[], phase: WorkflowStepRow[] = []) {
  const input: CrWorkflowInput = {
    changeRequestId: crId,
    correlationId: `corr-${crId}`,
    definition: definition('cr', cr),
    phaseDefinition: definition('phase', phase),
    scopeContext: { ...SCOPE, changeRequestId: crId },
    settings: SETTINGS,
  };
  return input;
}

// The doer, its review gate, then one more step — at CR level, or as a phase's steps.
const GATED = [activityStep(0, 'producer'), gateStep(1), activityStep(2, 'after')];

// ── driving ────────────────────────────────────────────────────────────────

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  withinMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting until ${what}`);
}

// The calls in order, a round of parallel calls compared as a set: each group's calls, in any
// order, then the next group's.
function sorted(xs: readonly string[]): string[] {
  return xs.toSorted((a, b) => a.localeCompare(b));
}

function expectCalls(calls: readonly string[], groups: readonly (readonly string[])[]): void {
  let at = 0;
  const seen: string[][] = [];
  for (const group of groups) {
    seen.push(sorted(calls.slice(at, at + group.length)));
    at += group.length;
  }
  expect({ seen, rest: calls.slice(at) }).toEqual({ seen: groups.map((g) => sorted(g)), rest: [] });
}

// A run's result, read without unlocking time skipping (`handle.result()` would jump the clock to
// the server's 10-year run timeout while nothing else is pending): wait in real time for it to
// close, then read the completion event (as `preview-lease-wait.sim.spec.ts` does).
async function finish(handle: Handle): Promise<CrWorkflowResult> {
  await until(
    `${handle.workflowId} closes`,
    async () => (await handle.describe()).status.name !== 'RUNNING',
  );
  const last = (await handle.fetchHistory()).events?.at(-1);
  const data = last?.workflowExecutionCompletedEventAttributes?.result?.payloads?.[0]?.data;
  if (data === undefined || data === null) {
    throw new Error(
      `${handle.workflowId} did not complete (last event ${String(last?.eventType)})`,
    );
  }
  return JSON.parse(Buffer.from(data).toString('utf8')) as CrWorkflowResult;
}

// Let the projected park settle before sending its acknowledged typed resume.
async function resume(handle: Handle): Promise<void> {
  await untilWaiting(handle);
  await signalV9(handle, resumeSignal);
}

const parksOf = (w: World) => [
  ...new Map(
    w.states.flatMap((state) => (state.park === null ? [] : [[state.park.id, state] as const])),
  ).values(),
];
function expectPark(
  w: World,
  expected: {
    stepKey: string;
    activityType?: string | null;
    phaseId?: string | null;
    reason?: string;
    interrupted?: boolean;
  },
): void {
  const state = parksOf(w)[0];
  if (state?.park?.reasonRef == null || w.connection === undefined)
    throw new Error('missing projected park evidence');
  expect(parksOf(w)).toHaveLength(1);
  expect(state.park.stepKey).toBe(expected.stepKey);
  if (expected.activityType !== undefined)
    expect(state.position.activityType).toBe(expected.activityType);
  if (expected.phaseId !== undefined) expect(state.position.phaseId).toBe(expected.phaseId);
  const details = readV9Evidence(w.connection, state.park.reasonRef.id);
  if (expected.reason !== undefined) expect(details['reason']).toBe(expected.reason);
  const interruption = details['interrupted'];
  if (expected.interrupted === true) {
    expect(interruption).toMatchObject({
      cause: expect.stringMatching(/^(worker_shutdown|heartbeat)$/),
    });
    expect(state.park.cause.code).toMatch(/^(worker_shutdown|heartbeat)$/);
  } else if (expected.interrupted === false) expect(interruption).toBeNull();
}
const iteratedCycles = (w: World): unknown[] =>
  w.events.filter((e) => e.type === 'cr.gate.cycle.iterated').map((e) => e.data['cycle']);

// The patch markers a history recorded.
async function markersOf(handle: Handle): Promise<string[]> {
  const out: string[] = [];
  for (const event of (await handle.fetchHistory()).events ?? []) {
    const marker = event.markerRecordedEventAttributes;
    if (marker?.markerName !== 'core_patch') continue;
    const data = marker.details?.['patch-data']?.payloads?.[0]?.data;
    if (data === undefined || data === null) continue;
    const id: unknown = (JSON.parse(Buffer.from(data).toString('utf8')) as { id?: unknown }).id;
    if (typeof id === 'string') out.push(id);
  }
  return out;
}

// Waits for the step to start, then — in real time — for its heartbeat to time out and the
// step to park.
async function heartbeatDies(w: World, key: string, parks: number): Promise<void> {
  await until(`${key} starts`, () => w.calls.includes(key));
  await until('the step parks', () => parksOf(w).length === parks, HEARTBEAT_TIMEOUT_MS + 30_000);
}

// Cycle 1 rejects; the producer revises; cycle 2's rev_b is interrupted. Resume re-enters at
// cycle 2 and asks rev_b alone.
function reviewerInterrupted(how: Answer): Record<string, Answer[]> {
  return {
    'producer@0': ['ok'],
    'rev_a@1': ['reject'],
    'rev_b@1': ['approve'],
    'producer@2': ['ok'],
    'rev_a@2': ['approve'],
    'rev_b@2': [how, 'approve'],
    'after@0': ['ok'],
  };
}

// Cycle 1 rejects; the producer's revise turn is interrupted. Resume re-enters at the revise
// turn, then runs cycle 2.
function producerInterrupted(how: Answer): Record<string, Answer[]> {
  return {
    'producer@0': ['ok'],
    'rev_a@1': ['reject'],
    'rev_b@1': ['approve'],
    'producer@2': [how, 'ok'],
    'rev_a@2': ['approve'],
    'rev_b@2': ['approve'],
    'after@0': ['ok'],
  };
}

const BEFORE_PARK = [['producer@0'], ['rev_a@1', 'rev_b@1'], ['producer@2']];

describe('a worker that goes away under a step (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  interface Ctx {
    env: TestWorkflowEnvironment;
    start: (input: CrWorkflowInput) => Promise<Handle>;
  }

  // One time-skipping server and one worker running the scripted activities for the case.
  async function scenario(w: World, fn: (ctx: Ctx) => Promise<void>): Promise<void> {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    w.connection = env.nativeConnection;
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities: { ...otherActivities(w), executeActivityFn: scriptedExecute(w) },
      });
      await worker.runUntil(async () => {
        await fn({
          env,
          start: (input) =>
            env.client.workflow.start(crWorkflow, {
              args: [input],
              workflowId: `cr-${input.changeRequestId}`,
              taskQueue: TASK_QUEUE,
            }),
        });
        for (const release of w.hung) release();
      });
    } finally {
      await env.teardown();
    }
  }

  // ── plain steps ──────────────────────────────────────────────────────────

  it('a heartbeat timeout parks the step interrupted, and Resume re-runs it', async () => {
    const w = world({ 'solo@0': ['hang', 'ok'], 'after@0': ['ok'] });
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(
        crInput('wi-hb', [activityStep(0, 'solo'), activityStep(1, 'after')]),
      );
      await heartbeatDies(w, 'solo@0', 1);
      await resume(handle);
      expect((await finish(handle)).finalStatus).toBe('completed');
    });
    expectPark(w, {
      stepKey: 'cr/act-0',
      activityType: 'solo',
      reason: 'Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
      interrupted: true,
    });
    expect(w.calls).toEqual(['solo@0', 'solo@0', 'after@0']);
  }, 120_000);

  it('a start-to-close timeout is the step failing, not an interruption: no cause', async () => {
    const w = world({ 'solo@0': ['start_to_close', 'ok'] });
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(crInput('wi-stc', [activityStep(0, 'solo')]));
      await until('the step parks', () => parksOf(w).length === 1);
      await resume(handle);
      expect((await finish(handle)).finalStatus).toBe('completed');
    });
    expectPark(w, {
      stepKey: 'cr/act-0',
      activityType: 'solo',
      reason: 'activity StartToClose timeout',
      interrupted: false,
    });
  }, 120_000);

  it('an ApplicationFailure of type WorkerShutdown parks the step interrupted', async () => {
    const w = world({ 'solo@0': ['shutdown_failure', 'ok'] });
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(crInput('wi-asf', [activityStep(0, 'solo')]));
      await until('the step parks', () => parksOf(w).length === 1);
      await resume(handle);
      expect((await finish(handle)).finalStatus).toBe('completed');
    });
    expectPark(w, {
      stepKey: 'cr/act-0',
      reason: 'Interrupted: the worker shut down while the step ran',
      interrupted: true,
    });
  }, 120_000);

  it('a worker shut down mid-attempt: the real executeActivityFn reports it, the next worker parks it interrupted', async () => {
    const w = world({});
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    w.connection = env.nativeConnection;
    // An executor that holds the first run until it is aborted, then delivers.
    const aborts: unknown[] = [];
    let runs = 0;
    const executor: IActivityExecutor = {
      execute: (input, opts) => {
        runs += 1;
        w.calls.push(keyOf(input));
        if (runs > 1) {
          return Promise.resolve({
            activityRecordId: input.recordId ?? 'rec',
            result: {
              status: 'success',
              outputData: { shape: 'raw', summary: 'ok' } as never,
              artifacts: [],
            },
          });
        }
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener(
            'abort',
            () => {
              aborts.push(opts.signal?.reason);
              reject(opts.signal?.reason as Error);
            },
            { once: true },
          );
        });
      },
    };
    const activities = {
      ...otherActivities(w),
      executeActivityFn: makeExecuteActivityFn({ executor }),
    };
    try {
      const handle = await env.client.workflow.start(crWorkflow, {
        args: [crInput('wi-ws', [activityStep(0, 'solo')])],
        workflowId: 'cr-wi-ws',
        taskQueue: TASK_QUEUE,
      });
      // The first worker: keeps no workflow in its cache, so nothing is bound to its sticky queue
      // once it is gone.
      const first = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities,
        maxCachedWorkflows: 0,
        shutdownGraceTime: '100ms',
      });
      const running = first.run();
      await until('the step runs', () => runs === 1);
      first.shutdown();
      await running;
      expect(aborts).toHaveLength(1);
      expect((aborts[0] as Error).message).toBe(
        'Interrupted: the worker shut down while the step ran',
      );

      const second = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities,
      });
      await second.runUntil(async () => {
        await until('the step parks', () => parksOf(w).length === 1);
        await resume(handle);
        expect((await finish(handle)).finalStatus).toBe('completed');
      });
    } finally {
      await env.teardown();
    }
    expectPark(w, {
      stepKey: 'cr/act-0',
      activityType: 'solo',
      reason: 'Interrupted: the worker shut down while the step ran',
      interrupted: true,
    });
    expect(w.calls).toEqual(['solo@0', 'solo@0']);
  }, 120_000);

  // ── review gates ─────────────────────────────────────────────────────────

  it('an automatic interrupted resume persists its scoped counter and deduplicates its delivery ID', async () => {
    const w = world({
      ...producerInterrupted('shutdown_failure'),
      'after@0': ['shutdown_failure', 'ok'],
    });
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(crInput('wi-automatic-counter', GATED));
      await until('the producer interruption parks', () => parksOf(w).length === 1);
      await untilWaiting(handle);
      const receipt = await signalV9(handle, resumeSignal, { by: 'system:dispatcher' });
      expect(receipt.accepted).toBe(true);
      await until('the following step parks', () => parksOf(w).length === 2);
      await untilWaiting(handle);
      const before = await handle.query<{ state: CrProgressState }>('getState');
      expect(before.state.park).toMatchObject({
        stepKey: 'cr/act-2',
        cause: { code: 'worker_shutdown' },
      });
      expect(before.state.counters['cr/gate-1']).toEqual({
        continuations: 0,
        interruptResumes: 1,
        retries: 1,
      });
      const history = await handle.fetchHistory();
      const request = history.events?.find(
        (event) => event.workflowExecutionUpdateAcceptedEventAttributes != null,
      )?.workflowExecutionUpdateAcceptedEventAttributes?.acceptedRequest;
      const payload = request?.input?.args?.payloads?.[0]?.data;
      if (payload == null) throw new Error('missing accepted resume envelope');
      const input = JSON.parse(Buffer.from(payload).toString('utf8')) as CrStateInput;
      expect(input.id).toBe(receipt.inputId);
      const duplicate = await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
        args: [input],
      });
      expect(duplicate).toMatchObject({ accepted: true, applied: true, inputId: input.id });
      expect(await handle.query<{ state: CrProgressState }>('getState')).toEqual(before);
      await signalV9(handle, resumeSignal, { by: 'operator' });
      expect((await finish(handle)).finalStatus).toBe('completed');
      const terminal = w.states.at(-1);
      expect(terminal?.counters['cr/gate-1']).toEqual({
        continuations: 0,
        interruptResumes: 1,
        retries: 1,
      });
      expect(terminal?.counters['cr/act-2']).toEqual({
        continuations: 0,
        interruptResumes: 0,
        retries: 1,
      });
      const directory = process.env['ROGO_INTERRUPTED_CAPTURE_DIR'];
      if (directory !== undefined) {
        const captured = await handle.fetchHistory();
        await Worker.runReplayHistory({ workflowBundle: bundle }, captured, handle.workflowId);
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit runner destination for replay-verified corpus.
        mkdirSync(directory, { recursive: true });
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed fixture name under explicit corpus destination.
        writeFileSync(
          path.join(directory, 'interrupted-automatic-resume.json'),
          encodeHistoryFixture(captured, { workflowId: handle.workflowId }).text,
        );
      }
    });
    expectCalls(w.calls, [
      ...BEFORE_PARK,
      ['producer@2'],
      ['rev_a@2', 'rev_b@2'],
      ['after@0'],
      ['after@0'],
    ]);
  }, 120_000);

  it('CR level: an interrupted reviewer parks interrupted; Resume re-enters at cycle 2 running only that reviewer', async () => {
    const w = world(reviewerInterrupted('hang'));
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(crInput('wi-gate-rev', GATED));
      await heartbeatDies(w, 'rev_b@2', 1);
      expectCalls(w.calls, [...BEFORE_PARK, ['rev_a@2', 'rev_b@2']]);
      await resume(handle);
      expect((await finish(handle)).finalStatus).toBe('completed');
      expect(await markersOf(handle)).toContain(MARKER);
      if (CAPTURE) {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- constant fixture path.
        writeFileSync(FIXTURE, encodeHistoryFixture(await handle.fetchHistory()).text);
      }
    });
    expectPark(w, {
      stepKey: 'cr/gate-1',
      reason:
        'rev_b: Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
      interrupted: true,
    });
    // After Resume: rev_b alone at cycle 2 — rev_a's approval stands — then the next step.
    expectCalls(w.calls, [...BEFORE_PARK, ['rev_a@2', 'rev_b@2'], ['rev_b@2'], ['after@0']]);
    // Cycle 1's round was published once; cycle 2 approved.
    expect(iteratedCycles(w)).toEqual([1]);
  }, 120_000);

  it('CR level: a producer interrupted after cycle 1 parks interrupted; Resume re-enters at its revise turn', async () => {
    const w = world(producerInterrupted('shutdown_failure'));
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(crInput('wi-gate-prod', GATED));
      await until('the gate parks', () => parksOf(w).length === 1);
      await resume(handle);
      expect((await finish(handle)).finalStatus).toBe('completed');
    });
    expectPark(w, {
      stepKey: 'cr/gate-1',
      interrupted: true,
      reason: 'producer: Interrupted: the worker shut down while the step ran',
    });
    expectCalls(w.calls, [...BEFORE_PARK, ['producer@2'], ['rev_a@2', 'rev_b@2'], ['after@0']]);
    expect(iteratedCycles(w)).toEqual([1]);
  }, 120_000);

  it('phase level: an interrupted reviewer parks interrupted; Resume re-enters at cycle 2 running only that reviewer', async () => {
    const w = world(reviewerInterrupted('shutdown_failure'));
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(
        crInput('wi-phase-rev', [activityStep(0, 'release_planner'), PHASES_STEP], GATED),
      );
      await until('the gate parks', () => parksOf(w).length === 1);
      await resume(handle);
      expect((await finish(handle)).finalStatus).toBe('completed');
    });
    expectPark(w, { stepKey: 'phase:phase-1/gate-1', interrupted: true, phaseId: 'phase-1' });
    expectCalls(w.calls, [
      ['release_planner@0'],
      ...BEFORE_PARK,
      ['rev_a@2', 'rev_b@2'],
      ['rev_b@2'],
      ['after@0'],
    ]);
    expect(iteratedCycles(w)).toEqual([1]);
  }, 120_000);

  it('phase level: a producer interrupted after cycle 1 parks interrupted; Resume re-enters at its revise turn', async () => {
    const w = world(producerInterrupted('shutdown_failure'));
    await scenario(w, async (ctx) => {
      const handle = await ctx.start(
        crInput('wi-phase-prod', [activityStep(0, 'release_planner'), PHASES_STEP], GATED),
      );
      await until('the gate parks', () => parksOf(w).length === 1);
      await resume(handle);
      expect((await finish(handle)).finalStatus).toBe('completed');
    });
    expectPark(w, {
      stepKey: 'phase:phase-1/gate-1',
      interrupted: true,
      reason: 'producer: Interrupted: the worker shut down while the step ran',
      phaseId: 'phase-1',
    });
    expectCalls(w.calls, [
      ['release_planner@0'],
      ...BEFORE_PARK,
      ['producer@2'],
      ['rev_a@2', 'rev_b@2'],
      ['after@0'],
    ]);
  }, 120_000);
});
