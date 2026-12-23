import * as wf from '@temporalio/workflow';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import { DESIGN_CORRECTION_EVIDENCE_MAX_BYTES } from '../../../../platform/core/domain/settings/workflow.js';
import { resolveAssurance } from '../../../core/domain/assurance-level.js';
import { COMPLETION_REASON_ROUTING_PATCH } from '../../../core/domain/completion-action-routing.js';
import { validatorRoleOf } from '../../../core/domain/gate-validator-role.js';
import type { ExecuteActivityInput } from '../../../core/domain/inputs.js';
import { projectStepOutput } from '../../../core/domain/step-output-projection.js';
import type { WorkflowStepRow } from '../../../core/domain/workflow.js';
import {
  routesDesignCorrections,
  upstreamProducersOfGate,
} from '../../../core/pipeline/legacy-row-declarations.js';
import {
  asVersion1Batch,
  type CorrectionDelivery,
  correctionProducerOf,
  correctionSubset,
  DesignCorrectionRefusedError,
  type EscapedDesignEntry,
  planDesignCorrection,
  type RecordedDesignCorrectionBatch,
} from '../../../core/review-protocol/design-correction.js';
import { failedListOfRound, type RoundVerdict } from '../../../core/review-protocol/failed-list.js';
import {
  designCorrectionProgressJournal,
  initialCorrectionProgress,
} from '../../../core/state/design-correction-progress.js';
import { reopenDesignCorrection } from '../../../core/state/reopen-design-correction.js';
import type { Activities } from '../activities/index.js';
import { advanceRounds } from './run-rounds.js';
import { crStepKey, entryOf, type StateRuntime } from './state-runtime.js';
import { DOER_REVIEWER_UPSTREAM_PATCH } from './upstream.js';

type System = Pick<
  Activities,
  | 'captureAcceptedDesignDeliveriesFn'
  | 'prepareDesignCorrectionFn'
  | 'loadDesignCorrectionBatchFn'
  | 'designCorrectionEvidenceFn'
>;
type Evidence = Pick<System, 'designCorrectionEvidenceFn'>;
type Gate = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;
export class DesignCorrectionPending extends Error {}

// The marker for an escaped defect's correction (verified-review-cycle 7.2). A history that takes
// it routes the design gates' outstanding escapes (5.7) to a design correction — beside a
// rejected plan round's own findings, or alone once the plan round approved — and reopens every
// correction with an allowance of its own, sized to its scope (`reopenDesignCorrection`
// `ownAllowance`): its review gates' `roundAllowance` is raised past the rounds they already spent,
// never `reviewRounds` reset. A history recorded before it inherited the spent allowance (what
// parked CR-15) and replays doing so. `wf.patched` is asked where it decides: on a reopen, where
// a rejected plan round's captured bundle holds an escape, and on an approved plan round before
// its bundle is read (a read can be an activity, which a history from before must never see).
export const ESCAPED_DEFECT_CORRECTION_PATCH = 'escaped-defect-correction';
// The marker of a correction batch saved as version 2 (plan-review-on-the-shared-doer-reviewer-base
// 5.4): its doer side `producer`, naming its activity type. A history recorded before it planned,
// bounded and saved version 1 (`planner`) and replays doing so (`asVersion1Batch`, the same bytes);
// the bound is checked over the saved bytes, so which version is saved is a command-sequence
// decision. Asked only once a correction is planned — a round that routes none never meets it.
export const CORRECTION_BATCH_PRODUCER_PATCH = 'correction-batch-producer';
function refuse(reason: string): never {
  throw new DesignCorrectionRefusedError(reason);
}

