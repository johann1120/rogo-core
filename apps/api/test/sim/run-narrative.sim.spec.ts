// One run's story on both channels (_plans/run-logging/run-logging-and-error-handling.md 18.3).
//
// A change request runs a scripted two-step pipeline through the REAL `crWorkflow` (local
// Temporal test server) and the REAL activity set (`createActivities` over the in-memory fakes,
// the real `ActivityExecutor` over a stub Prisma, a scripted agent), on a worker with the
// interceptors `TemporalWorkerBootstrap` installs. The Temporal runtime logger writes through the
// base logger as `worker.ts` installs it, and the base logger's stream is captured — so the
// workflow's `wf.log` sink lines and every activity-side pino line land in one ordered list, each
// with what the mixin wrote from its frame.
//
// Asserted: every line inside the run — every `wf.log` line of the CR's workflow, every line an
// activity attempt wrote — carries the CR's `changeRequestId` (a line that does not is named);
// and the run's info lines name its steps in order: `step.entered` / `step.finished` per step,
// then `workflow.finished`.
//
// The sim project runs each file in its own process, so this file's runtime-logger install is the
// first.

import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import pino from 'pino';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AgentResult } from '../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import {
  applyProgressOps,
  type ProgressOp,
} from '../../src/change-requests/core/domain/cr-store/progress-ops.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import type { CrProjectionWrite } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { createDraftState } from '../../src/change-requests/core/state/index.js';
import { createActivities } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { getLogger } from '../../src/logger.js';
import type { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { failureLogWorkerInterceptors } from '../../src/shared/infrastructure/temporal/failureLogInterceptor.js';
import { installTemporalRuntimeLogger } from '../../src/shared/infrastructure/temporal/temporal-runtime-logger.js';
import {
  type WorkerPorts,
  workerPortsFromRegistry,
} from '../../src/shared/infrastructure/temporal/worker-ports.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { executorOver } from '../_helpers/executor-over.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../integration/_setup.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
const lines: Line[] = [];
let original: unknown;
let level: string;

let env: TestWorkflowEnvironment;
let harness: TestHarness;

beforeAll(async () => {
  // As `worker.ts` installs it: the runtime's lines go through the base logger.
  expect(installTemporalRuntimeLogger()).toBe(true);
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'trace';
  base[pino.symbols.streamSym] = {
    write: (chunk: string) => {
      lines.push(JSON.parse(chunk) as Line);
    },
  };
  env = await TestWorkflowEnvironment.createLocal();
  harness = buildTestApp();
});

afterAll(async () => {
  await env.teardown();
  base[pino.symbols.streamSym] = original;
  logger.level = level;
  resetAllPorts();
});

// The activity record rows the executor reads back from its writes.
const row = (id: string) => ({ id, attemptNumber: 1 });

function stubPrisma(): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: { id: string } }) => Promise.resolve(row(args.data.id)),
      upsert: (args: { where: { id: string } }) => Promise.resolve(row(args.where.id)),
      update: (args: { where: { id: string } }) => Promise.resolve(row(args.where.id)),
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve([]),
    },
  } as unknown as PrismaClient;
}

// A projection store that takes every write: the workflow's sequence is the subject here, not the
// projection's authorization (its own specs hold that).
// The checkpoints as the store would apply them, by change request (one-cr-store 8.3).
const held = new Map<string, CrProgressState>();
const acceptAll = {
  applyChanges: (
    crId: string,
    _fence: unknown,
    changes: readonly { kind: string; ops?: ProgressOp[] }[],
  ) => {
    let state: CrProgressState = held.get(crId) ?? createDraftState({ crId });
    for (const change of changes)
      state = applyProgressOps(state, change.ops ?? []) as CrProgressState;
    held.set(crId, state);
    const view = { progress: { state, updatedAt: new Date().toISOString() } };
    return Promise.resolve({
      outcome: 'applied' as const,
      applied: {
        view,
        generation: state.generation,
        version: 1,
        outcome: 'applied' as const,
        appliedAt: 1,
      },
      title: 'narrative',
      events: [],
    });
  },
  project: (state: CrProgressState): Promise<CrProjectionWrite> =>
    Promise.resolve({
      title: 'narrative',
      outcome: 'applied',
      projection: {
        state,
        generation: state.generation,
        seq: state.seq,
        updatedAt: new Date().toISOString(),
      },
    }),
};

const SUCCESS: AgentResult = {
  status: 'success',
  outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
  artifacts: [],
};

// The run's own lines: its workflow's (`wf.log`, and the SDK's lines about its workflow and
// activities, which name its `workflowId`) and every line our code wrote — inside one of its
// activity attempts, the only code that runs here. The worker's own lines ("Worker state
// changed", "Got activity task" before a task is known) name no workflow and belong to no run;
// audit lines carry no frame by design (run-context.spec.ts).
//
// The runtime logger's lines reach pino on the runtime's flush, after the activity lines around
// them, so order is asserted within the workflow's lines only.
function insideRun(line: Line, workflowId: string): boolean {
  if (line['workflowId'] === workflowId) return true;
  if (line['sdkComponent'] === undefined) return line['kind'] !== 'audit';
  return false;
}

