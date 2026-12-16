import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { PhaseRow, WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import { PhaseSynthesizer } from '../../src/change-requests/core/pipeline/PhaseSynthesizer.js';
import { blockingRedo } from '../../src/change-requests/core/pipeline/redo/applied.js';
import { completeConflictedRedo } from '../../src/change-requests/core/pipeline/redo/prepare-redo.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerRunHistory,
  resetRunHistory,
} from '../../src/change-requests/core/ports/RunHistory.port.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { makePrepareRedoFn } from '../../src/change-requests/infrastructure/temporal/activities/prepare-redo.js';
import { makeTransitionPhaseStateFn } from '../../src/change-requests/infrastructure/temporal/activities/transition-phase-state.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePlanFileStore } from '../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { TestRedoRequests } from '../_helpers/store-records.js';
import { storeRuns } from '../_helpers/store-runs.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

function activity(id: string, stepIndex: number): WorkflowStepRow {
  return { id, stepIndex, kind: 'activity', activityType: id, nextStepIndex: null, config: {} };
}
function input(): CrWorkflowInput {
  const definition = {
    id: 'redo-lifecycle',
    name: 'redo-lifecycle',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [
      activity('release_planner', 0),
      {
        id: 'implementation',
        stepIndex: 1,
        kind: 'child_workflow' as const,
        activityType: null,
        nextStepIndex: null,
        config: { workflowKind: 'phase' as const },
      },
      activity('cr_reviewer', 2),
    ],
  };
  return {
    changeRequestId: 'redo-lifecycle',
    correlationId: 'redo-lifecycle',
    definition,
    phaseDefinition: {
      ...definition,
      kind: 'phase',
      steps: [activity('phase_planner', 0), activity('developer', 1)],
    },
    scopeContext: {
      changeRequestId: 'redo-lifecycle',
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
}
async function settled(
  handle: Handle,
  states: CrProgressState[],
  predicate: (state: CrProgressState) => boolean,
): Promise<CrProgressState> {
  const until = Date.now() + 15_000;
  for (;;) {
    const { state } = await handle.query<{ state: CrProgressState }>('getState');
    if (predicate(state) && state.seq === states.at(-1)?.seq) return state;
    if (state.lifecycle.kind === 'terminal' || Date.now() > until)
      throw new Error(`redo did not reach its declared park: ${JSON.stringify(state)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function expectPhaseOwnership(
  target: string,
  before: CrProgressState,
  blocked: CrProgressState,
  live: PhaseRow[],
  store: InMemoryStore,
) {
  const oldIds = before.phases.map((phase) => phase.id);
  expect(blocked.phases.map((phase) => phase.id)).toEqual(live.map((phase) => phase.id));
  if (target === 'implementation') {
    expect(live.some((phase) => oldIds.includes(phase.id))).toBe(false);
    expect(oldIds.every((id) => store.supersededPhases.has(id))).toBe(true);
    return;
  }
  expect(live.map((phase) => phase.id)).toEqual(oldIds);
  expect(live.map((phase) => phase.status)).toEqual(
    target === 'later-phase' ? ['completed', 'in_progress'] : ['in_progress', 'pending'],
  );
  if (target !== 'later-phase') return;
  expect(blocked.phases[0]).toEqual(before.phases[0]);
  for (const [key, step] of Object.entries(before.steps))
    if (key.startsWith(`phase:${oldIds[0] ?? ''}/`))
      expect(new Map(Object.entries(blocked.steps)).get(key)).toEqual(step);
}

describe('operator redo synchronizes the exact persisted phase generation (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it.each([
    'implementation',
    'phase',
    'later-phase',
  ] as const)('a conflicted %s redo parks before work, then resumes with legal phase transitions', async (target) => {
    const env = await TestWorkflowEnvironment.createLocal();
    const store = createInMemoryStore();
    const requests = new TestRedoRequests(store);
    const phases = storeRuns({ memory: store }).phases;
    const git = new FakeGitService(store);
    const states: CrProgressState[] = [];
    const calls: ExecuteActivityFnInput[] = [];
    const PLANNER_OUTPUT = { phases: [{ name: 'One' }, { name: 'Two' }] };
    const workflowInput = input();
    const definition = { cr: workflowInput.definition, phase: workflowInput.phaseDefinition };
    const frozen = { ...definition, hash: hashDefinitions(definition) };
    const crChanges = { bump: () => Promise.resolve(1) };
    registerCrChangeNotifier(crChanges);
    registerPhaseService(phases);
    // No run opened: the phases are made with no run (activity-data-model 3.3).
    registerRunHistory(storeRuns().history);
    const changeRequests = {
      findById: () =>
        Promise.resolve({
          id: workflowInput.changeRequestId,
          repositoryId: 'repo',
          crNumber: 1,
          slug: 'redo',
          title: 'Redo',
          description: null,
          status: 'final_review',
          kind: null,
          targetBranch: 'main',
          autoMerge: false,
          featureBranchName: 'redo',
          worktreePath: '/fake',
          prUrl: null,
          createdBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          revision: 0,
        }),
      readDefinition: () => Promise.resolve(frozen),
      recordBaseSha: () => Promise.resolve(),
    };
    const preparePorts = {
      redoRequests: requests,
      sessionAnchors: { clearSteps: () => Promise.resolve(0) },
      runInterventions: { clearSteps: () => Promise.resolve() },
      git,
      phases,
      changeRequests,
      repositories: { findById: () => Promise.resolve(null) },
      activityRecords: { listForChangeRequest: () => Promise.resolve([]) },
      crChanges,
      crDocuments: { capture: () => Promise.resolve() },
    };
    const transition = makeTransitionPhaseStateFn({
      phases,
      changeRequests,
      git,
      planFileStore: new FakePlanFileStore(),
    });
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: 'redo-phase-lifecycle',
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
            store.crProjections.set(state.crId, {
              state: structuredClone(state),
              generation: state.generation,
              seq: state.seq,
              updatedAt: new Date().toISOString(),
            });
          },
          executeActivityFn: async (call: ExecuteActivityFnInput) => {
            calls.push(call);
            if (blockingRedo(await requests.list(call.changeRequestId)))
              throw ApplicationFailure.nonRetryable(
                'Update from main conflicted in src/index.ts',
                'BaseConflictError',
              );
            return {
              activityRecordId: call.recordId ?? 'unallocated',
              result:
                call.activityType === 'cr_reviewer'
                  ? {
                      status: 'waiting',
                      outputData: null,
                      artifacts: [],
                      waiting: {
                        ticketId: `review-${String(calls.length)}`,
                        slot: {
                          changeRequestId: call.changeRequestId,
                          phaseId: null,
                          activityType: call.activityType,
                          stepKey: call.stepId,
                        },
                      },
                    }
                  : {
                      status: 'success',
                      outputData:
                        call.activityType === 'release_planner'
                          ? PLANNER_OUTPUT
                          : { summary: 'done' },
                      artifacts: [],
                    },
            };
          },
          // The planner's output by its record id, as the real activity loads it.
          synthesizePhasesFn: ({
            changeRequestId,
            producer,
          }: {
            changeRequestId: string;
            producer: { activityRecordId: string };
          }) => {
            const planner = calls.find(
              (call) =>
                call.recordId === producer.activityRecordId &&
                call.activityType === 'release_planner',
            );
            if (planner === undefined)
              throw new Error(`no release_planner record ${producer.activityRecordId}`);
            return new PhaseSynthesizer().synthesize(changeRequestId, PLANNER_OUTPUT);
          },
          transitionPhaseStateFn: transition,
          prepareRedoFn: makePrepareRedoFn(preparePorts),
          publishEventFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
        },
      });
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          workflowId: 'cr-redo-lifecycle',
          taskQueue: 'redo-phase-lifecycle',
          args: [workflowInput],
        });
        const before = await settled(
          handle,
          states,
          (state) => state.park?.kind === 'verdict_wait',
        );
        const oldIds = before.phases.map((phase) => phase.id);
        expect((await phases.findByCrId(before.crId)).map((phase) => phase.status)).toEqual([
          'completed',
          'completed',
        ]);
        const phaseNumber = target === 'later-phase' ? 2 : 1;
        const selectedPhase = oldIds.at(phaseNumber - 1) ?? null;
        const phaseId = target === 'implementation' ? null : selectedPhase;
        const request = await requests.create({
          changeRequestId: before.crId,
          stepIndex: 1,
          phaseId,
          stepKey:
            target === 'implementation'
              ? 'implementation--'
              : `phase-${String(phaseNumber)}--developer--`,
          label: 'Redo',
          instructions: null,
          updateBase: true,
          replaces: {},
          requestedBy: 'operator',
        });
        await requests.stamp(request.id, {
          outcome: 'update_conflicted',
          conflict: ['src/index.ts'],
        });
        const redo = await signalV9(handle, 'redoFromStep', {
          stepIndex: 1,
          phaseId,
          requestId: request.id,
        });
        expect(redo.accepted).toBe(true);
        const blocked = await settled(
          handle,
          states,
          (state) => state.park?.cause.code === 'base_conflict',
        );
        expect(blocked.lifecycle.kind).toBe('active');
        const live = await phases.findByCrId(before.crId);
        expectPhaseOwnership(target, before, blocked, live, store);
        const prepared = await requests.findById(request.id);
        if (prepared === null) throw new Error('redo request missing');
        expect(prepared.phasesSupersededAt).toBeInstanceOf(Date);
        await completeConflictedRedo(
          prepared,
          { baseAfter: 'merged', phasesRerun: false },
          {
            requests,
            phases,
            changeRequests,
            crChanges,
          },
        );
        expect((await phases.findByCrId(before.crId)).map((phase) => phase.id)).toEqual(
          live.map((phase) => phase.id),
        );
        expect((await signalV9(handle, 'resume')).accepted).toBe(true);
        const after = await settled(
          handle,
          states,
          (state) => state.park?.kind === 'verdict_wait' && state.park.id !== before.park?.id,
        );
        expect(after.phases.every((phase) => phase.status === 'completed')).toBe(true);
        expect(
          (await phases.findByCrId(before.crId)).every((phase) => phase.status === 'completed'),
        ).toBe(true);
        expect(calls.filter((call) => call.activityType === 'release_planner')).toHaveLength(1);
        await handle.cancel();
        await handle.result();
        const history = await handle.fetchHistory();
        await Worker.runReplayHistory({ workflowBundle: bundle }, history, handle.workflowId);
        const dir = process.env['ROGO_REDO_PHASE_CAPTURE_DIR'];
        if (dir !== undefined) {
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit isolated runner-owned capture directory.
          await mkdir(dir, { recursive: true });
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed scenario filename below the explicit capture directory.
          await writeFile(
            path.join(dir, `redo-${target}-phase-lifecycle.json`),
            encodeHistoryFixture(history, { workflowId: handle.workflowId }).text,
          );
        }
      });
    } finally {
      resetPhaseService();
      resetRunHistory();
      resetCrChangeNotifier();
      await env.teardown();
    }
  }, 60_000);
});
