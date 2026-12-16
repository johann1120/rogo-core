// The phase machinery a sim's CR needs to run its `implementation` step, on fakes: phase rows in
// the store-backed `CrStorePhases` (one-cr-store 6.2), the planner's phases made by the real `PhaseSynthesizer`, and the real
// `transitionPhaseStateFn` over them. Same wiring as `redo-from-phase-step.sim.spec.ts`.
// `registerPhaseWorld` registers the ports the activities read; `reset` takes them away again.

import type { CrStorePhases } from '../../src/change-requests/core/pipeline/cr-store-phases.js';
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
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { makeTransitionPhaseStateFn } from '../../src/change-requests/infrastructure/temporal/activities/transition-phase-state.js';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePlanFileStore } from '../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';
import { TestRedoRequests } from '../_helpers/store-records.js';
import { storeRuns } from '../_helpers/store-runs.js';

export interface PhaseWorld {
  store: InMemoryStore;
  requests: TestRedoRequests;
  phases: CrStorePhases;
  activities: {
    synthesizePhasesFn: (input: {
      changeRequestId: string;
      producer: { activityRecordId: string };
    }) => Promise<unknown>;
    transitionPhaseStateFn: ReturnType<typeof makeTransitionPhaseStateFn>;
  };
  reset(): void;
}

// `plannerOutput` is what `release_planner` returned; `calls` the run's recorded
// `executeActivityFn` calls, which the synthesis reads the planner's record from, as the real
// activity loads it by its record id.
export function registerPhaseWorld(options: {
  crId: string;
  plannerOutput: Record<string, unknown>;
  calls: readonly ExecuteActivityFnInput[];
}): PhaseWorld {
  const store = createInMemoryStore();
  const requests = new TestRedoRequests(store);
  const phases = storeRuns({ memory: store }).phases;
  const git = new FakeGitService(store);
  registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
  registerPhaseService(phases);
  // No run opened: the phases are made with no run (activity-data-model 3.3).
  registerRunHistory(storeRuns().history);
  const changeRequests = {
    findById: () =>
      Promise.resolve({
        id: options.crId,
        repositoryId: 'repo',
        crNumber: 1,
        slug: options.crId,
        title: options.crId,
        description: null,
        status: 'implementation' as const,
        kind: null,
        targetBranch: 'main',
        autoMerge: false,
        featureBranchName: options.crId,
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
  return {
    store,
    requests,
    phases,
    activities: {
      synthesizePhasesFn: ({ changeRequestId, producer }) => {
        const planner = options.calls.find(
          (call) =>
            call.recordId === producer.activityRecordId && call.activityType === 'release_planner',
        );
        if (planner === undefined)
          throw new Error(`no release_planner record ${producer.activityRecordId}`);
        return new PhaseSynthesizer().synthesize(changeRequestId, options.plannerOutput);
      },
      transitionPhaseStateFn: makeTransitionPhaseStateFn({
        phases,
        changeRequests,
        git,
        planFileStore: new FakePlanFileStore(),
      }),
    },
    reset() {
      resetPhaseService();
      resetRunHistory();
      resetCrChangeNotifier();
    },
  };
}
