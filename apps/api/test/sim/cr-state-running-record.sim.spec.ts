import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { expect, it } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { bundleV9WorkflowCode, createV9Worker, v9Snapshot } from './_v9.js';

it('places the exact running record before the activity starts, and honors pause at completion', async () => {
  const env = await TestWorkflowEnvironment.createLocal();
  const workflowBundle = await bundleV9WorkflowCode({
    workflowsPath: fileURLToPath(
      new URL(
        '../../src/change-requests/infrastructure/temporal/workflows/index.ts',
        import.meta.url,
      ),
    ),
  });
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finish!: () => void;
  const activity = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let recordId: string | undefined;
  const projected: CrProgressState[] = [];
  const worker = await createV9Worker({
    connection: env.nativeConnection,
    taskQueue: 'running-record',
    workflowBundle,
    activities: {
      projectCrStateFn: ({ state }: { state: CrProgressState }) => {
        projected.push(structuredClone(state));
        return Promise.resolve();
      },
      executeActivityFn: async (input: {
        recordId: string;
        run?: number;
        placement?: { stepKey: string; round: number }[];
      }) => {
        recordId = input.recordId;
        // The progress names no attempt (one-cr-store 8.4): the call is told where it is placed —
        // the run and the step's round — and the progress before it stands at that step.
        expect(input.run).toBe(1);
        expect(input.placement?.at(-1)).toMatchObject({ stepKey: 'work', round: 1 });
        expect(projected.at(-1)?.position.crStepKey).toBe('cr/work');
        expect(projected.at(-1)?.steps['cr/work']).not.toHaveProperty('recordIds');
        started();
        await activity;
        return {
          activityRecordId: recordId,
          result: { status: 'success', outputData: null, artifacts: [] },
        };
      },
      publishEventFn: () => Promise.resolve(),
      cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
      cleanupCrWorktreeFn: () => Promise.resolve(),
    },
  });
  const definition = {
    id: 'd',
    name: 'running',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [
      {
        id: 'work',
        stepIndex: 0,
        nextStepIndex: null,
        kind: 'activity' as const,
        activityType: 'work',
        config: { statusOnEntry: 'design' as const },
      },
    ],
  };
  const input: CrWorkflowInput = {
    changeRequestId: 'cr-running',
    correlationId: 'c',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'cr-running',
      repositoryId: 'r',
      repositoryName: 'r',
      projectId: 'p',
      projectName: 'p',
      productId: 'p',
      productName: 'p',
      customerId: 'c',
      customerName: 'c',
      clientId: 'c',
      clientName: 'c',
    },
  };
  try {
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        workflowId: 'cr-running',
        taskQueue: 'running-record',
        args: [input],
      });
      await running;
      const { state } = await handle.query<{ state: CrProgressState }>('getState');
      // The snapshot reads the running attempt from its placement.
      expect(v9Snapshot(env.nativeConnection, state).steps['cr/work']?.recordIds).toContain(
        recordId,
      );
      const { signalV9 } = await import('./_v9.js');
      expect(await signalV9(handle, 'pause')).toMatchObject({ accepted: true });
      finish();
      for (let i = 0; i < 100; i++) {
        const view = await handle.query<{ state: CrProgressState }>('getState');
        if (view.state.control.paused && view.state.steps['cr/work']?.status === 'success') break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const paused = await handle.query<{ state: CrProgressState }>('getState');
      expect(paused.state.lifecycle.kind).toBe('active');
      expect(paused.state.control.paused).toBe(true);
      await signalV9(handle, 'resume');
      expect((await handle.result()).finalStatus).toBe('completed');
    });
  } finally {
    finish();
    await env.teardown();
  }
});
