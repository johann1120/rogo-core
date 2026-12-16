// design-levels-adoption 9.1/9.2 on the real interpreter: at a `minimal` triage the detailed design
// and its review are not run — the workflow goes from the design review straight to planning,
// marks both steps `skipped`, records the `minimal-skips-detailed-design` marker, and tells the
// planner no detailed design ran (`detailedDesign: 'skipped'`). A `full` triage runs every step
// as before, tells the planner `true` and records no marker. The plan review captures the design
// deliveries its reviewers see: at `minimal` the skipped detailed design is passed over, not
// refused (9.4). A `minimal` run started with `stopAfter: detailed_design` stops after the design
// review, in front of the planner.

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
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { releaseStopSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { MINIMAL_SKIPS_DETAIL_PATCH } from '../../src/change-requests/infrastructure/temporal/workflows/v9-workflow.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const TASK_QUEUE = 'minimal-skips-detail-sim';
const CR_ID = 'msd-cr';

const SCOPE: ScopeContext = {
  changeRequestId: CR_ID,
  repositoryId: 'msd-repo',
  repositoryName: 'msd-repo-name',
  projectId: 'msd-project',
  projectName: 'msd-project-name',
  productId: 'msd-product',
  productName: 'msd-product-name',
  customerId: 'msd-customer',
  customerName: 'msd-customer-name',
  clientId: 'msd-client',
  clientName: 'msd-client-name',
};

// The skip and the told parameters exactly as the default table states them (step-tables.ts).
const SKIP = { sourceStep: 1, depths: ['minimal' as const] };

function activity(
  stepIndex: number,
  activityType: string,
  statusOnEntry: CrStatus,
  extra: Omit<Extract<WorkflowStepRow, { kind: 'activity' }>['config'], 'statusOnEntry'> = {},
): WorkflowStepRow {
  return {
    id: `act-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: { statusOnEntry, ...extra },
  };
}

function gate(
  stepIndex: number,
  producer: string,
  reviewer: string,
  skip = false,
): WorkflowStepRow {
  return {
    id: `gate-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      statusOnEntry: 'design_review',
      producerActivityType: producer,
      validatorActivityTypes: [reviewer],
      validatorRoles: fixtureValidatorRoles([reviewer]),
      maxCycles: 1,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
      ...(skip && { skipAtDepth: SKIP }),
    },
  };
}

