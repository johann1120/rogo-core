/* eslint-disable security/detect-non-literal-fs-filename -- explicit runner destination for the replay-verified corpus */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState, StepSourceRef } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Panel } from '../../src/change-requests/core/domain/activity-panel.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  CrStatus,
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { parseStepTable } from '../../src/change-requests/core/pipeline/parse-step.js';
import { CR_STEPS } from '../../src/change-requests/core/pipeline/step-tables.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { TEST_DETERMINATION_PANEL_PATCH } from '../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  redoFromStepSignal,
  releaseStopSignal,
  resumeSignal,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { MINIMAL_SKIPS_DETAIL_PATCH } from '../../src/change-requests/infrastructure/temporal/workflows/v9-workflow.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { untilWaiting } from './_parked.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const TASK_QUEUE = 'test-determination-sim';
const CR_ID = 'td-cr';
const TYPE = 'test_determination';
const FIXTURE = 'test-determination-panel.json';

const SCOPE: ScopeContext = {
  changeRequestId: CR_ID,
  repositoryId: 'td-repo',
  repositoryName: 'td-repo-name',
  projectId: 'td-project',
  projectName: 'td-project-name',
  productId: 'td-product',
  productName: 'td-product-name',
  customerId: 'td-customer',
  customerName: 'td-customer-name',
  clientId: 'td-client',
  clientName: 'td-client-name',
};

const PANEL: Panel = {
  assignmentId: 'row-test-determination-l3',
  consolidatorAgentId: 'agent-opus',
  members: [
    { key: 'm1', agentId: 'agent-opus', family: 'anthropic' },
    { key: 'm2', agentId: 'agent-sol', family: 'openai' },
  ],
  reviseBy: 'consolidator',
};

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
  readsDecision = false,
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
      ...(readsDecision && { stepSources: [TYPE] }),
    },
  };
}

const STEPS: WorkflowStepRow[] = [
  activity(1, 'design_triage', 'design'),
  activity(2, 'td_architect', 'design'),
  gate(3, 'td_architect', 'td_design_reviewer'),
  activity(4, 'detailed_design', 'design', { skipAtDepth: SKIP }),
  gate(5, 'detailed_design', 'td_detail_reviewer', true),
  ...parseStepTable(
    CR_STEPS.filter((row) => row.kind === 'activity' && row.activityType === TYPE),
    (index) => `act-${String(index)}`,
  ),
  activity(7, 'release_planner', 'planning', {
    parameters: { detailedDesign: true },
    depthParameters: { sourceStep: 1, minimal: { detailedDesign: 'skipped' } },
    stepSources: [TYPE],
  }),
  gate(8, 'release_planner', 'td_plan_reviewer', false, true),
  activity(9, 'td_build', 'implementation'),
];

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `td-${kind}`,
    name: `td-${kind}`,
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
    correlationId: 'corr-td',
    definition: definition('cr', STEPS),
    phaseDefinition: definition('phase', []),
    scopeContext: SCOPE,
    definitionHash: 'd'.repeat(64),
    ...(stopAfter && { stopAfter: 'detailed_design' as const }),
  };
}

interface Scenario {
  depth: 'minimal' | 'full';
  level: 1 | 3;
  panel: boolean;
  fails?: Record<string, number>;
}

interface Recorded {
  executed: string[];
  consolidatorMembers: string[][];
  memberRecords: string[];
  parameters: Map<string, Record<string, unknown> | undefined>;
  records: Map<string, string[]>;
  sources: Map<string, (StepSourceRef[] | undefined)[]>;
  resolved: { activityTypes: string[]; level: number }[];
  statuses: CrStatus[];
}

function seatOf(input: ExecuteActivityFnInput): string {
  if (input.panel?.role === 'member') return `${input.activityType}~${input.panel.key}`;
  if (input.panel?.role === 'consolidator') return `${input.activityType}#consolidator`;
  return input.activityType;
}

function cannedOutput(activityType: string, scenario: Scenario): Record<string, unknown> {
  if (activityType === 'design_triage') {
    return {
      summary: `Design triage: ${scenario.depth}`,
      depth: scenario.depth,
      assuranceLevel: scenario.level,
    };
  }
  return activityType.endsWith('_reviewer') ? { decision: 'approved' } : { summary: 'ok' };
}

