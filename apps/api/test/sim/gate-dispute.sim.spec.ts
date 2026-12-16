// A review that disputes one obligation, through every gate of the REAL default definitions
// (obligation-list-review-and-scoped-revision 2.3), on the REAL `crWorkflow`: the design review,
// the plan review and every phase's code review each dispute ONE owed `must` in their gate's first
// cycle — a rejection whose failed list names it — and approve in the second. The design and code
// gates hand the list to their producer's revise; the plan reviewer's dispute is about the accepted
// design, so it reopens that exact design delivery (Phase 8), which receives a third, accepted
// design review, and the plan is made again before any phase runs. The CR completes.
//
// Twice: with `review-and-ship.recheckScope` frozen at `all`, and under the default `failed`. What
// a cycle-2 reviewer attests and carries is the reviewer's own work (unit/change-requests/
// recheck-scope); the workflow's order is the same under both, which is what this holds.
//
// Moved from test/e2e/gate-dispute-failed-list's two "the CR completes" cases
// (_plans/e2e-to-integration-tests/inventory.md). The design correction's preparation runs for
// real (`prepareDesignCorrection`, `loadDesignCorrectionBatch`) on the fakes plan-design-
// correction.sim uses.

import type { CrProgressState } from '@rogo/api-schemas';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { loadDesignCorrectionBatch } from '../../src/change-requests/core/pipeline/design-correction/load.js';
import {
  type DesignCorrectionPreparationPorts,
  prepareDesignCorrection,
} from '../../src/change-requests/core/pipeline/design-correction/prepare.js';
import { freezeGateValidatorRoles } from '../../src/change-requests/core/pipeline/freeze-gate-validator-roles.js';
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
import type { FailedEntry } from '../../src/change-requests/core/review-protocol/failed-list.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { RECHECK_SCOPE } from '../../src/platform/core/domain/settings/review-and-ship.js';
import { FakeSettings } from '../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { snapshotOf } from '../_helpers/snapshot-of.js';
import { storeRuns } from '../_helpers/store-runs.js';
import { handedDeliveryOf } from './_evidence.js';
import { bundleCr, type CrRun, crInput, delivered, runCr, typesOf } from './_human.js';
import { readV9Evidence } from './_v9.js';

const CR_DEFINITION = freezeGateValidatorRoles(buildDefaultDefinition('cr'));
const PHASE_DEFINITION = freezeGateValidatorRoles(buildDefaultDefinition('phase'));
const DESIGN = 'solution_architect';
const DETAIL = 'detailed_design';
const PLAN = 'release_planner';
const DEVELOPER = 'developer';
// The reviewers at assurance level 1, and the one `must` each disputes (the e2e fixture's).
const DESIGN_REVIEW = 'design_review_l1';
const DETAIL_REVIEW = 'detailed_design_review_l1';
const PLAN_REVIEW = 'plan_review_l1';
const CODE_REVIEW = 'code_review_l1';
const DESIGN_MUST = 'rule.entry-point-named#1';
const CODE_MUST = 'rule.logger-only#1';
const PHASES = [{ name: 'first' }, { name: 'second' }];

// The cycle-1 reviewer's one dispute: a send-back whose failed list names the obligation, for
// `producer`, on the exact delivery the reviewer read when it names one.
function dispute(call: ExecuteActivityFnInput, producer: string, obligationId: string) {
  const delivery = handedDeliveryOf(call, producer);
  const entry: FailedEntry = {
    source: 'reviewer',
    reviewer: call.activityType,
    producer,
    obligationId,
    ledgerDigest: delivery?.ledgerDigest ?? null,
    deliveryRecordId: delivery?.recordId ?? null,
    reason: `${obligationId} does not hold`,
    toHold: 'name the entry point',
    anchor: 'overview',
    findingId: 'F1',
  };
  return delivered(call, {
    shape: 'system_result',
    decision: 'rejected',
    comments: `${obligationId} does not hold`,
    payload: { verdict: 'revise' },
    failedList: [entry],
  });
}

