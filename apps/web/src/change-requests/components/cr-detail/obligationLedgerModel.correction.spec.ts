import { describe, expect, it } from 'vitest';

import { activityStep } from '../../../shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { GATE_ID, LEDGER, PRODUCER } from './__fixtures__/gateCycle';
import { designOne, designTwo, l3One, l3Two, reviseSnapshot } from './__fixtures__/reviseStamps';
import { producerRecordFor, reviewersFor } from './obligationLedgerModel';

function correctionWorld() {
  const openingKey = 'cr/open-design';
  const base = {
    stepKey: openingKey,
    activityType: PRODUCER,
    recordId: designTwo.id,
    payloadDigest: 'accepted-payload',
    ledgerDigest: LEDGER.digest,
  };
  const corrected: ActivityRecordRow = {
    ...designTwo,
    id: 'corrected-design',
    inputData: {
      designCorrection: {
        operationKey: JSON.stringify([0, 'cr/plan-gate', 1, ['plan-rejected']]),
        base,
      },
    },
  };
  const reviewThree = {
    ...l3Two,
    id: 'design-review-three',
    inputData: { parameters: { cycle: 3 } },
  };
  const planOne: ActivityRecordRow = {
    ...l3One,
    id: 'plan-rejected',
    activityType: 'plan_review_l3',
    inputData: { reviewedDeliveries: [base], parameters: { cycle: 1 } },
  };
  const planTwo: ActivityRecordRow = {
    ...l3Two,
    id: 'plan-approved',
    activityType: 'plan_review_l3',
    inputData: {
      reviewedDeliveries: [{ ...base, recordId: corrected.id, payloadDigest: 'corrected-payload' }],
      parameters: { cycle: 2 },
    },
  };
  const snapshot = reviseSnapshot([
    designOne,
    l3One,
    designTwo,
    l3Two,
    planOne,
    corrected,
    reviewThree,
    planTwo,
  ]);
  snapshot.workflowDefinition.steps.unshift(
    activityStep({ id: 'open-design', activityType: PRODUCER }),
  );
  snapshot.projection.state.executionEpoch = 1;
  snapshot.projection.state.designCorrection = {
    ref: { kind: 'record_bundle', id: 'correction-batch' },
    stage: 'reopened',
    generation: 0,
    executionEpoch: 1,
    originGateKey: 'cr/plan-gate',
    targetKeys: [openingKey],
    progress: {
      [openingKey]: {
        stage: 'resolved',
        reviewGateKey: `cr/${GATE_ID}`,
        minimumReviewCycle: 3,
        deliveryRef: { kind: 'activity_record', id: corrected.id },
        reviewRefs: [{ kind: 'activity_record', id: reviewThree.id }],
      },
    },
  };
  return { snapshot, corrected, reviewThree, planOne, planTwo, base, openingKey };
}

