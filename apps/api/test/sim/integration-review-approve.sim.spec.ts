// The closer is told the integration decision the workflow holds (closer-lands-on-workflow-verdict
// 2.5), on the real v9 CR workflow under @temporalio/testing with scripted activities. Prod
// nexus-pipeline CR-5: a person approved `integration_review`, the workflow started `cr_closer` at
// once, and the closer read the step's activity record — which the reconciler projects AFTER the
// signal — found no approval, and landed nothing. Here no activity writes a record at all: what
// the closer gets is only what the workflow kept from `integration_review`'s raw result
// (`retainResult`) and passed in its input (`parameters.integration`, v9's `executePlain`).
//
// The cases: a person's approval → `approved`; the Null agent's `auto_approved` → `approved`; a
// headless reviewer's `decision: 'approved'` → `none` (the CR-8 rule); no integration_review in the
// definition → `none`; and a redo from `integration_review` after an approval, declined the second
// time → `declined` (the redo reset the step's entry, decision included). The decline on its own is
// `integration-review-decline.sim.spec.ts`.

import { fileURLToPath } from 'node:url';
import type { CrIntegrationDecision, CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { ActivityOutput } from '../../src/change-requests/core/domain/activity-output.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { decide, type Handle } from './_human.js';
import { untilWaiting } from './_parked.js';
import { redoFrom, settledAt } from './_redo.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const TICKET = 'ticket-integration-review';

function activity(activityType: string, stepIndex: number): WorkflowStepRow {
  return {
    id: activityType,
    stepIndex,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: { statusOnEntry: 'final_review' },
  };
}

// The tail of the CR table (`step-tables.ts` steps 11–12), or the closer alone.
function input(cr: string, steps: readonly string[]): CrWorkflowInput {
  const definition = {
    id: cr,
    name: cr,
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: steps.map((type, index) => activity(type, index)),
  };
  return {
    changeRequestId: cr,
    correlationId: cr,
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: cr,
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

const success = (
  call: ExecuteActivityFnInput,
  outputData: Record<string, unknown>,
): ExecuteActivityFnResult => ({
  activityRecordId: call.recordId ?? 'unallocated',
  // Past the payload boundary every output is plain JSON; the scripted world writes it as such.
  result: { status: 'success', outputData: outputData as unknown as ActivityOutput, artifacts: [] },
});

// The Human agent's announce: a ticket, and the run waits on the person's verdict.
function ticket(cr: string, call: ExecuteActivityFnInput): ExecuteActivityFnResult {
  return {
    activityRecordId: call.recordId ?? 'unallocated',
    result: {
      status: 'waiting',
      outputData: null,
      artifacts: [],
      waiting: {
        ticketId: TICKET,
        slot: {
          changeRequestId: cr,
          phaseId: null,
          activityType: call.activityType,
          stepKey: call.stepId ?? call.activityType,
        },
      },
    },
  };
}

const closerSays = (call: ExecuteActivityFnInput) =>
  success(call, { shape: 'system_result', summary: 'closed' });

interface Run {
  calls: ExecuteActivityFnInput[];
  states: CrProgressState[];
}

// One run of a change request: a fresh time-skipping server, a worker on the scripted world, and
// `drive` given the started handle.
async function run(
  bundle: WorkflowBundleWithSourceMap,
  cr: string,
  steps: readonly string[],
  execute: (
    call: ExecuteActivityFnInput,
    calls: readonly ExecuteActivityFnInput[],
  ) => ExecuteActivityFnResult,
  drive: (handle: Handle, run: Run & { env: TestWorkflowEnvironment }) => Promise<void>,
): Promise<Run> {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const calls: ExecuteActivityFnInput[] = [];
  const states: CrProgressState[] = [];
  try {
    const worker = await createV9Worker({
      connection: env.nativeConnection,
      taskQueue: cr,
      workflowBundle: bundle,
      activities: {
        projectCrStateFn: ({ state }: { state: CrProgressState }) => {
          states.push(structuredClone(state));
        },
        executeActivityFn: (call: ExecuteActivityFnInput) => {
          calls.push(structuredClone(call));
          return Promise.resolve(execute(call, calls));
        },
        publishEventFn: () => Promise.resolve(),
        cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
        cleanupCrWorktreeFn: () => Promise.resolve(),
        resolvePanelsFn: () => Promise.resolve({}),
      },
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        args: [input(cr, steps)],
        workflowId: `cr-${cr}`,
        taskQueue: cr,
      });
      await drive(handle, { calls, states, env });
    });
  } finally {
    await env.teardown();
  }
  return { calls, states };
}

// What every `cr_closer` call was told, in order.
function toldIntegration(calls: readonly ExecuteActivityFnInput[]): unknown[] {
  return calls
    .filter((call) => call.activityType === 'cr_closer')
    .map((call) => call.parameters?.['integration']);
}

const TAIL = ['integration_review', 'cr_closer'] as const;

// The call being scripted is the closer's first.
const closerFailedOnce = (calls: readonly ExecuteActivityFnInput[]) =>
  calls.filter((call) => call.activityType === 'cr_closer').length === 1;

describe('the closer is told the integration decision the workflow holds (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('a person approves and no record is ever projected: the closer is told approved', async () => {
    const cr = 'intrev-approve';
    const { calls, states } = await run(
      bundle,
      cr,
      TAIL,
      (call) => (call.activityType === 'integration_review' ? ticket(cr, call) : closerSays(call)),
      async (handle) => {
        await untilWaiting(handle);
        await decide(handle, 'integration_review', 'approved');
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
    expect(calls.map((call) => call.activityType)).toEqual([...TAIL]);
    expect(toldIntegration(calls)).toEqual([{ kind: 'approved' } satisfies CrIntegrationDecision]);
    expect(states.at(-1)?.steps['cr/integration_review']?.integration).toEqual({
      kind: 'approved',
    });
  }, 30_000);

  it('the Null agent’s auto_approved: the closer is told approved', async () => {
    const { calls } = await run(
      bundle,
      'intrev-null',
      TAIL,
      (call) =>
        call.activityType === 'integration_review'
          ? success(call, { shape: 'auto_approved', summary: 'inactive', reason: 'inactive' })
          : closerSays(call),
      async (handle) => {
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
    expect(toldIntegration(calls)).toEqual([{ kind: 'approved' }]);
  }, 30_000);

  it('a headless reviewer’s decision: approved — the closer is told none (CR-8)', async () => {
    const { calls } = await run(
      bundle,
      'intrev-headless',
      TAIL,
      (call) =>
        call.activityType === 'integration_review'
          ? success(call, {
              shape: 'review_decision',
              summary: 'looks good',
              decision: 'approved',
              comments: 'looks good to me',
              issues: [],
            })
          : closerSays(call),
      async (handle) => {
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
    expect(toldIntegration(calls)).toEqual([{ kind: 'none' }]);
  }, 30_000);

  it('no integration_review in the definition: the closer is told none', async () => {
    const { calls } = await run(
      bundle,
      'intrev-absent',
      ['cr_closer'],
      closerSays,
      async (handle) => {
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
    expect(toldIntegration(calls)).toEqual([{ kind: 'none' }]);
  }, 30_000);

  it('a redo from integration_review after an approval, declined the second time: the closer is told declined', async () => {
    const cr = 'intrev-redo';
    const { calls } = await run(
      bundle,
      cr,
      TAIL,
      (call, all) => {
        if (call.activityType === 'integration_review') return ticket(cr, call);
        // The first close fails (a conflict on the target, say), so the CR parks on it.
        if (closerFailedOnce(all))
          return {
            activityRecordId: call.recordId ?? 'unallocated',
            result: {
              status: 'failed',
              outputData: null,
              artifacts: [],
              errorMessage: 'Merge conflict with develop in src/picker.ts',
            },
          };
        return closerSays(call);
      },
      async (first, { states, env }) => {
        await untilWaiting(first);
        await decide(first, 'integration_review', 'approved');
        const before = await settledAt(
          first,
          states,
          (state) => state.park !== null && state.park.stepKey === 'cr/cr_closer',
        );
        expect(before.steps['cr/integration_review']?.integration).toEqual({ kind: 'approved' });

        const { handle, seed } = await redoFrom(
          env,
          first,
          input(cr, TAIL),
          before,
          'cr/integration_review',
          { taskQueue: cr },
        );
        // The redo reset the step's entry, its decision with it.
        expect(seed.steps['cr/integration_review']?.integration).toBeUndefined();
        await settledAt(
          handle,
          states,
          (state) => state.generation === 1 && state.park?.kind === 'verdict_wait',
        );
        await decide(handle, 'integration_review', 'rejected', { comments: 'not this one' });
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
    expect(toldIntegration(calls)).toEqual([
      { kind: 'approved' },
      { kind: 'declined', comments: 'not this one' },
    ]);
  }, 60_000);
});
