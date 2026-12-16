// A model analysis's workflow (_plans/cr-retro/run-analysis-service.md, 6.5) on Temporal's test
// server: answered in one go; "no slot free" retried with backoff until a slot comes; a
// non-retryable failure ended through `failModelAnalysisFn`. Run with
// `CAPTURE_RUN_ANALYSIS_HISTORY=1` it writes the busy-then-answered history into the replay
// corpus (`test/fixtures/histories/run-analysis-busy-then-answered.json`).

/* eslint-disable security/detect-non-literal-fs-filename -- the repo's own fixture path */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import type { runAnalysisWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/index.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const FIXTURE = fileURLToPath(
  new URL('../fixtures/histories/run-analysis-busy-then-answered.json', import.meta.url),
);

interface Activities {
  runModelAnalysisFn: (input: { analysisId: string }) => Promise<string>;
  failModelAnalysisFn: (input: { analysisId: string; error: string }) => Promise<void>;
}

describe('a model analysis workflow (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleWorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(activities: Activities, capture = false): Promise<string> {
    const env = await TestWorkflowEnvironment.createTimeSkipping();
    try {
      const worker = await Worker.create({
        connection: env.nativeConnection,
        taskQueue: 'run-analysis-sim',
        workflowBundle: bundle,
        activities,
      });
      return await worker.runUntil(async () => {
        const handle = await env.client.workflow.start<typeof runAnalysisWorkflow>(
          'runAnalysisWorkflow',
          {
            taskQueue: 'run-analysis-sim',
            workflowId: 'run-analysis-an-1',
            args: [{ analysisId: 'an-1' }],
          },
        );
        const result = await handle.result();
        if (capture) writeFileSync(FIXTURE, encodeHistoryFixture(await handle.fetchHistory()).text);
        return result;
      });
    } finally {
      await env.teardown();
    }
  }

  it('answers in one go', async () => {
    const failed: string[] = [];
    const result = await run({
      runModelAnalysisFn: () => Promise.resolve('answered'),
      failModelAnalysisFn: (input) => {
        failed.push(input.error);
        return Promise.resolve();
      },
    });
    expect(result).toBe('answered');
    expect(failed).toEqual([]);
  }, 60_000);

  it('retries while no slot is free, then answers', async () => {
    let calls = 0;
    const result = await run(
      {
        runModelAnalysisFn: () => {
          calls += 1;
          return calls < 3
            ? Promise.reject(ApplicationFailure.retryable('no slot free', 'AnalysisSlotBusyError'))
            : Promise.resolve('answered');
        },
        failModelAnalysisFn: () => Promise.resolve(),
      },
      process.env['CAPTURE_RUN_ANALYSIS_HISTORY'] === '1',
    );
    expect(result).toBe('answered');
    expect(calls).toBe(3);
  }, 60_000);

  it('ends the analysis failed on a failure that is not retried', async () => {
    let calls = 0;
    const failed: string[] = [];
    const result = await run({
      runModelAnalysisFn: () => {
        calls += 1;
        return Promise.reject(
          ApplicationFailure.nonRetryable('the store is down', 'RunAnalysisError'),
        );
      },
      failModelAnalysisFn: (input) => {
        failed.push(input.error);
        return Promise.resolve();
      },
    });
    expect(result).toBe('failed');
    expect(calls).toBe(1);
    expect(failed).toEqual([expect.stringContaining('gave up')]);
  }, 60_000);
});
