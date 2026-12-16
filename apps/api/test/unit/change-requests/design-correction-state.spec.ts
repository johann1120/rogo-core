import type { CrProgressGate } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

// Outside a workflow there is no history: the markers a retained correction asks
// (`CORRECTION_BATCH_PRODUCER_PATCH`, plan-review-on-the-shared-doer-reviewer-base 5.4) answer as a
// new history does — taken. Everything else of the module is its own.
const markers = vi.hoisted(() => ({ taken: true }));
vi.mock('@temporalio/workflow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@temporalio/workflow')>()),
  patched: () => markers.taken,
}));

import type { CrWorkflowInput } from '../../../src/change-requests/core/domain/inputs.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  asVersion1Batch,
  type DesignCorrectionBatch,
  planDesignCorrection,
} from '../../../src/change-requests/core/review-protocol/design-correction.js';
import { clearFor } from '../../../src/change-requests/core/state/clear.js';
import {
  designCorrectionProgressJournal,
  overrideCorrectionReview,
  recordCorrectionDelivery,
  resolveCorrectionReview,
} from '../../../src/change-requests/core/state/design-correction-progress.js';
import { reopenDesignCorrection } from '../../../src/change-requests/core/state/reopen-design-correction.js';
import {
  DesignCorrectionPending,
  retainDesignCorrection,
  reviewedDesignDeliveries,
} from '../../../src/change-requests/infrastructure/temporal/workflows/state-design-correction.js';
import {
  type EvidenceActivities,
  StateRuntime,
} from '../../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';
import { memoryProgress } from '../../_helpers/memory-progress.js';