/** Capture the exact accepted records before any plan reviewer sees them. */
export async function reviewedDesignDeliveries(
  runtime: StateRuntime,
  system: Pick<System, 'captureAcceptedDesignDeliveriesFn'>,
  row: Gate,
  cycle: number,
): Promise<CorrectionDelivery[] | undefined> {
  if (runtime.state.position.phaseId !== null || !routesDesignCorrections(row.config))
    return undefined;
  // The openings the gate's capture reads: its level's upstream doers and its own producer, as its
  // frozen row declares them (5.3).
  const producers = new Set([
    ...upstreamProducersOfGate(row.config),
    row.config.producerActivityType,
  ]);
  const key = runtime.key;
  return runtime.exclusive(`${key}:reviewed-deliveries`, async () => {
    const ref = entryOf(runtime.state.gates, key)?.reviewedDeliveriesRef;
    if (ref !== undefined) {
      const saved = await runtime.load(ref);
      if (saved['cycle'] === cycle && Array.isArray(saved['deliveries']))
        return saved['deliveries'] as CorrectionDelivery[];
    }
    const definitionHash = runtime.state.definitionHash;
    if (definitionHash === null) return refuse('plan review has no frozen definition identity');
    const generation = runtime.state.generation,
      epoch = runtime.state.executionEpoch;
    const deliveries: { stepKey: string; activityType: string; recordId: string }[] = [];
    for (const opening of runtime.input.definition.steps) {
      if (
        opening.kind !== 'activity' ||
        !producers.has(opening.activityType) ||
        opening.stepIndex >= row.stepIndex
      )
        continue;
      const delivery = acceptedOpening(runtime, opening);
      if (delivery !== null) deliveries.push(delivery);
    }
    const result = await system.captureAcceptedDesignDeliveriesFn({
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
      definitionHash,
      deliveries,
    });
    assertOwner(runtime, key, generation, epoch, cycle);
    if (!result.ok) return refuse(result.reason);
    const captured = await runtime.save('record_bundle', capturedBundle(cycle, result));
    assertOwner(runtime, key, generation, epoch, cycle);
    runtime.change((state) => {
      const gate = entryOf(state.gates, key);
      if (gate === undefined) return refuse('plan review has no gate owner');
      gate.reviewedDeliveriesRef = captured;
    });
    await runtime.checkpoint();
    assertOwner(runtime, key, generation, epoch, cycle);
    return result.deliveries;
  });
}
// A design opening's accepted delivery, or null for one its row skipped at the triage's depth (the
// detailed design at `minimal`, design-levels-adoption 9.4): it delivered nothing to capture, and
// the plan's design is the high-level one, as on a definition frozen before the split, which has no
// such row. Only a row that names a skip — none frozen before 9.1 — is passed over, so a history
// recorded before it refuses as it did. Any other opening without an accepted record refuses.
function acceptedOpening(
  runtime: StateRuntime,
  opening: Extract<WorkflowStepRow, { kind: 'activity' }>,
): { stepKey: string; activityType: string; recordId: string } | null {
  const stepKey = crStepKey(opening.id);
  const step = entryOf(runtime.state.steps, stepKey);
  if (step?.status === 'skipped' && opening.config.skipAtDepth !== undefined) return null;
  if (step?.status !== 'success') return refuse(`${opening.activityType} has no accepted opening`);
  const deliveryRef = step.deliveryRecordRef;
  const recordId = deliveryRef?.kind === 'activity_record' ? deliveryRef.id : undefined;
  if (recordId === undefined)
    return refuse(`${opening.activityType} accepted record is unavailable`);
  return { stepKey, activityType: opening.activityType, recordId };
}

// What a plan round's capture keeps: its cycle, the accepted deliveries, and the design gates'
// outstanding escapes when there are any (verified-review-cycle 7.2).
function capturedBundle(
  cycle: number,
  result: { deliveries: CorrectionDelivery[]; escapes?: EscapedDesignEntry[] },
): Record<string, unknown> {
  const escapes = result.escapes ?? [];
  return { cycle, deliveries: result.deliveries, ...(escapes.length > 0 && { escapes }) };
}

