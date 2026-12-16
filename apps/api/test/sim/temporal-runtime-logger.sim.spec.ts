// The Temporal runtime logger at worker startup (_plans/failure-logging-and-diagnosis.md 2.3,
// Risks: "`Runtime.install` in the wrong place stops the worker starting"). Installed first, as
// `worker.ts` does: a second install is a no-op, the real `createWorker()` (its own
// `NativeConnection.connect()`, the real workflows bundle) starts a worker twice in one process,
// the SDK's own lines reach the pino target as JSON with a level, and a `wf.log` line from a
// workflow whose id is `cr-<uuid>` arrives with its `changeRequestId`.
//
// The sim project runs each file in its own process, so this file's install is the first.

import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { createWorker } from '../../src/shared/infrastructure/temporal/TemporalWorkerBootstrap.js';
import { installTemporalRuntimeLogger } from '../../src/shared/infrastructure/temporal/temporal-runtime-logger.js';

// A written line: any field, the ones the asserts read named.
interface Line {
  [key: string]: unknown;
  level?: unknown;
  msg?: unknown;
  taskQueue?: unknown;
  state?: unknown;
  err?: unknown;
}

const PROBE_WORKFLOWS_PATH = fileURLToPath(
  new URL('_workflows/runtime-logger-probe.ts', import.meta.url),
);

const lines: Line[] = [];
const stream = new Writable({
  write(chunk: Buffer, _encoding, done) {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim() !== '') lines.push(JSON.parse(line) as Line);
    }
    done();
  },
});
const target = pino(
  { level: 'trace', formatters: { level: (label) => ({ level: label }) } },
  stream,
);

type Activities = Parameters<typeof createWorker>[1];

describe('temporal runtime logger at worker startup (sim)', () => {
  let env: TestWorkflowEnvironment;

  beforeAll(async () => {
    // Before anything calls `Runtime.instance()` — the test environment's connection does.
    expect(installTemporalRuntimeLogger(() => target)).toBe(true);
    env = await TestWorkflowEnvironment.createLocal();
  });

  afterAll(async () => {
    await env.teardown();
  });

  it('a second install is a no-op and does not throw', () => {
    expect(() => installTemporalRuntimeLogger(() => target)).not.toThrow();
    expect(installTemporalRuntimeLogger(() => target)).toBe(false);
  });

  it('createWorker() starts a worker twice in one process, its lines through pino', async () => {
    for (const taskQueue of ['runtime-logger-sim-1', 'runtime-logger-sim-2']) {
      const handles = await createWorker(
        { address: env.address, namespace: 'default', taskQueue },
        {} as Activities,
      );
      await handles.worker.runUntil(() => {
        expect(handles.worker.getState()).toBe('RUNNING');
        return Promise.resolve();
      });
      await handles.nativeConnection.close();

      const states = lines.filter(
        (l) => l.msg === 'Worker state changed' && l.taskQueue === taskQueue,
      );
      expect(states.map((l) => l.state)).toEqual(
        expect.arrayContaining(['RUNNING', 'STOPPING', 'STOPPED']),
      );
      expect(states[0]).toMatchObject({ level: 'info', sdkComponent: 'worker' });
    }
  });

  it('a wf.log line reaches the logger with its changeRequestId', async () => {
    const changeRequestId = randomUUID();
    const taskQueue = 'runtime-logger-sim-probe';
    const worker = await Worker.create({
      connection: env.nativeConnection,
      namespace: 'default',
      taskQueue,
      workflowsPath: PROBE_WORKFLOWS_PATH,
    });
    await worker.runUntil(
      env.client.workflow.execute('runtimeLoggerProbeWorkflow', {
        taskQueue,
        workflowId: workflowIdFor(changeRequestId),
      }),
    );

    const probe = lines.find((l) => l.msg === 'probe.workflow.warn');
    expect(probe).toMatchObject({
      level: 'warn',
      sdkComponent: 'workflow',
      workflowId: `cr-${changeRequestId}`,
      workflowType: 'runtimeLoggerProbeWorkflow',
      changeRequestId,
      correlationId: 'corr-probe',
    });
  });
});