describe('exact historical review bindings across a design correction', () => {
  it('keeps original, revised and corrected design reviewer columns on their exact deliveries', () => {
    const { snapshot, corrected } = correctionWorld();
    const ids = (record: ActivityRecordRow) =>
      reviewersFor(record, snapshot, (type) => type).map((reviewer) => reviewer.key);
    expect(ids(designOne)).toEqual([l3One.id]);
    expect(ids(designTwo)).toEqual([l3Two.id, 'plan-rejected']);
    expect(ids(corrected)).toEqual(['design-review-three', 'plan-approved']);
  });

  it('resolves each historical review to the exact original, revised or corrected producer', () => {
    const { snapshot, corrected, reviewThree, planOne, planTwo } = correctionWorld();
    expect(producerRecordFor(l3One, PRODUCER, snapshot)?.id).toBe(designOne.id);
    expect(producerRecordFor(l3Two, PRODUCER, snapshot)?.id).toBe(designTwo.id);
    expect(producerRecordFor(reviewThree, PRODUCER, snapshot)?.id).toBe(corrected.id);
    expect(producerRecordFor(planOne, PRODUCER, snapshot)?.id).toBe(designTwo.id);
    expect(producerRecordFor(planTwo, PRODUCER, snapshot)?.id).toBe(corrected.id);
  });

  it('allows a corrected ledger to differ from its exact original base ledger', () => {
    const { snapshot, corrected, reviewThree } = correctionWorld();
    const digest = 'abcdef0123456789';
    corrected.outputData = {
      ...corrected.outputData,
      obligationLedger: { ...LEDGER, digest },
    };
    reviewThree.outputData = {
      ...reviewThree.outputData,
      attestedLedgers: { [PRODUCER]: digest },
    };
    expect(producerRecordFor(reviewThree, PRODUCER, snapshot)?.id).toBe(corrected.id);
    expect(
      reviewersFor(corrected, snapshot, (type) => type).map((reviewer) => reviewer.key),
    ).toContain(reviewThree.id);
  });

  it.each([
    'malformed',
    'duplicate',
    'missing',
    'foreign-cr',
    'foreign-phase',
    'foreign-type',
    'foreign-opening',
    'ledger',
  ])('does not replace an invalid explicit %s delivery reference with a digest match', (failure) => {
    const { snapshot, corrected, planTwo, base } = correctionWorld();
    const ref = { ...base, recordId: corrected.id };
    let refs: unknown = [ref];
    if (failure === 'malformed') refs = [{ recordId: corrected.id }];
    if (failure === 'duplicate') refs = [ref, ref];
    if (failure === 'missing') ref.recordId = 'missing';
    if (failure === 'foreign-cr') corrected.changeRequestId = 'another-cr';
    if (failure === 'foreign-phase') corrected.phaseId = 'another-phase';
    if (failure === 'foreign-type') corrected.activityType = 'another-producer';
    if (failure === 'foreign-opening') ref.stepKey = 'cr/another-opening';
    if (failure === 'ledger') ref.ledgerDigest = 'different-ledger';
    planTwo.inputData = { reviewedDeliveries: refs };
    expect(producerRecordFor(planTwo, PRODUCER, snapshot)).toBeNull();
    expect(
      reviewersFor(corrected, snapshot, (type) => type).map((reviewer) => reviewer.key),
    ).not.toContain(planTwo.id);
    expect(
      reviewersFor(designTwo, snapshot, (type) => type).map((reviewer) => reviewer.key),
    ).not.toContain(planTwo.id);
  });

  it.each([
    'generation',
    'epoch',
    'operation',
    'stage',
    'kind',
    'minimum-cycle',
    'verdict',
    'missing-review',
  ])('refuses an invalid canonical correction %s binding without showing the original review', (failure) => {
    const { snapshot, corrected, reviewThree, openingKey } = correctionWorld();
    const state = snapshot.projection.state;
    const operation = state.designCorrection;
    const progress = new Map(Object.entries(operation?.progress ?? {})).get(openingKey);
    if (operation === undefined || progress === undefined)
      throw new Error('missing fixture progress');
    if (failure === 'generation') state.generation += 1;
    if (failure === 'epoch') state.executionEpoch += 1;
    if (failure === 'operation') operation.originGateKey = 'cr/different-plan-gate';
    if (failure === 'stage') progress.stage = 'delivered';
    if (failure === 'kind') progress.deliveryRef = { kind: 'event', id: corrected.id };
    if (failure === 'minimum-cycle') progress.minimumReviewCycle = 4;
    if (failure === 'missing-review') delete progress.reviewRefs;
    if (failure === 'verdict')
      reviewThree.outputData = { ...reviewThree.outputData, decision: 'rejected' };
    expect(producerRecordFor(reviewThree, PRODUCER, snapshot)).toBeNull();
    expect(
      reviewersFor(corrected, snapshot, (type) => type).map((reviewer) => reviewer.key),
    ).toEqual(['plan-approved']);
  });
});
