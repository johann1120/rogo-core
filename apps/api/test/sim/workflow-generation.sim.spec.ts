import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';
// A restarted run's ids never repeat the run it replaced (_plans/change-request-agent-interface.md
// 4.4, `recover_cr` restart). Under @temporalio/testing against the REAL CR workflow, bundled with
// the REAL generation interceptor as the worker bundles it: a first run under `cr-<id>`, terminated,
// then a second run under the same id started the way `recover_cr` starts it (generation 1 in the
// input and the memo). Both runs checkpoint explicit generation identities and allocate their own
// activity record UUIDs before scheduling; the two sets share nothing. The restarted
// run's own history then replays cleanly against the same code.

import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { ScopeContext } from '../../src/change-requests/core/domain/workflow.js';
import {
  GENERATION_MEMO_KEY,
  generationOfArg,
  RESTART_OF_MEMO_KEY,
} from '../../src/change-requests/core/domain/workflow-generation.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { deterministicUuid } from '../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const INTERCEPTOR_PATH = fileURLToPath(
  new URL(
    '../../src/change-requests/infrastructure/temporal/workflow-generation-interceptor.ts',
    import.meta.url,
  ),
);

const CR_ID = 'gen-cr';
const WORKFLOW_ID = `cr-${CR_ID}`;
const QUEUE = 'gen-sim';

const SCOPE: ScopeContext = {
  changeRequestId: CR_ID,
  repositoryId: 'gen-repo',
  repositoryName: 'gen-repo-name',
  projectId: 'gen-project',
  projectName: 'gen-project-name',
  productId: 'gen-product',
  productName: 'gen-product-name',
  customerId: 'gen-customer',
  customerName: 'gen-customer-name',
  clientId: 'gen-client',
  clientName: 'gen-client-name',
};

function outputOf(activityType: string): Record<string, unknown> {
  if (activityType === 'design_triage') {
    return { shape: 'structured', payload: {}, assuranceLevel: 1, depth: 'minimal' };
  }
  if (activityType.startsWith('design_review')) {
    return { shape: 'review_decision', decision: 'approved' };
  }
  return { shape: 'raw', summary: 'ok' };
}

interface RunSeen {
  eventIds: string[];
  recordIds: string[];
  generations: (number | undefined)[];
}

function seen(): RunSeen {
  return { eventIds: [], recordIds: [], generations: [] };
}

describe('a restarted run is its own generation (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({
      workflowsPath: WORKFLOWS_PATH,
      workflowInterceptorModules: [INTERCEPTOR_PATH],
    });
  }, 120_000);

  it('scopes the restarted run’s event and record ids; the first run’s are unchanged', async () => {
    const runs: RunSeen[] = [seen(), seen()];
    let current = 0;
    const base: CrWorkflowInput = {
      changeRequestId: CR_ID,
      correlationId: 'corr-gen',
      definition: buildDefaultDefinition('cr'),
      phaseDefinition: buildDefaultDefinition('phase'),
      scopeContext: SCOPE,
    };
    const env = await TestWorkflowEnvironment.createLocal();
    // Filled inside the worker's run: an object, so the read after it is not narrowed away.
    const captured: {
      history?: Awaited<
        ReturnType<ReturnType<typeof env.client.workflow.getHandle>['fetchHistory']>
      >;
    } = {};
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: QUEUE,
        workflowBundle: bundle,
        activities: {
          executeActivityFn: (activity: { activityType: string; recordId: string }) => {
            const run = runs.at(current);
            // The record id the executor derives, from the identity and the input.
            const id = activity.recordId;
            if (run !== undefined) run.recordIds.push(id);
            run?.generations.push(generationOfArg(activity));
            return Promise.resolve({
              activityRecordId: id,
              result: {
                status: 'success',
                outputData: outputOf(activity.activityType),
                artifacts: [],
              },
            });
          },
          publishEventFn: (event: { eventId: string }) => {
            runs.at(current)?.eventIds.push(event.eventId);
            return Promise.resolve();
          },
          transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
          synthesizePhasesFn: () => Promise.resolve([]),
          cleanupCrWorktreeFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      const untilActivities = async (run: RunSeen, n: number): Promise<void> => {
        for (let i = 0; i < 400 && run.recordIds.length < n; i++) {
          await new Promise((r) => setTimeout(r, 25));
        }
      };
      await worker.runUntil(async () => {
        // The first run, as every change request starts: no generation.
        const first = await env.client.workflow.start(crWorkflow, {
          args: [base],
          workflowId: WORKFLOW_ID,
          taskQueue: QUEUE,
        });
        await untilActivities(runs[0] ?? seen(), 2);
        await first.terminate('recover_cr: cannot_replay, restart');

        // The restart, as `TemporalWorkflowEngine.startCrWorkflow` starts it.
        current = 1;
        const second = await env.client.workflow.start(crWorkflow, {
          args: [{ ...base, generation: 1, restartOf: first.firstExecutionRunId }],
          workflowId: WORKFLOW_ID,
          taskQueue: QUEUE,
          memo: { [GENERATION_MEMO_KEY]: 1, [RESTART_OF_MEMO_KEY]: first.firstExecutionRunId },
        });
        await untilActivities(runs[1] ?? seen(), 2);
        await second.terminate('done');
        captured.history = await second.fetchHistory();
      });
    } finally {
      await env.teardown();
    }

    const [firstRun, restarted] = runs as [RunSeen, RunSeen];
    expect(firstRun.eventIds.length).toBeGreaterThan(0);
    expect(firstRun.eventIds.every((id) => id.startsWith(`cr:${CR_ID}:generation:0:seq:`))).toBe(
      true,
    );
    expect(firstRun.generations.every((g) => g === undefined)).toBe(true);
    expect(firstRun.recordIds.every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
    expect(restarted.eventIds.length).toBeGreaterThan(0);
    expect(restarted.eventIds.every((id) => id.startsWith(`cr:${CR_ID}:generation:1:seq:`))).toBe(
      true,
    );
    expect(restarted.generations.every((g) => g === 1)).toBe(true);
    // Nothing repeats.
    expect(restarted.eventIds.filter((id) => firstRun.eventIds.includes(id))).toEqual([]);
    expect(restarted.recordIds.filter((id) => firstRun.recordIds.includes(id))).toEqual([]);
    // The same activity slot, two runs: two records.
    expect(restarted.recordIds.length).toBeGreaterThan(0);
    expect(deterministicUuid('x')).not.toBe(deterministicUuid('x~g1'));

    // The restarted run's history replays against the same code and interceptor.
    const restartedHistory = captured.history;
    if (restartedHistory === undefined) throw new Error('the restarted run left no history');
    const failures: string[] = [];
    for await (const result of Worker.runReplayHistories(
      { workflowsPath: WORKFLOWS_PATH, interceptors: { workflowModules: [INTERCEPTOR_PATH] } },
      [{ workflowId: WORKFLOW_ID, history: restartedHistory }],
    )) {
      if (result.error) failures.push(result.error.message);
    }
    expect(failures).toEqual([]);
  }, 180_000);
});
