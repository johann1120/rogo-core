import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';
// What Resume does after a post-run park (failures-always-visible 0.4), under
// @temporalio/testing against the REAL CR workflow. The executor closes the
// record with the agent's result, then a delivery failure (a push that did not
// land) returns `blocked` with `post-run: <reason>` and the CR parks. Resume
// re-runs the step: a NEW activity, so a NEW record id
// (`uuid(workflowId/activityId)`, temporal/activity-record-id.ts) — the agent
// runs again and the parked record stays behind as history. A structured
// step's draft hydrates from its own record's `outputData`, which the new
// record does not have, so nothing carries over.

import { fileURLToPath } from 'node:url';

import { activityInfo } from '@temporalio/activity';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { activityRecordIdFor } from '../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { resumeSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { untilWaiting } from './_parked.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

const SCOPE: ScopeContext = {
  changeRequestId: 'rp-cr',
  repositoryId: 'rp-repo',
  repositoryName: 'rp-repo-name',
  projectId: 'rp-project',
  projectName: 'rp-project-name',
  productId: 'rp-product',
  productName: 'rp-product-name',
  customerId: 'rp-customer',
  customerName: 'rp-customer-name',
  clientId: 'rp-client',
  clientName: 'rp-client-name',
};

function definition(kind: 'cr' | 'phase', withStep: boolean): WorkflowDefinitionRow {
  return {
    id: `rp-${kind}`,
    name: `rp-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: withStep
      ? [
          {
            id: 'act-0',
            stepIndex: 0,
            nextStepIndex: null,
            kind: 'activity',
            activityType: 'rp_step',
            config: {},
          },
        ]
      : [],
  };
}

interface Run {
  recordIds: string[];
  blocked: Record<string, unknown>[];
}

function makeActivities(c: Run): Record<string, (...args: never[]) => unknown> {
  return {
    executeActivityFn: () => {
      const recordId = activityRecordIdFor(activityInfo()) ?? 'none';
      c.recordIds.push(recordId);
      // First run: the agent succeeded, the push did not land.
      const first = c.recordIds.length === 1;
      return Promise.resolve({
        activityRecordId: recordId,
        result: {
          status: first ? 'blocked' : 'success',
          outputData: { shape: 'raw', summary: 'ok' },
          artifacts: [],
          ...(first && { errorMessage: 'post-run: push failed: gnutls_handshake() failed' }),
        },
      });
    },
    publishEventFn: (event: { type: string; data: Record<string, unknown> }) => {
      if (
        event.type === 'cr.state.changed' &&
        event.data['park'] != null &&
        !c.blocked.some(
          (data) =>
            (data['park'] as { id: string }).id === (event.data['park'] as { id: string }).id,
        )
      )
        c.blocked.push(event.data);
      return Promise.resolve();
    },
    setCrStatusFn: (input: { status: string }) =>
      Promise.resolve({ changed: true, fromStatus: 'design', toStatus: input.status }),
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    synthesizePhasesFn: () => Promise.resolve([]),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
  };
}

describe('Resume after a post-run park (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('runs the step again on a new record; the parked one keeps its result', async () => {
    const c: Run = { recordIds: [], blocked: [] };
    const input: CrWorkflowInput = {
      changeRequestId: 'rp-cr',
      correlationId: 'corr-rp',
      definition: definition('cr', true),
      phaseDefinition: definition('phase', false),
      scopeContext: SCOPE,
    };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'rp-sim',
        workflowBundle: bundle,
        activities: makeActivities(c),
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: 'cr-rp-cr',
          taskQueue: 'rp-sim',
        });
        // Wait for the committed park, then submit an Update bound to that park.
        const deadline = Date.now() + 20_000;
        while (c.blocked.length === 0) {
          if (Date.now() >= deadline) throw new Error('the step never parked');
          await new Promise((r) => setTimeout(r, 25));
        }
        await untilWaiting(handle);
        await signalV9(handle, resumeSignal);
        await handle.result();
      });
    } finally {
      await env.teardown();
    }

    expect(c.blocked).toHaveLength(1);
    expect(c.blocked[0]).toMatchObject({
      park: { kind: 'error', cycle: 1, cause: { kind: 'unknown', code: 'unknown' } },
      position: { crStepIndex: 0, activityType: 'rp_step' },
    });
    // The agent ran twice, on two records.
    expect(c.recordIds).toHaveLength(2);
    expect(c.recordIds[0]).not.toBe(c.recordIds[1]);
  }, 60_000);
});
