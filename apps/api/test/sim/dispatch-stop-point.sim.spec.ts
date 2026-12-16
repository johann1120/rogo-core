import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';
// The real scheduler parks at the implementation entry. Exact checkpoint sources,
// monotonically distinct arrivals and typed receipts fence late releases and redos.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  CrStatus,
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { projectedStop } from '../../src/change-requests/core/state/presentation.js';
import { projectionStatus } from '../../src/change-requests/core/state/view.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import {
  redoFromStepSignal,
  releaseStopSignal,
  resumeSignal,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { snapshotOf } from '../_helpers/snapshot-of.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const TASK_QUEUE = 'stop-point-sim';
const CR_ID = 'sp-cr';

const SCOPE: ScopeContext = {
  changeRequestId: CR_ID,
  repositoryId: 'sp-repo',
  repositoryName: 'sp-repo-name',
  projectId: 'sp-project',
  projectName: 'sp-project-name',
  productId: 'sp-product',
  productName: 'sp-product-name',
  customerId: 'sp-customer',
  customerName: 'sp-customer-name',
  clientId: 'sp-client',
  clientName: 'sp-client-name',
};

function activityStep(
  stepIndex: number,
  activityType: string,
  statusOnEntry: CrStatus,
): WorkflowStepRow {
  return {
    id: `act-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: { statusOnEntry },
  };
}

// The detailed design's review: one reviewer, one cycle, it approves.
function gateStep(stepIndex: number): WorkflowStepRow {
  return {
    id: `gate-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      statusOnEntry: 'design_review',
      producerActivityType: 'detailed_design',
      validatorActivityTypes: ['sp_reviewer'],
      validatorRoles: fixtureValidatorRoles(['sp_reviewer']),
      maxCycles: 1,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

// The design, its detail and review, then the plan and the build: the stop is in front of
// `sp_plan` (position 3).
const STEPS: WorkflowStepRow[] = [
  activityStep(0, 'sp_architect', 'design'),
  activityStep(1, 'detailed_design', 'design'),
  gateStep(2),
  activityStep(3, 'sp_plan', 'planning'),
  activityStep(4, 'sp_build', 'implementation'),
];

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `sp-${kind}`,
    name: `sp-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

function crInput(steps: WorkflowStepRow[] = STEPS): CrWorkflowInput {
  return {
    changeRequestId: CR_ID,
    correlationId: 'corr-sp',
    definition: definition('cr', steps),
    phaseDefinition: definition('phase', []),
    scopeContext: SCOPE,
    stopAfter: 'detailed_design',
  };
}

interface Recorded {
  executed: string[];
  states: CrProgressState[];
  events: { type: string; data: Record<string, unknown> }[];
  // What the run recorded of its stop in the CR store (one-cr-store 7.5).
  stops: { at: string; epoch: number; stepIndex: number }[];
}
function makeActivities(c: Recorded, blockOnce: ReadonlySet<string>) {
  const attempts = new Map<string, number>();
  return {
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      c.states.push(structuredClone(state));
      return Promise.resolve();
    },
    executeActivityFn: (input: { activityType: string }) => {
      c.executed.push(input.activityType);
      const n = (attempts.get(input.activityType) ?? 0) + 1;
      attempts.set(input.activityType, n);
      const blocked = blockOnce.has(input.activityType) && n === 1;
      return Promise.resolve({
        activityRecordId: `record-${String(c.executed.length)}`,
        result: {
          status: blocked ? 'blocked' : 'success',
          outputData:
            input.activityType === 'sp_reviewer' ? { decision: 'approved' } : { summary: 'ok' },
          artifacts: [],
          ...(blocked && { errorMessage: 'parks once' }),
        },
      });
    },
    publishEventFn: (event: { type: string; data: Record<string, unknown> }) => {
      c.events.push(event);
      return Promise.resolve();
    },
    prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    resolvePanelsFn: () => Promise.resolve({}),
    recordStopPointFn: (input: { at: string; epoch: number; stepIndex: number }) => {
      c.stops.push({ at: input.at, epoch: input.epoch, stepIndex: input.stepIndex });
      return Promise.resolve();
    },
  };
}
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;
async function stateOf(handle: Handle): Promise<CrProgressState> {
  return (await handle.query<{ state: CrProgressState }>('getState')).state;
}
async function until(
  handle: Handle,
  predicate: (state: CrProgressState) => boolean,
): Promise<CrProgressState> {
  for (let i = 0; i < 200; i++) {
    const state = await stateOf(handle);
    if (predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('checkpoint never reached expected stop/control boundary');
}
const arrival = (handle: Handle, after = 0) =>
  until(handle, (state) => state.park?.kind === 'stop_point' && state.control.stop.epoch > after);
const blocked = (handle: Handle) =>
  until(handle, (state) => state.park !== null && state.park.kind !== 'stop_point');
async function release(handle: Handle) {
  const state = await stateOf(handle);
  return signalV9(handle, releaseStopSignal, { epoch: state.control.stop.epoch });
}
function arrivals(c: Recorded) {
  return c.states.filter(
    (state, index) =>
      state.park?.kind === 'stop_point' && c.states[index - 1]?.park?.id !== state.park.id,
  );
}

describe('checkpointed stop point (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);
  async function run(
    input: CrWorkflowInput,
    drive: (handle: Handle, c: Recorded) => Promise<void>,
    blockOnce: string[] = [],
  ) {
    const c: Recorded = { executed: [], states: [], events: [], stops: [] };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities: makeActivities(c, new Set(blockOnce)),
      });
      const result = await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `cr-${CR_ID}`,
          taskQueue: TASK_QUEUE,
        });
        await drive(handle, c);
        return handle.result();
      });
      return { result, c };
    } finally {
      await env.teardown();
    }
  }
  it('parks before planning and records the exact release input in the next checkpoint', async () => {
    let releaseId = '';
    const releasedAt = '2026-10-23T12:00:00.000Z';
    let releaseEvidence: Record<string, unknown> = {};
    const { result, c } = await run(crInput(), async (handle, c) => {
      const state = await arrival(handle);
      expect(state.position.crStepIndex).toBe(3);
      expect(state.park).toMatchObject({
        kind: 'stop_point',
        stepKey: 'cr/act-3',
        cycle: 1,
        allowedInputs: ['stop_release', 'redo'],
      });
      expect(state.control.stop.at).toBe('cr/act-3');
      expect(
        projectedStop(
          projectionStatus(
            {
              state: snapshotOf(state),
              generation: state.generation,
              seq: state.seq,
              updatedAt: state.park?.since ?? releasedAt,
            },
            { cr: crInput().definition, phase: crInput().phaseDefinition },
          ),
        ),
      ).toEqual({
        after: 'detailed_design',
        stoppedAt: state.park?.since,
        releasedAt: null,
        releasedBy: null,
      });
      expect(c.executed).toEqual(['sp_architect', 'detailed_design', 'sp_reviewer']);
      const receipt = await signalV9(handle, releaseStopSignal, {
        epoch: state.control.stop.epoch,
        by: 'operator',
        releasedAt,
      });
      expect(receipt.accepted).toBe(true);
      releaseId = receipt.inputId;
      await until(handle, (current) => current.control.stop.passed);
      const history = await handle.fetchHistory();
      const load = history.events?.find((event) => {
        const scheduled = event.activityTaskScheduledEventAttributes;
        const payload = scheduled?.input?.payloads?.[0]?.data;
        return (
          scheduled?.activityType?.name === 'loadCrInputFn' &&
          payload != null &&
          (JSON.parse(Buffer.from(payload).toString('utf8')) as { inputId: string }).inputId ===
            releaseId
        );
      });
      const completed = history.events?.find(
        (event) =>
          event.activityTaskCompletedEventAttributes != null &&
          String(event.activityTaskCompletedEventAttributes.scheduledEventId) ===
            String(load?.eventId),
      );
      const payload = completed?.activityTaskCompletedEventAttributes?.result?.payloads?.[0]?.data;
      if (payload == null) throw new Error('missing immutable release source');
      releaseEvidence = (
        JSON.parse(Buffer.from(payload).toString('utf8')) as { data: Record<string, unknown> }
      ).data;
    });
    expect(result.finalStatus).toBe('completed');
    expect(arrivals(c)).toHaveLength(1);
    const released = c.states.find((state) => state.control.stop.releaseRef?.id === releaseId);
    if (released === undefined) throw new Error('missing canonical release checkpoint');
    expect(
      projectedStop(
        projectionStatus(
          {
            state: snapshotOf(released),
            generation: released.generation,
            seq: released.seq,
            updatedAt: releasedAt,
          },
          { cr: crInput().definition, phase: crInput().phaseDefinition },
          { release: releaseEvidence },
        ),
      ),
    ).toEqual({
      after: 'detailed_design',
      stoppedAt: null,
      releasedAt,
      releasedBy: 'operator',
    });
    expect(
      c.events.some(
        (event) =>
          Array.isArray(event.data['appliedInputs']) &&
          event.data['appliedInputs'].some(
            (input: unknown) =>
              typeof input === 'object' &&
              input !== null &&
              'id' in input &&
              input.id === releaseId,
          ),
      ),
    ).toBe(true);
    // The arrival and the leave, recorded through the CR store under `record-stop-point` (7.5).
    expect(c.stops.map((stop) => [stop.at, stop.epoch])).toEqual([
      ['arrived', 1],
      ['left', 1],
    ]);
  });
  it('design redo invalidates the prior arrival and rejects its late release', async () => {
    const { result, c } = await run(crInput(), async (handle) => {
      const first = await arrival(handle);
      await signalV9(handle, redoFromStepSignal, { stepIndex: 1 });
      const second = await arrival(handle, first.control.stop.epoch);
      expect(second.park?.id).not.toBe(first.park?.id);
      expect(
        await signalV9(handle, releaseStopSignal, { epoch: first.control.stop.epoch }),
      ).toMatchObject({ accepted: false, reason: 'wrong_stop' });
      await release(handle);
    });
    expect(result.finalStatus).toBe('completed');
    expect(arrivals(c)).toHaveLength(2);
    expect(c.executed).toEqual([
      'sp_architect',
      'detailed_design',
      'sp_reviewer',
      'detailed_design',
      'sp_reviewer',
      'sp_plan',
      'sp_build',
    ]);
  });
  it('released then design redo requires a new release', async () => {
    const { result, c } = await run(
      crInput(),
      async (handle) => {
        const first = await arrival(handle);
        await release(handle);
        await blocked(handle);
        await signalV9(handle, redoFromStepSignal, { stepIndex: 1 });
        await arrival(handle, first.control.stop.epoch);
        expect(
          await signalV9(handle, releaseStopSignal, { epoch: first.control.stop.epoch }),
        ).toMatchObject({ accepted: false, reason: 'wrong_stop' });
        await release(handle);
      },
      ['sp_plan'],
    );
    expect(result.finalStatus).toBe('completed');
    expect(arrivals(c)).toHaveLength(2);
  });
  it('redo to implementation waits at that exact target', async () => {
    const { result, c } = await run(crInput(), async (handle) => {
      const first = await arrival(handle);
      await signalV9(handle, redoFromStepSignal, { stepIndex: 4 });
      const second = await arrival(handle, first.control.stop.epoch);
      expect(second.position.crStepIndex).toBe(4);
      await release(handle);
    });
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual(['sp_architect', 'detailed_design', 'sp_reviewer', 'sp_build']);
  });
  it('redo at the stop position creates a new arrival', async () => {
    const { result, c } = await run(crInput(), async (handle, c) => {
      const first = await arrival(handle);
      await signalV9(handle, redoFromStepSignal, { stepIndex: 3 });
      const second = await arrival(handle, first.control.stop.epoch);
      expect(second.position.crStepIndex).toBe(3);
      expect(c.executed).toHaveLength(3);
      await release(handle);
    });
    expect(result.finalStatus).toBe('completed');
    expect(arrivals(c)).toHaveLength(2);
  });
  it('after release a redo beyond design preserves the passed stop', async () => {
    const { result, c } = await run(
      crInput(),
      async (handle) => {
        await arrival(handle);
        await release(handle);
        await blocked(handle);
        await signalV9(handle, redoFromStepSignal, { stepIndex: 3 });
      },
      ['sp_build'],
    );
    expect(result.finalStatus).toBe('completed');
    expect(arrivals(c)).toHaveLength(1);
    expect(c.executed.slice(3)).toEqual(['sp_plan', 'sp_build', 'sp_plan', 'sp_build']);
  });
  it('a definition slice beyond the stop marks it passed', async () => {
    const { result, c } = await run(crInput(STEPS.slice(3)), () => Promise.resolve());
    expect(result.finalStatus).toBe('completed');
    expect(arrivals(c)).toHaveLength(0);
    expect(c.states.at(-1)?.control.stop.passed).toBe(true);
    expect(c.stops.map((stop) => stop.at)).toEqual(['passed']);
  });
  it('refuses release at an ordinary park and rejects malformed epoch without consuming it', async () => {
    const { result } = await run(
      crInput(),
      async (handle) => {
        await blocked(handle);
        expect(await signalV9(handle, releaseStopSignal, { epoch: 0 })).toMatchObject({
          accepted: false,
          reason: 'kind_not_allowed',
        });
        await expect(signalV9(handle, releaseStopSignal, { epoch: -1 })).rejects.toThrow();
        expect((await stateOf(handle)).park?.kind).not.toBe('stop_point');
        await signalV9(handle, resumeSignal);
        await arrival(handle);
        await release(handle);
      },
      ['sp_architect'],
    );
    expect(result.finalStatus).toBe('completed');
  });
});
