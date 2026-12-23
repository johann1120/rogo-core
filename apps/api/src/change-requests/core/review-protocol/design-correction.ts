// Frozen-definition routing for upstream design findings at a gate that routes them (the plan
// gate). Pure and workflow-safe. Which gate routes, and to which upstream doers, is read off its
// frozen row — the level declaration's fields the step tables wrote on it, or for a row frozen
// before them the legacy answers (`pipeline/legacy-row-declarations.ts`) — never off a name
// (plan-review-on-the-shared-doer-reviewer-base 5.3).
import type { CrProgressGate } from '@rogo/api-schemas';
import { completionGateHandoffOf } from '../domain/completion-action-routing.js';
import type { CorrectionDelivery } from '../domain/design-correction.js';
import type { WorkflowDefinitionRow, WorkflowStepRow } from '../domain/workflow.js';
import {
  LEGACY_CORRECTION_PRODUCER,
  routesDesignCorrections,
  upstreamProducersOfGate,
} from '../pipeline/legacy-row-declarations.js';
import {
  type FailedEntry,
  failedEntryId,
  failedListOfRound,
  type RoundVerdict,
} from './failed-list.js';

import { validFindingOrigin } from './finding-projection.js';
import { DesignCorrectionRefusedError } from './refusal.js';

export type { CorrectionDelivery } from '../domain/design-correction.js';
export { DesignCorrectionRefusedError } from './refusal.js';
export interface CorrectionEntry {
  readonly originalIndex: number;
  readonly originalEntryId: string;
  readonly sourceReviewRecordId: string;
}
export interface CorrectionTarget {
  readonly stepKey: string;
  readonly activityType: string;
  readonly stepIndex: number;
  readonly reviewGateKey: string;
  readonly entryIndexes: readonly number[];
  readonly base: CorrectionDelivery;
}
// The batch's doer side at its origin gate: the gate's own producer, sent back the findings no
// upstream target owns (5.4 — `producer`, the codebase's word for a doer whose delivery is reviewed;
// a version-1 batch spelled it `planner`). Version 2 names its activity type; a version-1 batch named
// none, its producer being the plan gate's (`LEGACY_CORRECTION_PRODUCER`).
export interface CorrectionProducer {
  readonly activityType?: string;
  readonly stepKey: string;
  readonly entryIndexes: readonly number[];
  readonly base: CorrectionDelivery | null;
}
interface DesignCorrectionBatchBody {
  readonly operationKey: string;
  readonly origin: {
    readonly generation: number;
    readonly gateStepKey: string;
    readonly cycle: number;
    readonly definitionHash: string;
  };
  readonly originalFailedList: readonly FailedEntry[];
  readonly entries: readonly CorrectionEntry[];
  readonly targets: readonly CorrectionTarget[];
  readonly rewindStepKey: string;
  readonly rewindStepIndex: number;
  readonly clearStepKeys: readonly string[];
  readonly oldPhaseIds: readonly string[];
  readonly assurance: {
    readonly level: 1 | 2 | 3;
    readonly pinned: boolean;
    readonly oneWayDoor: boolean;
  };
  readonly budgets: Readonly<Record<string, CrProgressGate>>;
}
/** A correction batch as planned (version 2) or decoded (either version, its doer side `producer`). */
export interface DesignCorrectionBatch extends DesignCorrectionBatchBody {
  readonly version: 1 | 2;
  readonly producer: CorrectionProducer;
}
/** A version-1 batch as it was saved and recorded, its doer side spelled `planner`. */
export interface Version1DesignCorrectionBatch extends DesignCorrectionBatchBody {
  readonly version: 1;
  readonly planner: Omit<CorrectionProducer, 'activityType'>;
  readonly producer?: undefined;
}
/**
 * A batch as a workflow may hold it: planned, decoded, or the result a history recorded before
 * version 2 (spelled `planner`). Read its doer side through `correctionProducerOf` only.
 */
export type RecordedDesignCorrectionBatch = DesignCorrectionBatch | Version1DesignCorrectionBatch;

/** The batch's doer side, whichever spelling holds it — the one accessor every consumer reads. */
export function correctionProducerOf(batch: RecordedDesignCorrectionBatch): CorrectionProducer {
  return batch.producer ?? batch.planner;
}

/** The activity type of the batch's doer side: what version 2 names, else the plan gate's. */
export function correctionProducerTypeOf(batch: RecordedDesignCorrectionBatch): string {
  return correctionProducerOf(batch).activityType ?? LEGACY_CORRECTION_PRODUCER;
}

/**
 * A planned batch spelled as version 1, byte for byte what a history recorded before version 2
 * planned and saved (its size bound is checked over these bytes): `planner` in `producer`'s place,
 * no activity type.
 */
