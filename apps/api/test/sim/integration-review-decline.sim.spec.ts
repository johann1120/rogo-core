// A person declines at `integration_review` (preview-deploy plan, Phase 2), on the real v9 CR
// workflow under @temporalio/testing with scripted activities. `integration_review` is a plain
// activity step, not a gate: its Human agent opens a ticket (`waiting`), the run parks on the
// verdict, and a `rejected` verdict is a SUCCESS whose output says `decision: 'rejected'`
// (`human-resolver.ts` `mapVerdict`). So the run advances to `cr_closer` — told that decision by
// the workflow (`parameters.integration`, kept from the raw result by `retainResult`; it reads no
// record), which declines to integrate (`close-cr.ts`, covered in
// `test/integration/system-agent.int.spec.ts`) — and completes. No gate cycle, no revise turn, no
// second ask: unlike a rejection at `cr_reviewer`, a decline here exhausts nothing.
//
// Moved from `test/e2e/integration-review-human.e2e.spec.ts` > "reject → CR completes, …" (its
// workflow-routing part).

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { decide } from './_human.js';
import { untilWaiting } from './_parked.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR = 'intrev-decline';
const QUEUE = 'intrev-decline';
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

// The tail of the CR table (`step-tables.ts` steps 11–12): the running-thing review, then the
// closer. (`preview_deploy` before it takes a preview lease; `preview-lease-wait.sim.spec.ts` has
// that.)
function input(): CrWorkflowInput {
  const definition = {
    id: CR,
    name: CR,
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [activity('integration_review', 0), activity('cr_closer', 1)],
  };
  return {
    changeRequestId: CR,
    correlationId: CR,
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: CR,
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

function execute(call: ExecuteActivityFnInput): ExecuteActivityFnResult {
  const activityRecordId = call.recordId ?? 'unallocated';
  if (call.activityType === 'integration_review')
    return {
      activityRecordId,
      result: {
        status: 'waiting',
        outputData: null,
        artifacts: [],
        waiting: {
          ticketId: TICKET,
          slot: {
            changeRequestId: CR,
            phaseId: null,
            activityType: call.activityType,
            stepKey: call.stepId ?? call.activityType,
          },
        },
      },
    };
  return {
    activityRecordId,
    result: {
      status: 'success',
      outputData: { shape: 'system_result', summary: call.activityType },
      artifacts: [],
    },
  };
}

describe('a decline at integration_review advances to the closer (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('a rejected verdict is the step’s result: cr_closer runs next, no cycle, and the CR completes', async () => {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    const calls: ExecuteActivityFnInput[] = [];
    const states: CrProgressState[] = [];
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: QUEUE,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
          },
          executeActivityFn: (call: ExecuteActivityFnInput) => {
            calls.push(structuredClone(call));
            return Promise.resolve(execute(call));
          },
          publishEventFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input()],
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
        });
        await untilWaiting(handle);
        const parked = (await handle.query<{ state: CrProgressState }>('getState')).state;
        // Parked on the person's verdict at the review, at CR level.
        expect(parked.park).toMatchObject({
          kind: 'verdict_wait',
          stepKey: 'cr/integration_review',
          allowedInputs: ['verdict', 'redo'],
          sourceRef: { kind: 'ticket', id: TICKET },
        });
        expect(parked.position.phaseId).toBeNull();
        expect(calls.map((call) => call.activityType)).toEqual(['integration_review']);

        // The person declines, as the ticket's resolve route sends it.
        await decide(handle, 'integration_review', 'rejected', {
          comments: 'the preview did not do what the requirements asked',
        });
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      });
    } finally {
      await env.teardown();
    }

    // The decline advanced: the review ran once and was never asked again, the closer ran next
    // and once, with no revise comments; nothing was gated.
    expect(calls.map((call) => call.activityType)).toEqual(['integration_review', 'cr_closer']);
    const closer = calls.at(-1);
    const final = states.at(-1);
    expect(closer?.priorComments ?? []).toEqual([]);
    expect(closer?.cycle ?? 1).toBe(1);
    // The closer is told the decline, with the person's reason, by the workflow — it reads no
    // record for it (closer-lands-on-workflow-verdict 2.5).
    expect(closer?.parameters?.['integration']).toEqual({
      kind: 'declined',
      comments: 'the preview did not do what the requirements asked',
    });
    expect(final?.steps['cr/integration_review']?.integration).toMatchObject({ kind: 'declined' });
    expect(final?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
    expect(Object.keys(final?.gates ?? {})).toEqual([]);
    expect(final?.steps['cr/integration_review']).toMatchObject({ status: 'success' });
    expect(final?.steps['cr/cr_closer']).toMatchObject({ status: 'success' });
    // One park only — the verdict wait; the decline opened no other.
    const parks = new Set(states.flatMap((state) => (state.park === null ? [] : [state.park.id])));
    expect(parks.size).toBe(1);
  }, 30_000);
});