// Every review disputes in its gate's first cycle and approves after; the plan review disputes the
// design. The triage is `full` at level 1; the planner slices two phases.
function execute(call: ExecuteActivityFnInput) {
  const first = call.cycle === 1;
  switch (call.activityType) {
    case 'design_triage': {
      return delivered(call, { summary: 'Design triage: full', depth: 'full', assuranceLevel: 1 });
    }
    case DESIGN_REVIEW: {
      return first ? dispute(call, DESIGN, DESIGN_MUST) : delivered(call);
    }
    case PLAN_REVIEW: {
      return first ? dispute(call, DESIGN, DESIGN_MUST) : delivered(call);
    }
    case CODE_REVIEW: {
      return first ? dispute(call, DEVELOPER, CODE_MUST) : delivered(call);
    }
    case PLAN: {
      return delivered(call, { summary: 'plan', phases: PHASES });
    }
    default: {
      return delivered(call);
    }
  }
}

// The design correction's preparation ports on the run's own state and evidence, as
// `_design-correction.ts` sets them.
function correctionPorts(run: CrRun): DesignCorrectionPreparationPorts {
  const frozen = { cr: CR_DEFINITION, phase: PHASE_DEFINITION, hash: 'c'.repeat(64) };
  return {
    crStates: {
      read: () => {
        const state = run.states.at(-1);
        return Promise.resolve(
          state === undefined
            ? null
            : {
                state: snapshotOf(structuredClone(state)),
                generation: state.generation,
                seq: state.seq,
                updatedAt: new Date().toISOString(),
              },
        );
      },
    },
    crEvidence: {
      load: (_cr, id) => Promise.resolve(readV9Evidence(run.env.nativeConnection, id)),
    },
    frozenSettings: { read: () => Promise.resolve(null) },
    changeRequests: { readDefinition: () => Promise.resolve(frozen) },
    crDocuments: { capture: () => Promise.resolve() },
    producedDocuments: {
      byRecord: (crId, recordId) =>
        Promise.resolve([
          {
            id: `revision:${recordId}`,
            changeRequestId: crId,
            activityRecordId: recordId,
            path: 'design.md',
            content: recordId,
            contentHash: 'retained-hash',
            createdAt: new Date(),
            writeIntentId: null,
            sequence: 1,
          },
        ]),
    },
    sessionAnchors: {
      clearSteps: async (_cr, _keys, guard) => {
        await guard?.();
        return 0;
      },
    },
    runInterventions: {
      clearSteps: async (_cr, _keys, guard) => {
        await guard?.();
      },
    },
    phases: { supersedeExact: () => Promise.resolve() },
  };
}

async function disputeRun(bundle: WorkflowBundleWithSourceMap, name: string, scope?: 'all') {
  const settings = new FakeSettings();
  const repository = { level: 'repository', id: `${name}-repo` } as const;
  if (scope !== undefined) await settings.override(RECHECK_SCOPE, scope, repository);
  const frozen = await settings.snapshot(repository);
  const synthesizer = new PhaseSynthesizer();
  return runCr(bundle, {
    input: crInput(name, CR_DEFINITION, PHASE_DEFINITION, { settings: frozen }),
    execute,
    activities: (run) => ({
      convergenceCheckpointsFn: ({ recordId }: { recordId: string }) =>
        Promise.resolve({ text: `checkpoint ending at ${recordId}` }),
      loadDesignCorrectionBatchFn: (requested: Parameters<typeof loadDesignCorrectionBatch>[0]) =>
        loadDesignCorrectionBatch(requested, correctionPorts(run)),
      prepareDesignCorrectionFn: (requested: Parameters<typeof prepareDesignCorrection>[0]) =>
        prepareDesignCorrection(requested, correctionPorts(run)),
      // The planner's phases, by its record, as the real activity loads them.
      synthesizePhasesFn: async ({ producer }: { producer: { activityRecordId: string } }) => {
        const planner = run.calls.findLast(
          (call) => call.recordId === producer.activityRecordId && call.activityType === PLAN,
        );
        if (planner === undefined)
          throw new Error(`no ${PLAN} record ${producer.activityRecordId}`);
        return synthesizer.synthesize(name, { summary: 'plan', phases: PHASES });
      },
    }),
  });
}

const cyclesOf = (run: CrRun, type: string, phaseId?: string) =>
  run.calls
    .filter((call) => call.activityType === type && call.phaseId === phaseId)
    .map((call) => call.cycle);
