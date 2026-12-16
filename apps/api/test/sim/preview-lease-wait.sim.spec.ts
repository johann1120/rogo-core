import { bundleV9WorkflowCode, createV9Worker, readV9Evidence, signalV9 } from './_v9.js';

// `preview_deploy` waits for a preview lease (_plans/rogo-preview-cap-and-build.md, 2.6), on
// Temporal's time-skipping test server against the REAL CR workflow. The lease activities are
// the real ones (`acquirePreviewLeaseFn`, `stopFailedPreviewFn`) over one shared
// `TestPreviewLeases` at max 1; a release signals the waiters through the test client, as
// the worker's `TemporalWorkflowEngine` does. The agents are fakes.
//
//   - two CRs reach `preview_deploy`: the second waits until the first releases, and the
//     release's signal wakes it (well inside the 30-minute fallback)
//   - a lost signal: the 30-minute fallback re-check takes the lease
//   - pause/resume, redo and cancel during the wait
//   - a worker restart mid-wait: a fresh worker replays the wait and carries on
//   - a failed deploy whose `stop` fails keeps its lease; one whose `stop` succeeds gives it back
//
// Run with `CAPTURE_PREVIEW_SLOT_WAIT_HISTORY=1` it writes the second CR's history from the first
// case into the replay corpus (`test/fixtures/histories/preview-slot-wait.json`).

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures and the repo's own fixture path */

import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';

import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  CrChangeReason,
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type { IChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  type ReleasePreviewLeaseDeps,
  releasePreviewLease,
} from '../../src/change-requests/core/preview-leases/release.js';
import { makeAcquirePreviewLeaseFn } from '../../src/change-requests/infrastructure/temporal/activities/acquire-preview-lease.js';
import type {
  AcquirePreviewLeaseInput,
  AcquirePreviewLeaseResult,
  StopFailedPreviewInput,
  StopFailedPreviewResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { makeLeavePreviewWaitFn } from '../../src/change-requests/infrastructure/temporal/activities/leave-preview-wait.js';
import { makeStopFailedPreviewFn } from '../../src/change-requests/infrastructure/temporal/activities/stop-failed-preview.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import {
  pauseSignal,
  previewLeaseFreedSignal,
  redoFromStepSignal,
  resumeSignal,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import type { IRepositoryService } from '../../src/organization/core/ports/RepositoryService.port.js';
import { PREVIEW_MAX_CONCURRENT } from '../../src/platform/core/domain/settings/review-and-ship.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types/change-request.js';
import { FakePreviewDeployer } from '../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';
import { FakeSettings } from '../../src/shared/core/ports/__fakes__/FakeSettings.js';
import type { IGitService } from '../../src/shared/core/ports/GitService.port.js';
import { TestPreviewLeases } from '../_helpers/store-facts.js';
import { untilWaiting } from './_parked.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const FIXTURE = fileURLToPath(
  new URL('../fixtures/histories/preview-slot-wait.json', import.meta.url),
);
const CAPTURE = process.env['CAPTURE_PREVIEW_SLOT_WAIT_HISTORY'] === '1';

const TASK_QUEUE = 'preview-lease-sim';
const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const DEPLOY_YAML = 'command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n';

