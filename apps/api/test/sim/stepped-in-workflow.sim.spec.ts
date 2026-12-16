import type { CrProgressState } from '@rogo/api-schemas';
import { statusOf } from '../../src/change-requests/core/state/index.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';
// A person stepping into a running step (_plans/mvp-rework/04-join-any-session.md, "Workflow
// edits"), under @temporalio/testing against the REAL CR workflow. A step whose result carries
// `steppedIn` parks `stepped_in` (marker `stepped-in`), publishes `cr.stepped_in` and never
// `cr.blocked`; a Resume does not release it, a carry-on naming another step-in is refused on the
// record, and the right one runs the step again. Redo ends it; a pause on top is lifted by the
// carry-on itself; an `onBlock: 'fail'` gate — at CR level and in a phase — parks instead of
// failing; and a revise stepped into at cycle 2 resumes its producer in the same cycle.
//
// Run alone: `pnpm test:sim` (the `sim` project; not in `pnpm check`).

import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import {
  carryOnSignal,
  pauseSignal,
  redoFromStepSignal,
  resumeSignal,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

const SCOPE: ScopeContext = {
  changeRequestId: 'si-cr',
  repositoryId: 'si-repo',
  repositoryName: 'si-repo-name',
  projectId: 'si-project',
  projectName: 'si-project-name',
  productId: 'si-product',
  productName: 'si-product-name',
  customerId: 'si-customer',
  customerName: 'si-customer-name',
  clientId: 'si-client',
  clientName: 'si-client-name',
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

function gateStep(stepIndex: number, maxCycles: number, onBlock: string): WorkflowStepRow {
  return {
    id: `gate-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'si_producer',
      validatorActivityTypes: ['si_reviewer'],
      validatorRoles: fixtureValidatorRoles(['si_reviewer']),
      maxCycles,
      approvalPolicy: 'all',
      onBlock,
      onExhausted: 'block',
    },
  } as WorkflowStepRow;
}

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `si-${kind}`,
    name: `si-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

// What a call comes back as: delivered, a rejection or an approval (a reviewer's), or stopped by a
// person stepping in.
type Reply = 'ok' | 'reject' | 'approve' | 'stepped';

interface Call {
  activityType: string;
  cycle: number | undefined;
}

interface Recorded {
  calls: Call[];
  states: CrProgressState[];
  events: { type: string; phaseId?: string; data: Record<string, unknown> }[];
  statuses: string[];
}

const STEP_IN = { stepInId: 'si-1', by: 'ann' };

function resultOf(reply: Reply, n: number): Record<string, unknown> {
  if (reply === 'stepped') {
    return {
      status: 'blocked',
      steppedIn: STEP_IN,
      outputData: { shape: 'raw', summary: 'stepped in', rawOutput: '', reason: 'stepped_in' },
      artifacts: [],
    };
  }
  const outputData =
    reply === 'ok'
      ? { shape: 'raw', summary: `ok ${String(n)}` }
      : { shape: 'review_decision', decision: reply === 'reject' ? 'rejected' : 'approved' };
  return { status: 'success', outputData, artifacts: [] };
}

// Each activity type answers from its own list, then `ok` (a reviewer: `approve`).
function makeActivities(
  c: Recorded,
  replies: Record<string, Reply[]>,
): Record<string, (...args: never[]) => unknown> {
  return {
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      c.states.push(structuredClone(state));
      return Promise.resolve();
    },
    executeActivityFn: (input: { activityType: string; cycle?: number }) => {
      c.calls.push({ activityType: input.activityType, cycle: input.cycle });
      const queue = replies[input.activityType] ?? [];
      const fallback: Reply = input.activityType.endsWith('_reviewer') ? 'approve' : 'ok';
      const reply = queue.shift() ?? fallback;
      return Promise.resolve({
        activityRecordId: `rec-${String(c.calls.length)}`,
        result: resultOf(reply, c.calls.length),
      });
    },
    publishEventFn: (event: { type: string; phaseId?: string; data: Record<string, unknown> }) => {
      c.events.push({
        type: event.type,
        data: event.data,
        ...(event.phaseId !== undefined && { phaseId: event.phaseId }),
      });
      return Promise.resolve();
    },
    setCrStatusFn: (input: { status: string }) => {
      c.statuses.push(input.status);
      return Promise.resolve({ changed: true, fromStatus: 'design', toStatus: input.status });
    },
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    synthesizePhasesFn: () =>
      Promise.resolve([
        {
          id: 'phase-1',
          changeRequestId: 'si-cr',
          phaseNumber: 1,
          phaseName: 'P1',
          status: 'pending',
          description: null,
          commitSha: null,
        },
      ]),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    prepareRedoFn: () => Promise.resolve(),
  };
}

function crInput(steps: WorkflowStepRow[]): CrWorkflowInput {
  return {
    changeRequestId: 'si-cr',
    correlationId: 'corr-si',
    definition: definition('cr', steps),
    phaseDefinition: definition('phase', []),
    scopeContext: SCOPE,
  };
}

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

async function until(
  handle: Handle,
  what: string,
  check: (status: CrProgressState) => boolean,
): Promise<void> {
  let last: unknown = null;
  for (let i = 0; i < 400; i++) {
    const status = (await handle.query<{ state: CrProgressState }>('getState')).state;
    if (check(status)) return;
    last = status;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`workflow never ${what}: ${JSON.stringify(last)}`);
}

// The patch ids a history's markers record.
function patchesOf(history: Awaited<ReturnType<Handle['fetchHistory']>>): string[] {
  const ids: string[] = [];
  for (const event of history.events ?? []) {
    const data = event.markerRecordedEventAttributes?.details?.['patch-data']?.payloads?.[0]?.data;
    if (data === undefined || data === null) continue;
    const parsed = JSON.parse(Buffer.from(data).toString('utf8')) as { id?: string };
    if (parsed.id !== undefined) ids.push(parsed.id);
  }
  return ids;
}

const steppedIn = (handle: Handle) =>
  until(handle, 'stepped in', (s) => s.park?.kind === 'stepped_in');

describe('a person stepping into a running step (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(
    input: CrWorkflowInput,
    replies: Record<string, Reply[]>,
    drive: (handle: Handle, c: Recorded) => Promise<void>,
  ): Promise<{ result: CrWorkflowResult; c: Recorded; patches: string[] }> {
    const c: Recorded = { calls: [], events: [], statuses: [], states: [] };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'si-sim',
        workflowBundle: bundle,
        activities: makeActivities(c, replies),
      });
      return await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: 'cr-si-cr',
          taskQueue: 'si-sim',
        });
        await drive(handle, c);
        const result = await handle.result();
        const patches = patchesOf(await handle.fetchHistory());
        return { result, c, patches };
      });
    } finally {
      await env.teardown();
    }
  }

  it('parks stepped_in, never blocked; a Resume does not release it, the right carry-on does', async () => {
    const { result, c, patches } = await run(
      crInput([activityStep(0, 'si_doer'), activityStep(1, 'si_after')]),
      { si_doer: ['stepped'] },
      async (handle, c) => {
        await steppedIn(handle);
        const parked = (await handle.query<{ state: CrProgressState }>('getState')).state;
        expect(parked.park?.sourceRef).toEqual({ kind: 'step_in', id: 'si-1' });
        // A Resume — the Dispatcher's, the auto-resume's — releases nothing.
        expect(await signalV9(handle, resumeSignal)).toMatchObject({
          accepted: false,
          reason: 'kind_not_allowed',
        });
        expect(
          await signalV9(handle, carryOnSignal, { stepInId: 'someone-else', by: 'bo' }),
        ).toMatchObject({ accepted: false, reason: 'wrong_source' });
        const still = (await handle.query<{ state: CrProgressState }>('getState')).state;
        expect(statusOf(still)).toBe('stepped_in');
        expect(c.calls).toHaveLength(1);
        await signalV9(handle, carryOnSignal, { stepInId: 'si-1', by: 'ann' });
      },
    );
    expect(result.finalStatus).toBe('completed');
    // The stepped-in step ran again, then the next.
    expect(c.calls.map((call) => call.activityType)).toEqual(['si_doer', 'si_doer', 'si_after']);
    expect(
      c.states.some(
        (state) => state.park?.kind === 'stepped_in' && state.park.sourceRef?.id === 'si-1',
      ),
    ).toBe(true);
    expect(
      c.events.some(
        (event) =>
          Array.isArray(event.data['appliedInputs']) &&
          event.data['appliedInputs'].some(
            (input: unknown) =>
              typeof input === 'object' &&
              input !== null &&
              'kind' in input &&
              input.kind === 'carry_on',
          ),
      ),
    ).toBe(true);
    expect(c.statuses).toContain('stepped_in');
    expect(c.statuses).not.toContain('blocked');
    expect(patches).toContain('stepped-in');
  }, 120_000);

  it('a redo while stepped in ends the step-in and runs from the redo’s step', async () => {
    const { result, c } = await run(
      crInput([activityStep(0, 'si_first'), activityStep(1, 'si_doer')]),
      { si_doer: ['stepped'] },
      async (handle) => {
        await steppedIn(handle);
        await signalV9(handle, redoFromStepSignal, { stepIndex: 0 });
      },
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.calls.map((call) => call.activityType)).toEqual([
      'si_first',
      'si_doer',
      'si_first',
      'si_doer',
    ]);
  }, 120_000);

  it('a pause on top reads paused; the carry-on lifts it and the step runs, no second Resume', async () => {
    const { result, c } = await run(
      crInput([activityStep(0, 'si_doer')]),
      { si_doer: ['stepped'] },
      async (handle) => {
        await steppedIn(handle);
        await signalV9(handle, pauseSignal);
        await until(handle, 'paused', (s) => s.control.paused);
        await signalV9(handle, carryOnSignal, { stepInId: 'si-1', by: 'ann' });
      },
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.calls.map((call) => call.activityType)).toEqual(['si_doer', 'si_doer']);
    expect(c.statuses).toEqual(expect.arrayContaining(['stepped_in', 'paused']));
  }, 120_000);

  it('a CR-level onBlock: fail gate parks a stepped-in reviewer instead of failing', async () => {
    const { result, c } = await run(
      crInput([gateStep(0, 1, 'fail'), activityStep(1, 'si_after')]),
      { si_reviewer: ['stepped'] },
      async (handle) => {
        await steppedIn(handle);
        await signalV9(handle, carryOnSignal, { stepInId: 'si-1', by: 'ann' });
      },
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.calls.map((call) => call.activityType)).toEqual([
      'si_reviewer',
      'si_reviewer',
      'si_after',
    ]);
  }, 120_000);

  it('a phase’s onBlock: fail gate parks a stepped-in reviewer instead of failing the phase', async () => {
    const input: CrWorkflowInput = {
      ...crInput([
        activityStep(0, 'release_planner'),
        {
          id: 'phases',
          stepIndex: 1,
          nextStepIndex: null,
          kind: 'child_workflow',
          activityType: null,
          config: { workflowKind: 'phase', iterateOver: 'phases' },
        },
      ]),
      phaseDefinition: definition('phase', [gateStep(0, 1, 'fail'), activityStep(1, 'si_after')]),
    };
    const { result, c } = await run(input, { si_reviewer: ['stepped'] }, async (handle) => {
      await steppedIn(handle);
      const parked = (await handle.query<{ state: CrProgressState }>('getState')).state;
      expect(parked.position.phaseId).toBe('phase-1');
      await signalV9(handle, carryOnSignal, { stepInId: 'si-1', by: 'ann' });
    });
    expect(result.finalStatus).toBe('completed');
    expect(c.calls.map((call) => call.activityType)).toEqual([
      'release_planner',
      'si_reviewer',
      'si_reviewer',
      'si_after',
    ]);
    expect(
      c.states.some(
        (state) => state.park?.kind === 'stepped_in' && state.position.phaseId === 'phase-1',
      ),
    ).toBe(true);
    expect(c.events.map((e) => e.type)).toContain('cr.phase.completed');
  }, 120_000);

  it('a revise stepped into at cycle 2 keeps the cycle and resumes its producer', async () => {
    const { result, c } = await run(
      crInput([gateStep(0, 2, 'notify_human')]),
      { si_reviewer: ['reject'], si_producer: ['stepped'] },
      async (handle) => {
        await steppedIn(handle);
        await signalV9(handle, carryOnSignal, { stepInId: 'si-1', by: 'ann' });
      },
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.calls).toEqual([
      { activityType: 'si_reviewer', cycle: 1 },
      { activityType: 'si_producer', cycle: 2 },
      { activityType: 'si_producer', cycle: 2 },
      { activityType: 'si_reviewer', cycle: 2 },
    ]);
  }, 120_000);
});
