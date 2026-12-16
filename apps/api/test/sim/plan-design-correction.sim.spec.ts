import type { CrProgressState } from '@rogo/api-schemas';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import { generationOfArg } from '../../src/change-requests/core/domain/workflow-generation.js';
import { loadDesignCorrectionBatch } from '../../src/change-requests/core/pipeline/design-correction/load.js';
import { decodeDesignCorrectionBatch } from '../../src/change-requests/core/review-protocol/design-correction-evidence.js';
import { clearFor } from '../../src/change-requests/core/state/clear.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import {
  bundleDesignWorkflow,
  type CorrectionWorld,
  correctionWorld,
  DESIGN,
  DETAIL,
  PLAN,
} from './_design-correction.js';
import { readV9Evidence, seedV9Progress } from './_v9.js';

function authors(world: CorrectionWorld, activityType: string) {
  return world.calls.filter((call) => call.activityType === activityType);
}
function expectExactCorrection(world: CorrectionWorld, activityType: string, findingId: string) {
  const calls = authors(world, activityType);
  expect(calls).toHaveLength(2);
  const original = calls[0],
    corrected = calls[1];
  expect(corrected?.designCorrection?.base).toMatchObject({
    recordId: original?.recordId,
    stepKey: `cr/opening-${activityType}`,
    activityType,
  });
  expect(corrected?.failedList).toHaveLength(1);
  expect(corrected?.failedList?.[0]).toMatchObject({ producer: activityType, findingId });
  const key = `cr/opening-${activityType}`;
  const operation = world.states.at(-1)?.designCorrection;
  const progress = new Map(Object.entries(operation?.progress ?? {})).get(key);
  expect(progress).toMatchObject({ stage: 'resolved', deliveryRef: { id: corrected?.recordId } });
  const gate = new Map(Object.entries(world.states.at(-1)?.gates ?? {})).get(
    progress?.reviewGateKey ?? 'missing',
  );
  expect(gate?.cycle).toBeGreaterThanOrEqual(progress?.minimumReviewCycle ?? Infinity);
  expect(progress?.reviewRefs?.map((ref) => ref.id)).toEqual(
    Object.values(gate?.decisions ?? {}).map((decision) => decision.recordId),
  );
  expect(
    world.states.some(
      (state) =>
        new Map(Object.entries(state.designCorrection?.progress ?? {})).get(key)?.stage ===
        'delivered',
    ),
  ).toBe(true);
  const deliveredState = world.states.find(
    (state) =>
      new Map(Object.entries(state.designCorrection?.progress ?? {})).get(key)?.stage ===
      'delivered',
  );
  expect(
    new Map(Object.entries(deliveredState?.designCorrection?.progress ?? {})).get(key)?.reviewRefs,
  ).toBeUndefined();
}
function expectPhases(world: CorrectionWorld, synthesisCalls = 1) {
  expect(world.synthesisCalls).toBe(synthesisCalls);
  expect(new Set(world.phases).size).toBe(2);
  const work = authors(world, 'developer');
  expect(work.map((call) => call.phaseId)).toEqual(world.phases);
  expect(world.states.at(-1)?.phases.map((phase) => phase.id)).toEqual(world.phases);
  expect(world.states.at(-1)?.phases.every((phase) => phase.status === 'completed')).toBe(true);
}