function assertOwner(
  runtime: StateRuntime,
  key: string,
  generation: number,
  epoch: number,
  cycle: number,
): void {
  if (
    runtime.state.lifecycle.kind !== 'active' ||
    runtime.state.generation !== generation ||
    runtime.state.executionEpoch !== epoch ||
    runtime.key !== key ||
    runtime.state.position.cycle !== cycle ||
    runtime.pending('redo') !== undefined ||
    runtime.pending('cancel') !== undefined
  )
    refuse('design correction execution owner changed');
}
// A plan round's correction evidence: the accepted deliveries it judged and the design gates'
// outstanding escapes. Chosen by DATA first (plan-review-on-the-shared-doer-reviewer-base 3.3,
// "Replay risks" 2–3): a bundle captured for this very cycle is read as it always was (every
// history recorded before upstream by id, and a run that crossed the deploy mid-round); without
// one, a gate whose frozen row carries its level reads the round's reviewer records
// (`designCorrectionEvidenceFn`) — behind the marker, so a history from before never schedules it
// — and anything else keeps the old refusal.
type CorrectionEvidence =
  | { kind: 'bundle'; bundle: Record<string, unknown> }
  | { kind: 'read'; deliveries: CorrectionDelivery[]; escapes: EscapedDesignEntry[] }
  | { kind: 'refused'; reason: string };

async function correctionEvidence(
  runtime: StateRuntime,
  system: Evidence,
  row: Gate,
  cycle: number,
  reviewRecordIds: () => string[],
): Promise<CorrectionEvidence> {
  const captured = entryOf(runtime.state.gates, runtime.key)?.reviewedDeliveriesRef;
  let refusal = 'plan review accepted delivery identities were not captured';
  if (captured !== undefined) {
    const bundle = await runtime.load(captured);
    if (bundle['cycle'] === cycle && Array.isArray(bundle['deliveries']))
      return { kind: 'bundle', bundle };
    refusal = 'plan review delivery identities belong to another cycle';
  }
  if (row.config.levelId === undefined || !wf.patched(DOER_REVIEWER_UPSTREAM_PATCH))
    return { kind: 'refused', reason: refusal };
  const definitionHash = runtime.state.definitionHash;
  if (definitionHash === null)
    return { kind: 'refused', reason: 'design correction has no frozen definition' };
  const generation = runtime.state.generation,
    epoch = runtime.state.executionEpoch,
    key = runtime.key;
  const result = await system.designCorrectionEvidenceFn({
    changeRequestId: runtime.state.crId,
    correlationId: runtime.state.correlationId,
    definitionHash,
    gateStepKey: key,
    cycle,
    reviewRecordIds: reviewRecordIds(),
  });
  assertOwner(runtime, key, generation, epoch, cycle);
  if (!result.ok) return { kind: 'refused', reason: result.reason };
  return { kind: 'read', deliveries: result.deliveries, escapes: result.escapes ?? [] };
}

// The record ids of a decided round's reviewers, as the gate recorded them for `cycle`.
function roundReviewerIds(runtime: StateRuntime, row: Gate, cycle: number): string[] {
  const gate = entryOf(runtime.state.gates, runtime.key);
  if (gate?.cycle !== cycle) return [];
  return Object.entries(gate.decisions).flatMap(([validator, decision]) =>
    decision.recordId !== null &&
    decision.status === 'success' &&
    validatorRoleOf(row.config, validator) === 'reviewer'
      ? [decision.recordId]
      : [],
  );
}