function makeActivities(c: Recorded, scenario: Scenario) {
  const failuresLeft = new Map(Object.entries(scenario.fails ?? {}));
  return {
    projectCrStateFn: () => Promise.resolve(),
    executeActivityFn: (input: ExecuteActivityFnInput) => {
      const seat = seatOf(input);
      c.executed.push(seat);
      c.parameters.set(seat, input.parameters);
      const activityRecordId = input.recordId ?? `record-${String(c.executed.length)}`;
      c.records.set(seat, [...(c.records.get(seat) ?? []), activityRecordId]);
      c.sources.set(seat, [...(c.sources.get(seat) ?? []), input.stepSources]);
      if (input.panel?.role === 'member') c.memberRecords.push(activityRecordId);
      if (input.panel?.role === 'consolidator') {
        c.consolidatorMembers.push([...input.panel.memberRecordIds]);
      }
      const left = failuresLeft.get(seat) ?? 0;
      if (left > 0) {
        failuresLeft.set(seat, left - 1);
        return Promise.resolve({
          activityRecordId,
          result: {
            status: 'failed',
            outputData: null,
            errorMessage: `${seat} failed`,
            artifacts: [],
          },
        });
      }
      return Promise.resolve({
        activityRecordId,
        result: {
          status: 'success',
          outputData: cannedOutput(input.activityType, scenario),
          artifacts: [],
        },
      });
    },
    publishEventFn: (event: { type: string; data: Record<string, unknown> }) => {
      const status = event.data['status'];
      if (event.type === 'cr.status_changed' && typeof status === 'string') {
        c.statuses.push(status as CrStatus);
      }
      return Promise.resolve();
    },
    prepareRedoFn: () => Promise.resolve({ outcome: 'none', number: null }),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    resolvePanelsFn: (input: { activityTypes: string[]; level: number }) => {
      c.resolved.push({ activityTypes: [...input.activityTypes], level: input.level });
      return Promise.resolve(
        Object.fromEntries(
          input.activityTypes.map((type) => [
            type,
            type === TYPE && scenario.panel ? { kind: 'panel', panel: PANEL } : { kind: 'single' },
          ]),
        ),
      );
    },
    recordStopPointFn: () => Promise.resolve(),
    captureAcceptedDesignDeliveriesFn: ({
      deliveries,
    }: {
      deliveries: { stepKey: string; activityType: string; recordId: string }[];
    }) =>
      Promise.resolve({
        ok: true,
        deliveries: deliveries.map((delivery) => ({
          ...delivery,
          payloadDigest: 'a'.repeat(64),
          ledgerDigest: 'b'.repeat(64),
        })),
      }),
  };
}

const byName = (a: string, b: string) => a.localeCompare(b);

type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;
type History = Awaited<ReturnType<Handle['fetchHistory']>>;