describe('plan findings reopen exact frozen design owners (natural Temporal)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleDesignWorkflow();
  }, 120_000);

  it('solution-only corrections rerun both design reviews and the planner before new phases', async () => {
    const world = await correctionWorld(bundle, { producers: [DESIGN], name: 'solution-only' });
    expectExactCorrection(world, DESIGN, 'F0');
    expect(authors(world, DETAIL)).toHaveLength(2);
    expect(authors(world, DETAIL)[1]?.designCorrection).toBeUndefined();
    expect(authors(world, DETAIL)[1]?.failedList).toBeUndefined();
    expect(authors(world, PLAN)).toHaveLength(2);
    expect(authors(world, PLAN)[1]?.designCorrection).toBeUndefined();
    expect(world.calls.map((call) => call.activityType)).toEqual([
      DESIGN,
      'design_review_l2',
      DETAIL,
      'detailed_review_l2',
      PLAN,
      'plan_review_l2',
      DESIGN,
      'design_review_l2',
      DETAIL,
      'detailed_review_l2',
      PLAN,
      'plan_review_l2',
      'developer',
      'developer',
    ]);
    expect(world.cleanup).toEqual(['capture', 'anchors', 'interventions', 'supersede-exact']);
    expectPhases(world);
  }, 120_000);

  it('mixed findings preserve all three exact subsets and original rejecting-review provenance', async () => {
    const world = await correctionWorld(bundle, {
      producers: [DETAIL, PLAN, DESIGN],
      name: 'mixed',
    });
    expectExactCorrection(world, DETAIL, 'F0');
    expectExactCorrection(world, PLAN, 'F1');
    expectExactCorrection(world, DESIGN, 'F2');
    const firstReview = authors(world, 'plan_review_l2')[0];
    const ref = world.states.at(-1)?.designCorrectionHistoryRef;
    expect(ref).toBeDefined();
    // Every correction dispatch receives only its target's original retained finding.
    const found = [DESIGN, DETAIL, PLAN].flatMap(
      (producer) => authors(world, producer)[1]?.failedList ?? [],
    );
    expect(
      found
        .map((entry) => (entry.source === 'reviewer' ? entry.findingId : null))
        .toSorted((a, b) => (a ?? '').localeCompare(b ?? '')),
    ).toEqual(['F0', 'F1', 'F2']);
    expect(firstReview?.reviewedDeliveries?.map((ref) => ref.recordId)).toEqual(
      [DESIGN, DETAIL, PLAN].map((producer) => authors(world, producer)[0]?.recordId),
    );
    const batchRef = world.states.at(-1)?.designCorrection?.ref;
    if (batchRef === undefined) throw new Error('completed correction lost its batch');
    const batch = decodeDesignCorrectionBatch(
      readV9Evidence(world.env.nativeConnection, batchRef.id)['batch'],
    );
    expect(batch.entries.map((entry) => entry.sourceReviewRecordId)).toEqual([
      firstReview?.recordId,
      firstReview?.recordId,
      firstReview?.recordId,
    ]);
    expect(batch.entries.map((entry) => entry.originalIndex)).toEqual([0, 1, 2]);
    expect(world.states.some((state) => state.designCorrection?.stage === 'retained')).toBe(true);
    expect(world.states.some((state) => state.designCorrection?.stage === 'prepared')).toBe(true);
    expectPhases(world);
  }, 120_000);

  it('plan-only findings keep the ordinary planner revision path and leave both designs untouched', async () => {
    const world = await correctionWorld(bundle, { producers: [PLAN], name: 'plan-only' });
    expect(authors(world, DESIGN)).toHaveLength(1);
    expect(authors(world, DETAIL)).toHaveLength(1);
    expect(authors(world, PLAN)).toHaveLength(2);
    expect(authors(world, PLAN)[1]?.designCorrection).toBeUndefined();
    expect(world.states.every((state) => state.designCorrection === undefined)).toBe(true);
    expect(world.cleanup).toEqual([]);
    expectPhases(world);
  }, 120_000);

  it('a consecutive correction retains the exact in-gate planner revision in its previous progress journal', async () => {
    const world = await correctionWorld(bundle, {
      producers: [DESIGN, PLAN],
      reviewRounds: [[DESIGN, PLAN], [PLAN], [DESIGN]],
      name: 'consecutive',
    });
    const planners = authors(world, PLAN);
    expect(planners).toHaveLength(4);
    expect(planners[1]?.designCorrection).toBeDefined();
    expect(planners[2]?.designCorrection).toBeUndefined();
    expect(planners[2]?.stepId).toBe(`review-${PLAN}`);
    expect(planners[2]?.failedList).toMatchObject([{ producer: PLAN }]);
    const finalBatchRef = world.states.at(-1)?.designCorrection?.ref;
    if (finalBatchRef === undefined) throw new Error('new correction batch is unavailable');
    const retained = readV9Evidence(world.env.nativeConnection, finalBatchRef.id);
    const previous = retained['previousRef'] as { id: string } | undefined;
    if (previous === undefined) throw new Error('consecutive correction lost its previous journal');
    const journal = readV9Evidence(world.env.nativeConnection, previous.id);
    expect(journal).toMatchObject({
      purpose: 'design_correction_progress',
      progress: {
        [`cr/opening-${PLAN}`]: {
          stage: 'delivered',
          deliveryRef: { kind: 'activity_record', id: planners[2]?.recordId },
        },
      },
    });
    const previousProgress = journal['progress'] as Record<string, { reviewRefs?: unknown }>;
    expect(
      new Map(Object.entries(previousProgress)).get(`cr/opening-${PLAN}`)?.reviewRefs,
    ).toBeUndefined();
    const priorBatchRef = journal['batchRef'] as { id: string };
    expect(priorBatchRef.id).not.toBe(finalBatchRef.id);
    const priorBatch = decodeDesignCorrectionBatch(
      readV9Evidence(world.env.nativeConnection, priorBatchRef.id)['batch'],
    );
    expect(priorBatch.producer.entryIndexes).toHaveLength(1);
    expectPhases(world);
  }, 120_000);

  it('restores retained/prepared/reopened/delivered state through cold tasks, lost preparation acknowledgement and real CAN', async () => {
    const world = await correctionWorld(bundle, {
      producers: [DESIGN, DETAIL, PLAN],
      name: 'cold-can-crash',
      can: true,
      failPreparationAfterCleanup: true,
      failSynthesisAfterFirstCreate: true,
      failProjectionAtStages: true,
    });
    for (const producer of [DESIGN, DETAIL, PLAN])
      expectExactCorrection(
        world,
        producer,
        `F${String([DESIGN, DETAIL, PLAN].indexOf(producer))}`,
      );
    expect(world.cleanup).toEqual([
      'capture',
      'anchors',
      'interventions',
      'supersede-exact',
      'capture',
      'anchors',
      'interventions',
      'supersede-exact',
    ]);
    expect(new Set(world.states.map((state) => state.executionEpoch)).size).toBeGreaterThan(1);
    expect(new Set(world.states.map((state) => state.generation))).toEqual(new Set([0]));
    for (const producer of [DESIGN, DETAIL, PLAN]) {
      const gate = world.states.at(-1)?.gates[`cr/review-${producer}`];
      expect(gate?.reviewRounds).toBe(2);
      expect(gate?.checkFailures).toBe(0);
      expect(gate?.roundAllowance).toBe(5);
    }
    expect(world.states.some((state) => state.designCorrection?.stage === 'retained')).toBe(true);
    expect(world.states.some((state) => state.designCorrection?.stage === 'prepared')).toBe(true);
    expect(world.states.some((state) => state.designCorrection?.stage === 'reopened')).toBe(true);
    expect(world.projectionFailures).toEqual(['retained', 'prepared', 'reopened', 'delivered']);
    expectPhases(world, 2);
  }, 120_000);

  it('generation recovery restarts from a natural retained checkpoint without reactivating its old operation', async () => {
    let retained: CrProgressState | undefined;
    const world = await correctionWorld(bundle, {
      producers: [DESIGN],
      name: 'generation-recovery',
      project: (state) => {
        if (retained === undefined && state.designCorrection?.stage === 'retained')
          retained = structuredClone(state);
        return Promise.resolve();
      },
      run: async (active, handle) => {
        const deadline = Date.now() + 15_000;
        while (retained === undefined) {
          if (Date.now() > deadline)
            throw new Error('natural correction never retained its source batch');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await handle.terminate('test recovery after retained correction');
        const recovered = clearFor(retained, {
          kind: 'recover_restart',
          targetStepKey: `cr/opening-${DESIGN}`,
          reservedGeneration: retained.generation + 1,
        }).state;
        expect(recovered.generation).toBe(1);
        expect(recovered.designCorrection).toBeUndefined();
        expect(recovered.designCorrectionHistoryRef).toEqual(retained.designCorrectionHistoryRef);
        expect(
          Object.values(recovered.steps).every((step) => step.incomingCorrection === undefined),
        ).toBe(true);
        active.states.push(structuredClone(recovered));
        const ref = retained.designCorrection?.ref;
        if (ref === undefined) throw new Error('retained checkpoint lost its correction reference');
        expect(
          await loadDesignCorrectionBatch(
            {
              changeRequestId: retained.crId,
              generation: retained.generation,
              executionEpoch: retained.executionEpoch,
              ref,
            },
            active.ports,
          ),
        ).toMatchObject({ ok: false });
        seedV9Progress(active.env.nativeConnection, recovered);
        const next = await active.env.client.workflow.start(crWorkflow, {
          workflowId: 'correction-recovery-generation1',
          taskQueue: 'correction-proof',
          args: [{ ...active.input, generation: 1, continues: true }],
        });
        active.extraRuns.push({
          workflowId: 'correction-recovery-generation1',
          runId: next.firstExecutionRunId,
        });
        expect(await next.result()).toMatchObject({ finalStatus: 'completed' });
        expect(
          active.calls
            .filter((call) => generationOfArg(call) === 1)
            .every((call) => call.designCorrection === undefined),
        ).toBe(true);
        expect(active.states.at(-1)?.generation).toBe(1);
      },
    });
    expect(retained).toBeDefined();
    expectPhases(world);
  }, 120_000);
});