export async function retainDesignCorrection(
  runtime: StateRuntime,
  system: Evidence,
  row: Gate,
  cycle: number,
  rejected: RoundVerdict[],
  read?: Extract<CorrectionEvidence, { kind: 'read' }>,
): Promise<void> {
  if (runtime.state.position.phaseId !== null || !routesDesignCorrections(row.config)) return;
  const evidence =
    read ??
    (await correctionEvidence(runtime, system, row, cycle, () =>
      rejected.flatMap((verdict) =>
        verdict.recordId === null || validatorRoleOf(row.config, verdict.validator) !== 'reviewer'
          ? []
          : [verdict.recordId],
      ),
    ));
  if (evidence.kind === 'refused') return refuse(evidence.reason);
  const deliveries =
    evidence.kind === 'bundle'
      ? (evidence.bundle['deliveries'] as CorrectionDelivery[])
      : evidence.deliveries;
  const outputs = [...runtime.resultMap(null).values()].map((result) => result.outputData);
  const level = resolveAssurance(outputs);
  const escapes =
    evidence.kind === 'bundle' ? routedEscapes(evidence.bundle) : routedRead(evidence.escapes);
  const completionReasons =
    failedListOfRound(rejected).some(
      (entry) => entry.source === 'verifier' && entry.completion !== undefined,
    ) && wf.patched(COMPLETION_REASON_ROUTING_PATCH);
  const planned = planDesignCorrection({
    completionReasons,
    definition: runtime.input.definition,
    definitionHash:
      runtime.state.definitionHash ?? refuse('design correction has no frozen definition'),
    generation: runtime.state.generation,
    gateStepKey: runtime.key,
    cycle,
    rejected,
    deliveries,
    oldPhaseIds: runtime.state.phases.map((phase) => phase.id),
    assurance: {
      level: level.level,
      pinned: level.pinned,
      oneWayDoor: outputs.some((output) => projectStepOutput(output)?.oneWayDoor === true),
    },
    budgets: runtime.state.gates,
    ...(escapes.length > 0 && { escapes }),
  });
  if (planned === null) return;
  // Version 2 on a history that takes the marker; version 1's bytes on one recorded before it.
  const batch: RecordedDesignCorrectionBatch = wf.patched(CORRECTION_BATCH_PRODUCER_PATCH)
    ? planned
    : asVersion1Batch(planned);
  const generation = runtime.state.generation,
    epoch = runtime.state.executionEpoch,
    key = runtime.key;
  await journalDesignCorrectionProgress(runtime);
  assertOwner(runtime, key, generation, epoch, cycle);
  const previousRef =
    runtime.state.designCorrectionHistoryRef ?? runtime.state.designCorrection?.ref;
  const payload = { batch, ...(previousRef === undefined ? {} : { previousRef }) };
  if (
    new TextEncoder().encode(JSON.stringify(payload)).byteLength >
    frozenValue(runtime.input.settings ?? null, DESIGN_CORRECTION_EVIDENCE_MAX_BYTES)
  )
    return refuse('design correction batch exceeds its frozen evidence bound');
  const ref = await runtime.save('record_bundle', payload);
  assertOwner(runtime, key, generation, epoch, cycle);
  runtime.change((state) => {
    for (const step of Object.values(state.steps)) delete step.incomingCorrection;
    state.designCorrectionHistoryRef = ref;
    state.designCorrection = {
      ref,
      stage: 'retained',
      generation,
      executionEpoch: epoch,
      originGateKey: key,
      targetKeys: batch.targets.map((target) => target.stepKey),
      progress: initialCorrectionProgress(batch),
      ...(previousRef === undefined ? {} : { previousRef }),
    };
  });
  await runtime.checkpoint();
  throw new DesignCorrectionPending();
}
// The bundle's outstanding escapes, when this history routes them (the marker); none otherwise.
function routedEscapes(bundle: Record<string, unknown>): EscapedDesignEntry[] {
  const escapes = bundle['escapes'];
  if (!Array.isArray(escapes) || escapes.length === 0) return [];
  return wf.patched(ESCAPED_DEFECT_CORRECTION_PATCH) ? (escapes as EscapedDesignEntry[]) : [];
}
// The escapes read off the round's records, routed under the same marker.
function routedRead(escapes: EscapedDesignEntry[]): EscapedDesignEntry[] {
  if (escapes.length === 0) return [];
  return wf.patched(ESCAPED_DEFECT_CORRECTION_PATCH) ? escapes : [];
}

