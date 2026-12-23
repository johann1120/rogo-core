import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import {
  bundleV9WorkflowCode,
  createV9Worker,
  readV9Evidence,
  signalV9,
  v9Snapshot,
} from './_v9.js';

// An operator's override of a parked review gate (_plans/review-override.md),
// under @temporalio/testing against the REAL CR workflow. The gate's one
// reviewer rejects and its one cycle is spent, so it parks; the override the
// typed Update names the exact projected park, and the run moves on. An
// override naming any other gate is refused and leaves the park unchanged.

import { fileURLToPath } from 'node:url';
import type { CrProgressPark, CrProgressState, CrStateInput } from '@rogo/api-schemas';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { readPhaseCloserBlock } from '../../src/change-requests/core/domain/phase-closer-block.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type { CrInputReceipt } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { overrideGateSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

const SCOPE: ScopeContext = {
  changeRequestId: 'go-cr',
  repositoryId: 'go-repo',
  repositoryName: 'go-repo-name',
  projectId: 'go-project',
  projectName: 'go-project-name',
  productId: 'go-product',
  productName: 'go-product-name',
  customerId: 'go-customer',
  customerName: 'go-customer-name',
  clientId: 'go-client',
  clientName: 'go-client-name',
};

// One cycle that parks on a rejection — the final review's shape.
function gateStep(stepIndex: number): WorkflowStepRow {
  return {
    id: `gate-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'go_producer',
      validatorActivityTypes: ['go_reviewer'],
      validatorRoles: fixtureValidatorRoles(['go_reviewer']),
      maxCycles: 1,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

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
    id: `go-${kind}`,
    name: `go-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

type CloserMode = 'blocked' | 'unreadable' | 'failed';

interface Recorded {
  closerMode?: CloserMode;
  executed: string[];
  recordIds: Map<string, string[]>;
  states: CrProgressState[];
  connection?: object;
  events: { type: string; phaseId?: string; data: Record<string, unknown> }[];
}

function makeActivities(c: Recorded): Record<string, (...args: never[]) => unknown> {
  return {
    executeActivityFn: (input: { activityType: string; recordId: string }) => {
      c.recordIds.set(input.activityType, [
        ...(c.recordIds.get(input.activityType) ?? []),
        input.recordId,
      ]);
      c.executed.push(input.activityType);
      if (input.activityType === 'phase_closer' && c.closerMode !== undefined) {
        return Promise.resolve({
          activityRecordId: input.recordId,
          result: {
            status: c.closerMode === 'failed' ? 'failed' : 'blocked',
            ...(c.closerMode !== 'failed' && {
              parkOutcome: { kind: 'review_verdict', reason: 'closer' },
            }),
            outputData:
              c.closerMode === 'failed'
                ? null
                : {
                    shape: 'system_result',
                    blockedSteps:
                      c.closerMode === 'unreadable'
                        ? []
                        : [{ step: 'S2', status: 'blocked', note: 'owner must sign the paper' }],
                    statusesReadable: c.closerMode !== 'unreadable',
                  },
            artifacts: [],
            errorMessage: 'steps blocked: S2 — owner must sign the paper',
          },
        });
      }
      const rejected = input.activityType === 'go_reviewer';
      return Promise.resolve({
        activityRecordId: input.recordId,
        result: {
          status: 'success',
          outputData: rejected
            ? { shape: 'review_decision', decision: 'rejected', comments: 'counts _rogo/' }
            : { shape: 'raw', summary: 'ok' },
          artifacts: [],
        },
      });
    },
    publishEventFn: (event: { type: string; phaseId?: string; data: Record<string, unknown> }) => {
      c.events.push({
        type: event.type,
        data: event.data,
        ...(event.phaseId !== undefined && { phaseId: event.phaseId }),
      });
      return Promise.resolve();
    },
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      c.states.push(structuredClone(state));
      return Promise.resolve();
    },
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    synthesizePhasesFn: () =>
      Promise.resolve([
        {
          id: 'phase-1',
          changeRequestId: 'go-cr',
          phaseNumber: 1,
          phaseName: 'P1',
          status: 'pending',
          description: null,
          commitSha: null,
        },
      ]),
    prepareRedoFn: () => Promise.resolve(),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
  };
}

function crInput(): CrWorkflowInput {
  return {
    changeRequestId: 'go-cr',
    correlationId: 'corr-go',
    definition: definition('cr', [gateStep(0), activityStep(1, 'go_after')]),
    phaseDefinition: definition('phase', []),
    scopeContext: SCOPE,
  };
}

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

type ParkedState = CrProgressState & { park: CrProgressPark };
async function stateOf(handle: Handle): Promise<CrProgressState> {
  return (await handle.query<{ state: CrProgressState }>('getState')).state;
}
async function untilParked(
  handle: Handle,
  kind?: CrProgressPark['kind'],
  priorId?: string,
): Promise<ParkedState> {
  for (let i = 0; i < 400; i++) {
    const state = await stateOf(handle);
    if (
      state.park !== null &&
      (kind === undefined || state.park.kind === kind) &&
      state.park.id !== priorId
    )
      return { ...state, park: state.park };
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('workflow did not reach the expected typed park');
}
function details(c: Recorded, state: ParkedState): Record<string, unknown> {
  if (c.connection === undefined || state.park.reasonRef === null)
    throw new Error('missing park reason evidence');
  return readV9Evidence(c.connection, state.park.reasonRef.id);
}
let inputSerial = 0;
function overrideEnvelope(
  state: ParkedState,
  patch: { parkId?: string | null; stepKey?: string; by?: string } = {},
): CrStateInput {
  const id = `override-test-${String(++inputSerial)}`;
  return {
    id,
    kind: 'override',
    by: patch.by ?? 'operator-1',
    reasonRef: { kind: 'control', id },
    source: { kind: 'control', id },
    generation: state.generation,
    parkId: patch.parkId === undefined ? state.park.id : patch.parkId,
    position: {
      stepKey: patch.stepKey ?? state.park.stepKey,
      cycle: state.park.cycle,
      seq: state.seq,
    },
  };
}
function overridden(c: Recorded, key: string): CrProgressState | undefined {
  return c.states.find(
    (state) => new Map(Object.entries(state.gates)).get(key)?.outcome === 'overridden',
  );
}

function closerInput(): CrWorkflowInput {
  return {
    ...crInput(),
    definition: definition('cr', [
      activityStep(0, 'release_planner'),
      {
        id: 'phases',
        stepIndex: 1,
        nextStepIndex: null,
        kind: 'child_workflow',
        activityType: null,
        config: { workflowKind: 'phase', iterateOver: 'phases' },
      },
    ]),
    phaseDefinition: definition('phase', [
      activityStep(0, 'developer'),
      activityStep(1, 'phase_closer'),
      activityStep(2, 'go_after'),
    ]),
  };
}

describe('overriding a parked review gate (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(
    input: CrWorkflowInput,
    drive: (handle: Handle, c: Recorded) => Promise<void>,
    closerMode?: CloserMode,
  ): Promise<{ result: CrWorkflowResult; c: Recorded }> {
    const c: Recorded = {
      executed: [],
      states: [],
      recordIds: new Map(),
      events: [],
      ...(closerMode !== undefined && { closerMode }),
    };
    const env = await TestWorkflowEnvironment.createLocal();
    c.connection = env.nativeConnection;
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'go-sim',
        workflowBundle: bundle,
        activities: makeActivities(c),
      });
      const result = await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: 'cr-go-cr',
          taskQueue: 'go-sim',
        });
        await drive(handle, c);
        return await handle.result();
      });
      return { result, c };
    } finally {
      await env.teardown();
    }
  }

  it('a CR-level exhausted gate is passed by its acknowledged override and records the source', async () => {
    let receipt: CrInputReceipt | undefined;
    const { result, c } = await run(crInput(), async (handle, recorded) => {
      const state = await untilParked(handle, 'exhausted');
      expect(state.park).toMatchObject({
        stepKey: 'cr/gate-0',
        cycle: 2,
        exhaustedBudget: 'review',
      });
      // The park's attempts, read by placement (one-cr-store 8.4).
      if (recorded.connection === undefined) throw new Error('no sim connection');
      expect(v9Snapshot(recorded.connection, state).park?.recordIds).toEqual(
        recorded.recordIds.get('go_reviewer'),
      );
      expect(state.gates['cr/gate-0']).toMatchObject({
        cycle: 2,
        reviewRounds: 1,
        reviewStartedCycle: 1,
        roundAllowance: 1,
        exhaustedBudget: 'review',
        exhaustedResumeAt: 'revise',
      });
      expect(recorded.executed).toEqual(['go_reviewer']);
      expect(details(recorded, state)['reason']).toBe(
        'gate review: 1 / 1 exhausted with must-fix comments outstanding',
      );
      receipt = await signalV9(handle, overrideGateSignal, {
        by: 'operator-1',
        reason: 'the reviewer counted _rogo/ records',
      });
      expect(receipt.accepted).toBe(true);
    });
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual(['go_reviewer', 'go_after']);
    expect(overridden(c, 'cr/gate-0')?.gates['cr/gate-0']).toMatchObject({
      outcome: 'overridden',
      overrideRef: { kind: 'control', id: receipt?.inputId },
    });
  }, 120_000);

  it('an override with another gate token or malformed actor is refused and moves nothing', async () => {
    const { result, c } = await run(crInput(), async (handle) => {
      const state = await untilParked(handle, 'exhausted');
      expect(
        await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
          args: [overrideEnvelope(state, { stepKey: 'cr/gate-3' })],
        }),
      ).toMatchObject({ accepted: false, reason: 'position_mismatch' });
      await expect(
        handle.executeUpdate('crInput', { args: [overrideEnvelope(state, { by: '' })] }),
      ).rejects.toThrow();
      const current = await stateOf(handle);
      expect(current.park?.id).toBe(state.park.id);
      expect(current.rejected.at(-1)?.reason).toBe('position_mismatch');
      expect(
        (
          await signalV9(handle, overrideGateSignal, {
            by: 'operator-1',
            reason: 'the reviewer counted _rogo/ records',
          })
        ).accepted,
      ).toBe(true);
    });
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual(['go_reviewer', 'go_after']);
    expect(overridden(c, 'cr/gate-0')).toBeDefined();
  }, 120_000);

  it('a phase gate override retains its phase identity through completion', async () => {
    const input = {
      ...closerInput(),
      phaseDefinition: definition('phase', [gateStep(0), activityStep(1, 'go_after')]),
    };
    const { result, c } = await run(input, async (handle) => {
      const state = await untilParked(handle, 'exhausted');
      expect(state.position.phaseId).toBe('phase-1');
      expect(state.park.stepKey).toBe('phase:phase-1/gate-0');
      expect(
        (
          await signalV9(handle, overrideGateSignal, {
            by: 'operator-1',
            reason: 'the reviewer counted _rogo/ records',
          })
        ).accepted,
      ).toBe(true);
    });
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual(['release_planner', 'go_reviewer', 'go_after']);
    expect(overridden(c, 'phase:phase-1/gate-0')).toBeDefined();
    expect(c.events.map((event) => event.type)).toContain('cr.phase.completed');
  }, 120_000);

  it('a blocked closer requires the current park token; Resume parks anew and preserves trusted steps', async () => {
    let acceptedId: string | undefined;
    const { result, c } = await run(
      closerInput(),
      async (handle, recorded) => {
        const first = await untilParked(handle, 'closer');
        const original = readPhaseCloserBlock(details(recorded, first)['closer']);
        expect(original).toEqual({
          activityRecordId: recorded.recordIds.get('phase_closer')?.[0],
          statusesReadable: true,
          steps: [{ step: 'S2', status: 'blocked', note: 'owner must sign the paper' }],
        });
        expect(
          await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
            args: [overrideEnvelope(first, { parkId: null })],
          }),
        ).toMatchObject({ accepted: false, reason: 'park_mismatch' });
        expect((await signalV9(handle, 'resume')).accepted).toBe(true);
        const current = await untilParked(handle, 'closer', first.park.id);
        const closer = readPhaseCloserBlock(details(recorded, current)['closer']);
        expect(closer?.activityRecordId).toBe(recorded.recordIds.get('phase_closer')?.[1]);
        expect(closer?.activityRecordId).not.toBe(original?.activityRecordId);
        expect(
          await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
            args: [overrideEnvelope(current, { parkId: first.park.id })],
          }),
        ).toMatchObject({ accepted: false, reason: 'park_mismatch' });
        const receipt = await signalV9(handle, overrideGateSignal, {
          by: 'u',
          reason: 'I accept the owner sign-off remaining incomplete',
        });
        expect(receipt.accepted).toBe(true);
        acceptedId = receipt.inputId;
      },
      'blocked',
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual([
      'release_planner',
      'developer',
      'phase_closer',
      'phase_closer',
      'go_after',
    ]);
    expect(
      c.states.some(
        (state) =>
          new Map(Object.entries(state.steps)).get('phase:phase-1/act-1')?.overrideRef?.id ===
          acceptedId,
      ),
    ).toBe(true);
  }, 120_000);

  it('unreadable statuses can be accepted explicitly and redo returns to the developer first', async () => {
    const { result, c } = await run(
      closerInput(),
      async (handle, recorded) => {
        const first = await untilParked(handle, 'closer');
        expect(readPhaseCloserBlock(details(recorded, first)['closer'])).toEqual({
          activityRecordId: recorded.recordIds.get('phase_closer')?.[0],
          statusesReadable: false,
          steps: [],
        });
        expect(
          (await signalV9(handle, 'redoFromStep', { stepIndex: 0, phaseId: 'phase-1' })).accepted,
        ).toBe(true);
        const current = await untilParked(handle, 'closer', first.park.id);
        expect(readPhaseCloserBlock(details(recorded, current)['closer'])?.activityRecordId).toBe(
          recorded.recordIds.get('phase_closer')?.[1],
        );
        expect(
          (
            await signalV9(handle, overrideGateSignal, {
              by: 'u',
              reason: 'explicitly accept unreadable statuses',
            })
          ).accepted,
        ).toBe(true);
      },
      'unreadable',
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual([
      'release_planner',
      'developer',
      'phase_closer',
      'developer',
      'phase_closer',
      'go_after',
    ]);
  }, 120_000);

  it('an arbitrary closer failure exposes no explicit acceptance release', async () => {
    const { result, c } = await run(
      closerInput(),
      async (handle) => {
        const state = await untilParked(handle, 'error');
        expect(state.park.allowedInputs).not.toContain('override');
        expect(
          await handle.executeUpdate<CrInputReceipt, [CrStateInput]>('crInput', {
            args: [overrideEnvelope(state)],
          }),
        ).toMatchObject({ accepted: false, reason: 'kind_not_allowed' });
        expect((await stateOf(handle)).park?.id).toBe(state.park.id);
        await handle.cancel();
      },
      'failed',
    );
    expect(result.finalStatus).toBe('cancelled');
    expect(
      c.states.some((state) =>
        Object.values(state.steps).some((step) => step.overrideRef !== undefined),
      ),
    ).toBe(false);
  }, 120_000);
});