// The default table's shape, steps 1–8: triage, the high-level design and its review, the detailed
// design and its review (both skipped at `minimal`), the planner (told at `minimal`) and its
// review, the build.
const STEPS: WorkflowStepRow[] = [
  activity(1, 'design_triage', 'design'),
  activity(2, 'msd_architect', 'design'),
  gate(3, 'msd_architect', 'msd_design_reviewer'),
  activity(4, 'detailed_design', 'design', { skipAtDepth: SKIP }),
  gate(5, 'detailed_design', 'msd_detail_reviewer', true),
  activity(6, 'release_planner', 'planning', {
    parameters: { detailedDesign: true },
    depthParameters: { sourceStep: 1, minimal: { detailedDesign: 'skipped' } },
  }),
  gate(7, 'release_planner', 'msd_plan_reviewer'),
  activity(8, 'msd_build', 'implementation'),
];

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `msd-${kind}`,
    name: `msd-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

function crInput(stopAfter = false): CrWorkflowInput {
  return {
    changeRequestId: CR_ID,
    correlationId: 'corr-msd',
    definition: definition('cr', STEPS),
    phaseDefinition: definition('phase', []),
    scopeContext: SCOPE,
    definitionHash: 'c'.repeat(64),
    ...(stopAfter && { stopAfter: 'detailed_design' as const }),
  };
}

interface Recorded {
  executed: string[];
  parameters: Map<string, Record<string, unknown> | undefined>;
  states: CrProgressState[];
  // The design deliveries each plan review round captured, by activity type.
  captured: string[][];
}

// The triage states the depth; a reviewer approves; every other step delivers.
function cannedOutput(activityType: string, depth: 'minimal' | 'full'): Record<string, unknown> {
  if (activityType === 'design_triage') {
    return { summary: `Design triage: ${depth}`, depth, assuranceLevel: 1 };
  }
  return activityType.endsWith('_reviewer') ? { decision: 'approved' } : { summary: 'ok' };
}

function makeActivities(c: Recorded, depth: 'minimal' | 'full') {
  return {
    projectCrStateFn: ({ state }: { state: CrProgressState }) => {
      c.states.push(structuredClone(state));
      return Promise.resolve();
    },
    executeActivityFn: (input: { activityType: string; parameters?: Record<string, unknown> }) => {
      c.executed.push(input.activityType);
      c.parameters.set(input.activityType, input.parameters);
      const outputData = cannedOutput(input.activityType, depth);
      return Promise.resolve({
        activityRecordId: `record-${String(c.executed.length)}`,
        result: { status: 'success', outputData, artifacts: [] },
      });
    },
    publishEventFn: () => Promise.resolve(),
    prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    resolvePanelsFn: () => Promise.resolve({}),
    // Where the run is against its stop (Phases 7.5, 7.6): stored by the CR store, nothing here.
    recordStopPointFn: () => Promise.resolve(),
    captureAcceptedDesignDeliveriesFn: ({
      deliveries,
    }: {
      deliveries: { stepKey: string; activityType: string; recordId: string }[];
    }) => {
      c.captured.push(deliveries.map((delivery) => delivery.activityType));
      return Promise.resolve({
        ok: true,
        deliveries: deliveries.map((delivery) => ({
          ...delivery,
          payloadDigest: 'a'.repeat(64),
          ledgerDigest: 'b'.repeat(64),
        })),
      });
    },
  };
}

// The patch ids the history's markers record: each marker's details, decoded.
function markersOf(history: Awaited<ReturnType<Handle['fetchHistory']>>): string[] {
  return (history.events ?? []).flatMap((event) => {
    const details = event.markerRecordedEventAttributes?.details ?? {};
    return Object.values(details).flatMap((payloads) =>
      (payloads.payloads ?? []).flatMap((payload) => {
        if (payload.data == null) return [];
        const decoded = JSON.parse(Buffer.from(payload.data).toString('utf8')) as unknown;
        const id =
          typeof decoded === 'object' && decoded !== null && 'id' in decoded ? decoded.id : decoded;
        return typeof id === 'string' ? [id] : [];
      }),
    );
  });
}

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

async function stateOf(handle: Handle): Promise<CrProgressState> {
  return (await handle.query<{ state: CrProgressState }>('getState')).state;
}

async function until(
  handle: Handle,
  predicate: (state: CrProgressState) => boolean,
): Promise<CrProgressState> {
  for (let i = 0; i < 300; i++) {
    const state = await stateOf(handle);
    if (predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the run never reached the expected checkpoint');
}

describe('a minimal triage skips the detailed design (sim, design-levels-adoption 9.1)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(
    depth: 'minimal' | 'full',
    input: CrWorkflowInput,
    drive: (handle: Handle) => Promise<void> = () => Promise.resolve(),
  ) {
    const c: Recorded = { executed: [], parameters: new Map(), states: [], captured: [] };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities: makeActivities(c, depth),
      });
      return await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `cr-${CR_ID}-${depth}`,
          taskQueue: TASK_QUEUE,
        });
        await drive(handle);
        const result = await handle.result();
        const history = markersOf(await handle.fetchHistory());
        const final = await stateOf(handle);
        return { result, c, history, final };
      });
    } finally {
      await env.teardown();
    }
  }

  it('minimal: from the design review straight to planning, both detail steps skipped', async () => {
    const { result, c, history, final } = await run('minimal', crInput());
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual([
      'design_triage',
      'msd_architect',
      'msd_design_reviewer',
      'release_planner',
      'msd_plan_reviewer',
      'msd_build',
    ]);
    expect(final.steps['cr/act-4']?.status).toBe('skipped');
    expect(final.steps['cr/gate-5']?.status).toBe('skipped');
    // No attempt of it was accepted (its records are read by placement, one-cr-store 8.4).
    expect(final.steps['cr/act-4']?.deliveryRecordRef).toBeUndefined();
    // Told, over its own `true`: no detailed design ran.
    expect(c.parameters.get('release_planner')).toEqual({ detailedDesign: 'skipped' });
    // The plan review sees the planner's delivery; the skipped detail is passed over (9.4).
    expect(c.captured).toEqual([['release_planner']]);
    expect(history).toContain(MINIMAL_SKIPS_DETAIL_PATCH);
    // Asked once per skipped step, recorded once.
    expect(history.filter((id) => id === MINIMAL_SKIPS_DETAIL_PATCH)).toHaveLength(1);
  });

  it('full: every step runs as before, the planner is told a detailed design ran, no marker', async () => {
    const { result, c, history, final } = await run('full', crInput());
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual([
      'design_triage',
      'msd_architect',
      'msd_design_reviewer',
      'detailed_design',
      'msd_detail_reviewer',
      'release_planner',
      'msd_plan_reviewer',
      'msd_build',
    ]);
    expect(final.steps['cr/act-4']?.status).toBe('success');
    expect(final.steps['cr/gate-5']?.status).toBe('success');
    expect(c.parameters.get('release_planner')).toEqual({ detailedDesign: true });
    expect(c.captured).toEqual([['detailed_design', 'release_planner']]);
    expect(history).not.toContain(MINIMAL_SKIPS_DETAIL_PATCH);
  });

  it('minimal with a stop after detailed_design: stops after the design review, before planning', async () => {
    let stopped: CrProgressState | null = null;
    const { result, c } = await run('minimal', crInput(true), async (handle) => {
      stopped = await until(handle, (state) => state.park?.kind === 'stop_point');
      const state = await stateOf(handle);
      await signalV9(handle, releaseStopSignal, { epoch: state.control.stop.epoch });
    });
    const at = stopped as CrProgressState | null;
    if (at === null) throw new Error('never stopped');
    expect(at.position.crStepIndex).toBe(6);
    expect(at.control.stop.at).toBe('cr/act-6');
    expect(at.steps['cr/act-4']?.status).toBe('skipped');
    expect(at.steps['cr/gate-5']?.status).toBe('skipped');
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).not.toContain('detailed_design');
    expect(c.executed.slice(3)).toEqual(['release_planner', 'msd_plan_reviewer', 'msd_build']);
  });
});