export function asVersion1Batch(batch: DesignCorrectionBatch): Version1DesignCorrectionBatch {
  const { stepKey, entryIndexes, base } = correctionProducerOf(batch);
  return {
    version: 1,
    operationKey: batch.operationKey,
    origin: batch.origin,
    originalFailedList: batch.originalFailedList,
    entries: batch.entries,
    targets: batch.targets,
    planner: { stepKey, entryIndexes, base },
    rewindStepKey: batch.rewindStepKey,
    rewindStepIndex: batch.rewindStepIndex,
    clearStepKeys: batch.clearStepKeys,
    oldPhaseIds: batch.oldPhaseIds,
    assurance: batch.assurance,
    budgets: batch.budgets,
  };
}
// An escaped finding (verified-review-cycle 5.7) a design gate's reviewer recorded, outstanding:
// no corrected delivery of its producer has been handed it yet (`outstanding-escapes.ts`). Routed
// to a design correction beside the plan gate's own findings (7.2).
export interface EscapedDesignEntry {
  entry: Extract<FailedEntry, { source: 'reviewer' }>;
  // The review that recorded it.
  reviewRecordId: string;
}
export interface DesignCorrectionInput {
  readonly completionReasons?: boolean;
  readonly definition: WorkflowDefinitionRow;
  readonly definitionHash: string;
  readonly generation: number;
  readonly gateStepKey: string;
  readonly cycle: number;
  readonly rejected: readonly RoundVerdict[];
  readonly deliveries: readonly CorrectionDelivery[];
  readonly oldPhaseIds: readonly string[];
  readonly assurance: DesignCorrectionBatchBody['assurance'];
  readonly budgets: Readonly<Record<string, CrProgressGate>>;
  // The design gates' outstanding escapes (7.2): routed with the plan gate's own findings, or
  // alone on an approved round. Absent: none.
  readonly escapes?: readonly EscapedDesignEntry[];
}

type Gate = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;
function refuse(reason: string): never {
  throw new DesignCorrectionRefusedError(reason);
}

export function correctionOriginsMatch(
  failures: readonly FailedEntry[],
  entries: readonly CorrectionEntry[],
): boolean {
  const seen = new Set<string>();
  return failures.every((entry, index) => {
    if (entry.source !== 'reviewer' || entry.origin === undefined) return true;
    if (
      !validFindingOrigin(entry) ||
      entry.origin.recordId !== entries.at(index)?.sourceReviewRecordId ||
      seen.has(entry.origin.id)
    )
      return false;
    seen.add(entry.origin.id);
    return true;
  });
}

/**
 * Null means the gate's ordinary producer revision (or a gate that routes no correction); a design
 * finding without an exact target is refused. Version 2: the doer side is `producer`, naming its
 * activity type — a workflow that must save what a history before it saved spells it
 * `asVersion1Batch`.
 */
