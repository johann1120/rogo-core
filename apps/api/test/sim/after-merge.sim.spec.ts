import { fileURLToPath } from 'node:url';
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
import { AFTER_MERGE_PATCH } from '../../src/change-requests/infrastructure/temporal/workflows/v9-workflow.js';
import type { Handle } from './_human.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

const CLOSER: WorkflowStepRow = {
  id: 'cr_closer',
  stepIndex: 0,
  nextStepIndex: null,
  kind: 'activity',
  activityType: 'cr_closer',
  config: { statusOnEntry: 'final_review' },
};

function input(cr: string): CrWorkflowInput {
  const definition = {
    id: cr,
    name: cr,
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [CLOSER],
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

interface Run {
  order: string[];
  afterMergeInputs: unknown[];
  patches: string[];
  finalStatus: unknown;
}

async function run(
  bundle: WorkflowBundleWithSourceMap,
  cr: string,
  closer: Record<string, unknown>,
  afterMerge: () => Promise<unknown> = () =>
    Promise.resolve({ afterMerge: { kind: 'ran', command: 'deploy.sh', outputTail: '' } }),
): Promise<Run> {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const order: string[] = [];
  const afterMergeInputs: unknown[] = [];
  try {
    const worker = await createV9Worker({
      connection: env.nativeConnection,
      taskQueue: cr,
      workflowBundle: bundle,
      activities: {
        executeActivityFn: (call: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
          order.push(call.activityType);
          return Promise.resolve({
            activityRecordId: call.recordId ?? 'unallocated',
            result: {
              status: 'success',
              outputData: closer as unknown as ActivityOutput,
              artifacts: [],
            },
          });
        },
        publishEventFn: () => Promise.resolve(),
        cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
        afterMergeFn: (call: unknown) => {
          order.push('afterMergeFn');
          afterMergeInputs.push(call);
          return afterMerge();
        },
        cleanupCrWorktreeFn: () => {
          order.push('cleanupCrWorktreeFn');
          return Promise.resolve();
        },
        resolvePanelsFn: () => Promise.resolve({}),
      },
    });
    const { finalStatus, patches } = await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        args: [input(cr)],
        workflowId: `cr-${cr}`,
        taskQueue: cr,
      });
      const result = (await handle.result()) as { finalStatus?: unknown };
      return { finalStatus: result.finalStatus, patches: patchesOf(await handle.fetchHistory()) };
    });
    return { order, afterMergeInputs, patches, finalStatus };
  } finally {
    await env.teardown();
  }
}

const MERGED = {
  shape: 'system_result',
  summary: 'merged (abc1234)',
  merged: true,
  integrated: true,
  mergeSha: 'abc1234',
};
const NOT_MERGED = {
  shape: 'system_result',
  summary: 'not merged',
  merged: false,
  integrated: false,
  mergeSha: null,
};

describe('the repository’s afterMerge command runs once the closer has merged (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('a merged change runs it after the closer and before the worktree goes', async () => {
    const r = await run(bundle, 'after-merge-merged', MERGED);

    expect(r.finalStatus).toBe('completed');
    expect(r.order).toEqual(['cr_closer', 'afterMergeFn', 'cleanupCrWorktreeFn']);
    expect(r.afterMergeInputs).toMatchObject([
      { changeRequestId: 'after-merge-merged', correlationId: 'after-merge-merged' },
    ]);
    expect(r.patches).toContain(AFTER_MERGE_PATCH);
  }, 30_000);

  it('a change the closer did not merge runs none, and takes no marker', async () => {
    const r = await run(bundle, 'after-merge-not-merged', NOT_MERGED);

    expect(r.finalStatus).toBe('completed');
    expect(r.order).toEqual(['cr_closer', 'cleanupCrWorktreeFn']);
    expect(r.patches).not.toContain(AFTER_MERGE_PATCH);
  }, 30_000);

  it('a command that cannot be run does not keep the change request from completing', async () => {
    const r = await run(bundle, 'after-merge-throws', MERGED, () =>
      Promise.reject(new Error('worker lost the worktree')),
    );

    expect(r.finalStatus).toBe('completed');
    expect(r.order).toEqual(['cr_closer', 'afterMergeFn', 'cleanupCrWorktreeFn']);
  }, 30_000);
});