const callsOf = (run: CrRun, type: string, phaseId?: string) =>
  run.calls.filter((call) => call.activityType === type && call.phaseId === phaseId);

// What both runs hold: the order, gate by gate.
function expectDisputeOrder(run: Awaited<ReturnType<typeof disputeRun>>): void {
  expect(run.error).toBeNull();
  expect(run.result?.finalStatus).toBe('completed');

  // The design gate: the dispute, the approval, and a third review of the corrected design.
  expect(cyclesOf(run, DESIGN_REVIEW)).toEqual([1, 2, 3]);
  const designs = callsOf(run, DESIGN);
  expect(designs).toHaveLength(3);
  // Its producer's revise is handed exactly the round's list.
  expect(designs[1]?.failedList).toEqual([
    expect.objectContaining({
      producer: DESIGN,
      obligationId: DESIGN_MUST,
      reviewer: DESIGN_REVIEW,
    }),
  ]);
  // The plan's dispute reopens the exact accepted design delivery — the revise — with its finding.
  expect(designs[2]?.designCorrection?.base).toMatchObject({
    recordId: designs[1]?.recordId,
    activityType: DESIGN,
  });
  expect(designs[2]?.failedList).toEqual([
    expect.objectContaining({ producer: DESIGN, obligationId: DESIGN_MUST, reviewer: PLAN_REVIEW }),
  ]);

  // The plan gate: one dispute, then — after the correction — a fresh plan and its approval. The
  // planner is never handed the design's finding.
  expect(cyclesOf(run, PLAN_REVIEW)).toHaveLength(2);
  const plans = callsOf(run, PLAN);
  expect(plans).toHaveLength(2);
  expect(plans.every((call) => call.failedList === undefined)).toBe(true);
  expect(plans.every((call) => call.designCorrection === undefined)).toBe(true);

  // The order: the corrected design reviewed, the detail and the plan made again, before any phase.
  const types = typesOf(run.calls);
  const firstPlanReview = types.indexOf(PLAN_REVIEW);
  expect(types.slice(firstPlanReview, firstPlanReview + 7)).toEqual([
    PLAN_REVIEW,
    DESIGN,
    DESIGN_REVIEW,
    DETAIL,
    DETAIL_REVIEW,
    PLAN,
    PLAN_REVIEW,
  ]);
  expect(types.indexOf('phase_planner')).toBeGreaterThan(types.lastIndexOf(PLAN_REVIEW));

  // Every phase's code gate: the dispute, the developer's revise on the list, the approval.
  const phaseIds = [
    ...new Set(run.calls.flatMap((call) => (call.phaseId === undefined ? [] : [call.phaseId]))),
  ];
  expect(phaseIds).toHaveLength(PHASES.length);
  for (const phaseId of phaseIds) {
    expect(cyclesOf(run, CODE_REVIEW, phaseId), phaseId).toEqual([1, 2]);
    const work = callsOf(run, DEVELOPER, phaseId);
    expect(work, phaseId).toHaveLength(2);
    expect(work[1]?.failedList, phaseId).toEqual([
      expect.objectContaining({
        producer: DEVELOPER,
        obligationId: CODE_MUST,
        reviewer: CODE_REVIEW,
      }),
    ]);
  }
  const final: CrProgressState | undefined = run.states.at(-1);
  expect(final?.phases.every((phase) => phase.status === 'completed')).toBe(true);
  expect(final?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'completed' });
}

describe('a review that disputes one obligation, through every gate (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleCr();
  }, 120_000);
  beforeEach(() => {
    registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
    registerPhaseService(storeRuns().phases);
    registerRunHistory(storeRuns().history);
  });
  afterEach(() => {
    resetPhaseService();
    resetRunHistory();
    resetCrChangeNotifier();
  });

  it('under review-and-ship.recheckScope=all: the CR completes', async () => {
    expectDisputeOrder(await disputeRun(bundle, 'dispute-all', 'all'));
  });

  it('under review-and-ship.recheckScope=failed, the default: the CR completes', async () => {
    expectDisputeOrder(await disputeRun(bundle, 'dispute-failed'));
  });
});
