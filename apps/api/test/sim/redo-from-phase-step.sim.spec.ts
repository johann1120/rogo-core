// A redo from a step inside a phase (_plans/one-redo-always-available.md 2.2), on the real v9
// workflow in a local Temporal dev server: a change request runs through both its phases to its
// final review; its run is terminated; the next generation starts from the seed `redoFrom` builds
// for `phase:<phase 1>/developer` (`clearFor`'s `recover_restart`) with the phase rows that suffix
// clears reset (`applyRedoEffects`, as `prepareRedo` does). With no workflow change, the new run
// resumes in phase 1 at its developer — the release planner and phase 1's planner are not run
// again — then runs phase 2 again and reaches the final review.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import {
  GENERATION_MEMO_KEY,
  RESTART_OF_MEMO_KEY,
} from '../../src/change-requests/core/domain/workflow-generation.js';
import { PhaseSynthesizer } from '../../src/change-requests/core/pipeline/PhaseSynthesizer.js';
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
import { clearFor, pipelineOf } from '../../src/change-requests/core/state/index.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { makeTransitionPhaseStateFn } from '../../src/change-requests/infrastructure/temporal/activities/transition-phase-state.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePlanFileStore } from '../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { TestRedoRequests } from '../_helpers/store-records.js';
import { storeRuns } from '../_helpers/store-runs.js';
import { bundleV9WorkflowCode, createV9Worker, seedV9Progress } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR = 'redo-phase-step';
const WORKFLOW_ID = `cr-${CR}`;
const QUEUE = 'redo-phase-step';
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

function activity(id: string, stepIndex: number): WorkflowStepRow {
  return { id, stepIndex, kind: 'activity', activityType: id, nextStepIndex: null, config: {} };
}

function input(): CrWorkflowInput {
  const definition = {
    id: CR,
    name: CR,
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
    changeRequestId: CR,
    correlationId: CR,
    definition,
    phaseDefinition: {
      ...definition,
      kind: 'phase',
      steps: [activity('phase_planner', 0), activity('developer', 1)],
    },
    scopeContext: {
      changeRequestId: CR,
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

// The run's state once `predicate` holds and nothing moves any more.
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
      throw new Error(`the run did not reach its final review: ${JSON.stringify(state)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const atFinalReview = (state: CrProgressState): boolean => state.park?.kind === 'verdict_wait';

describe('a redo from a phase step resumes in that phase at that step (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('the next generation, seeded from phase 1’s developer, runs from there', async () => {
    const env = await TestWorkflowEnvironment.createLocal();
    const store = createInMemoryStore();
    const requests = new TestRedoRequests(store);
    const phases = storeRuns({ memory: store }).phases;
    const git = new FakeGitService(store);
    const states: CrProgressState[] = [];
    const calls: ExecuteActivityFnInput[] = [];
    const PLANNER_OUTPUT = { phases: [{ name: 'One' }, { name: 'Two' }] };
    const workflowInput = input();
    const crChanges = { bump: () => Promise.resolve(1) };
    registerCrChangeNotifier(crChanges);
    registerPhaseService(phases);
    // No run opened: the phases are made with no run (activity-data-model 3.3).
    registerRunHistory(storeRuns().history);
    const changeRequests = {
      findById: () =>
        Promise.resolve({
          id: CR,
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
      readDefinition: () => Promise.resolve(null),
      recordBaseSha: () => Promise.resolve(),
    };
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: QUEUE,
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
          executeActivityFn: (call: ExecuteActivityFnInput) => {
            calls.push(call);
            return Promise.resolve({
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
            });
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
          transitionPhaseStateFn: makeTransitionPhaseStateFn({
            phases,
            changeRequests,
            git,
            planFileStore: new FakePlanFileStore(),
          }),
          publishEventFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
        },
      });
      await worker.runUntil(async () => {
        // Generation 0: through both phases to the final review, then terminated.
        const first = await env.client.workflow.start(crWorkflow, {
          workflowId: WORKFLOW_ID,
          taskQueue: QUEUE,
          args: [workflowInput],
        });
        const before = await settled(first, states, atFinalReview);
        const [phase1, phase2] = before.phases.map((phase) => phase.id);
        if (phase1 === undefined || phase2 === undefined) throw new Error('expected two phases');
        await first.terminate('redo from phase 1 developer');
        const ranBefore = calls.length;

        // What `redoFrom` builds: the seed cleared from that phase step into generation 1, and the
        // phase rows its suffix clears reset under the redo request it filed.
        const target = `phase:${phase1}/developer`;
        const cleared = clearFor(
          before,
          { kind: 'recover_restart', targetStepKey: target, reservedGeneration: 1 },
          pipelineOf(before),
        );
        const seed = cleared.state;
        store.crProjections.set(CR, {
          state: structuredClone(seed),
          generation: seed.generation,
          seq: seed.seq,
          updatedAt: new Date().toISOString(),
        });
        const request = await requests.create({
          changeRequestId: CR,
          stepIndex: 1,
          phaseId: phase1,
          stepKey: 'phase-1--developer--',
          label: 'Phase 1: Developer',
          instructions: null,
          updateBase: false,
          replaces: {},
          requestedBy: 'operator',
        });
        await phases.applyRedoEffects(CR, {
          supersededPhaseIds: [],
          resetPhaseIds: cleared.effects.resetPhaseIds,
          owner: {
            requestId: request.id,
            generation: seed.generation,
            executionEpoch: seed.executionEpoch,
            seq: seed.seq,
            targetStepKey: target,
          },
        });
        expect((await phases.findByCrId(CR)).map((phase) => phase.status)).toEqual([
          'pending',
          'pending',
        ]);

        // Generation 1, as the engine starts a restart: the seed and the memo naming the old run.
        seedV9Progress(env.nativeConnection, seed);
        const second = await env.client.workflow.start(crWorkflow, {
          workflowId: WORKFLOW_ID,
          taskQueue: QUEUE,
          args: [
            {
              ...workflowInput,
              generation: 1,
              continues: true,
              restartOf: first.firstExecutionRunId,
            },
          ],
          memo: { [GENERATION_MEMO_KEY]: 1, [RESTART_OF_MEMO_KEY]: first.firstExecutionRunId },
        });
        const after = await settled(
          second,
          states,
          (state) => state.generation === 1 && atFinalReview(state),
        );

        const rerun = calls.slice(ranBefore).map((call) => [call.activityType, call.phaseId]);
        // Resumed in phase 1 at its developer: nothing before it ran again; phase 2 ran again
        // whole, then the final review.
        expect(rerun).toEqual([
          ['developer', phase1],
          ['phase_planner', phase2],
          ['developer', phase2],
          ['cr_reviewer', undefined],
        ]);
        // The steps before the target kept as they were.
        const kept = new Map(Object.entries(before.steps));
        const now = new Map(Object.entries(after.steps));
        for (const key of ['cr/release_planner', `phase:${phase1}/phase_planner`])
          expect(now.get(key), key).toEqual(kept.get(key));
        expect(after.phases.map((phase) => phase.id)).toEqual([phase1, phase2]);
        expect(after.phases.every((phase) => phase.status === 'completed')).toBe(true);
        expect((await phases.findByCrId(CR)).every((phase) => phase.status === 'completed')).toBe(
          true,
        );
        await second.terminate('done');
      });
    } finally {
      resetPhaseService();
      resetRunHistory();
      resetCrChangeNotifier();
      await env.teardown();
    }
  }, 90_000);
});
