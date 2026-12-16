// A headless change request intake as its own workflow
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "The
// headless path"), under @temporalio/testing against the REAL workflow from
// the worker's bundle: it runs its one activity once and returns what the run
// ended as; an activity that fails is not run again. The activity is a mock
// here — `cr-intake.int.spec.ts` runs the real one on the Null agent, from a
// work item to `submitted`. Run with `CAPTURE_CR_INTAKE_HEADLESS_HISTORY=1` it
// writes the submitted run's history into the replay corpus
// (`test/fixtures/histories/cr-intake-headless-submitted.json`).

/* eslint-disable security/detect-non-literal-fs-filename -- the repo's own fixture path */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { WorkflowFailedError } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  HeadlessIntakeInput,
  HeadlessIntakeResult,
} from '../../src/change-requests/core/cr-intake/headless-run.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import type { crIntakeHeadlessWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/index.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const FIXTURE = fileURLToPath(
  new URL('../fixtures/histories/cr-intake-headless-submitted.json', import.meta.url),
);

const INPUT: HeadlessIntakeInput = {
  intakeId: 'intake-1',
  agentId: 'agent-null',
  stepParameters: { nullScenario: 'one_cr' },
};

describe('a headless change request intake (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleWorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(
    activity: (input: HeadlessIntakeInput) => Promise<HeadlessIntakeResult>,
    capture = false,
  ): Promise<HeadlessIntakeResult> {
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await Worker.create({
        connection: env.nativeConnection,
        taskQueue: 'cr-intake-sim',
        workflowBundle: bundle,
        activities: { runHeadlessIntakeFn: activity },
      });
      return await worker.runUntil(async () => {
        const handle = await env.client.workflow.start<typeof crIntakeHeadlessWorkflow>(
          'crIntakeHeadlessWorkflow',
          { taskQueue: 'cr-intake-sim', workflowId: 'cr-intake-intake-1', args: [INPUT] },
        );
        const result = await handle.result();
        if (capture) writeFileSync(FIXTURE, encodeHistoryFixture(await handle.fetchHistory()).text);
        return result;
      });
    } finally {
      await env.teardown();
    }
  }

  it('runs the intake once and returns how it ended', async () => {
    const calls: HeadlessIntakeInput[] = [];
    const result = await run((input) => {
      calls.push(input);
      return Promise.resolve({ status: 'submitted' });
    }, process.env['CAPTURE_CR_INTAKE_HEADLESS_HISTORY'] === '1');
    expect(result).toEqual({ status: 'submitted' });
    expect(calls).toEqual([INPUT]);
  }, 60_000);

  it('a run that throws is not run again: the workflow fails', async () => {
    let calls = 0;
    await expect(
      run(() => {
        calls += 1;
        return Promise.reject(new Error('the harness is away'));
      }),
    ).rejects.toBeInstanceOf(WorkflowFailedError);
    expect(calls).toBe(1);
  }, 60_000);
});
