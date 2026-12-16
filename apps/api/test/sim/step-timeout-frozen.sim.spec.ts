import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';
// A change request's agent steps run on the timeouts it started with
// (_plans/settings-registry/step-execution-limits.md, 2.1 and 2.7), under @temporalio/testing
// against the REAL CR workflow — the proxy options are workflow code, so only a sim shows what
// Temporal schedules. Each activity reads its own attempt's timeouts back through
// `Context.current().info`, the way `execute-activity.ts` sees them. One definition covers every
// path that schedules an agent: a plain activity step, a review gate's one reviewer
// (`design_review_l2` — a review runs one reviewer, and no type is panel-capable since
// obligation-list-review-and-scoped-revision 5.2, so the panel-member proxy has no path here), and
// the phases step running one phase's step inline.
//
//   - a snapshot with a 3-hour step timeout and a 3-minute heartbeat timeout: the agent step is
//     scheduled with both;
//   - the same values reach the gate's reviewer and the inline phase step;
//   - a run with no snapshot (a CR started before the freeze existed) is scheduled with the code
//     defaults, 2 hours and 90 seconds.
//
// And a live timeout read at launch reaches the scheduled activity
// (_plans/settings-registry/step-execution-limits.md, 2.7, the intake and run-analysis cases):
// the REAL launcher starts the REAL workflow from the worker's bundle on Temporal's local test
// server, its getter standing in for the settings, and the activity reads the attempt's own
// timeouts off `Context.current().info`. A launcher with no getter gives today's literals — the
// declarations' defaults, 45 minutes / 60 minutes and 90 seconds. The activities are mocks: what
// is under test is how the timeouts travel, not what the runs do.

import { fileURLToPath } from 'node:url';