export function planDesignCorrection(input: DesignCorrectionInput): DesignCorrectionBatch | null {
  const gate = input.definition.steps.find((step) => `cr/${step.id}` === input.gateStepKey);
  if (gate?.kind !== 'gate_cycle' || !routesDesignCorrections(gate.config)) return null;
  // The doers the gate's level builds on: the upstream a finding of its reviewers may target.
  const upstream = new Set(upstreamProducersOfGate(gate.config));
  const producer = gate.config.producerActivityType;
  const originalFailedList: FailedEntry[] = [];
  const entries: CorrectionEntry[] = [];
  for (const verdict of input.rejected) {
    for (const failed of correctionFailures(verdict, input.completionReasons === true)) {
      const originalIndex = originalFailedList.length;
      originalFailedList.push(failed);
      entries.push({
        originalIndex,
        originalEntryId: failedEntryId(failed, originalIndex),
        sourceReviewRecordId: verdict.recordId ?? '',
      });
    }
  }
  for (const escaped of escapesToRoute(input, upstream, gate.stepIndex, originalFailedList)) {
    const originalIndex = originalFailedList.length;
    originalFailedList.push(escaped.entry);
    entries.push({
      originalIndex,
      originalEntryId: failedEntryId(escaped.entry, originalIndex),
      sourceReviewRecordId: escaped.reviewRecordId,
    });
  }
  const designEntries = originalFailedList.flatMap((entry, index) =>
    entry.source === 'reviewer' && upstream.has(entry.producer) ? [{ entry, index }] : [],
  );
  if (designEntries.length === 0) return null;
  if (!correctionOriginsMatch(originalFailedList, entries))
    refuse('correction finding has a duplicate or foreign review origin');
  const completion =
    input.completionReasons === true ? completionGateHandoffOf(originalFailedList) : null;
  if (completion !== null && !completion.mayUseDesignCorrection) return null;
  if (entries.some((entry) => entry.sourceReviewRecordId === ''))
    refuse('rejecting review identity is missing');
  const targets = [...new Set(designEntries.map(({ entry }) => entry.producer))]
    .map((producer) => {
      const opening = resolveOpening(input.definition, producer, gate.stepIndex);
      const review = resolveReview(input.definition, producer, opening.stepIndex, gate.stepIndex);
      const selected = designEntries.filter(({ entry }) => entry.producer === producer);
      const base = exactDelivery(input.deliveries, producer, `cr/${opening.id}`);
      for (const { entry } of selected) {
        if (entry.deliveryRecordId !== null && entry.deliveryRecordId !== base.recordId)
          refuse(`${producer} reviewed delivery differs from its accepted base`);
        if (entry.ledgerDigest === null || entry.ledgerDigest !== base.ledgerDigest)
          refuse(`${producer} reviewed ledger differs from its accepted base`);
      }
      return {
        stepKey: `cr/${opening.id}`,
        activityType: producer,
        stepIndex: opening.stepIndex,
        reviewGateKey: `cr/${review.id}`,
        entryIndexes: [
          ...selected.map(({ index }) => index),
          ...completionIndexes(originalFailedList, base.recordId, review.config.levelId),
        ],
        base,
      };
    })
    .toSorted((a, b) => a.stepIndex - b.stepIndex);
  const first = targets[0] ?? refuse('no design target');
  const targetIndexes = new Set(targets.flatMap((target) => target.entryIndexes));
  if (unroutedCompletion(originalFailedList, targetIndexes)) return null;
  const producerIndexes = originalFailedList.flatMap((_, index) =>
    targetIndexes.has(index) ? [] : [index],
  );
  const opening = resolveOpening(input.definition, producer, gate.stepIndex);
  const producerKey = `cr/${opening.id}`;
  const producerBase =
    producerIndexes.length === 0 ? null : exactDelivery(input.deliveries, producer, producerKey);
  return {
    version: 2,
    operationKey: JSON.stringify([
      input.generation,
      input.gateStepKey,
      input.cycle,
      input.rejected.map((review) => review.recordId),
      ...((input.escapes ?? []).length === 0
        ? []
        : [(input.escapes ?? []).map((escaped) => escaped.reviewRecordId)]),
    ]),
    origin: {
      generation: input.generation,
      gateStepKey: input.gateStepKey,
      cycle: input.cycle,
      definitionHash: input.definitionHash,
    },
    originalFailedList,
    entries,
    targets,
    producer: {
      activityType: producer,
      stepKey: producerKey,
      entryIndexes: producerIndexes,
      base: producerBase,
    },
    rewindStepKey: first.stepKey,
    rewindStepIndex: first.stepIndex,
    clearStepKeys: input.definition.steps
      .filter((step) => step.stepIndex >= first.stepIndex)
      .map((step) => `cr/${step.id}`),
    oldPhaseIds: [...input.oldPhaseIds],
    assurance: { ...input.assurance },
    budgets: clone(input.budgets),
  };
}

function correctionFailures(verdict: RoundVerdict, completionReasons: boolean): FailedEntry[] {
  const failures = failedListOfRound([verdict]);
  return completionReasons
    ? failures
    : failures.filter((entry) => entry.source !== 'verifier' || entry.completion === undefined);
}

function completionIndexes(
  entries: readonly FailedEntry[],
  recordId: string,
  level: string | undefined,
): number[] {
  return entries.flatMap((entry, index) =>
    entry.source === 'verifier' &&
    entry.completion?.action.owner.capability === 'design_correction' &&
    entry.completion.action.owner.level === level &&
    entry.completion.action.owner.recordId === recordId
      ? [index]
      : [],
  );
}