const SCOPE: ScopeContext = {
  changeRequestId: 'pl-cr',
  repositoryId: 'pl-repo',
  repositoryName: 'pl-repo-name',
  projectId: 'pl-project',
  projectName: 'pl-project-name',
  productId: 'pl-product',
  productName: 'pl-product-name',
  customerId: 'pl-customer',
  customerName: 'pl-customer-name',
  clientId: 'pl-client',
  clientName: 'pl-client-name',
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

function definition(kind: 'cr' | 'phase', types: string[]): WorkflowDefinitionRow {
  return {
    id: `pl-${kind}`,
    name: `pl-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: types.map((t, i) => activityStep(i, t)),
  };
}

function crInput(crId: string, types: string[]): CrWorkflowInput {
  return {
    changeRequestId: crId,
    correlationId: `corr-${crId}`,
    definition: definition('cr', types),
    phaseDefinition: definition('phase', []),
    scopeContext: { ...SCOPE, changeRequestId: crId },
  };
}

const NUMBERS = new Map([
  ['cr-a', 1],
  ['cr-b', 2],
]);

// The CR row every activity reads: all in one repository and one worktree.
function crRow(id: string): ChangeRequest {
  return {
    id,
    repositoryId: 'pl-repo',
    crNumber: NUMBERS.get(id) ?? 0,
    slug: id,
    featureBranchName: `feature/${id}`,
  } as ChangeRequest;
}

type Outcome = 'success' | 'failed';

// Everything the fake activities see and record, shared by every CR of one case.
interface World {
  // Holds the `_rogo/deploy.yaml` every CR reads.
  worktree: string;
  leases: TestPreviewLeases;
  settings: FakeSettings;
  deployer: FakePreviewDeployer;
  // `${crId}:${activityType}` → the outcomes of its runs, in order; then 'success'.
  plan: Map<string, Outcome[]>;
  executed: Map<string, string[]>;
  events: Map<string, { type: string; data: Record<string, unknown> }[]>;
  acquires: Map<string, { kind: AcquirePreviewLeaseResult['kind']; atMs: number }[]>;
  stops: Map<string, StopFailedPreviewResult[]>;
  bumps: { crId: string; reason: CrChangeReason }[];
  // What each redo out of the wait released (`leavePreviewWaitFn`).
  leaves: Map<string, boolean[]>;
  // These CRs' next tries at a lease fail non-retryably (a broken store).
  failAcquire: Set<string>;
  // A release's signals are dropped (a lost signal).
  dropSignals: boolean;
  deliverInput: NonNullable<ReleasePreviewLeaseDeps['deliverInput']>;
  states: Map<string, CrProgressState[]>;
  connection: object;
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  map.set(key, [...(map.get(key) ?? []), value]);
}

async function makeWorld(env: TestWorkflowEnvironment): Promise<World> {
  const worktree = await mkdtemp(path.join(tmpdir(), 'preview-lease-sim-'));
  await mkdir(path.join(worktree, '_rogo'), { recursive: true });
  await writeFile(path.join(worktree, '_rogo', 'deploy.yaml'), DEPLOY_YAML, 'utf8');

  const settings = new FakeSettings();
  await settings.override(PREVIEW_MAX_CONCURRENT, 1);
  const w: World = {
    worktree,
    leases: new TestPreviewLeases((id) => ({
      repositoryName: 'rogo-mvp',
      number: NUMBERS.get(id) ?? 0,
    })),
    settings,
    deployer: new FakePreviewDeployer(),
    plan: new Map(),
    executed: new Map(),
    events: new Map(),
    acquires: new Map(),
    stops: new Map(),
    bumps: [],
    leaves: new Map(),
    failAcquire: new Set(),
    dropSignals: false,
    states: new Map(),
    connection: env.nativeConnection,
    deliverInput: async (input) => {
      if (w.dropSignals) throw new Error('preview release notification lost');
      return signalV9(
        env.client.workflow.getHandle(`cr-${input.changeRequestId}`),
        'previewLeaseFreed',
      );
    },
  };
  return w;
}

function activitiesOf(
  w: World,
  env: TestWorkflowEnvironment,
): Record<string, (...args: never[]) => unknown> {
  const { worktree } = w;
  const changeRequests = {
    findById: (id: string) => Promise.resolve(crRow(id)),
  } as unknown as IChangeRequestService;
  const git = {
    resolveWorktreePath: () => Promise.resolve(worktree),
  } as unknown as IGitService;
  const acquire = makeAcquirePreviewLeaseFn({
    changeRequests,
    git,
    previewLeases: w.leases,
    settings: w.settings,
    crChanges: {
      bump: (crId: string, reason: CrChangeReason) => {
        w.bumps.push({ crId, reason });
        return Promise.resolve(1);
      },
    },
  });
  const leave = makeLeavePreviewWaitFn({
    previewLeases: w.leases,
    crChanges: {
      bump: (crId: string, reason: CrChangeReason) => {
        w.bumps.push({ crId, reason });
        return Promise.resolve(1);
      },
    },
  });
  const stop = makeStopFailedPreviewFn(
    {
      changeRequests,
      git,
      repositories: {
        findById: () => Promise.resolve({ id: 'pl-repo', name: 'rogo-mvp' }),
      } as unknown as IRepositoryService,
      previewDeployer: w.deployer,
      previewLeases: w.leases,
    },
    { deliverInput: w.deliverInput },
  );
  return {
    acquirePreviewLeaseFn: async (input: AcquirePreviewLeaseInput) => {
      if (w.failAcquire.has(input.changeRequestId)) {
        throw ApplicationFailure.nonRetryable('the lease store is down', 'NonRetryable');
      }
      const result = await acquire(input);
      push(w.acquires, input.changeRequestId, {
        kind: result.kind,
        atMs: await env.currentTimeMs(),
      });
      return result;
    },
    leavePreviewWaitFn: async (input: AcquirePreviewLeaseInput) => {
      const result = await leave(input);
      push(w.leaves, input.changeRequestId, result.released);
      return result;
    },
    stopFailedPreviewFn: async (input: StopFailedPreviewInput) => {
      const result = await stop(input);
      push(w.stops, input.changeRequestId, result);
      return result;
    },
    executeActivityFn: (input: { activityType: string; changeRequestId: string }) => {
      push(w.executed, input.changeRequestId, input.activityType);
      const key = `${input.changeRequestId}:${input.activityType}`;
      const [outcome = 'success', ...rest] = w.plan.get(key) ?? [];
      w.plan.set(key, rest);
      return Promise.resolve({
        activityRecordId: `rec-${input.changeRequestId}-${String(w.executed.get(input.changeRequestId)?.length ?? 0)}`,
        result:
          outcome === 'success'
            ? { status: 'success', outputData: { shape: 'raw', summary: 'ok' }, artifacts: [] }
            : {
                status: 'failed',
                outputData: null,
                artifacts: [],
                errorMessage: `${input.activityType} failed`,
              },
      });
    },
    publishEventFn: (event: {
      type: string;
      changeRequestId: string;
      data: Record<string, unknown>;
    }) => {
      push(w.events, event.changeRequestId, { type: event.type, data: event.data });
      return Promise.resolve();
    },
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      push(w.states, state.crId, structuredClone(state));
      return Promise.resolve();
    },
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    synthesizePhasesFn: () => Promise.resolve([]),
    // What Phase 3 makes completion and cancel do once the preview is gone: give the lease back.
    cleanupCrWorktreeFn: async (input: { changeRequestId: string }) => {
      await releasePreviewLease(
        { previewLeases: w.leases, deliverInput: w.deliverInput },
        input.changeRequestId,
      );
    },
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
  };
}

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 800; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting until ${what}`);
}

// Let the park checkpoint settle before sending its acknowledged typed resume.
async function resume(handle: Handle): Promise<void> {
  await untilWaiting(handle);
  await signalV9(handle, resumeSignal);
}

async function stateOf(handle: Handle): Promise<CrProgressState> {
  return (await handle.query<{ state: CrProgressState }>('getState')).state;
}

const typesOf = (w: World, crId: string): string[] => (w.events.get(crId) ?? []).map((e) => e.type);
const parksOf = (
  w: World,
  crId: string,
  kind: NonNullable<CrProgressState['park']>['kind'],
): CrProgressState[] => [
  ...new Map(
    (w.states.get(crId) ?? []).flatMap((state) =>
      state.park?.kind === kind ? [[state.park.id, state] as const] : [],
    ),
  ).values(),
];
const errorParksOf = (w: World, crId: string): CrProgressState[] => parksOf(w, crId, 'error');
const previewParksOf = (w: World, crId: string): CrProgressState[] =>
  parksOf(w, crId, 'preview_wait');
const has = (w: World, crId: string, type: string): boolean => typesOf(w, crId).includes(type);
const hasErrorPark = (w: World, crId: string): boolean => errorParksOf(w, crId).length > 0;
function parkReason(w: World, crId: string): unknown {
  const ref = errorParksOf(w, crId)[0]?.park?.reasonRef;
  if (ref == null) throw new Error('missing error park reason reference');
  return readV9Evidence(w.connection, ref.id)['reason'];
}
const acquiresOf = (w: World, crId: string) => w.acquires.get(crId) ?? [];

// A CR's result, read WITHOUT skipping time. The test environment's client unlocks time
// skipping on every `result()` call (`TimeSkippingWorkflowClient.result`), even for a run that
// has already closed, and the server then jumps to the next deadline it knows. A CR parked on a
// step has no timer, so its only deadline is the server's default 10-year run timeout
// (315360000 s): reading B's result while A sat parked jumped the clock exactly that far and
// timed A out (`WorkflowFailedError: Workflow execution timed out`, START_TO_CLOSE, on
// `cr-cr-a`). It raced with B's own tasks, so it failed some runs and not others. `describe`
// and `fetchHistory` never unlock the clock: wait in real time for the run to close, then read
// its result off the completion event.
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

// The one place a case MEANS to skip time: the 30-minute fallback, with nothing else running.
async function finishSkippingTime(handle: Handle): Promise<CrWorkflowResult> {
  return (await handle.result()) as CrWorkflowResult;
}

describe('preview_deploy waits for a preview lease (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  interface Ctx {
    env: TestWorkflowEnvironment;
    w: World;
    start: (crId: string, types: string[]) => Promise<Handle>;
    // Runs `fn` with a worker polling; a second call is a fresh worker (a restart).
    // `sticky: false` keeps no workflow cache, so nothing is bound to this worker's sticky
    // queue once it is gone (see the restart case).
    withWorker: <T>(fn: () => Promise<T>, opts?: { sticky: boolean }) => Promise<T>;
  }

  async function scenario(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const w = await makeWorld(env);
      const activities = activitiesOf(w, env);
      const ctx: Ctx = {
        env,
        w,
        start: (crId, types) =>
          env.client.workflow.start(crWorkflow, {
            args: [crInput(crId, types)],
            workflowId: `cr-${crId}`,
            taskQueue: TASK_QUEUE,
          }),
        withWorker: async (body, opts) => {
          const worker = await createV9Worker({
            connection: env.nativeConnection,
            taskQueue: TASK_QUEUE,
            workflowBundle: bundle,
            activities,
            ...(opts?.sticky === false && { maxCachedWorkflows: 0 }),
          });
          return worker.runUntil(body);
        },
      };
      await fn(ctx);
    } finally {
      await env.teardown();
    }
  }

  // CR-A takes the one lease and parks on its next step (holding it); CR-B then reaches
  // `preview_deploy` and waits behind it.
  async function aHoldsBWaits(ctx: Ctx, bTypes = ['preview_deploy', 'after']) {
    const { w } = ctx;
    w.plan.set('cr-a:hold', ['failed']);
    const a = await ctx.start('cr-a', ['preview_deploy', 'hold']);
    await until('A parks holding the lease', () => hasErrorPark(w, 'cr-a'));
    expect(w.leases.rows.get('cr-a')?.state).toBe('held');
    const b = await ctx.start('cr-b', bTypes);
    await until('B waits', () => previewParksOf(w, 'cr-b').length > 0);
    return { a, b };
  }

  it('max 1: the second CR waits until the first releases, woken by the signal', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      await ctx.withWorker(async () => {
        const { a, b } = await aHoldsBWaits(ctx);
        const state = await stateOf(b);
        expect(state.position.activityType).toBe('preview_deploy');
        expect(w.executed.get('cr-b') ?? []).toEqual([]);
        expect(w.leases.rows.get('cr-b')?.state).toBe('waiting');

        // A goes on and completes; its cleanup releases the lease and signals B.
        await resume(a);
        await until('B completes', () => has(w, 'cr-b', 'cr.workflow.completed'));
        expect((await finish(a)).finalStatus).toBe('completed');
        expect((await finish(b)).finalStatus).toBe('completed');
        if (CAPTURE) writeFileSync(FIXTURE, encodeHistoryFixture(await b.fetchHistory()).text);
      });

      const tries = acquiresOf(w, 'cr-b');
      expect(tries.map((t) => t.kind)).toEqual(['waiting', 'taken']);
      // Woken by the signal, not the 30-minute fallback.
      const [first, second] = tries;
      expect((second?.atMs ?? 0) - (first?.atMs ?? 0)).toBeLessThan(THIRTY_MINUTES_MS);
      expect(w.executed.get('cr-b')).toEqual(['preview_deploy', 'after']);

      const waiting = previewParksOf(w, 'cr-b');
      expect(waiting).toHaveLength(1);
      const park = waiting[0]?.park;
      expect(park).toMatchObject({
        kind: 'preview_wait',
        stepKey: 'cr/act-0',
        allowedInputs: ['preview_available', 'redo'],
      });
      if (park?.reasonRef == null) throw new Error('missing preview wait evidence');
      expect(readV9Evidence(w.connection, park.reasonRef.id)).toMatchObject({
        holders: [{ changeRequestId: 'cr-a', repositoryName: 'rogo-mvp', number: 1 }],
        max: 1,
        since: expect.any(String),
      });
      expect(w.states.get('cr-b')?.at(-1)?.park).toBeNull();
      expect(previewParksOf(w, 'cr-a')).toEqual([]);
      expect(w.bumps).toEqual([
        { crId: 'cr-b', reason: 'preview.waiting' },
        { crId: 'cr-b', reason: 'preview.slot_taken' },
      ]);
    });
  }, 120_000);

  it('a lost signal: the 30-minute fallback re-check takes the lease', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      w.dropSignals = true;
      await ctx.withWorker(async () => {
        const { a, b } = await aHoldsBWaits(ctx);
        await resume(a);
        expect((await finish(a)).finalStatus).toBe('completed');
        expect(w.leases.rows.has('cr-a')).toBe(false);
        // No signal arrived: B still waits on its one try…
        expect(acquiresOf(w, 'cr-b').map((t) => t.kind)).toEqual(['waiting']);
        // …until the fallback fires (awaiting the result lets the test server skip time).
        expect((await finishSkippingTime(b)).finalStatus).toBe('completed');
      });
      const [first, second] = acquiresOf(w, 'cr-b');
      expect(second?.kind).toBe('taken');
      expect((second?.atMs ?? 0) - (first?.atMs ?? 0)).toBeGreaterThanOrEqual(THIRTY_MINUTES_MS);
      expect(w.executed.get('cr-b')).toEqual(['preview_deploy', 'after']);
    });
  }, 120_000);

  it('pause during the wait holds the CR paused, even past a release; resume carries on', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      await ctx.withWorker(async () => {
        const { a, b } = await aHoldsBWaits(ctx);
        await signalV9(b, pauseSignal);
        await until('B is paused', async () => (await stateOf(b)).control.paused);

        // The lease frees while B is paused (the operator's release): B stays paused.
        await releasePreviewLease(
          { previewLeases: w.leases, deliverInput: w.deliverInput },
          'cr-a',
        );
        await new Promise((r) => setTimeout(r, 300));
        expect(acquiresOf(w, 'cr-b').map((t) => t.kind)).toEqual(['waiting']);
        expect((await stateOf(b)).control.paused).toBe(true);

        await signalV9(b, resumeSignal);
        expect((await finish(b)).finalStatus).toBe('completed');
        await a.cancel();
        expect((await finish(a)).finalStatus).toBe('cancelled');
      });
      expect(acquiresOf(w, 'cr-b').map((t) => t.kind)).toEqual(['waiting', 'taken']);
      expect(w.executed.get('cr-b')).toEqual(['preview_deploy', 'after']);
      expect(previewParksOf(w, 'cr-b')).toHaveLength(1);
      expect(w.states.get('cr-b')?.at(-1)?.park).toBeNull();
    });
  }, 120_000);

  it.each([
    false,
    true,
  ])('a redo during the wait leaves it at once (paused=%s): the waiting row goes, and the page is told', async (pauseBeforeRedo) => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      // The redo's re-run of `before` parks — the CR is back before `preview_deploy` and stays
      // there (a redo to `cr_reviewer` within `final_review`), so nothing re-creates the row.
      w.plan.set('cr-b:before', ['success', 'failed']);
      await ctx.withWorker(async () => {
        const { a, b } = await aHoldsBWaits(ctx, ['before', 'preview_deploy', 'after']);
        if (pauseBeforeRedo) {
          await signalV9(b, pauseSignal);
          await until('B is paused before redo', async () => (await stateOf(b)).control.paused);
        }
        await signalV9(b, redoFromStepSignal, { stepIndex: 0 });
        if (pauseBeforeRedo) {
          await until(
            'the paused redo leaves the preview wait',
            () => w.leaves.get('cr-b')?.[0] === true,
          );
          expect((await stateOf(b)).control.paused).toBe(true);
          expect(w.leases.rows.has('cr-b')).toBe(false);
          expect(w.executed.get('cr-b')).toEqual(['before']);
          await signalV9(b, resumeSignal);
        }
        await until('B parks on the re-run', () => hasErrorPark(w, 'cr-b'));
        expect(w.executed.get('cr-b')).toEqual(['before', 'before']);
        expect(w.leaves.get('cr-b')).toEqual([true]);
        expect(w.leases.rows.has('cr-b')).toBe(false);
        expect(w.leases.rows.get('cr-a')?.state).toBe('held');
        expect(previewParksOf(w, 'cr-b')).toHaveLength(1);
        expect(w.states.get('cr-b')?.at(-1)?.park?.kind).toBe('error');

        // Resumed, it reaches `preview_deploy` again and waits anew; A's release lets it through.
        await resume(b);
        await until('B waits again', () => acquiresOf(w, 'cr-b').length === 2);
        await resume(a);
        expect((await finish(a)).finalStatus).toBe('completed');
        expect((await finish(b)).finalStatus).toBe('completed');
        const captureDir = process.env['ROGO_PREVIEW_REDO_CAPTURE_DIR'];
        if (captureDir !== undefined) {
          await mkdir(captureDir, { recursive: true });
          await writeFile(
            path.join(captureDir, `preview-redo-${pauseBeforeRedo ? 'paused' : 'waiting'}.json`),
            encodeHistoryFixture(await b.fetchHistory()).text,
          );
        }
      });
      expect(acquiresOf(w, 'cr-b').map((t) => t.kind)).toEqual(['waiting', 'waiting', 'taken']);
      expect(w.executed.get('cr-b')).toEqual([
        'before',
        'before',
        'before',
        'preview_deploy',
        'after',
      ]);
      expect(previewParksOf(w, 'cr-b')).toHaveLength(2);
      expect(w.states.get('cr-b')?.at(-1)?.park).toBeNull();
      // In, out (the redo), in again, out (taken).
      expect(w.bumps.filter((b) => b.crId === 'cr-b').map((b) => b.reason)).toEqual([
        'preview.waiting',
        'preview.slot_taken',
        'preview.waiting',
        'preview.slot_taken',
      ]);
    });
  }, 120_000);

  it('a lease try that fails non-retryably during the wait parks the step, never deploys', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      await ctx.withWorker(async () => {
        const { a, b } = await aHoldsBWaits(ctx);
        w.failAcquire.add('cr-b');
        await signalV9(b, previewLeaseFreedSignal);
        await until('B parks', () => hasErrorPark(w, 'cr-b'));
        const state = await stateOf(b);
        expect(state.park?.kind).toBe('error');
        expect(state.position.activityType).toBe('preview_deploy');
        await b.cancel();
        await a.cancel();
        expect((await finish(b)).finalStatus).toBe('cancelled');
        expect((await finish(a)).finalStatus).toBe('cancelled');
      });
      expect(w.executed.get('cr-b') ?? []).toEqual([]);
      expect(typesOf(w, 'cr-b')).not.toContain('cr.workflow.failed');
      expect(acquiresOf(w, 'cr-b').some((attempt) => attempt.kind === 'taken')).toBe(false);
      expect(errorParksOf(w, 'cr-b')[0]?.position.activityType).toBe('preview_deploy');
      expect(parkReason(w, 'cr-b')).toBe('waiting for a preview lease: the lease store is down');
      // Nothing was taken, so there was no failed deploy to stop.
      expect(w.stops.get('cr-b')).toBeUndefined();
    });
  }, 120_000);

  it('a cancel during the wait ends the CR cancelled without deploying', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      await ctx.withWorker(async () => {
        const { a, b } = await aHoldsBWaits(ctx);
        await b.cancel();
        expect((await finish(b)).finalStatus).toBe('cancelled');
        expect(w.leases.rows.get('cr-a')?.state).toBe('held');
        await a.cancel();
        expect((await finish(a)).finalStatus).toBe('cancelled');
      });
      expect(acquiresOf(w, 'cr-b').map((t) => t.kind)).toEqual(['waiting']);
      expect(w.executed.get('cr-b') ?? []).toEqual([]);
      expect(typesOf(w, 'cr-b')).toContain('cr.workflow.cancelled');
      expect(acquiresOf(w, 'cr-b').some((attempt) => attempt.kind === 'taken')).toBe(false);
    });
  }, 120_000);

  it('a worker restart mid-wait: a fresh worker replays the wait and the release still wakes it', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      // The first worker keeps no sticky cache: the time-skipping test server never moves a
      // task off a dead worker's sticky queue (a real server does, after its schedule-to-start
      // timeout), so a cached run would wait on the gone worker forever — a query to B hung
      // here for the whole test timeout with the default cache.
      const { a, b } = await ctx.withWorker(() => aHoldsBWaits(ctx), { sticky: false });
      // The first worker is gone; a fresh one has no cached state and replays B's history.
      await ctx.withWorker(async () => {
        expect((await stateOf(b)).position.activityType).toBe('preview_deploy');
        await resume(a);
        await until('B completes', () => has(w, 'cr-b', 'cr.workflow.completed'));
        expect((await finish(a)).finalStatus).toBe('completed');
        expect((await finish(b)).finalStatus).toBe('completed');
      });
      const tries = acquiresOf(w, 'cr-b');
      expect(tries.map((t) => t.kind)).toEqual(['waiting', 'taken']);
      expect((tries[1]?.atMs ?? 0) - (tries[0]?.atMs ?? 0)).toBeLessThan(THIRTY_MINUTES_MS);
      expect(w.executed.get('cr-b')).toEqual(['preview_deploy', 'after']);
    });
  }, 120_000);

  it('a failed deploy whose stop fails keeps the lease, and the CR parks', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      w.plan.set('cr-a:preview_deploy', ['failed']);
      w.deployer.stopResult = (opts) => ({
        command: opts.command.join(' '),
        exitCode: 1,
        outputTail: 'compose: no such project',
      });
      await ctx.withWorker(async () => {
        const a = await ctx.start('cr-a', ['preview_deploy', 'after']);
        await until('A parks', () => hasErrorPark(w, 'cr-a'));
        expect(w.leases.rows.get('cr-a')?.state).toBe('held');

        // The kept lease still counts: B waits behind it.
        const b = await ctx.start('cr-b', ['preview_deploy', 'after']);
        await until('B waits', () => previewParksOf(w, 'cr-b').length > 0);
        await b.cancel();
        await a.cancel();
        expect((await finish(b)).finalStatus).toBe('cancelled');
        expect((await finish(a)).finalStatus).toBe('cancelled');
      });
      expect(w.deployer.stops).toHaveLength(1);
      expect(w.stops.get('cr-a')?.map((s) => [s.stop.kind, s.released])).toEqual([
        ['stop_failed', false],
      ]);
      // The step's result is the deploy's own failure, not the stop's.
      expect(parkReason(w, 'cr-a')).toBe('preview_deploy failed');
    });
  }, 120_000);

  it('a failed deploy whose stop succeeds gives the lease back, and the next CR takes it', async () => {
    await scenario(async (ctx) => {
      const { w } = ctx;
      w.plan.set('cr-a:preview_deploy', ['failed']);
      await ctx.withWorker(async () => {
        const a = await ctx.start('cr-a', ['preview_deploy', 'after']);
        await until('A parks', () => hasErrorPark(w, 'cr-a'));
        expect(w.leases.rows.has('cr-a')).toBe(false);

        const b = await ctx.start('cr-b', ['preview_deploy', 'after']);
        expect((await finish(b)).finalStatus).toBe('completed');
        await a.cancel();
        expect((await finish(a)).finalStatus).toBe('cancelled');
      });
      expect(w.stops.get('cr-a')?.map((s) => [s.stop.kind, s.released])).toEqual([
        ['stopped', true],
      ]);
      expect(acquiresOf(w, 'cr-b').map((t) => t.kind)).toEqual(['taken']);
      expect(previewParksOf(w, 'cr-b')).toEqual([]);
    });
  }, 120_000);
});
