import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';
// A change request runs on the settings it started with
// (_plans/settings-registry/settings-registry.md, 1.3 and Phase 3's verification): an override
// made after its start does not reach its next activity. Under @temporalio/testing against the
// REAL CR workflow and the REAL default CR definition — `FakeWorkflowEngine` runs no workflow
// code, so only a sim shows this. The values are taken at start as both start paths take them
// (one snapshot at the CR's repository, kept through IFrozenSettings, carried in the input); the
// mock activity reads them back by `changeRequestId` the way an activity does, and changes the
// override once the first activity ran. The run is cancelled once the design review ran.

import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { ScopeContext } from '../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { frozenValue } from '../../src/platform/core/domain/settings/frozen.js';
import { MAX_DOES_ENTRIES } from '../../src/platform/core/domain/settings/planning.js';
import {
  AGENT_STEP_MAXIMUM_ATTEMPTS,
  SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS,
  SYSTEM_RETRY_INITIAL_INTERVAL_MS,
  SYSTEM_RETRY_MAXIMUM_INTERVAL_MS,
} from '../../src/platform/core/domain/settings/workflow.js';
import { FakeFrozenSettings } from '../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeSettings } from '../../src/shared/core/ports/__fakes__/FakeSettings.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

const CR_ID = 'sf-cr';
const REPOSITORY = { level: 'repository', id: 'sf-repo' } as const;
const AT_START = 6;
const AFTER_START = 3;

const SCOPE: ScopeContext = {
  changeRequestId: CR_ID,
  repositoryId: REPOSITORY.id,
  repositoryName: 'sf-repo-name',
  projectId: 'sf-project',
  projectName: 'sf-project-name',
  productId: 'sf-product',
  productName: 'sf-product-name',
  customerId: 'sf-customer',
  customerName: 'sf-customer-name',
  clientId: 'sf-client',
  clientName: 'sf-client-name',
};

// A triage that hoists assurance level 1, a design, and an approving review.
function outputOf(activityType: string): Record<string, unknown> {
  if (activityType === 'design_triage') {
    return { shape: 'structured', payload: {}, assuranceLevel: 1, depth: 'minimal' };
  }
  if (activityType.startsWith('design_review')) {
    return { shape: 'review_decision', decision: 'approved' };
  }
  return { shape: 'raw', summary: 'ok' };
}

interface Seen {
  readonly activityType: string;
  // What the change request runs with: its frozen value.
  readonly frozen: number;
  // What the reader answers now, for contrast.
  readonly live: number;
}