export function unroutedCompletion(
  entries: readonly FailedEntry[],
  indexes: ReadonlySet<number>,
): boolean {
  return entries.some(
    (entry, index) =>
      entry.source === 'verifier' &&
      entry.completion !== undefined &&
      !indexes.has(index) &&
      !['repair_here', 'scoped_revise'].includes(entry.completion.action.owner.capability),
  );
}
// The escapes routed with this batch, each re-stamped on its producer's accepted delivery — the
// base the correction revises (an escape was recorded on the delivery its round reviewed, which a
// later revise may have replaced): an upstream producer's only, each concern once, none the gate's
// own findings already name.
function escapesToRoute(
  input: DesignCorrectionInput,
  upstream: ReadonlySet<string>,
  before: number,
  rejected: readonly FailedEntry[],
): EscapedDesignEntry[] {
  const seen = new Set(
    rejected.flatMap((entry) =>
      entry.source === 'reviewer'
        ? [entry.origin?.id ?? `${entry.producer}\u0000${entry.obligationId}`]
        : [],
    ),
  );
  return (input.escapes ?? []).flatMap((escaped) => {
    const { entry } = escaped;
    if (!upstream.has(entry.producer)) return [];
    const key =
      entry.origin?.id ?? `${entry.producer}\u0000${entry.obligationId}\u0000${entry.target ?? ''}`;
    const named = `${entry.producer}\u0000${entry.obligationId}`;
    if (seen.has(key) || (entry.origin === undefined && seen.has(named))) return [];
    seen.add(key);
    const opening = resolveOpening(input.definition, entry.producer, before);
    const base = exactDelivery(input.deliveries, entry.producer, `cr/${opening.id}`);
    return [
      {
        reviewRecordId: escaped.reviewRecordId,
        entry: { ...entry, deliveryRecordId: base.recordId, ledgerDigest: base.ledgerDigest },
      },
    ];
  });
}

/** Immutable batches retain typed remedies only beside a real reviewed/ledger-bound target. */
export function correctionEntryBelongsToTarget(
  batch: DesignCorrectionBatch,
  target: CorrectionTarget,
  index: number,
): boolean {
  const entry = batch.originalFailedList.at(index);
  if (entry?.source === 'reviewer') return reviewedTarget(entry, target);
  return (
    entry?.source === 'verifier' &&
    entry.completion?.action.owner.capability === 'design_correction' &&
    entry.completion.action.owner.recordId === target.base.recordId &&
    target.entryIndexes.some((other) => {
      const proof = batch.originalFailedList.at(other);
      return proof?.source === 'reviewer' && reviewedTarget(proof, target);
    })
  );
}

function reviewedTarget(
  entry: Extract<FailedEntry, { source: 'reviewer' }>,
  target: CorrectionTarget,
): boolean {
  return (
    entry.producer === target.activityType &&
    entry.ledgerDigest !== null &&
    entry.ledgerDigest === target.base.ledgerDigest &&
    (entry.deliveryRecordId === null || entry.deliveryRecordId === target.base.recordId)
  );
}

export function correctionCompletionLevelMatches(
  batch: DesignCorrectionBatch,
  target: CorrectionTarget,
  level: string | undefined,
): boolean {
  return target.entryIndexes.every((index) => {
    const entry = batch.originalFailedList.at(index);
    return (
      entry?.source !== 'verifier' ||
      entry.completion === undefined ||
      (level !== undefined && entry.completion.action.owner.level === level)
    );
  });
}

function resolveOpening(definition: WorkflowDefinitionRow, producer: string, before: number) {
  const candidates = definition.steps.filter(
    (step) => step.kind === 'activity' && step.activityType === producer && step.stepIndex < before,
  );
  if (candidates.length !== 1)
    refuse(`${producer} opening is missing or ambiguous in the frozen definition`);
  return candidates[0] ?? refuse(`${producer} opening is missing`);
}
function resolveReview(
  definition: WorkflowDefinitionRow,
  producer: string,
  after: number,
  before: number,
): Gate {
  const candidates = definition.steps.filter(
    (step): step is Gate =>
      step.kind === 'gate_cycle' &&
      step.config.producerActivityType === producer &&
      step.stepIndex > after &&
      step.stepIndex < before,
  );
  if (candidates.length !== 1)
    refuse(`${producer} review gate is missing or ambiguous in the frozen definition`);
  return candidates[0] ?? refuse(`${producer} review gate is missing`);
}
function exactDelivery(
  deliveries: readonly CorrectionDelivery[],
  producer: string,
  stepKey: string,
): CorrectionDelivery {
  const candidates = deliveries.filter(
    (delivery) => delivery.activityType === producer && delivery.stepKey === stepKey,
  );
  if (candidates.length !== 1) refuse(`${producer} accepted delivery is missing or ambiguous`);
  const base = candidates[0] ?? refuse(`${producer} accepted delivery is missing`);
  if (base.recordId === '' || base.payloadDigest === '')
    refuse(`${producer} accepted delivery has no payload identity`);
  return { ...base };
}

export function correctionSubset(
  batch: Pick<DesignCorrectionBatchBody, 'originalFailedList'>,
  indexes: readonly number[],
): FailedEntry[] {
  return indexes.map((index) => {
    if (!Number.isSafeInteger(index) || index < 0) refuse('correction subset index is unavailable');
    const entry = batch.originalFailedList.at(index);
    if (entry === undefined) refuse('correction subset index is unavailable');
    return clone(entry);
  });
}

function clone<T>(value: T): T {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Temporal's sandbox has JSON, not the host structuredClone global.
  return JSON.parse(JSON.stringify(value)) as T;
}