/**
 * An approved plan round with the design gates' escapes outstanding (verified-review-cycle 7.2):
 * they are routed to a design correction now, alone, before the plan is carried further. Nothing
 * when the round's captured bundle holds none, or the history routes none (before the marker).
 */
export async function retainEscapedDesignCorrection(
  runtime: StateRuntime,
  system: Evidence,
  row: Gate,
): Promise<void> {
  if (runtime.state.position.phaseId !== null || !routesDesignCorrections(row.config)) return;
  const cycle = runtime.state.position.cycle;
  const captured = entryOf(runtime.state.gates, runtime.key)?.reviewedDeliveriesRef;
  if (captured !== undefined) {
    // The captured bundle's path, byte for byte as every history before upstream by id took it.
    if (!wf.patched(ESCAPED_DEFECT_CORRECTION_PATCH)) return;
    const bundle = await runtime.load(captured);
    if (!Array.isArray(bundle['escapes']) || bundle['escapes'].length === 0) return;
    if (bundle['cycle'] !== cycle) return;
    await retainDesignCorrection(runtime, system, row, cycle, []);
    return;
  }
  // No bundle: the round's own reviewer records, on a gate whose frozen row carries its level and
  // a history that takes both markers (3.3); nothing otherwise, as before.
  if (
    row.config.levelId === undefined ||
    !wf.patched(DOER_REVIEWER_UPSTREAM_PATCH) ||
    !wf.patched(ESCAPED_DEFECT_CORRECTION_PATCH)
  )
    return;
  const evidence = await correctionEvidence(runtime, system, row, cycle, () =>
    roundReviewerIds(runtime, row, cycle),
  );
  if (evidence.kind === 'refused') return refuse(evidence.reason);
  if (evidence.kind !== 'read' || evidence.escapes.length === 0) return;
  await retainDesignCorrection(runtime, system, row, cycle, [], evidence);
}

export async function resumeDesignCorrection(runtime: StateRuntime, system: System): Promise<void> {
  const operation = runtime.state.designCorrection;
  if (operation === undefined || operation.stage === 'reopened') return;
  if (operation.stage === 'retained') {
    await system.prepareDesignCorrectionFn({
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
      generation: runtime.state.generation,
      executionEpoch: runtime.state.executionEpoch,
      ref: operation.ref,
    });
    if (runtime.state.designCorrection?.ref.id !== operation.ref.id)
      return refuse('design correction preparation lost its owner');
    runtime.change((state) => {
      if (state.designCorrection !== undefined) state.designCorrection.stage = 'prepared';
    });
    await runtime.checkpoint();
  }
  const batch = await loadCurrentBatch(runtime, system, operation.ref);
  const prior = runtime.state;
  // Its own review allowance, sized to its scope (7.2) — on a history that takes the marker.
  const reopened = reopenDesignCorrection(prior, batch, {
    ownAllowance: wf.patched(ESCAPED_DEFECT_CORRECTION_PATCH),
  });
  // The retained gates' raised cycle opens their next round (a send-back); the rewound steps
  // forget any older redo's request (their re-entry is no redo of a request).
  advanceRounds(prior, reopened, runtime.implStepId, { redoRequestId: null });
  runtime.state = reopened;
  // A kept gate's records start again at its raised cycle (`entryCycle`, 8.4).
  for (const key of Object.keys(batch.budgets))
    if (batch.clearStepKeys.includes(key)) runtime.resetGateRecords(key);
  await runtime.checkpoint();
}
export async function incomingDesignCorrection(
  runtime: StateRuntime,
  system: Pick<System, 'loadDesignCorrectionBatchFn'>,
  call: ExecuteActivityInput,
): Promise<ExecuteActivityInput> {
  const incoming = entryOf(runtime.state.steps, runtime.key)?.incomingCorrection;
  if (incoming === undefined) return call;
  const batch = await loadCurrentBatch(runtime, system, incoming.ref, incoming.targetKey);
  const target = batch.targets.find((target) => target.stepKey === incoming.targetKey);
  // The doer side read through the one accessor: a batch a history recorded spells it `planner`.
  const side = correctionProducerOf(batch);
  const producer = side.stepKey === incoming.targetKey ? side : undefined;
  const base = target?.base ?? producer?.base;
  const indexes = target?.entryIndexes ?? producer?.entryIndexes;
  if (
    base == null ||
    indexes === undefined ||
    base.activityType !== call.activityType ||
    base.stepKey !== runtime.key
  )
    return refuse('incoming design correction does not own this exact opening');
  return {
    ...call,
    ...(entryOf(batch.budgets, batch.origin.gateStepKey)?.findingProtocol === 2 && {
      parameters: { ...call.parameters, findingProtocol: 2 },
    }),
    failedList: correctionSubset(batch, indexes),
    designCorrection: { operationKey: batch.operationKey, base },
  };
}