describe('settings frozen at start (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('an override made after the start does not reach the next activity', async () => {
    const settings = new FakeSettings();
    const frozen = new FakeFrozenSettings();
    await settings.override(MAX_DOES_ENTRIES, AT_START, REPOSITORY);
    // The start: one snapshot at the repository, kept, and carried in the input.
    const values = await settings.snapshot(REPOSITORY);
    await frozen.record(CR_ID, values);
    const input: CrWorkflowInput = {
      changeRequestId: CR_ID,
      correlationId: 'corr-sf',
      definition: buildDefaultDefinition('cr'),
      phaseDefinition: buildDefaultDefinition('phase'),
      scopeContext: SCOPE,
      settings: values,
    };

    const seen: Seen[] = [];
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'sf-sim',
        workflowBundle: bundle,
        activities: {
          executeActivityFn: async (activity: {
            activityType: string;
            changeRequestId: string;
          }) => {
            seen.push({
              activityType: activity.activityType,
              frozen: frozenValue(await frozen.read(activity.changeRequestId), MAX_DOES_ENTRIES),
              live: await settings.get(MAX_DOES_ENTRIES, REPOSITORY),
            });
            // The override changes once the change request is running.
            if (seen.length === 1) {
              await settings.override(MAX_DOES_ENTRIES, AFTER_START, REPOSITORY);
            }
            return {
              activityRecordId: `rec-${String(seen.length)}`,
              result: {
                status: 'success',
                outputData: outputOf(activity.activityType),
                artifacts: [],
              },
            };
          },
          publishEventFn: () => Promise.resolve(),
          setCrStatusFn: (status: { status: string }) =>
            Promise.resolve({ changed: true, fromStatus: 'draft', toStatus: status.status }),
          transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
          synthesizePhasesFn: () => Promise.resolve([]),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `cr-${CR_ID}`,
          taskQueue: 'sf-sim',
        });
        for (
          let i = 0;
          i < 400 && !seen.some((s) => s.activityType.startsWith('design_review'));
          i++
        ) {
          await new Promise((r) => setTimeout(r, 25));
        }
        await handle.cancel();
        await handle.result().catch(() => null);
      });
    } finally {
      await env.teardown();
    }

    expect(seen.map((s) => s.activityType).slice(0, 3)).toEqual([
      'design_triage',
      'solution_architect',
      'design_review_l1',
    ]);
    const [first, ...after] = seen;
    expect(first).toMatchObject({ frozen: AT_START, live: AT_START });
    expect(after.length).toBeGreaterThanOrEqual(2);
    // The override landed — the reader answers it — and no activity after it ran with it.
    expect(after.every((s) => s.live === AFTER_START)).toBe(true);
    expect(after.every((s) => s.frozen === AT_START)).toBe(true);
    expect(await frozen.read(CR_ID)).toEqual(values);
  }, 120_000);

  it('Temporal keeps frozen agent and system retry budgets after a live override changes', async () => {
    const settings = new FakeSettings();
    await settings.override(AGENT_STEP_MAXIMUM_ATTEMPTS, 3, REPOSITORY);
    await settings.override(SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS, 3, REPOSITORY);
    await settings.override(SYSTEM_RETRY_INITIAL_INTERVAL_MS, 1, REPOSITORY);
    await settings.override(SYSTEM_RETRY_MAXIMUM_INTERVAL_MS, 2, REPOSITORY);
    const values = await settings.snapshot(REPOSITORY);
    const input: CrWorkflowInput = {
      changeRequestId: CR_ID,
      correlationId: 'corr-frozen-retries',
      definition: buildDefaultDefinition('cr'),
      phaseDefinition: buildDefaultDefinition('phase'),
      scopeContext: SCOPE,
      settings: values,
    };
    let triageAttempts = 0;
    let statusAttempts = 0;
    let firstStatusSucceededAt = 0;
    let reviewed = false;
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'sf-retries',
        workflowBundle: bundle,
        activities: {
          executeActivityFn: async (activity: { activityType: string }) => {
            if (activity.activityType === 'design_triage') {
              triageAttempts += 1;
              await settings.override(AGENT_STEP_MAXIMUM_ATTEMPTS, 1, REPOSITORY);
              if (triageAttempts < 3) throw new Error('transient agent transport failure');
            }
            if (activity.activityType.startsWith('design_review')) reviewed = true;
            return {
              activityRecordId: `retry-${activity.activityType}`,
              result: {
                status: 'success',
                outputData: outputOf(activity.activityType),
                artifacts: [],
              },
            };
          },
          setCrStatusFn: async (status: { status: string }) => {
            statusAttempts += 1;
            await settings.override(SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS, 1, REPOSITORY);
            if (statusAttempts < 3) throw new Error('transient database transport failure');
            if (firstStatusSucceededAt === 0) firstStatusSucceededAt = statusAttempts;
            return { changed: true, fromStatus: 'draft', toStatus: status.status };
          },
          publishEventFn: () => Promise.resolve(),
          transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
          synthesizePhasesFn: () => Promise.resolve([]),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: 'cr-frozen-retries',
          taskQueue: 'sf-retries',
        });
        for (let i = 0; i < 400 && !reviewed; i++) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        await handle.cancel();
        await handle.result().catch(() => null);
      });
    } finally {
      await env.teardown();
    }
    expect(reviewed).toBe(true);
    expect(triageAttempts).toBe(3);
    expect(firstStatusSucceededAt).toBe(3);
    expect(await settings.get(AGENT_STEP_MAXIMUM_ATTEMPTS, REPOSITORY)).toBe(1);
    expect(await settings.get(SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS, REPOSITORY)).toBe(1);
  }, 120_000);
});