import { Context } from '@temporalio/activity';
import type { Connection } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type {
  HeadlessIntakeInput,
  HeadlessIntakeResult,
} from '../../src/change-requests/core/cr-intake/headless-run.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  type HeadlessIntakeTimeouts,
  headlessIntakeWorkflowId,
  TemporalHeadlessIntakeLauncher,
} from '../../src/change-requests/infrastructure/temporal/cr-intake/TemporalHeadlessIntakeLauncher.js';
import {
  type CrWorkflowResult,
  crWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import type {
  crIntakeHeadlessWorkflow,
  runAnalysisWorkflow,
} from '../../src/change-requests/infrastructure/temporal/workflows/index.js';
import type { FrozenSettings } from '../../src/platform/core/domain/settings/frozen.js';
import {
  AGENT_STEP_HEARTBEAT_TIMEOUT_MS,
  AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS,
} from '../../src/platform/core/domain/settings/workflow.js';
import {
  type AnalysisTimeouts,
  analysisWorkflowId,
  TemporalAnalysisLauncher,
} from '../../src/run-insights/infrastructure/temporal/run-analysis/TemporalAnalysisLauncher.js';

// The intake launcher asks the system's readiness first; here the system is up.
vi.mock('../../src/platform/core/health/guard.js', () => ({
  refuseIfSystemDown: () => Promise.resolve(),
}));

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

const CR_ID = 'st-cr';

const SCOPE: ScopeContext = {
  changeRequestId: CR_ID,
  repositoryId: 'st-repo',
  repositoryName: 'st-repo-name',
  projectId: 'st-project',
  projectName: 'st-project-name',
  productId: 'st-product',
  productName: 'st-product-name',
  customerId: 'st-customer',
  customerName: 'st-customer-name',
  clientId: 'st-client',
  clientName: 'st-client-name',
};

const AGENT = 'st_agent';
const REVIEWER = 'design_review_l2';
const PHASE_STEP = 'st_phase_step';
const PHASE_ID = 'phase-1';

// The overrides a change request froze at its start — not either default.
const THREE_HOURS = 10_800_000;
const THREE_MINUTES = 180_000;
const SNAPSHOT: FrozenSettings = {
  [AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS.key]: THREE_HOURS,
  [AGENT_STEP_HEARTBEAT_TIMEOUT_MS.key]: THREE_MINUTES,
};

function definition(kind: 'cr' | 'phase', steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: `st-${kind}`,
    name: `st-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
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

// The agent step, a gate with one reviewer, then the phases.
function crInput(settings?: FrozenSettings): CrWorkflowInput {
  return {
    changeRequestId: CR_ID,
    correlationId: 'corr-st',
    definition: definition('cr', [
      activityStep(0, AGENT),
      {
        id: 'gate-1',
        stepIndex: 1,
        nextStepIndex: null,
        kind: 'gate_cycle',
        activityType: null,
        config: {
          producerActivityType: AGENT,
          validatorActivityTypes: [REVIEWER],
          validatorRoles: fixtureValidatorRoles([REVIEWER]),
          maxCycles: 1,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          onExhausted: 'block',
        },
      },
      activityStep(2, 'release_planner'),
      {
        id: 'phases',
        stepIndex: 3,
        nextStepIndex: null,
        kind: 'child_workflow',
        activityType: null,
        config: { workflowKind: 'phase', iterateOver: 'phases' },
      },
    ]),
    phaseDefinition: definition('phase', [activityStep(0, PHASE_STEP)]),
    scopeContext: SCOPE,
    ...(settings !== undefined && { settings }),
  };
}

// One scheduled agent activity: which seat it ran for, and the timeouts its attempt carries.
interface Scheduled {
  readonly seat: string;
  readonly startToCloseTimeoutMs: number;
  readonly heartbeatTimeoutMs: number | undefined;
}

// `<activityType>` for a plain run, `<activityType>@<phaseId>` inside a phase.
function seatOf(input: ExecuteActivityFnInput): string {
  return input.phaseId === undefined
    ? input.activityType
    : `${input.activityType}@${input.phaseId}`;
}

// The one scheduled activity for this seat; a seat that never ran fails the case by name.
function seat(scheduled: Scheduled[], name: string): Scheduled {
  const found = scheduled.find((s) => s.seat === name);
  if (found === undefined) {
    throw new Error(`${name} was never scheduled: ${scheduled.map((s) => s.seat).join(', ')}`);
  }
  return found;
}

const APPROVED = {
  status: 'success',
  outputData: { decision: 'approved', payload: { verdict: 'approve' } },
  artifacts: [],
};

function makeActivities(scheduled: Scheduled[]) {
  return {
    executeActivityFn: (input: ExecuteActivityFnInput): Promise<unknown> => {
      const { info } = Context.current();
      scheduled.push({
        seat: seatOf(input),
        startToCloseTimeoutMs: info.startToCloseTimeoutMs,
        heartbeatTimeoutMs: info.heartbeatTimeoutMs,
      });
      const activityRecordId = `rec-${String(scheduled.length)}`;
      if (input.activityType === 'release_planner')
        return Promise.resolve({
          activityRecordId,
          result: {
            status: 'success',
            outputData: { phases: [{ number: 1, name: 'P1', description: null }] },
            artifacts: [],
          },
        });
      if (input.activityType === REVIEWER) {
        return Promise.resolve({ activityRecordId, result: APPROVED });
      }
      return Promise.resolve({
        activityRecordId,
        result: { status: 'success', outputData: { shape: 'raw', summary: 'ok' }, artifacts: [] },
      });
    },
    resolvePanelsFn: (input: { activityTypes: string[] }) =>
      Promise.resolve(
        Object.fromEntries(input.activityTypes.map((type) => [type, { kind: 'single' }])),
      ),
    synthesizePhasesFn: () =>
      Promise.resolve([
        {
          id: PHASE_ID,
          changeRequestId: CR_ID,
          phaseNumber: 1,
          phaseName: 'P1',
          status: 'pending',
          description: null,
          commitSha: null,
        },
      ]),
    publishEventFn: () => Promise.resolve(),
    setCrStatusFn: (input: { status: string }) =>
      Promise.resolve({ changed: true, fromStatus: 'design', toStatus: input.status }),
    transitionPhaseStateFn: () => Promise.resolve({ changed: true }),
    cleanupCrWorktreeFn: () => Promise.resolve(),
    cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
    prepareRedoFn: () => Promise.resolve({}),
  };
}

describe('crWorkflow schedules its agent steps on the frozen step timeouts (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function run(
    input: CrWorkflowInput,
  ): Promise<{ result: CrWorkflowResult; scheduled: Scheduled[] }> {
    const scheduled: Scheduled[] = [];
    const env = await TestWorkflowEnvironment.createLocal();
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'st-sim',
        workflowBundle: bundle,
        activities: makeActivities(scheduled),
      });
      const result = await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          args: [input],
          workflowId: `cr-${CR_ID}`,
          taskQueue: 'st-sim',
        });
        return await handle.result();
      });
      return { result, scheduled };
    } finally {
      await env.teardown();
    }
  }

  it('a snapshot with a 3-hour step and a 3-minute heartbeat schedules the agent step with both', async () => {
    const { result, scheduled } = await run(crInput(SNAPSHOT));
    expect(result.finalStatus).toBe('completed');
    expect(seat(scheduled, AGENT)).toEqual({
      seat: AGENT,
      startToCloseTimeoutMs: THREE_HOURS,
      heartbeatTimeoutMs: THREE_MINUTES,
    });
  }, 120_000);

  it('the same values reach the gate reviewer and an inline phase step', async () => {
    const { result, scheduled } = await run(crInput(SNAPSHOT));
    expect(result.finalStatus).toBe('completed');
    for (const name of [REVIEWER, `${PHASE_STEP}@${PHASE_ID}`]) {
      expect(seat(scheduled, name)).toEqual({
        seat: name,
        startToCloseTimeoutMs: THREE_HOURS,
        heartbeatTimeoutMs: THREE_MINUTES,
      });
    }
    // Nothing that runs an agent is left on another budget.
    expect(
      scheduled.filter(
        (s) => s.startToCloseTimeoutMs !== THREE_HOURS || s.heartbeatTimeoutMs !== THREE_MINUTES,
      ),
    ).toEqual([]);
  }, 120_000);

  it('a run with no snapshot schedules the 2-hour / 90-second code defaults', async () => {
    const { result, scheduled } = await run(crInput());
    expect(result.finalStatus).toBe('completed');
    expect(AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS.default).toBe(7_200_000);
    expect(AGENT_STEP_HEARTBEAT_TIMEOUT_MS.default).toBe(90_000);
    for (const name of [AGENT, REVIEWER, `${PHASE_STEP}@${PHASE_ID}`]) {
      expect(seat(scheduled, name)).toEqual({
        seat: name,
        startToCloseTimeoutMs: 7_200_000,
        heartbeatTimeoutMs: 90_000,
      });
    }
  }, 120_000);
});

const TASK_QUEUE = 'step-timeout-launchers-sim';

// Non-default on purpose: 3 hours / 3 minutes, which no declaration defaults to.
const OVERRIDDEN = { startToCloseTimeoutMs: 10_800_000, heartbeatTimeoutMs: 180_000 };

interface Seen {
  startToCloseTimeoutMs: number;
  heartbeatTimeoutMs: number | undefined;
}

// What the scheduled attempt was given, as the activity sees it.
function seenByActivity(): Seen {
  const { startToCloseTimeoutMs, heartbeatTimeoutMs } = Context.current().info;
  return { startToCloseTimeoutMs, heartbeatTimeoutMs };
}

describe('a live timeout read at launch reaches the scheduled activity (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  let env: TestWorkflowEnvironment;
  const seen = new Map<string, Seen>();
  const intakeInputs = new Map<string, HeadlessIntakeInput>();
  const analysisInputs = new Map<string, unknown>();

  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
    env = await TestWorkflowEnvironment.createLocal();
  }, 120_000);

  afterAll(async () => {
    await env.teardown();
  });

  async function withWorker<T>(run: () => Promise<T>): Promise<T> {
    const worker = await createV9Worker({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUE,
      workflowBundle: bundle,
      activities: {
        runHeadlessIntakeFn: (input: HeadlessIntakeInput): Promise<HeadlessIntakeResult> => {
          seen.set(input.intakeId, seenByActivity());
          intakeInputs.set(input.intakeId, input);
          return Promise.resolve({ status: 'submitted' });
        },
        runModelAnalysisFn: (input: { analysisId: string }): Promise<string> => {
          seen.set(input.analysisId, seenByActivity());
          analysisInputs.set(input.analysisId, input);
          return Promise.resolve('answered');
        },
        failModelAnalysisFn: (): Promise<void> => Promise.resolve(),
      },
    });
    return await worker.runUntil(run);
  }

  // @temporalio/testing carries its own copy of the client: the same Connection at runtime.
  function connection(): Connection {
    return env.connection as unknown as Connection;
  }

  function intakeLauncher(timeouts?: HeadlessIntakeTimeouts): TemporalHeadlessIntakeLauncher {
    return new TemporalHeadlessIntakeLauncher(connection(), {
      namespace: env.namespace ?? 'default',
      taskQueue: TASK_QUEUE,
      version: 'sim',
      ...(timeouts === undefined ? {} : { timeouts: () => Promise.resolve(timeouts) }),
    });
  }

  function analysisLauncher(timeouts?: AnalysisTimeouts): TemporalAnalysisLauncher {
    return new TemporalAnalysisLauncher(connection(), {
      namespace: env.namespace ?? 'default',
      taskQueue: TASK_QUEUE,
      ...(timeouts === undefined ? {} : { timeouts: () => Promise.resolve(timeouts) }),
    });
  }

  async function launchIntake(intakeId: string, timeouts?: HeadlessIntakeTimeouts): Promise<void> {
    const result = await withWorker(async () => {
      await intakeLauncher(timeouts).launch({ intakeId, agentId: 'agent-null' });
      return await env.client.workflow
        .getHandle<typeof crIntakeHeadlessWorkflow>(headlessIntakeWorkflowId(intakeId))
        .result();
    });
    expect(result).toEqual({ status: 'submitted' });
  }

  async function launchAnalysis(analysisId: string, timeouts?: AnalysisTimeouts): Promise<void> {
    const result = await withWorker(async () => {
      await analysisLauncher(timeouts).launch(analysisId);
      return await env.client.workflow
        .getHandle<typeof runAnalysisWorkflow>(analysisWorkflowId(analysisId))
        .result();
    });
    expect(result).toBe('answered');
  }

  it('intake: the getter’s 3 hours / 3 minutes are the attempt’s timeouts', async () => {
    await launchIntake('intake-overridden', OVERRIDDEN);
    expect(seen.get('intake-overridden')).toEqual(OVERRIDDEN);
  }, 60_000);

  it('intake: with no timeouts on the input the attempt gets 45 minutes / 90 seconds', async () => {
    await launchIntake('intake-default');
    expect(intakeInputs.get('intake-default')).not.toHaveProperty('startToCloseTimeoutMs');
    expect(seen.get('intake-default')).toEqual({
      startToCloseTimeoutMs: 2_700_000,
      heartbeatTimeoutMs: 90_000,
    });
  }, 60_000);

  it('run analysis: the getter’s 3 hours / 3 minutes are the attempt’s timeouts', async () => {
    await launchAnalysis('an-overridden', OVERRIDDEN);
    expect(seen.get('an-overridden')).toEqual(OVERRIDDEN);
    // The timeouts are the workflow's: the activity is handed the analysis id alone.
    expect(analysisInputs.get('an-overridden')).toStrictEqual({ analysisId: 'an-overridden' });
  }, 60_000);

  it('run analysis: with no timeouts on the input the attempt gets 60 minutes / 90 seconds', async () => {
    await launchAnalysis('an-default');
    expect(seen.get('an-default')).toEqual({
      startToCloseTimeoutMs: 3_600_000,
      heartbeatTimeoutMs: 90_000,
    });
  }, 60_000);
});
