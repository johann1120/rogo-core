// The CR workflow's narrative lines (_plans/run-logging/run-logging-and-error-handling.md 4.1):
// a scripted two-step run whose second step fails once, parks, and is resumed. Its worker output,
// through the Temporal runtime logger as `worker.ts` installs it, tells the run in order —
// step.entered / step.finished per step, the park and its release, the accepted input,
// workflow.finished — each line with its changeRequestId; and every projection the workflow asks
// for names why it was written (`checkpointReason`).
//
// The sim project runs each file in its own process, so this file's runtime-logger install is
// the first.

import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import pino from 'pino';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { installTemporalRuntimeLogger } from '../../src/shared/infrastructure/temporal/temporal-runtime-logger.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';

interface Line {
  [key: string]: unknown;
  level?: unknown;
  msg?: unknown;
}

const lines: Line[] = [];
const stream = new Writable({
  write(chunk: Buffer, _encoding, done) {
    for (const line of chunk.toString().split('\n'))
      if (line.trim() !== '') lines.push(JSON.parse(line) as Line);
    done();
  },
});
const target = pino(
  { level: 'trace', formatters: { level: (label) => ({ level: label }) } },
  stream,
);

let env: TestWorkflowEnvironment;
beforeAll(async () => {
  expect(installTemporalRuntimeLogger(() => target)).toBe(true);
  env = await TestWorkflowEnvironment.createLocal();
});
afterAll(async () => {
  await env.teardown();
});

const NARRATIVE = new Set([
  'step.entered',
  'step.finished',
  'cr.parked',
  'cr.park.released',
  'cr.input.accepted',
  'workflow.finished',
]);

it('a scripted run writes its step, park and finish lines in order, each with its CR id', async () => {
  const changeRequestId = randomUUID();
  const workflowBundle = await bundleV9WorkflowCode({
    workflowsPath: fileURLToPath(
      new URL(
        '../../src/change-requests/infrastructure/temporal/workflows/index.ts',
        import.meta.url,
      ),
    ),
  });
  const reasons: (string | undefined)[] = [];
  let shipCalls = 0;
  const worker = await createV9Worker({
    connection: env.nativeConnection,
    taskQueue: 'narrative-lines',
    workflowBundle,
    activities: {
      projectCrStateFn: ({
        checkpointReason,
      }: {
        state: CrProgressState;
        checkpointReason?: string;
      }) => {
        reasons.push(checkpointReason);
        return Promise.resolve();
      },
      executeActivityFn: (input: { recordId: string; activityType: string }) => {
        if (input.activityType === 'ship') shipCalls += 1;
        const failOnce = input.activityType === 'ship' && shipCalls === 1;
        return Promise.resolve({
          activityRecordId: input.recordId,
          result: failOnce
            ? { status: 'failed', outputData: null, artifacts: [], errorMessage: 'ship broke' }
            : { status: 'success', outputData: null, artifacts: [] },
        });
      },
      publishEventFn: () => Promise.resolve(),
      cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
      cleanupCrWorktreeFn: () => Promise.resolve(),
    },
  });
  const step = (id: string, stepIndex: number, nextStepIndex: number | null) => ({
    id,
    stepIndex,
    nextStepIndex,
    kind: 'activity' as const,
    activityType: id,
    config: { statusOnEntry: 'design' as const },
  });
  const definition = {
    id: 'd',
    name: 'narrative',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [step('work', 0, 1), step('ship', 1, null)],
  };
  const input: CrWorkflowInput = {
    changeRequestId,
    correlationId: 'corr-narrative',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId,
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
  await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(crWorkflow, {
      workflowId: workflowIdFor(changeRequestId),
      taskQueue: 'narrative-lines',
      args: [input],
    });
    for (let i = 0; i < 200; i++) {
      const { state } = await handle.query<{ state: CrProgressState }>('getState');
      if (state.park !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(await signalV9(handle, 'resume')).toMatchObject({ accepted: true });
    expect((await handle.result()).finalStatus).toBe('completed');
  });

  const story = lines.filter(
    (line) => line['changeRequestId'] === changeRequestId && NARRATIVE.has(String(line.msg)),
  );
  expect(story.map((line) => [line.msg, line['stepKey'] ?? line['status'] ?? null])).toEqual([
    ['step.entered', 'cr/work'],
    ['step.finished', 'cr/work'],
    ['step.entered', 'cr/ship'],
    ['step.finished', 'cr/ship'],
    ['cr.parked', 'cr/ship'],
    ['cr.input.accepted', null],
    ['cr.park.released', 'cr/ship'],
    ['step.entered', 'cr/ship'],
    ['step.finished', 'cr/ship'],
    ['workflow.finished', null],
  ]);
  expect(story.every((line) => line.level === 'info' && line['sdkComponent'] === 'workflow')).toBe(
    true,
  );
  expect(story[1]).toMatchObject({ status: 'success', stepActivityType: 'work' });
  expect(story[3]).toMatchObject({ status: 'failed', errorMessage: 'ship broke' });
  expect(story[4]).toMatchObject({ parkKind: 'error', allowedInputs: expect.any(Array) });
  expect(story[5]).toMatchObject({ inputKind: 'resume' });
  expect(story[6]).toMatchObject({ parkKind: 'error', inputKind: 'resume', release: 'resume' });
  // The released step is entered again, after its failure.
  expect(story[7]).toMatchObject({ priorStatus: 'failed', stepActivityType: 'ship' });
  expect(story[8]).toMatchObject({ status: 'success' });
  expect(story[9]).toMatchObject({ finalStatus: 'completed' });

  // Each projection the workflow asked for names its change, where one was named.
  expect(reasons).toEqual(
    expect.arrayContaining([
      'step.entered',
      'park.entered',
      'input.accepted',
      'park.released',
      'terminal.completed',
    ]),
  );
});
