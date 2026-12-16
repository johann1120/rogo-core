import type { CrEvidenceRef, CrProgressState } from '@rogo/api-schemas';
import type { ISessionAnchors } from '../../../../agent-execution/core/ports/SessionAnchors.port.js';
import { getLogger } from '../../../../logger.js';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import { DESIGN_CORRECTION_EVIDENCE_MAX_BYTES } from '../../../../platform/core/domain/settings/workflow.js';
import type { IFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { DomainError } from '../../../../shared/core/domain/errors.js';
import type { IChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import type { ICrDocumentRetention } from '../../ports/CrDocumentRetention.port.js';
import type { ICrEvidence } from '../../ports/CrEvidence.port.js';
import type { ICrStateReader } from '../../ports/CrStateReader.port.js';
import type { IPhaseService } from '../../ports/PhaseService.port.js';
import type { IProducedDocumentRepository } from '../../ports/ProducedDocumentRepository.port.js';
import type { IRunInterventions } from '../../ports/RunInterventions.port.js';
import {
  correctionCompletionLevelMatches,
  correctionProducerOf,
  correctionProducerTypeOf,
  type DesignCorrectionBatch,
} from '../../review-protocol/design-correction.js';
import { decodeDesignCorrectionBatch } from '../../review-protocol/design-correction-evidence.js';
import { clearedStepPrefixes } from '../../state/clearing-scope.js';
import { currentStepKey } from '../../state/status.js';
import { routesDesignCorrections, upstreamProducersOfGate } from '../legacy-row-declarations.js';

export interface PrepareDesignCorrectionInput {
  changeRequestId: string;
  generation: number;
  executionEpoch: number;
  ref: CrEvidenceRef;
}
export interface DesignCorrectionPreparationPorts {
  crStates: Pick<ICrStateReader, 'read'>;
  crEvidence: Pick<ICrEvidence, 'load'>;
  frozenSettings: Pick<IFrozenSettings, 'read'>;
  changeRequests: Pick<IChangeRequestService, 'readDefinition'>;
  crDocuments: Pick<ICrDocumentRetention, 'capture'>;
  producedDocuments: Pick<IProducedDocumentRepository, 'byRecord'>;
  sessionAnchors: Pick<ISessionAnchors, 'clearSteps'>;
  runInterventions: Pick<IRunInterventions, 'clearSteps'>;
  phases: Pick<IPhaseService, 'supersedeExact'>;
}
export class DesignCorrectionPreparationError extends DomainError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DesignCorrectionPreparationError';
  }
}
class PreparationAlreadyComplete extends Error {}
function fail(message: string, cause?: unknown): never {
  throw new DesignCorrectionPreparationError(message, cause === undefined ? undefined : { cause });
}

// Retain old documents before any overwrite, then retire only the captured suffix. No Git reset.
export async function prepareDesignCorrection(
  input: PrepareDesignCorrectionInput,
  ports: DesignCorrectionPreparationPorts,
): Promise<{ reused: boolean }> {
  const current = async (): Promise<CrProgressState> => {
    const projection = await ports.crStates.read(input.changeRequestId);
    const state = projection?.state;
    const operation = state?.designCorrection;
    if (
      state?.crId !== input.changeRequestId ||
      state.lifecycle.kind !== 'active' ||
      state.generation !== input.generation ||
      state.executionEpoch !== input.executionEpoch ||
      operation?.ref.kind !== 'record_bundle' ||
      input.ref.kind !== 'record_bundle' ||
      operation.ref.id !== input.ref.id ||
      operation.generation !== input.generation ||
      operation.executionEpoch !== input.executionEpoch
    )
      fail('Automatic design correction no longer owns the retained checkpoint');
    if (operation.stage !== 'retained') throw new PreparationAlreadyComplete();
    return state;
  };
  try {
    const before = await current();
    const frozen = await ports.frozenSettings.read(input.changeRequestId);
    await current();
    const raw = await ports.crEvidence.load(input.changeRequestId, input.ref.id);
    await current();
    if (
      Buffer.byteLength(JSON.stringify(raw), 'utf8') >
      frozenValue(frozen, DESIGN_CORRECTION_EVIDENCE_MAX_BYTES)
    )
      fail('Automatic design correction evidence exceeds its frozen storage bound');
    let batch: DesignCorrectionBatch;
    try {
      batch = decodeDesignCorrectionBatch(raw['batch']);
    } catch (error) {
      // The decode error kept (run-logging 8.5): on the line and as the refusal's cause.
      getLogger().warn(
        { err: error, evidenceId: input.ref.id, stage: 'prepare' },
        'design_correction.evidence_invalid',
      );
      fail('Automatic design correction evidence is malformed', error);
    }
    await validateFrozenBatch(input, before, batch, ports);
    await current();
    const keys = [
      ...batch.clearStepKeys,
      ...Object.keys(before.steps).filter((key) =>
        batch.oldPhaseIds.some((id) => key.startsWith(`phase:${id}/`)),
      ),
    ];
    if (batch.oldPhaseIds.some((id) => !before.phases.some((phase) => phase.id === id)))
      fail('Automatic design correction lost its old phase scope before preparation');
    const prefixes = clearedStepPrefixes(before, keys);
    await ports.crDocuments.capture(input.changeRequestId);
    await current();
    const producerBase = correctionProducerOf(batch).base;
    const bases = [
      ...batch.targets.map((target) => target.base),
      ...(producerBase === null ? [] : [producerBase]),
    ];
    for (const base of bases) {
      const revisions = await ports.producedDocuments.byRecord(
        input.changeRequestId,
        base.recordId,
      );
      await current();
      if (
        revisions.length === 0 ||
        revisions.some(
          (revision) =>
            revision.changeRequestId !== input.changeRequestId ||
            revision.activityRecordId !== base.recordId,
        )
      )
        fail('Automatic design correction base has no exact immutable document revisions');
    }
    const beforeClear = async () => {
      await current();
    };
    await ports.sessionAnchors.clearSteps(input.changeRequestId, prefixes, beforeClear);
    await current();
    await ports.runInterventions.clearSteps(input.changeRequestId, prefixes, beforeClear);
    await current();
    await ports.phases.supersedeExact(input.changeRequestId, batch.oldPhaseIds);
    await current();
    return { reused: false };
  } catch (error) {
    if (error instanceof PreparationAlreadyComplete) return { reused: true };
    throw error;
  }
}

