import type { CrEvidenceRef, CrProgressState } from '@rogo/api-schemas';
import {
  correctionProducerOf,
  DesignCorrectionRefusedError,
  type RecordedDesignCorrectionBatch,
} from '../review-protocol/design-correction.js';

type Progress = NonNullable<NonNullable<CrProgressState['designCorrection']>['progress']>;
export function initialCorrectionProgress(batch: RecordedDesignCorrectionBatch): Progress {
  const progress: Progress = {};
  for (const target of batch.targets)
    Reflect.set(progress, target.stepKey, {
      stage: 'pending',
      reviewGateKey: target.reviewGateKey,
      minimumReviewCycle:
        (new Map(Object.entries(batch.budgets)).get(target.reviewGateKey)?.cycle ?? 0) + 1,
    });
  // The doer side read through the one accessor: a batch a history recorded spells it `planner`.
  const producer = correctionProducerOf(batch);
  if (producer.entryIndexes.length > 0)
    Reflect.set(progress, producer.stepKey, {
      stage: 'pending',
      reviewGateKey: batch.origin.gateStepKey,
      minimumReviewCycle: batch.origin.cycle + 1,
    });
  return progress;
}
export function recordCorrectionDelivery(
  state: CrProgressState,
  key: string,
  recordId: string,
): void {
  const operation = state.designCorrection;
  const target = new Map(Object.entries(operation?.progress ?? {})).get(key);
  if (operation?.stage !== 'reopened' || target === undefined) return;
  if (target.stage === 'delivered' && target.deliveryRef?.id === recordId) return;
  target.stage = 'delivered';
  target.deliveryRef = { kind: 'activity_record', id: recordId };
  delete target.reviewRefs;
  delete target.overrideRef;
}
export function resolveCorrectionReview(
  state: CrProgressState,
  key: string,
  reviewers: readonly string[],
): void {
  const operation = state.designCorrection;
  if (operation?.stage !== 'reopened') return;
  const gate = new Map(Object.entries(state.gates)).get(key);
  for (const [openingKey, target] of Object.entries(operation.progress ?? {})) {
    if (
      target.reviewGateKey !== key ||
      target.stage === 'resolved' ||
      target.stage === 'overridden'
    )
      continue;
    const opening = new Map(Object.entries(state.steps)).get(openingKey);
    const refs = Object.entries(gate?.decisions ?? {}).flatMap(([type, decision]) =>
      reviewers.includes(type) &&
      decision.status === 'success' &&
      decision.verdict === 'approved' &&
      decision.recordId !== null
        ? [{ kind: 'activity_record' as const, id: decision.recordId }]
        : [],
    );
    if (
      target.stage !== 'delivered' ||
      target.deliveryRef?.id !== opening?.deliveryRecordRef?.id ||
      gate?.outcome !== 'passed' ||
      gate.cycle < target.minimumReviewCycle ||
      refs.length === 0
    )
      throw new DesignCorrectionRefusedError(
        'corrected delivery has no matching new accepted review',
      );
    target.stage = 'resolved';
    target.reviewRefs = refs;
    if (opening !== undefined) delete opening.incomingCorrection;
  }
}
export function overrideCorrectionReview(
  state: CrProgressState,
  key: string,
  ref: CrEvidenceRef,
): void {
  const operation = state.designCorrection;
  if (operation?.stage !== 'reopened') return;
  for (const [openingKey, target] of Object.entries(operation.progress ?? {}))
    if (target.reviewGateKey === key) {
      target.stage = 'overridden';
      target.overrideRef = ref;
      const opening = new Map(Object.entries(state.steps)).get(openingKey);
      if (opening !== undefined) delete opening.incomingCorrection;
    }
}
export function designCorrectionProgressJournal(
  state: CrProgressState,
): Record<string, unknown> | null {
  const operation = state.designCorrection;
  if (operation?.progress === undefined) return null;
  return {
    purpose: 'design_correction_progress',
    version: 1,
    generation: state.generation,
    executionEpoch: state.executionEpoch,
    batchRef: operation.ref,
    progress: operation.progress,
    ...(state.designCorrectionHistoryRef === undefined
      ? {}
      : { previousRef: state.designCorrectionHistoryRef }),
  };
}
