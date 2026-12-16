// Baseline pins (_plans/failure-logging-and-diagnosis.md, Phase 0 step 0.1), on unchanged
// production code: what a change request whose workflow body throws leaves behind today.
//
// v9-workflow.ts's catch around `runBody` turns any error that is not a cancel or a
// continue-as-new into `terminal(deps, 'failed', reason)` with
// `reason` the error's own message (`errorMessage(error)`), and `terminal()` saves
// `{ outcome, reason }` as the terminal evidence and publishes `cr.workflow.failed` with
// `data: { error: reason }`. For an activity that failed, `error` is Temporal's ActivityFailure,
// so the reason is the WRAPPER's text — "Activity task failed" — and the real cause, its type
// and the activity that failed are on neither. Phase 2.1 changes exactly that; this spec was the
// before.
//
// Step 2.1 (failure-logging-and-diagnosis) made the deliberate change: the catch describes the
// error (`describeTemporalFailure`), so the reason is the INNER message, the terminal evidence
// saves the whole description as `failure` (bounded chain, no stack), and `cr.workflow.failed`
// carries `{ error, failure: { activityType, failureKind, timeoutType?, type?, chain } }`. The
// expectations below are the after; this is the plan's "terminal path driven with an
// ActivityFailure(cause: ApplicationFailure)" spec.
//
// `terminal` is private and needs a workflow context, so the real workflow runs here under
// @temporalio/testing (the `sim` project, `pnpm test:sim`), as the other v9 sims do.
//
// The last block pins which terminal outcome removes the worktree
// (_plans/one-redo-always-available.md, 1.5): a completed CR's goes (`cleanupCrWorktreeFn`), a
// cancelled CR's is kept behind the `cancel-keeps-worktree` marker, as a failed CR's is, so a redo
// finds it; the leftover reaper takes it after the grace. A history from before the marker still
// removes it on cancel — the replay corpus (`pnpm test:replay`) holds such histories.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { CANCEL_KEEPS_WORKTREE_PATCH } from '../../src/change-requests/infrastructure/temporal/workflows/v9-workflow.js';
import { bundleV9WorkflowCode, createV9Worker, readV9Evidence } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

function activity(id: string, stepIndex: number): WorkflowStepRow {
  return { id, stepIndex, kind: 'activity', activityType: id, nextStepIndex: null, config: {} };
}
const PHASES: WorkflowStepRow = {
  id: 'implementation',
  stepIndex: 1,
  kind: 'child_workflow',
  activityType: null,
  nextStepIndex: null,
  config: { workflowKind: 'phase' },
};

function input(crId: string, steps: WorkflowStepRow[]): CrWorkflowInput {
  const definition = {
    id: `${crId}-def`,
    name: crId,
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps,
  };
  return {
    changeRequestId: crId,
    correlationId: `corr-${crId}`,
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [activity('developer', 0)] },
    scopeContext: {
      changeRequestId: crId,
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'project',
      projectName: 'project',
      productId: 'product',
      productName: 'product',
      customerId: 'customer',
      customerName: 'customer',
      clientId: 'client',
      clientName: 'client',
    },
  };
}

interface Published {
  type: string;
  changeRequestId: string;
  correlationId: string;
  data: Record<string, unknown>;
}

interface Run {
  finalStatus: string;
  events: Published[];
  last: CrProgressState;
  evidence: (id: string) => Record<string, unknown>;
  cancels: { scope: unknown; reason: string }[];
  cleanups: number;
  patches: string[];
}

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

interface RunOptions {
  // Answers every agent step; by default each one succeeds at once.
  execute?: (call: { activityType: string; recordId?: string }) => Promise<unknown>;
  // Drives the started workflow before its result is awaited.
  drive?: (handle: Handle) => Promise<void>;
}

// The patch ids a history recorded (`wf.patched` / `wf.deprecatePatch` markers).
function patchesOf(history: Awaited<ReturnType<Handle['fetchHistory']>>): string[] {
  const ids: string[] = [];
  for (const event of history.events ?? []) {
    const marker = event.markerRecordedEventAttributes;
    if (marker?.markerName !== 'core_patch') continue;
    const data = marker.details?.['patch-data']?.payloads?.[0]?.data;
    if (data === undefined || data === null) continue;
    const id: unknown = (JSON.parse(Buffer.from(data).toString('utf8')) as { id?: unknown }).id;
    if (typeof id === 'string') ids.push(id);
  }
  return ids;
}

const succeed = (call: { activityType: string; recordId?: string }) =>
  Promise.resolve({
    activityRecordId: call.recordId ?? `rec-${call.activityType}`,
    result: { status: 'success', outputData: { phases: [] }, artifacts: [] },
  });

let env: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundleWithSourceMap;

beforeAll(async () => {
  env = await TestWorkflowEnvironment.createLocal();
  workflowBundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
});

afterAll(async () => {
  await env.teardown();
});

