import { bundleV9WorkflowCode, createV9Worker, queryStatus, signalV9 } from './_v9.js';
// A run asking the person (_plans/mvp-rework/05-asking-the-person.md, "Workflow edits"), under
// @temporalio/testing against the REAL CR workflow. A step whose result is `waiting` with an ask
// records the `step-asks-person` marker and waits on its step key — `blocked`, as for a verdict —
// for the `answerAsk` of THAT ask: a stale one for another ask is dropped, a redo ends the wait.
// The answer runs the step again with `answerTo`, and the run goes on.
//
// Run alone: `pnpm test:sim` (the `sim` project; not in `pnpm check`). With
// `CAPTURE_STEP_ASKS_PERSON_HISTORY=1` its first case writes
// `test/fixtures/histories/step-asks-person.json` (fixtures README).

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import {
  answerAskSignal,
  redoFromStepSignal,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { assertRunInvariants, createSimHarness } from './_harness.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const FIXTURE = fileURLToPath(
  new URL('../fixtures/histories/step-asks-person.json', import.meta.url),
);
const CAPTURE = process.env['CAPTURE_STEP_ASKS_PERSON_HISTORY'] === '1';
const MARKER = 'step-asks-person';
const TASK_QUEUE = 'ask-sim';
const STEP_KEY = 'act-0--ask_doer/cycle-1';

const SCOPE: ScopeContext = {
  changeRequestId: 'ask-cr',
  repositoryId: 'ask-repo',
  repositoryName: 'ask-repo-name',
  projectId: 'ask-project',
  projectName: 'ask-project-name',
  productId: 'ask-product',
  productName: 'ask-product-name',
  customerId: 'ask-customer',
  customerName: 'ask-customer-name',
  clientId: 'ask-client',
  clientName: 'ask-client-name',
};

