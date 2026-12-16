// The workflow says which run and which round (_plans/activity-data-model.md, Phase 2), on the real
// v9 workflow in a local Temporal dev server. One change request with two phases is driven through:
//
//   1. its first run to the final review — every activity is told run 1, round 1, `first`; a phase
//      step's placement is three levels (implementation → `phase-<n>` → the step), keyed by the
//      phase's number;
//   2. an operator redo from phase 1's developer, applied inside the run — the steps it reset open
//      round 2 at cycle 1, `openedBy: 'redo'` with the request id; the steps before it are not
//      entered again and keep round 1;
//   3. a later-step recovery from phase 1's developer (the seed `recover_restart` clears, the same
//      run) — run and rounds carried: the developer opens round 3, a redo without this
//      generation's request;
//   4. a start-over (the seed cleared from the first step, `run: 2`) — run 2, every round back at 1.

import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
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
import { makePrepareRedoFn } from '../../src/change-requests/infrastructure/temporal/activities/prepare-redo.js';
import { makeTransitionPhaseStateFn } from '../../src/change-requests/infrastructure/temporal/activities/transition-phase-state.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePlanFileStore } from '../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { TestRedoRequests } from '../_helpers/store-records.js';
import { storeRuns } from '../_helpers/store-runs.js';
import { bundleV9WorkflowCode, createV9Worker, seedV9Progress, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
const CR = 'run-rounds';
const QUEUE = 'run-rounds';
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
      throw new Error(`the run did not settle: ${JSON.stringify(state)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// What each call was told, compactly: activity, run, each level as `stepKey#round`, opening.
function told(calls: readonly ExecuteActivityFnInput[]) {
  return calls.map((call) => ({
    activityType: call.activityType,
    run: call.run,
    path: call.placement?.map((level) => `${level.stepKey}#${String(level.round)}`).join(' > '),
    openedBy: call.openedBy,
    redoRequestId: call.redoRequestId,
  }));
}

describe('the workflow tells every activity its run and round (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  it('first run, an in-run redo, a later-step recovery and a start-over', async () => {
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
    registerRunHistory(storeRuns().history);
    const changeRequests = {
      findById: () =>
        Promise.resolve({
          id: CR,
          repositoryId: 'repo',
          crNumber: 1,
          slug: 'rounds',
          title: 'Rounds',
          description: null,
          status: 'final_review',
          kind: null,
          targetBranch: 'main',
          autoMerge: false,
          // No branch: the redo has nothing on disk to reset (`prepareRedo` stamps it applied).
          featureBranchName: null,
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
          synthesizePhasesFn: ({ changeRequestId }: { changeRequestId: string }) =>
            new PhaseSynthesizer().synthesize(changeRequestId, PLANNER_OUTPUT),
          transitionPhaseStateFn: makeTransitionPhaseStateFn({
            phases,
            changeRequests,
            git,
            planFileStore: new FakePlanFileStore(),
          }),
          prepareRedoFn: makePrepareRedoFn({
            redoRequests: requests,
            sessionAnchors: { clearSteps: () => Promise.resolve(0) },
            runInterventions: { clearSteps: () => Promise.resolve() },
            git,
            phases,
            changeRequests,
            repositories: { findById: () => Promise.resolve({ repoUrl: 'file:///fake' } as never) },
            activityRecords: { listForChangeRequest: () => Promise.resolve([]) },
            crChanges,
            crDocuments: { capture: () => Promise.resolve() },
          }),
          publishEventFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
          cleanupCrWorktreeFn: () => Promise.resolve(),
        },
      });
      // What recovery's restart builds (`finishRestart`): the seed cleared from `target` into the
      // next generation, and the phase rows that suffix clears reset or superseded under its request.
      const recoverSeed = async (
        from: CrProgressState,
        target: string,
        generation: number,
        phaseId: string | null,
      ): Promise<CrProgressState> => {
        const cleared = clearFor(
          from,
          { kind: 'recover_restart', targetStepKey: target, reservedGeneration: generation },
          pipelineOf(from),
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
          stepIndex: phaseId === null ? 0 : 1,
          phaseId,
          stepKey: phaseId === null ? 'release_planner--' : 'phase-1--developer--',
          label: 'Recover',
          instructions: null,
          updateBase: false,
          replaces: {},
          requestedBy: 'operator',
        });
        await phases.applyRedoEffects(CR, {
          supersededPhaseIds: cleared.effects.supersededPhaseIds,
          resetPhaseIds: cleared.effects.resetPhaseIds,
          owner: {
            requestId: request.id,
            generation: seed.generation,
            executionEpoch: seed.executionEpoch,
            seq: seed.seq,
            targetStepKey: target,
          },
        });
        return seed;
      };
      await worker.runUntil(async () => {
        // 1. The first run, started as before run history (no `run` on the input): run 1.
        const first = await env.client.workflow.start(crWorkflow, {
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
          args: [workflowInput],
        });
        const reviewed = await settled(
          first,
          states,
          (state) => state.park?.kind === 'verdict_wait',
        );
        const [phase1, phase2] = reviewed.phases.map((phase) => phase.id);
        if (phase1 === undefined || phase2 === undefined) throw new Error('expected two phases');
        expect(reviewed.run).toBe(1);
        expect(told(calls)).toEqual([
          {
            activityType: 'release_planner',
            run: 1,
            path: 'release_planner#1',
            openedBy: 'first',
            redoRequestId: undefined,
          },
          {
            activityType: 'phase_planner',
            run: 1,
            path: 'implementation#1 > phase-1#1 > phase_planner#1',
            openedBy: 'first',
            redoRequestId: undefined,
          },
          {
            activityType: 'developer',
            run: 1,
            path: 'implementation#1 > phase-1#1 > developer#1',
            openedBy: 'first',
            redoRequestId: undefined,
          },
          {
            activityType: 'phase_planner',
            run: 1,
            path: 'implementation#1 > phase-2#1 > phase_planner#1',
            openedBy: 'first',
            redoRequestId: undefined,
          },
          {
            activityType: 'developer',
            run: 1,
            path: 'implementation#1 > phase-2#1 > developer#1',
            openedBy: 'first',
            redoRequestId: undefined,
          },
          {
            activityType: 'cr_reviewer',
            run: 1,
            path: 'cr_reviewer#1',
            openedBy: 'first',
            redoRequestId: undefined,
          },
        ]);
        // A phase step's three levels: the implementation step, its phase by NUMBER, the step.
        const developer = calls.find((call) => call.activityType === 'developer');
        expect(developer?.placement).toEqual([
          {
            stepKey: 'implementation',
            phaseNumber: null,
            stepIndex: 1,
            kind: 'child_workflow',
            round: 1,
            gateCycle: null,
            phaseId: null,
            openedBy: 'first',
          },
          {
            stepKey: 'phase-1',
            phaseNumber: 1,
            stepIndex: 0,
            kind: 'phase',
            round: 1,
            gateCycle: null,
            phaseId: phase1,
            openedBy: 'first',
          },
          {
            stepKey: 'developer',
            phaseNumber: 1,
            stepIndex: 1,
            kind: 'activity',
            round: 1,
            gateCycle: null,
            phaseId: phase1,
            openedBy: 'first',
          },
        ]);

        // 2. An operator redo from phase 1's developer, applied inside the run.
        const request = await requests.create({
          changeRequestId: CR,
          stepIndex: 1,
          phaseId: phase1,
          stepKey: 'phase-1--developer--',
          label: 'Redo',
          instructions: null,
          updateBase: false,
          replaces: {},
          requestedBy: 'operator',
        });
        const ranBeforeRedo = calls.length;
        const redo = await signalV9(first, 'redoFromStep', {
          stepIndex: 1,
          phaseId: phase1,
          requestId: request.id,
        });
        expect(redo.accepted).toBe(true);
        const redone = await settled(
          first,
          states,
          (state) => state.park?.kind === 'verdict_wait' && state.park.id !== reviewed.park?.id,
        );
        const redoId = request.id;
        expect(told(calls.slice(ranBeforeRedo))).toEqual([
          {
            activityType: 'developer',
            run: 1,
            path: 'implementation#1 > phase-1#2 > developer#2',
            openedBy: 'redo',
            redoRequestId: redoId,
          },
          {
            activityType: 'phase_planner',
            run: 1,
            path: 'implementation#1 > phase-2#2 > phase_planner#2',
            openedBy: 'redo',
            redoRequestId: redoId,
          },
          {
            activityType: 'developer',
            run: 1,
            path: 'implementation#1 > phase-2#2 > developer#2',
            openedBy: 'redo',
            redoRequestId: redoId,
          },
          {
            activityType: 'cr_reviewer',
            run: 1,
            path: 'cr_reviewer#2',
            openedBy: 'redo',
            redoRequestId: redoId,
          },
        ]);
        // Rounds are history: never reset by the redo, and the steps before it keep round 1.
        expect(redone.rounds).toEqual({
          release_planner: 1,
          implementation: 1,
          'implementation/phase-1': 2,
          'implementation/phase-1/phase_planner': 1,
          'implementation/phase-1/developer': 2,
          'implementation/phase-2': 2,
          'implementation/phase-2/phase_planner': 2,
          'implementation/phase-2/developer': 2,
          cr_reviewer: 2,
        });
        expect(redone.steps[`phase:${phase1}/developer`]?.cycle).toBe(1);
        await first.terminate('recover from phase 1 developer');

        // 3. A later-step recovery: the next generation, the same run, seeded from the cleared state.
        const later = await recoverSeed(redone, `phase:${phase1}/developer`, 1, phase1);
        expect(later.rounds).toEqual(redone.rounds);
        const ranBeforeRecovery = calls.length;
        seedV9Progress(env.nativeConnection, later);
        const recovered = await env.client.workflow.start(crWorkflow, {
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
          args: [{ ...workflowInput, generation: 1, continues: true, run: 1 }],
        });
        const afterRecovery = await settled(
          recovered,
          states,
          (state) => state.generation === 1 && state.park?.kind === 'verdict_wait',
        );
        expect(afterRecovery.run).toBe(1);
        expect(told(calls.slice(ranBeforeRecovery)).slice(0, 1)).toEqual([
          // A redo of the step, but not one this generation applied: no request id.
          {
            activityType: 'developer',
            run: 1,
            path: 'implementation#1 > phase-1#3 > developer#3',
            openedBy: 'redo',
            redoRequestId: undefined,
          },
        ]);
        expect(afterRecovery.rounds?.['release_planner']).toBe(1);
        expect(afterRecovery.rounds?.['cr_reviewer']).toBe(3);
        await recovered.terminate('start over');

        // 4. A start-over: the seed cleared from the first step, the start naming run 2.
        const over = await recoverSeed(afterRecovery, 'cr/release_planner', 2, null);
        const ranBeforeStartOver = calls.length;
        seedV9Progress(env.nativeConnection, over);
        const restarted = await env.client.workflow.start(crWorkflow, {
          workflowId: `cr-${CR}`,
          taskQueue: QUEUE,
          args: [{ ...workflowInput, generation: 2, continues: true, run: 2 }],
        });
        const afterStartOver = await settled(
          restarted,
          states,
          (state) => state.generation === 2 && state.park?.kind === 'verdict_wait',
        );
        expect(afterStartOver.run).toBe(2);
        const rerun = told(calls.slice(ranBeforeStartOver));
        expect(rerun.map((call) => call.run)).toEqual(rerun.map(() => 2));
        expect(rerun.map((call) => call.openedBy)).toEqual(rerun.map(() => 'first'));
        expect(rerun.map((call) => call.path)).toEqual([
          'release_planner#1',
          'implementation#1 > phase-1#1 > phase_planner#1',
          'implementation#1 > phase-1#1 > developer#1',
          'implementation#1 > phase-2#1 > phase_planner#1',
          'implementation#1 > phase-2#1 > developer#1',
          'cr_reviewer#1',
        ]);
        expect(afterStartOver.roundRedos).toBeUndefined();
        await restarted.terminate('done');
      });
    } finally {
      resetPhaseService();
      resetRunHistory();
      resetCrChangeNotifier();
      await env.teardown();
    }
  }, 120_000);
});