async function run(
  crId: string,
  steps: WorkflowStepRow[],
  synthesizePhasesFn: () => Promise<unknown>,
  options: RunOptions = {},
): Promise<Run> {
  const events: Published[] = [];
  const states: CrProgressState[] = [];
  const cancels: { scope: unknown; reason: string }[] = [];
  let cleanups = 0;
  const taskQueue = `terminal-${crId}`;
  const worker = await createV9Worker({
    connection: env.nativeConnection,
    taskQueue,
    workflowBundle,
    activities: {
      projectCrStateFn: ({ state }: { state: CrProgressState }) => {
        states.push(structuredClone(state));
        return Promise.resolve();
      },
      executeActivityFn: options.execute ?? succeed,
      synthesizePhasesFn,
      transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
      publishEventFn: (event: Published) => {
        events.push(structuredClone(event));
        return Promise.resolve();
      },
      cancelOpenTicketsFn: (call: { scope: unknown; reason: string }) => {
        cancels.push({ scope: call.scope, reason: call.reason });
        return Promise.resolve({ cancelled: 0 });
      },
      cleanupCrWorktreeFn: () => {
        cleanups += 1;
        return Promise.resolve();
      },
    },
  });
  const { result, patches } = await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(crWorkflow, {
      workflowId: crId,
      taskQueue,
      args: [input(crId, steps)],
    });
    await options.drive?.(handle);
    const finished = await handle.result();
    return { result: finished, patches: patchesOf(await handle.fetchHistory()) };
  });
  const last = states.at(-1);
  if (last === undefined) throw new Error('no state was projected');
  return {
    finalStatus: result.finalStatus,
    events,
    last,
    evidence: (id) => readV9Evidence(env.nativeConnection, id),
    cancels,
    cleanups,
    patches,
  };
}

function terminalEvidence(r: Run): Record<string, unknown> {
  const lifecycle = r.last.lifecycle;
  if (lifecycle.kind !== 'terminal') throw new Error(`lifecycle is ${lifecycle.kind}`);
  expect(lifecycle.outcome).toBe('failed');
  expect(lifecycle.evidenceRefs).toHaveLength(1);
  const ref = lifecycle.evidenceRefs[0];
  if (ref === undefined) throw new Error('no terminal evidence');
  expect(ref.kind).toBe('event');
  return r.evidence(ref.id);
}

describe('a failed CR’s terminal record (baseline)', () => {
  it('an activity failure: the reason is the inner message; the failure names the activity (2.1)', async () => {
    const r = await run(`cr-term-activity`, [activity('release_planner', 0), PHASES], () =>
      Promise.reject(
        ApplicationFailure.nonRetryable('the phase store is down', 'PhaseStoreUnavailable'),
      ),
    );

    expect(r.finalStatus).toBe('failed');
    const chain = [
      { type: 'ActivityFailure', message: 'Activity task failed' },
      { type: 'ApplicationFailure', message: 'the phase store is down' },
    ];
    const evidence = terminalEvidence(r);
    expect(evidence).toEqual({
      outcome: 'failed',
      reason: 'the phase store is down',
      failure: {
        message: 'the phase store is down',
        type: 'ApplicationFailure',
        chain,
        failureKind: 'application',
        nonRetryable: true,
        applicationType: 'PhaseStoreUnavailable',
        activityType: 'synthesizePhasesFn',
        activityId: expect.any(String) as string,
      },
    });
    // No stack rides in the workflow's evidence.
    expect(JSON.stringify(evidence)).not.toContain('stack');

    const failed = r.events.filter((e) => e.type === 'cr.workflow.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      changeRequestId: 'cr-term-activity',
      correlationId: 'corr-cr-term-activity',
    });
    expect(failed[0]?.data).toEqual({
      error: 'the phase store is down',
      failure: {
        activityType: 'synthesizePhasesFn',
        failureKind: 'application',
        type: 'PhaseStoreUnavailable',
        chain,
      },
    });

    // Every open ticket is cancelled with the outcome; a failed CR keeps its worktree.
    expect(r.cancels).toContainEqual({ scope: 'all', reason: 'workflow failed' });
    expect(r.cleanups).toBe(0);
    expect(r.events.some((e) => e.type === 'cr.workflow.completed')).toBe(false);
  });

  it('an Error thrown by the workflow itself: the reason is that error’s own message', async () => {
    // A phases step with no successful release planner before it throws from workflow code.
    const r = await run(`cr-term-plain`, [activity('work', 0), PHASES], () => Promise.resolve([]));

    expect(r.finalStatus).toBe('failed');
    const message = 'no surviving designated release planner record';
    const chain = [{ type: 'Error', message }];
    // 2.1: the reason is unchanged; the failure says no Temporal failure was involved.
    expect(terminalEvidence(r)).toEqual({
      outcome: 'failed',
      reason: message,
      failure: { message, type: 'Error', chain, failureKind: 'unknown' },
    });
    const failed = r.events.filter((e) => e.type === 'cr.workflow.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.data).toEqual({
      error: message,
      failure: { failureKind: 'unknown', chain },
    });
    expect(r.cleanups).toBe(0);
  });
});

describe('which terminal outcome removes the worktree (one-redo-always-available 1.5)', () => {
  it('a completed CR’s worktree is removed, and no cancel marker is recorded', async () => {
    const r = await run('cr-term-completed', [activity('work', 0)], () => Promise.resolve([]));

    expect(r.finalStatus).toBe('completed');
    expect(r.cleanups).toBe(1);
    expect(r.patches).not.toContain(CANCEL_KEEPS_WORKTREE_PATCH);
  });

  it('a cancelled CR keeps its worktree and branch: the cleanup is never called', async () => {
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const r = await run('cr-term-cancelled', [activity('work', 0)], () => Promise.resolve([]), {
      execute: async (call) => {
        entered();
        await held;
        return succeed(call);
      },
      drive: async (handle) => {
        await started;
        // Real SDK cancellation, as `recover_cr`'s cancel and the CR page's cancel send it.
        await handle.cancel();
        release();
      },
    });

    expect(r.finalStatus).toBe('cancelled');
    const lifecycle = r.last.lifecycle;
    expect(lifecycle.kind === 'terminal' && lifecycle.outcome).toBe('cancelled');
    expect(r.cancels).toContainEqual({ scope: 'all', reason: 'workflow cancelled' });
    expect(r.cleanups).toBe(0);
    expect(r.patches).toContain(CANCEL_KEEPS_WORKTREE_PATCH);
    expect(r.events.some((e) => e.type === 'cr.workflow.cancelled')).toBe(true);
  });
});
