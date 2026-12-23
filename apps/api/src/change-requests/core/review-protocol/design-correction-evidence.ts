// Boundary validation for bulky immutable correction batches; never imported by workflows.
//
// Two versions are read (plan-review-on-the-shared-doer-reviewer-base 5.4): version 2 names its doer
// side `producer` with its activity type; version 1, saved before it, spelled it `planner` and named
// none (`LEGACY_CORRECTION_PRODUCER`). Both decode to the one shape every consumer reads, its doer
// side `producer` — a version-1 batch's exactly as it was saved. Which upstream doers a batch may
// target is the frozen origin gate's (`upstreamProducersOfGate`), held against the frozen
// definition by the preparation (`pipeline/design-correction/prepare.ts` `validateFrozenBatch`);
// what holds of the batch alone is held here.
import {
  completionRemedySchema,
  crProgressGateSchema,
  findingOriginSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import { LEGACY_CORRECTION_PRODUCER } from '../pipeline/legacy-row-declarations.js';
import {
  type CorrectionProducer,
  correctionEntryBelongsToTarget,
  correctionOriginsMatch,
  type DesignCorrectionBatch,
  unroutedCompletion,
} from './design-correction.js';
import type { FailedEntry } from './failed-list.js';
import { failedEntryId } from './failed-list.js';

const text = z.string().min(1);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const failedEntry = z.discriminatedUnion('source', [
  z.strictObject({
    source: z.literal('reviewer'),
    reviewer: text,
    producer: text,
    obligationId: text,
    ledgerDigest: text.nullable(),
    deliveryRecordId: text.nullable(),
    reason: text,
    toHold: z.string().nullable(),
    anchor: z.string().nullable(),
    findingId: z.string().nullable(),
    origin: findingOriginSchema.optional(),
    files: z.array(text).optional(),
    problem: text.optional(),
    // A per-file entry's file, and the part its finding targets (verified-review-cycle 5.2): a
    // plan reviewer's entries carry them, and so does an escape (5.7).
    file: text.optional(),
    target: text.optional(),
  }),
  z.strictObject({
    source: z.literal('verifier'),
    reviewer: text,
    recordId: text.nullable(),
    output: text,
    files: z.array(text),
    completion: z
      .strictObject({ assessmentDigest: text, action: completionRemedySchema })
      .optional(),
  }),
  z.strictObject({
    source: z.literal('person'),
    reviewer: text,
    recordId: text.nullable(),
    comment: text,
    anchor: z.string().nullable(),
    toHold: z.string().nullable(),
  }),
  z.strictObject({
    source: z.literal('plan'),
    phaseId: text,
    stepId: text,
    deliveryRecordId: text,
    reason: text,
    files: z.array(text),
  }),
]);
export const correctionDeliverySchema = z.strictObject({
  stepKey: text,
  activityType: text,
  recordId: text,
  payloadDigest: text,
  ledgerDigest: text.nullable(),
});
const target = z.strictObject({
  stepKey: text,
  activityType: text,
  stepIndex: count,
  reviewGateKey: text,
  entryIndexes: z.array(count).min(1),
  base: correctionDeliverySchema,
});
const batchBody = {
  operationKey: text,
  origin: z.strictObject({
    generation: count,
    gateStepKey: text,
    cycle: count,
    definitionHash: text,
  }),
  originalFailedList: z.array(failedEntry).min(1),
  entries: z
    .array(
      z.strictObject({ originalIndex: count, originalEntryId: text, sourceReviewRecordId: text }),
    )
    .min(1),
  targets: z.array(target).min(1),
  rewindStepKey: text,
  rewindStepIndex: count,
  clearStepKeys: z.array(text).min(1),
  oldPhaseIds: z.array(text),
  assurance: z.strictObject({
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    pinned: z.boolean(),
    oneWayDoor: z.boolean(),
  }),
  budgets: z.record(text, crProgressGateSchema),
};
const producerSide = {
  stepKey: text,
  entryIndexes: z.array(count),
  base: correctionDeliverySchema.nullable(),
};
const batchSchema = z.discriminatedUnion('version', [
  z.strictObject({
    version: z.literal(1),
    ...batchBody,
    planner: z.strictObject(producerSide),
  }),
  z.strictObject({
    version: z.literal(2),
    ...batchBody,
    producer: z.strictObject({ activityType: text, ...producerSide }),
  }),
]);

// A parsed entry with its absent optional fields left out, as `FailedEntry` spells them.
function exactEntry(entry: z.infer<typeof failedEntry>): FailedEntry {
  if (entry.source === 'verifier') {
    const { completion, ...rest } = entry;
    return { ...rest, ...(completion === undefined ? {} : { completion }) };
  }
  if (entry.source !== 'reviewer') return entry;
  const { file, target, ...rest } = entry;
  return {
    ...rest,
    ...(file !== undefined && { file }),
    ...(target !== undefined && { target }),
  };
}

// The doer side of a parsed batch, read from either spelling, and the activity type it is of.
function producerOf(parsed: z.infer<typeof batchSchema>): {
  producer: CorrectionProducer;
  activityType: string;
} {
  if (parsed.version === 1)
    return { producer: parsed.planner, activityType: LEGACY_CORRECTION_PRODUCER };
  return { producer: parsed.producer, activityType: parsed.producer.activityType };
}

export function decodeDesignCorrectionBatch(value: unknown): DesignCorrectionBatch {
  const parsed = batchSchema.parse(value);
  const { producer, activityType } = producerOf(parsed);
  const batch: DesignCorrectionBatch = {
    version: parsed.version,
    operationKey: parsed.operationKey,
    origin: parsed.origin,
    originalFailedList: parsed.originalFailedList.map((entry) => exactEntry(entry)),
    entries: parsed.entries,
    targets: parsed.targets,
    producer,
    rewindStepKey: parsed.rewindStepKey,
    rewindStepIndex: parsed.rewindStepIndex,
    clearStepKeys: parsed.clearStepKeys,
    oldPhaseIds: parsed.oldPhaseIds,
    assurance: parsed.assurance,
    budgets: parsed.budgets,
  };
  const owned = [...batch.targets.flatMap((item) => item.entryIndexes), ...producer.entryIndexes];
  if (
    batch.entries.length !== batch.originalFailedList.length ||
    !correctionOriginsMatch(batch.originalFailedList, batch.entries) ||
    batch.entries.some((entry, index) => {
      const failed = batch.originalFailedList.at(index);
      return (
        failed === undefined ||
        entry.originalIndex !== index ||
        entry.originalEntryId !== failedEntryId(failed, index)
      );
    }) ||
    owned.length !== batch.originalFailedList.length ||
    new Set(owned).size !== owned.length ||
    owned.some((index) => index >= batch.originalFailedList.length) ||
    new Set(batch.targets.map((item) => item.stepKey)).size !== batch.targets.length ||
    batch.targets[0]?.stepKey !== batch.rewindStepKey ||
    batch.targets[0].stepIndex !== batch.rewindStepIndex ||
    batch.targets.some(
      (item) => item.base.stepKey !== item.stepKey || item.base.activityType !== item.activityType,
    ) ||
    batch.targets.some((item) => item.activityType === activityType) ||
    (producer.entryIndexes.length > 0 && producer.base === null) ||
    (producer.base !== null &&
      (producer.base.stepKey !== producer.stepKey || producer.base.activityType !== activityType))
  )
    throw new Error('Correction evidence has inconsistent provenance or subset ownership');
  // A finding on a target's design stays with that target: the producer is handed none of them.
  const targeted = new Set(batch.targets.map((item) => item.activityType));
  if (
    unroutedCompletion(
      batch.originalFailedList,
      new Set(batch.targets.flatMap((target) => target.entryIndexes)),
    )
  )
    throw new Error('Correction evidence leaves a design finding with the planner');
  if (
    producer.entryIndexes.some((index) => {
      const entry = batch.originalFailedList.at(index);
      return entry?.source === 'reviewer' && targeted.has(entry.producer);
    })
  )
    throw new Error('Correction evidence leaves a design finding with the planner');
  for (const item of batch.targets)
    for (const index of item.entryIndexes) {
      if (!correctionEntryBelongsToTarget(batch, item, index))
        throw new Error('Correction evidence target contradicts its reviewed delivery');
    }
  return batch;
}