it('every line of a scripted run carries its CR id, and its info lines tell the steps in order', async () => {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
    'tester',
  );
  const changeRequestId = cr.id;
  const workflowId = workflowIdFor(changeRequestId);
  (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
    execute: () => {
      // An adapter's logger taken at wiring, outside any frame: the mixin gives it the run's ids.
      getLogger().child({ component: 'scripted-agent' }).info('scripted.agent.ran');
      return Promise.resolve(SUCCESS);
    },
  }));

  // The registry's ports are getters, read when an activity uses one (a spread would read every
  // one, the unwired preview ports too); two are laid over them.
  const ports: WorkerPorts = Object.create(workerPortsFromRegistry(), {
    crProjection: { value: acceptAll },
    executor: {
      value: executorOver(new FakeEventPublisher(harness.store), stubPrisma()),
    },
  }) as WorkerPorts;
  const workflowBundle = await bundleV9WorkflowCode({
    workflowsPath: fileURLToPath(
      new URL(
        '../../src/change-requests/infrastructure/temporal/workflows/index.ts',
        import.meta.url,
      ),
    ),
  });
  const worker = await createV9Worker({
    connection: env.nativeConnection,
    taskQueue: 'run-narrative',
    workflowBundle,
    activities: createActivities(ports),
    interceptors: { activity: failureLogWorkerInterceptors().activity },
  });

  const step = (activityType: string, stepIndex: number, nextStepIndex: number | null) => ({
    id: activityType,
    stepIndex,
    nextStepIndex,
    kind: 'activity' as const,
    activityType,
    config: { statusOnEntry: stepIndex === 0 ? ('design' as const) : ('planning' as const) },
  });
  const definition = {
    id: 'd',
    name: 'narrative',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [step('solution_architect', 0, 1), step('release_planner', 1, null)],
  };
  const input: CrWorkflowInput = {
    changeRequestId,
    correlationId: 'corr-run-narrative',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId,
      repositoryId: TEST_IDS.repositoryId,
      repositoryName: 'r',
      projectId: TEST_IDS.projectId,
      projectName: 'p',
      productId: TEST_IDS.productId,
      productName: 'p',
      customerId: TEST_IDS.customerId,
      customerName: 'c',
      clientId: TEST_IDS.clientId,
      clientName: 'c',
    },
  };

  const from = lines.length;
  await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(crWorkflow, {
      workflowId,
      taskQueue: 'run-narrative',
      args: [input],
    });
    expect((await handle.result()).finalStatus).toBe('completed');
  });
  const run = lines.slice(from).filter((line) => insideRun(line, workflowId));

  // Both channels are there: the workflow's sink lines and the activities' own.
  expect(run.some((line) => line['sdkComponent'] === 'workflow')).toBe(true);
  expect(run.some((line) => line['msg'] === 'scripted.agent.ran')).toBe(true);
  expect(run.some((line) => String(line['msg']).startsWith('executor.'))).toBe(true);
  expect(run.some((line) => line['msg'] === 'cr.state.projected')).toBe(true);

  // Every line inside the run carries the CR's id; any that does not is named.
  const missing = run
    .filter((line) => line['changeRequestId'] !== changeRequestId)
    .map(
      (line) =>
        `${String(line['level'])} ${String(line['msg'])} (${String(line['changeRequestId'])})`,
    );
  expect(missing, 'lines inside the run without its changeRequestId').toEqual([]);

  // The agent's lines carry the step's ids from the executor's frame too.
  const agentLines = run.filter((line) => line['msg'] === 'scripted.agent.ran');
  expect(agentLines.map((line) => line['stepActivityType'])).toEqual([
    'base_verification',
    'solution_architect',
    'release_planner',
  ]);
  for (const line of agentLines)
    expect(line).toMatchObject({
      activityRecordId: expect.any(String),
      stepAttempt: 1,
      component: 'scripted-agent',
    });

  // The info lines name the steps in order.
  const STORY = new Set(['step.entered', 'step.finished', 'workflow.finished']);
  const story = run.filter((line) => line['level'] === 'info' && STORY.has(String(line['msg'])));
  expect(story.map((line) => [line['msg'], line['stepKey'] ?? null])).toEqual([
    ['step.entered', 'cr/solution_architect'],
    ['step.finished', 'cr/solution_architect'],
    ['step.entered', 'cr/release_planner'],
    ['step.finished', 'cr/release_planner'],
    ['workflow.finished', null],
  ]);
  expect(story.at(-1)).toMatchObject({ finalStatus: 'completed' });
});