async function loadCurrentBatch(
  runtime: StateRuntime,
  system: Pick<System, 'loadDesignCorrectionBatchFn'>,
  ref: import('@rogo/api-schemas').CrEvidenceRef,
  targetKey?: string,
): Promise<RecordedDesignCorrectionBatch> {
  const operation = runtime.state.designCorrection;
  if (
    operation?.ref.id !== ref.id ||
    operation.ref.kind !== 'record_bundle' ||
    ref.kind !== 'record_bundle' ||
    operation.generation !== runtime.state.generation ||
    operation.executionEpoch !== runtime.state.executionEpoch
  )
    return refuse('design correction load has no exact canonical owner');
  if (targetKey !== undefined && (operation.stage !== 'reopened' || targetKey !== runtime.key))
    return refuse('incoming design correction has no exact opening owner');
  const key = runtime.key,
    cycle = runtime.state.position.cycle,
    generation = runtime.state.generation,
    epoch = runtime.state.executionEpoch;
  const result = await system.loadDesignCorrectionBatchFn({
    changeRequestId: runtime.state.crId,
    generation,
    executionEpoch: epoch,
    ref,
    correlationId: runtime.state.correlationId,
    ...(targetKey === undefined ? {} : { targetKey }),
  });
  assertOwner(runtime, key, generation, epoch, cycle);
  if (
    runtime.state.designCorrection?.ref.id !== ref.id ||
    runtime.state.designCorrection.stage !== operation.stage
  )
    return refuse('design correction load lost its canonical operation');
  if (!result.ok) return refuse(result.reason);
  return result.batch;
}

export async function journalDesignCorrectionProgress(runtime: StateRuntime): Promise<void> {
  return runtime.exclusive('design-correction-journal', async () => {
    const payload = designCorrectionProgressJournal(runtime.state);
    if (payload === null) return;
    const operation = runtime.state.designCorrection;
    if (operation === undefined) return;
    const generation = runtime.state.generation,
      epoch = runtime.state.executionEpoch;
    const progress = JSON.stringify(operation.progress);
    const history = runtime.state.designCorrectionHistoryRef;
    if (history !== undefined) {
      const previous = await runtime.load(history);
      if (
        previous['purpose'] === 'design_correction_progress' &&
        (previous['batchRef'] as { id?: string } | undefined)?.id === operation.ref.id &&
        JSON.stringify(previous['progress']) === progress &&
        previous['executionEpoch'] === epoch
      )
        return;
    }
    const ref = await runtime.save('record_bundle', payload);
    if (
      runtime.state.generation !== generation ||
      runtime.state.executionEpoch !== epoch ||
      runtime.state.designCorrection?.ref.id !== operation.ref.id ||
      JSON.stringify(runtime.state.designCorrection.progress) !== progress
    )
      return;
    runtime.change((state) => {
      state.designCorrectionHistoryRef = ref;
    });
    await runtime.checkpoint();
  });
}
