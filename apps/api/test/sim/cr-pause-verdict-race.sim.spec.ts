import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState, CrStateInput } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { CrInputReceipt } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { untilWaiting } from './_parked.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR_ID = 'pause-verdict-race';
const input: CrWorkflowInput = {
  changeRequestId: CR_ID,
  correlationId: 'corr-pause-verdict-race',
  definition: {
    id: 'pause-verdict-definition',
    name: 'pause-verdict-definition',
    kind: 'cr',
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: ['human_builder', 'after_builder'].map((activityType, stepIndex) => ({
      id: `activity-${String(stepIndex)}`,
      stepIndex,
      nextStepIndex: null,
      kind: 'activity',
      activityType,
      config: {},
    })),
  },
  phaseDefinition: {
    id: 'empty-phase',
    name: 'empty-phase',
    kind: 'phase',
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: [],
  },
  scopeContext: {
    changeRequestId: CR_ID,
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

describe('accepted controls across a natural human verdict (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it.each([
    false,
    true,
  ])('retains pause and queued unpause=%s after its admitted park retires', async (unpause) => {
    const env = await TestWorkflowEnvironment.createLocal();
    const calls: string[] = [];
    const states: CrProgressState[] = [];
    try {
      const taskQueue = 'pause-verdict-race';
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
          },
          executeActivityFn: ({ activityType }: { activityType: string }) => {
            calls.push(activityType);
            return {
              activityRecordId: `record-${activityType}`,
              result:
                activityType === 'human_builder'
                  ? {
                      status: 'waiting',
                      outputData: null,
                      artifacts: [],
                      waiting: {
                        ticketId: 'ticket-builder',
                        slot: {
                          changeRequestId: CR_ID,
                          phaseId: null,
                          activityType,
                          stepKey: 'activity-0',
                        },
                      },
                    }
                  : { status: 'success', outputData: { summary: 'done' }, artifacts: [] },
            };
          },
          cleanupCrWorktreeFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          publishEventFn: () => Promise.resolve(),
          resolvePanelsFn: () => Promise.resolve({}),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `cr-${CR_ID}`,
          taskQueue,
        });
        await untilWaiting(handle);
        const parked = (await handle.query<{ state: CrProgressState }>('getState')).state;
        expect(parked.park?.kind).toBe('verdict_wait');
        const pause = await signalV9(handle, 'pause');
        expect(pause.accepted).toBe(true);
        const acceptedPause = (
          await handle.query<{ state: CrProgressState }>('getState')
        ).state.inputs.find((entry) => entry.id === pause.inputId);
        if (acceptedPause === undefined)
          throw new Error('pause was not retained before the verdict');
        const controls = [pause.inputId];
        if (unpause) {
          const state = (await handle.query<{ state: CrProgressState }>('getState')).state;
          const release: CrStateInput = {
            id: 'queued-unpause',
            kind: 'unpause',
            source: { kind: 'control', id: 'queued-unpause' },
            generation: state.generation,
            parkId: state.park?.id ?? null,
            position: {
              stepKey: state.position.crStepKey,
              cycle: state.position.cycle,
              seq: state.seq,
            },
          };
          expect(
            (
              await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
                args: [release],
              })
            ).accepted,
          ).toBe(true);
          controls.push(release.id);
        }
        expect(
          (
            await signalV9(handle, 'submitHumanVerdict', {
              activityType: 'human_builder',
              outcome: 'completed',
            })
          ).accepted,
        ).toBe(true);
        if (!unpause) {
          await untilWaiting(handle);
          const paused = (await handle.query<{ state: CrProgressState }>('getState')).state;
          expect(paused.control.paused).toBe(true);
          expect(paused.park).toBeNull();
          expect(calls).toEqual(['human_builder']);
          expect(
            await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
              args: [acceptedPause],
            }),
          ).toMatchObject({
            accepted: true,
            applied: true,
            inputId: pause.inputId,
          });
          // Admission stays strict: the original park cannot authorize a new control.
          const late: CrStateInput = {
            id: 'late-control',
            kind: 'unpause',
            source: { kind: 'control', id: 'late-control' },
            generation: parked.generation,
            parkId: parked.park?.id ?? null,
            position: {
              stepKey: parked.position.crStepKey,
              cycle: parked.position.cycle,
              seq: parked.seq,
            },
          };
          expect(
            await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', { args: [late] }),
          ).toMatchObject({
            accepted: false,
            reason: 'park_mismatch',
          });
          expect((await signalV9(handle, 'resume')).accepted).toBe(true);
        }
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
        expect(calls).toEqual(['human_builder', 'after_builder']);
        expect(states.some((state) => state.control.paused)).toBe(true);
        expect(
          states.flatMap((state) => state.rejected).filter((row) => controls.includes(row.inputId)),
        ).toEqual([]);
        const captureDir = process.env['ROGO_PAUSE_CAPTURE_DIR'];
        if (captureDir !== undefined) {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-selected isolated capture directory.
          await mkdir(captureDir, { recursive: true });
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed fixture names under the operator-selected capture directory.
          await writeFile(
            path.join(
              captureDir,
              unpause ? 'pause-unpause-after-verdict.json' : 'pause-after-verdict.json',
            ),
            encodeHistoryFixture(await handle.fetchHistory()).text,
          );
        }
      });
    } finally {
      await env.teardown();
    }
  }, 60_000);
});