export async function validateFrozenBatch(
  input: PrepareDesignCorrectionInput,
  state: CrProgressState,
  batch: DesignCorrectionBatch,
  ports: Pick<DesignCorrectionPreparationPorts, 'changeRequests'>,
  atOrigin = true,
): Promise<void> {
  const definition = await ports.changeRequests.readDefinition(input.changeRequestId);
  if (definition === null) fail('Automatic design correction frozen definition is unavailable');
  if (
    definition.hash !== state.definitionHash ||
    batch.origin.definitionHash !== definition.hash ||
    batch.origin.generation !== input.generation ||
    state.designCorrection?.originGateKey !== batch.origin.gateStepKey ||
    (atOrigin &&
      (currentStepKey(state) !== batch.origin.gateStepKey ||
        state.position.cycle !== batch.origin.cycle))
  )
    fail('Automatic design correction differs from its rejected frozen gate');
  const origin = definition.cr.steps.find((step) => `cr/${step.id}` === batch.origin.gateStepKey);
  if (origin?.kind !== 'gate_cycle' || !routesDesignCorrections(origin.config))
    fail('Automatic design correction is not a frozen plan gate');
  // The doer sides the frozen gate declares (plan-review-on-the-shared-doer-reviewer-base 5.3): its
  // producer keeps what no target owns, and every target — and every finding sent to a target — is
  // one of the doers its level builds on.
  const upstream = new Set(upstreamProducersOfGate(origin.config));
  const producer = correctionProducerOf(batch);
  if (
    correctionProducerTypeOf(batch) !== origin.config.producerActivityType ||
    (producer.base !== null && producer.base.activityType !== origin.config.producerActivityType)
  )
    fail('Automatic design correction producer differs from its frozen gate');
  if (
    batch.targets.some((target) => !upstream.has(target.activityType)) ||
    new Set(batch.targets.map((target) => target.activityType)).size !== batch.targets.length ||
    producer.entryIndexes.some((index) => {
      const entry = batch.originalFailedList.at(index);
      return entry?.source === 'reviewer' && upstream.has(entry.producer);
    })
  )
    fail('Automatic design correction target is not an upstream doer of its frozen gate');
  const suffix = definition.cr.steps
    .filter((step) => step.stepIndex >= batch.rewindStepIndex)
    .map((step) => `cr/${step.id}`);
  if (JSON.stringify(suffix) !== JSON.stringify(batch.clearStepKeys))
    fail('Automatic design correction suffix differs from its frozen definition');
  for (const target of batch.targets) {
    const opening = definition.cr.steps.find((step) => `cr/${step.id}` === target.stepKey);
    const review = definition.cr.steps.find((step) => `cr/${step.id}` === target.reviewGateKey);
    if (
      opening?.kind !== 'activity' ||
      opening.activityType !== target.activityType ||
      opening.stepIndex !== target.stepIndex ||
      review?.kind !== 'gate_cycle' ||
      review.config.producerActivityType !== target.activityType ||
      !correctionCompletionLevelMatches(batch, target, review.config.levelId) ||
      review.stepIndex <= opening.stepIndex ||
      review.stepIndex >= origin.stepIndex
    )
      fail('Automatic design correction target differs from its frozen producer and reviews');
  }
}