function budget(cycle: number): CrProgressGate {
  return {
    cycle,
    at: 'validators',
    reviewRounds: cycle,
    checkFailures: 0,
    roundAllowance: 7,
    baseRoundAllowance: 5,
    checkAllowance: 5,
    reviewReservedCycle: 0,
    reviewStartedCycle: cycle,
    checkFailedCycle: 0,
    exhaustedBudget: null,
    exhaustedResumeAt: null,
    decisions: {},
    failedListRef: null,
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'open',
    overrideRef: null,
  };
}
// A round whose bundle is captured for its cycle reads no evidence off the records.
const noEvidenceRead = {
  designCorrectionEvidenceFn: () => {
    throw new Error('a captured round reads no evidence');
  },
};
function fixture() {
  const definition = buildDefaultDefinition('cr');
  const input: CrWorkflowInput = {
    changeRequestId: 'cr',
    correlationId: 'corr',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    definitionHash: 'frozen',
    scopeContext: {
      changeRequestId: 'cr',
      repositoryId: 'r',
      repositoryName: 'r',
      projectId: 'p',
      projectName: 'p',
      productId: 'p',
      productName: 'p',
      customerId: 'c',
      customerName: 'c',
      clientId: 'c',
      clientName: 'c',
    },
  };
  const evidence = new Map<string, Record<string, unknown>>();
  const activities: EvidenceActivities = {
    ...memoryProgress(),
    saveCrEvidenceFn: ({ key, payload }) => {
      evidence.set(key, payload);
      return Promise.resolve({ id: key });
    },
    loadCrEvidenceFn: ({ id }) => Promise.resolve(evidence.get(id) ?? {}),
    loadStepOutputsFn: () => Promise.resolve([]),
    loadCrInputFn: () => Promise.resolve({ data: {}, disposition: 'pending', receipt: null }),
    markCrInputAppliedFn: () => Promise.resolve(),
  };
  const runtime = new StateRuntime(input, activities);
  const planGate = definition.steps.find(
    (row) => row.kind === 'gate_cycle' && row.config.producerActivityType === 'release_planner',
  );
  if (planGate?.kind !== 'gate_cycle') throw new Error('missing plan gate');
  const key = `cr/${planGate.id}`;
  runtime.change((state) => {
    for (const [stepKey, step] of Object.entries(state.steps)) {
      step.status = stepKey === key ? 'running' : 'success';
      step.cycle = 1;
      if (step.kind === 'activity') {
        step.deliveryRecordRef = { kind: 'activity_record', id: `${step.activityType}-accepted` };
      }
    }
    state.position = {
      ...state.position,
      crStepKey: key,
      crStepIndex: planGate.stepIndex,
      activityType: null,
      cycle: 1,
      gateAt: 'validators',
    };
    Reflect.set(state.gates, key, budget(1));
  });
  const deliveries = definition.steps.flatMap((row) =>
    row.kind === 'activity' &&
    ['solution_architect', 'detailed_design', 'release_planner'].includes(row.activityType)
      ? [
          {
            stepKey: `cr/${row.id}`,
            activityType: row.activityType,
            recordId: `${row.activityType}-accepted`,
            payloadDigest: 'a'.repeat(64),
            ledgerDigest: 'b'.repeat(64),
          },
        ]
      : [],
  );
  const batch = planDesignCorrection({
    definition,
    definitionHash: 'frozen',
    generation: 0,
    gateStepKey: key,
    cycle: 1,
    rejected: [
      {
        validator: 'plan_review_l2',
        recordId: 'review',
        outputData: {
          failedList: [
            {
              source: 'reviewer',
              reviewer: 'plan_review_l2',
              producer: 'detailed_design',
              obligationId: 'design#1',
              ledgerDigest: 'b'.repeat(64),
              deliveryRecordId: 'detailed_design-accepted',
              reason: 'Fix behavior',
              toHold: 'Behavior specified',
              anchor: 'overview',
              findingId: 'F1',
            },
          ],
        },
      },
    ],
    deliveries,
    oldPhaseIds: [],
    assurance: { level: 3, pinned: true, oneWayDoor: true },
    budgets: runtime.state.gates,
  });
  if (batch === null) throw new Error('missing correction batch');
  return { runtime, planGate, key, deliveries, batch };
}
describe('canonical design correction state', () => {
  it('captures explicit accepted pointers despite misleading newer mixed record IDs', async () => {
    const f = fixture();
    const capture = vi.fn(({ deliveries }: { deliveries: { recordId: string }[] }) => {
      expect(deliveries.map((delivery) => delivery.recordId)).toEqual(
        f.deliveries.map((delivery) => delivery.recordId),
      );
      return Promise.resolve({ ok: true as const, deliveries: f.deliveries });
    });
    const system = {
      captureAcceptedDesignDeliveriesFn: capture,
      prepareDesignCorrectionFn: () => Promise.resolve({ reused: false }),
      loadDesignCorrectionBatchFn: () => Promise.resolve({ ok: true as const, batch: f.batch }),
    };
    expect(await reviewedDesignDeliveries(f.runtime, system, f.planGate, 1)).toEqual(f.deliveries);
    expect(await reviewedDesignDeliveries(f.runtime, system, f.planGate, 1)).toEqual(f.deliveries);
    expect(capture).toHaveBeenCalledTimes(1);
  });
  it('carries consumed counts and grants into a new physical cycle and preserves accepted CR controls', () => {
    const f = fixture();
    f.runtime.change((state) => {
      state.designCorrection = {
        ref: { kind: 'record_bundle', id: 'batch' },
        stage: 'prepared',
        generation: 0,
        executionEpoch: 0,
        originGateKey: f.key,
        targetKeys: f.batch.targets.map((target) => target.stepKey),
      };
      state.inputs.push({
        id: 'pause',
        generation: 0,
        parkId: null,
        position: { stepKey: f.key, cycle: 1, seq: state.seq },
        kind: 'pause',
        source: { kind: 'control', id: 'pause-source' },
      });
    });
    const next = reopenDesignCorrection(f.runtime.state, f.batch);
    expect(next.executionEpoch).toBe(1);
    expect(next.inputs.map((input) => input.id)).toContain('pause');
    expect(next.gates[f.key]).toMatchObject({
      cycle: 2,
      reviewRounds: 1,
      roundAllowance: 7,
      baseRoundAllowance: 5,
      reviewStartedCycle: 0,
      reviewReservedCycle: 0,
      decisions: {},
    });
    expect(next.designCorrection?.stage).toBe('reopened');
    const target = f.batch.targets[0];
    if (target === undefined) throw new Error('missing target');
    expect(next.steps[target.stepKey]).toMatchObject({
      status: 'pending',
      assuranceLevel: 3,
      assurancePinned: true,
      oneWayDoor: true,
      incomingCorrection: { ref: { id: 'batch' }, targetKey: target.stepKey },
    });
    expect(next.steps[target.stepKey]?.deliveryRecordRef).toBeUndefined();
    expect(() => reopenDesignCorrection(next, f.batch)).toThrow('prepared');
    const laterRedo = clearFor(next, {
      kind: 'redo',
      targetStepKey: f.batch.producer.stepKey,
    }).state;
    expect(laterRedo.designCorrection).toBeUndefined();
    expect(laterRedo.designCorrectionHistoryRef).toEqual({ kind: 'record_bundle', id: 'batch' });
    const recovered = clearFor(next, {
      kind: 'recover_restart',
      targetStepKey: f.batch.producer.stepKey,
      reservedGeneration: 1,
    }).state;
    expect(recovered.designCorrectionHistoryRef).toEqual({ kind: 'record_bundle', id: 'batch' });
    const terminal = clearFor(next, {
      kind: 'terminal',
      outcome: 'cancelled',
      at: '2026-10-23T12:00:00Z',
    }).state;
    expect(terminal.designCorrection?.ref.id).toBe('batch');
    expect(
      Object.values(laterRedo.steps).every((step) => step.incomingCorrection === undefined),
    ).toBe(true);
  });
  it('keeps delivered findings unresolved until their exact new review or person override', () => {
    const f = fixture();
    f.runtime.change((state) => {
      state.designCorrection = {
        ref: { kind: 'record_bundle', id: 'batch' },
        stage: 'prepared',
        generation: 0,
        executionEpoch: 0,
        originGateKey: f.key,
        targetKeys: f.batch.targets.map((target) => target.stepKey),
      };
    });
    const state = reopenDesignCorrection(f.runtime.state, f.batch);
    const target = f.batch.targets[0];
    if (target === undefined) throw new Error('no target');
    const opening = new Map(Object.entries(state.steps)).get(target.stepKey);
    if (opening === undefined) throw new Error('no opening');
    opening.deliveryRecordRef = { kind: 'activity_record', id: 'corrected-delivery' };
    recordCorrectionDelivery(state, target.stepKey, 'corrected-delivery');
    expect(state.designCorrection?.progress?.[target.stepKey]?.stage).toBe('delivered');
    const review: CrProgressGate = {
      ...budget(2),
      reviewRounds: 2,
      outcome: 'passed',
      decisions: {
        design_review_l2: { recordId: 'new-review', status: 'success', verdict: 'rejected' },
      },
    };
    Reflect.set(state.gates, target.reviewGateKey, review);
    expect(() => {
      resolveCorrectionReview(state, target.reviewGateKey, ['design_review_l2']);
    }).toThrow('matching new accepted review');
    const decision = review.decisions['design_review_l2'];
    if (decision === undefined) throw new Error('no decision');
    decision.verdict = 'approved';
    resolveCorrectionReview(state, target.reviewGateKey, ['design_review_l2']);
    expect(state.designCorrection?.progress?.[target.stepKey]).toMatchObject({
      stage: 'resolved',
      deliveryRef: { id: 'corrected-delivery' },
      reviewRefs: [{ id: 'new-review' }],
    });
    opening.deliveryRecordRef = { kind: 'activity_record', id: 'next-corrected-delivery' };
    recordCorrectionDelivery(state, target.stepKey, 'next-corrected-delivery');
    expect(state.designCorrection?.progress?.[target.stepKey]?.stage).toBe('delivered');
    overrideCorrectionReview(state, target.reviewGateKey, {
      kind: 'control',
      id: 'explicit-person-override',
    });
    expect(state.designCorrection?.progress?.[target.stepKey]).toMatchObject({
      stage: 'overridden',
      overrideRef: { id: 'explicit-person-override' },
    });
    state.designCorrectionHistoryRef = { kind: 'record_bundle', id: 'latest-progress-journal' };
    expect(designCorrectionProgressJournal(state)).toMatchObject({
      purpose: 'design_correction_progress',
      batchRef: { id: 'batch' },
      previousRef: { id: 'latest-progress-journal' },
    });
    expect(
      clearFor(state, { kind: 'redo', targetStepKey: f.batch.producer.stepKey }).state
        .designCorrectionHistoryRef?.id,
    ).toBe('latest-progress-journal');
  });
  it('links a consecutive correction batch to the latest progress journal', async () => {
    const f = fixture();
    f.runtime.evidence.set('reviewed', { cycle: 1, deliveries: f.deliveries });
    f.runtime.change((state) => {
      const gate = new Map(Object.entries(state.gates)).get(f.key);
      if (gate === undefined) throw new Error('no gate');
      gate.reviewedDeliveriesRef = { kind: 'record_bundle', id: 'reviewed' };
      state.designCorrection = {
        ref: { kind: 'record_bundle', id: 'old-batch' },
        stage: 'reopened',
        generation: 0,
        executionEpoch: 0,
        originGateKey: f.key,
        targetKeys: f.batch.targets.map((target) => target.stepKey),
      };
      const planner = new Map(Object.entries(state.steps)).get(f.batch.producer.stepKey);
      if (planner === undefined) throw new Error('no planner');
      planner.incomingCorrection = {
        ref: { kind: 'record_bundle', id: 'old-batch' },
        targetKey: f.batch.producer.stepKey,
      };
      state.designCorrectionHistoryRef = { kind: 'record_bundle', id: 'latest-progress' };
    });
    await expect(
      retainDesignCorrection(f.runtime, noEvidenceRead, f.planGate, 1, [
        {
          validator: 'plan_review_l2',
          recordId: 'review',
          outputData: { failedList: f.batch.originalFailedList },
        },
      ]),
    ).rejects.toBeInstanceOf(DesignCorrectionPending);
    expect(f.runtime.state.designCorrection?.previousRef?.id).toBe('latest-progress');
    expect(
      Object.values(f.runtime.state.steps).every((step) => step.incomingCorrection === undefined),
    ).toBe(true);
    const ref = f.runtime.state.designCorrection?.ref;
    if (ref === undefined) throw new Error('no retained batch');
    expect(f.runtime.evidence.get(ref.id)?.['previousRef']).toEqual({
      kind: 'record_bundle',
      id: 'latest-progress',
    });
  });

  // Plan-review-on-the-shared-doer-reviewer-base 5.4: the batch is saved as version 2 behind its
  // marker, and as version 1's bytes on a history recorded before it — the bytes the size bound
  // is checked over, so the old history replays its bound as it was.
  it('saves version 2 behind its marker, and version 1’s bytes on a history from before it', async () => {
    const saved = async (taken: boolean): Promise<Record<string, unknown>> => {
      markers.taken = taken;
      try {
        const f = fixture();
        f.runtime.evidence.set('reviewed', { cycle: 1, deliveries: f.deliveries });
        f.runtime.change((state) => {
          const gate = new Map(Object.entries(state.gates)).get(f.key);
          if (gate === undefined) throw new Error('no gate');
          gate.reviewedDeliveriesRef = { kind: 'record_bundle', id: 'reviewed' };
        });
        await expect(
          retainDesignCorrection(f.runtime, noEvidenceRead, f.planGate, 1, [
            {
              validator: 'plan_review_l2',
              recordId: 'review',
              outputData: { failedList: f.batch.originalFailedList },
            },
          ]),
        ).rejects.toBeInstanceOf(DesignCorrectionPending);
        const ref = f.runtime.state.designCorrection?.ref;
        if (ref === undefined) throw new Error('no retained batch');
        return f.runtime.evidence.get(ref.id)?.['batch'] as Record<string, unknown>;
      } finally {
        markers.taken = true;
      }
    };
    const v2 = await saved(true);
    const v1 = await saved(false);
    expect(v2).toMatchObject({ version: 2, producer: { activityType: 'release_planner' } });
    expect(v2).not.toHaveProperty('planner');
    expect(v1).toMatchObject({ version: 1 });
    expect(v1).not.toHaveProperty('producer');
    expect(JSON.stringify(v1)).toBe(
      JSON.stringify(asVersion1Batch(v2 as unknown as DesignCorrectionBatch)),
    );
  });
});