function activityStep(stepIndex: number, activityType: string): WorkflowStepRow {
  return {
    id: `act-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: {},
  };
}

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `ask-${kind}`,
    name: `ask-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

interface Call {
  activityType: string;
  answerTo: string | undefined;
}

interface Recorded {
  calls: Call[];
  statuses: string[];
}

// `ask_doer` asks once per entry in `asks` (each its own ask id), then delivers.
function makeActivities(
  c: Recorded,
  asks: string[],
): Record<string, (...args: never[]) => unknown> {
  return {
    executeActivityFn: (input: { activityType: string; answerTo?: string }) => {
      c.calls.push({ activityType: input.activityType, answerTo: input.answerTo });
      const n = c.calls.length;
      const askId = input.activityType === 'ask_doer' ? asks.shift() : undefined;
      if (askId !== undefined) {
        return Promise.resolve({
          activityRecordId: `rec-${String(n)}`,
          result: {
            status: 'waiting',
            waiting: {
              ticketId: `ticket-${askId}`,
              slot: {
                changeRequestId: 'ask-cr',
                phaseId: null,
                activityType: 'ask_doer',
                stepKey: STEP_KEY,
              },
              ask: { askId },
            },
            outputData: null,
            artifacts: [],
          },
        });
      }
      return Promise.resolve({
        activityRecordId: `rec-${String(n)}`,
        result: { status: 'success', outputData: { shape: 'raw', summary: 'ok' }, artifacts: [] },
      });
    },
    publishEventFn: () => Promise.resolve(),
    setCrStatusFn: (input: { status: string }) => {
      c.statuses.push(input.status);
      return Promise.resolve({ changed: true, fromStatus: 'design', toStatus: input.status });
    },
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    synthesizePhasesFn: () => Promise.resolve([]),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    prepareRedoFn: () => Promise.resolve(),
  };
}

function crInput(): CrWorkflowInput {
  return {
    changeRequestId: 'ask-cr',
    correlationId: 'corr-ask',
    definition: definition('cr', [activityStep(0, 'ask_doer'), activityStep(1, 'ask_after')]),
    phaseDefinition: definition('phase', []),
    scopeContext: SCOPE,
  };
}

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

async function blockedOn(handle: Handle, c: Recorded, calls: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const status = await queryStatus(handle);
    if (status.status === 'blocked' && c.calls.length === calls) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`never blocked after ${String(calls)} calls: ${JSON.stringify(c.calls)}`);
}

function patchesOf(history: Awaited<ReturnType<Handle['fetchHistory']>>): string[] {
  const ids: string[] = [];
  for (const event of history.events ?? []) {
    const data = event.markerRecordedEventAttributes?.details?.['patch-data']?.payloads?.[0]?.data;
    if (data === undefined || data === null) continue;
    const parsed = JSON.parse(Buffer.from(data).toString('utf8')) as { id?: string };
    if (parsed.id !== undefined) ids.push(parsed.id);
  }
  return ids;
}

describe('a run asking the person (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(
    asks: string[],
    drive: (handle: Handle, c: Recorded) => Promise<void>,
    capture = false,
  ): Promise<{ result: CrWorkflowResult; c: Recorded; patches: string[] }> {
    const c: Recorded = { calls: [], statuses: [] };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities: makeActivities(c, asks),
      });
      return await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [crInput()],
          workflowId: 'cr-ask-cr',
          taskQueue: TASK_QUEUE,
        });
        await drive(handle, c);
        const result = await handle.result();
        const history = await handle.fetchHistory();
        if (capture) {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- constant fixture path.
          writeFileSync(FIXTURE, encodeHistoryFixture(history).text);
        }
        return { result, c, patches: patchesOf(history) };
      });
    } finally {
      await env.teardown();
    }
  }

  it('asks, waits blocked on its step key, and runs the step again with the answer', async () => {
    const { result, c, patches } = await run(
      ['ask-1'],
      async (handle, c) => {
        await blockedOn(handle, c, 1);
        await signalV9(handle, answerAskSignal, { stepKey: STEP_KEY, askId: 'ask-1' });
      },
      CAPTURE,
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.calls).toEqual([
      { activityType: 'ask_doer', answerTo: undefined },
      { activityType: 'ask_doer', answerTo: 'ask-1' },
      { activityType: 'ask_after', answerTo: undefined },
    ]);
    expect(c.statuses).toContain('blocked');
    expect(patches).toContain(MARKER);
  }, 60_000);

  it('a stale answer for another ask is dropped; two asks in a row each wait for their own', async () => {
    const { result, c } = await run(['ask-1', 'ask-2'], async (handle, c) => {
      await blockedOn(handle, c, 1);
      await signalV9(handle, answerAskSignal, { stepKey: STEP_KEY, askId: 'ask-1' });
      await blockedOn(handle, c, 2);
      // A late duplicate of the first answer does not answer the second ask.
      expect(
        await signalV9(handle, answerAskSignal, { stepKey: STEP_KEY, askId: 'ask-1' }),
      ).toMatchObject({ accepted: false, reason: 'wrong_source' });
      await new Promise((r) => setTimeout(r, 300));
      expect(c.calls).toHaveLength(2);
      await signalV9(handle, answerAskSignal, { stepKey: STEP_KEY, askId: 'ask-2' });
    });
    expect(result.finalStatus).toBe('completed');
    expect(c.calls.map((call) => call.answerTo)).toEqual([undefined, 'ask-1', 'ask-2', undefined]);
  }, 60_000);

  it('a redo during the wait ends it: the step runs again from the redo, with no answer', async () => {
    const { result, c } = await run(['ask-1'], async (handle, c) => {
      await blockedOn(handle, c, 1);
      await signalV9(handle, redoFromStepSignal, { stepIndex: 0, phaseId: null });
    });
    expect(result.finalStatus).toBe('completed');
    expect(c.calls.map((call) => [call.activityType, call.answerTo])).toEqual([
      ['ask_doer', undefined],
      ['ask_doer', undefined],
      ['ask_after', undefined],
    ]);
  }, 60_000);

  // The seeded harness's `ask` scenario (05, "Test seams"): the CR's event trail stays legal.
  it('the sim harness: a step that asks keeps every invariant and completes', async () => {
    const harness = await createSimHarness();
    const plan = { seed: 0, scenario: 'ask' as const, targetStep: 2 };
    const { result, events } = await harness.run(plan);
    await harness.shutdown();
    expect(result.finalStatus).toBe('completed');
    assertRunInvariants(plan, result, events);
  }, 60_000);
});