function markersOf(history: History): string[] {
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

describe('the test determination step in the workflow (sim, test-determination 2.2)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(
    name: string,
    scenario: Scenario,
    input: CrWorkflowInput,
    drive: (handle: Handle, c: Recorded) => Promise<void> = () => Promise.resolve(),
  ) {
    const c: Recorded = {
      executed: [],
      consolidatorMembers: [],
      memberRecords: [],
      parameters: new Map(),
      records: new Map(),
      sources: new Map(),
      resolved: [],
      statuses: [],
    };
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: TASK_QUEUE,
        workflowBundle: bundle,
        activities: makeActivities(c, scenario),
      });
      return await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `cr-${CR_ID}-${name}`,
          taskQueue: TASK_QUEUE,
        });
        await drive(handle, c);
        const result = await handle.result();
        const history = await handle.fetchHistory();
        const final = await stateOf(handle);
        return { result, c, history, markers: markersOf(history), final, handle };
      });
    } finally {
      await env.teardown();
    }
  }

  it('full, one agent: decides once between the detailed design’s review and the planner', async () => {
    const { result, c, markers, final } = await run(
      'single',
      { depth: 'full', level: 1, panel: false },
      crInput(),
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual([
      'design_triage',
      'td_architect',
      'td_design_reviewer',
      'detailed_design',
      'td_detail_reviewer',
      TYPE,
      'release_planner',
      'td_plan_reviewer',
      'td_build',
    ]);
    expect(final.steps['cr/act-6']?.status).toBe('success');
    expect(c.resolved).toContainEqual({ activityTypes: [TYPE], level: 1 });
    expect(c.parameters.get('release_planner')).toEqual({ detailedDesign: true });
    const decision = [{ activityType: TYPE, recordId: c.records.get(TYPE)?.at(0) }];
    expect(c.sources.get('release_planner')).toEqual([decision]);
    expect(c.sources.get('td_plan_reviewer')).toEqual([decision]);
    expect(c.sources.get(TYPE)).toEqual([undefined]);
    expect(c.sources.get('td_build')).toEqual([undefined]);
    expect(markers.filter((id) => id === TEST_DETERMINATION_PANEL_PATCH)).toHaveLength(1);
    expect(markers).not.toContain(MINIMAL_SKIPS_DETAIL_PATCH);
  });

  it('full, level 3: both members decide, then the consolidator with their records', async () => {
    const { result, c, history, markers, final, handle } = await run(
      'panel',
      { depth: 'full', level: 3, panel: true },
      crInput(),
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.executed.filter((seat) => seat.startsWith(TYPE)).toSorted(byName)).toEqual([
      `${TYPE}#consolidator`,
      `${TYPE}~m1`,
      `${TYPE}~m2`,
    ]);
    expect(c.executed.indexOf(`${TYPE}#consolidator`)).toBeGreaterThan(
      Math.max(c.executed.indexOf(`${TYPE}~m1`), c.executed.indexOf(`${TYPE}~m2`)),
    );
    expect(c.executed.indexOf('release_planner')).toBeGreaterThan(
      c.executed.indexOf(`${TYPE}#consolidator`),
    );
    expect(c.consolidatorMembers).toHaveLength(1);
    expect(c.consolidatorMembers[0]?.toSorted(byName)).toEqual(c.memberRecords.toSorted(byName));
    const consolidated = c.records.get(`${TYPE}#consolidator`)?.at(0);
    expect(c.memberRecords).not.toContain(consolidated);
    expect(c.sources.get('release_planner')).toEqual([
      [{ activityType: TYPE, recordId: consolidated }],
    ]);
    expect(c.resolved).toContainEqual({ activityTypes: [TYPE], level: 3 });
    expect(final.steps['cr/act-6']?.status).toBe('success');
    expect(markers).toContain(TEST_DETERMINATION_PANEL_PATCH);

    const dir = process.env['ROGO_TEST_DETERMINATION_CAPTURE_DIR'];
    if (dir !== undefined) {
      await Worker.runReplayHistory({ workflowBundle: bundle }, history, handle.workflowId);
      await mkdir(dir, { recursive: true });
      await writeFile(
        path.join(dir, FIXTURE),
        encodeHistoryFixture(history, { workflowId: handle.workflowId }).text,
        'utf8',
      );
    }
  }, 60_000);

  it('minimal: not run, with the detailed design — the planner follows the design review', async () => {
    const { result, c, markers, final } = await run(
      'minimal',
      { depth: 'minimal', level: 1, panel: false },
      crInput(),
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.executed).toEqual([
      'design_triage',
      'td_architect',
      'td_design_reviewer',
      'release_planner',
      'td_plan_reviewer',
      'td_build',
    ]);
    expect(final.steps['cr/act-4']?.status).toBe('skipped');
    expect(final.steps['cr/gate-5']?.status).toBe('skipped');
    expect(final.steps['cr/act-6']?.status).toBe('skipped');
    expect(c.parameters.get('release_planner')).toEqual({ detailedDesign: 'skipped' });
    expect(c.sources.get('release_planner')).toEqual([
      [{ activityType: TYPE, recordId: null, skipped: true }],
    ]);
    expect(c.resolved.flatMap((asked) => asked.activityTypes)).not.toContain(TYPE);
    expect(markers).toContain(MINIMAL_SKIPS_DETAIL_PATCH);
    expect(markers).not.toContain(TEST_DETERMINATION_PANEL_PATCH);
  });

  it('a failed planner resumed runs the planner again, never the decision', async () => {
    const { result, c } = await run(
      'retry',
      { depth: 'full', level: 1, panel: false, fails: { release_planner: 1 } },
      crInput(),
      async (handle) => {
        await until(handle, (state) => state.park?.kind === 'error');
        await untilWaiting(handle);
        expect((await signalV9(handle, resumeSignal)).accepted).toBe(true);
      },
    );
    expect(result.finalStatus).toBe('completed');
    expect(c.executed.filter((seat) => seat === TYPE)).toHaveLength(1);
    expect(c.executed.filter((seat) => seat === 'release_planner')).toHaveLength(2);
    const decision = [{ activityType: TYPE, recordId: c.records.get(TYPE)?.at(0) }];
    expect(c.sources.get('release_planner')).toEqual([decision, decision]);
  });

  it('a redo from the planner keeps the decision; one from the detailed design makes it again', async () => {
    const kept = await run(
      'redo-planner',
      { depth: 'full', level: 1, panel: false, fails: { td_build: 1 } },
      crInput(),
      async (handle) => {
        await until(handle, (state) => state.park?.kind === 'error');
        await untilWaiting(handle);
        await signalV9(handle, redoFromStepSignal, { stepIndex: 7, phaseId: null });
      },
    );
    expect(kept.result.finalStatus).toBe('completed');
    expect(kept.c.executed.filter((seat) => seat === TYPE)).toHaveLength(1);
    expect(kept.c.executed.filter((seat) => seat === 'release_planner')).toHaveLength(2);
    const keptDecision = [{ activityType: TYPE, recordId: kept.c.records.get(TYPE)?.at(0) }];
    expect(kept.c.sources.get('release_planner')).toEqual([keptDecision, keptDecision]);

    const remade = await run(
      'redo-detail',
      { depth: 'full', level: 1, panel: false, fails: { td_build: 1 } },
      crInput(),
      async (handle) => {
        await until(handle, (state) => state.park?.kind === 'error');
        await untilWaiting(handle);
        await signalV9(handle, redoFromStepSignal, { stepIndex: 4, phaseId: null });
      },
    );
    expect(remade.result.finalStatus).toBe('completed');
    expect(remade.c.executed.filter((seat) => seat === 'detailed_design')).toHaveLength(2);
    expect(remade.c.executed.filter((seat) => seat === TYPE)).toHaveLength(2);
    const decisions = remade.c.records.get(TYPE) ?? [];
    expect(new Set(decisions).size).toBe(2);
    expect(remade.c.sources.get('release_planner')).toEqual(
      decisions.map((recordId) => [{ activityType: TYPE, recordId }]),
    );
    expect(remade.c.executed.lastIndexOf(TYPE)).toBeGreaterThan(
      remade.c.executed.lastIndexOf('td_detail_reviewer'),
    );
    expect(remade.c.executed.lastIndexOf('release_planner')).toBeGreaterThan(
      remade.c.executed.lastIndexOf(TYPE),
    );
  }, 60_000);

  it('full with a stop after detailed_design: stops in front of the test determination', async () => {
    let stopped: CrProgressState | null = null;
    const { result, c } = await run(
      'stop',
      { depth: 'full', level: 1, panel: false },
      crInput(true),
      async (handle, ran) => {
        stopped = await until(handle, (state) => state.park?.kind === 'stop_point');
        expect(ran.executed).not.toContain(TYPE);
        const state = await stateOf(handle);
        await signalV9(handle, releaseStopSignal, { epoch: state.control.stop.epoch });
      },
    );
    const at = stopped as CrProgressState | null;
    if (at === null) throw new Error('never stopped');
    expect(at.position.crStepIndex).toBe(6);
    expect(at.control.stop.at).toBe('cr/act-6');
    expect(result.finalStatus).toBe('completed');
    expect(c.executed.slice(5)).toEqual([TYPE, 'release_planner', 'td_plan_reviewer', 'td_build']);
  });
});
