import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';
// A CR made with its intake result runs from design
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4c), under
// @temporalio/testing against the REAL CR workflow and the REAL default CR
// definition: its first step is design triage, the design follows, then the
// design review — and no intake step runs, because the table no longer has
// one. The activities are mocks; the run is cancelled once the review ran.

import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { ScopeContext } from '../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

const SCOPE: ScopeContext = {
  changeRequestId: 'ir-cr',
  repositoryId: 'ir-repo',
  repositoryName: 'ir-repo-name',
  projectId: 'ir-project',
  projectName: 'ir-project-name',
  productId: 'ir-product',
  productName: 'ir-product-name',
  customerId: 'ir-customer',
  customerName: 'ir-customer-name',
  clientId: 'ir-client',
  clientName: 'ir-client-name',
};

// What each design-stage step hands back: a triage that hoists assurance
// level 1 (the design review's `level_source`), a design, and an approving
// review.
function outputOf(activityType: string): Record<string, unknown> {
  if (activityType === 'design_triage') {
    return { shape: 'structured', payload: {}, assuranceLevel: 1, depth: 'minimal' };
  }
  if (activityType.startsWith('design_review')) {
    return { shape: 'review_decision', decision: 'approved' };
  }
  return { shape: 'raw', summary: 'ok' };
}

describe('a CR made with its intake result (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('starts at design triage, runs the design and its review, and never an intake step', async () => {
    const executed: string[] = [];
    const statuses: string[] = [];
    const input: CrWorkflowInput = {
      changeRequestId: 'ir-cr',
      correlationId: 'corr-ir',
      definition: buildDefaultDefinition('cr'),
      phaseDefinition: buildDefaultDefinition('phase'),
      scopeContext: SCOPE,
    };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'ir-sim',
        workflowBundle: bundle,
        activities: {
          executeActivityFn: (activity: { activityType: string }) => {
            executed.push(activity.activityType);
            return Promise.resolve({
              activityRecordId: `rec-${String(executed.length)}`,
              result: {
                status: 'success',
                outputData: outputOf(activity.activityType),
                artifacts: [],
              },
            });
          },
          publishEventFn: () => Promise.resolve(),
          setCrStatusFn: (status: { status: string }) => {
            statuses.push(status.status);
            return Promise.resolve({ changed: true, fromStatus: 'draft', toStatus: status.status });
          },
          transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
          synthesizePhasesFn: () => Promise.resolve([]),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          // No type is panel-capable (obligation-list-review-and-scoped-revision 5.2): the
          // workflow never asks, and every reviewer runs its single agent.
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: 'cr-ir-cr',
          taskQueue: 'ir-sim',
        });
        for (let i = 0; i < 400 && !executed.some((t) => t.startsWith('design_review')); i++) {
          await new Promise((r) => setTimeout(r, 25));
        }
        await handle.cancel();
        await handle.result().catch(() => null);
      });
    } finally {
      await env.teardown();
    }

    expect(executed.slice(0, 3)).toEqual([
      'design_triage',
      'solution_architect',
      'design_review_l1',
    ]);
    expect(executed).not.toContain('request_intake');
    // Before its first step a run reads as `requirements` (`cr-status.ts`), as
    // a seeded slice's does; the first step's status is design.
    expect(statuses.find((status) => status !== 'requirements')).toBe('design');
  }, 120_000);
});
