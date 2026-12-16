import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { activityInfo } from '@temporalio/activity';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { expect, it } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

it('continues on the server suggestion with the same generation, retained prefix and new activity epoch', async () => {
  const env = await TestWorkflowEnvironment.createLocal({
    server: { extraArgs: ['--dynamic-config-value', 'limit.historyCount.suggestContinueAsNew=70'] },
  });
  const workflowBundle = await bundleV9WorkflowCode({
    workflowsPath: fileURLToPath(
      new URL(
        '../../src/change-requests/infrastructure/temporal/workflows/index.ts',
        import.meta.url,
      ),
    ),
  });
  const states: CrProgressState[] = [];
  const calls: { activityType: string; epoch: number; recordId: string }[] = [];
  const worker = await createV9Worker({
    connection: env.nativeConnection,
    taskQueue: 'state-can',
    workflowBundle,
    activities: {
      publishEventFn: () => Promise.resolve(),
      cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
      cleanupCrWorktreeFn: () => Promise.resolve(),
      projectCrStateFn: ({ state }: { state: CrProgressState }) => {
        states.push(structuredClone(state));
        return Promise.resolve();
      },
      executeActivityFn: (input: { activityType: string; workflowExecutionEpoch: number }) => {
        const recordId = `record-${String(input.workflowExecutionEpoch)}-${activityInfo().activityId}`;
        calls.push({
          activityType: input.activityType,
          epoch: input.workflowExecutionEpoch,
          recordId,
        });
        return Promise.resolve({
          activityRecordId: recordId,
          result: { status: 'success', outputData: null, artifacts: [] },
        });
      },
    },
  });
  const definition = {
    id: 'can-def',
    name: 'can',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: Array.from({ length: 12 }, (_, i) => ({
      id: `step-${String(i)}`,
      stepIndex: i,
      nextStepIndex: null,
      kind: 'activity' as const,
      activityType: `work_${String(i)}`,
      config: { statusOnEntry: 'design' as const },
    })),
  };
  const input: CrWorkflowInput = {
    changeRequestId: 'can-cr',
    correlationId: 'can-corr',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'can-cr',
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'test',
      projectName: 'test',
      productId: 'test',
      productName: 'test',
      customerId: 'test',
      customerName: 'test',
      clientId: 'test',
      clientName: 'test',
    },
  };
  try {
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        taskQueue: 'state-can',
        workflowId: 'cr-can',
        args: [input],
      });
      expect((await handle.result()).finalStatus).toBe('completed');
      let runId: string | undefined = handle.firstExecutionRunId;
      let run = 0;
      while (runId !== undefined) {
        run += 1;
        const history = await env.client.workflow.getHandle('cr-can', runId).fetchHistory();
        await Worker.runReplayHistory({ workflowBundle }, history);
        const dir = process.env['ROGO_CAN_CAPTURE_DIR'];
        if (dir !== undefined) {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit test-runner destination for replay-verified corpus capture.
          await mkdir(dir, { recursive: true });
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed filename under the explicit test-runner capture directory.
          await writeFile(
            path.join(dir, `continue-as-new-run${String(run)}.json`),
            encodeHistoryFixture(history).text,
            'utf8',
          );
        }
        runId =
          history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes
            ?.newExecutionRunId ?? undefined;
      }
      expect(run).toBeGreaterThan(1);
    });
    expect(calls.map((call) => call.activityType)).toEqual(
      definition.steps.map((step) => step.activityType),
    );
    expect(new Set(calls.map((call) => call.recordId)).size).toBe(12);
    expect(Math.max(...calls.map((call) => call.epoch))).toBeGreaterThan(0);
    expect(new Set(states.map((state) => state.generation))).toEqual(new Set([0]));
    expect(states.at(-1)?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
    expect(states.at(-1)?.steps['cr/step-0']?.status).toBe('success');
    expect(
      states.every((state, index) => index === 0 || state.seq >= (states[index - 1]?.seq ?? 0)),
    ).toBe(true);
  } finally {
    await env.teardown();
  }
}, 30_000);
