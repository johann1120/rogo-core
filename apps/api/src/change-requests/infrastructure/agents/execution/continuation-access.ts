// Composition for budget continuation storage and explicitly authorized progress handoffs.
import type {
  BudgetContinuationOwner,
  BudgetContinuationRef,
  BudgetContinuations,
} from '../../../../agent-execution/core/ports/BudgetContinuations.port.js';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import {
  HEADLESS_CONTINUATION_EVIDENCE_MAX_BYTES,
  HEADLESS_CONTINUATION_UPDATE_TIMEOUT_MS,
} from '../../../../platform/core/domain/settings/harnesses.js';
import type { IFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import type { IWorkflowEngine } from '../../../../shared/core/ports/WorkflowEngine.port.js';
import type { DefinitionSnapshot } from '../../../core/domain/definition-snapshot.js';
import type { IActivityRecordRepository } from '../../../core/ports/ActivityRecordRepository.port.js';
import type { ICrEvidence } from '../../../core/ports/CrEvidence.port.js';
import type { ICrStateReader } from '../../../core/ports/CrStateReader.port.js';
import type { IPersonAskStore } from '../../../core/ports/PersonAsks.port.js';
import type { IStepIns } from '../../../core/ports/StepIns.port.js';
import { activeBudgetContinuationOwner } from '../../../core/state/budget-continuation.js';
import { canonicalJson } from '../../../core/state/projection.js';
import { checkpointEvidenceKey } from '../../../core/structured-contract/budget-continuation-evidence.js';
import {
  budgetContinuationOwnerSchema,
  sameBudgetOwner,
} from '../../../core/structured-contract/budget-continuation-state.js';
import {
  type BudgetContinuationHandoffResolver,
  type BudgetContinuationResolver,
  BudgetContinuationUnavailableError,
  createBudgetContinuations,
  decodeBudgetContinuationCheckpoint,
} from './budget-continuations.js';

interface Ports {
  states: Pick<ICrStateReader, 'read'>;
  evidence: ICrEvidence;
  frozen: Pick<IFrozenSettings, 'read'>;
  workflow: Pick<IWorkflowEngine, 'update'>;
  records: Pick<IActivityRecordRepository, 'listForChangeRequest'>;
  asks: Pick<IPersonAskStore, 'get'>;
  stepIns: Pick<IStepIns, 'listForChangeRequest'>;
  // The change request's frozen definition: which doer continues over a budget ceiling is its
  // row's declaration (`continues_across_budget`); null — none recorded — reads the legacy answer.
  definitions: { readDefinition(crId: string): Promise<DefinitionSnapshot | null> };
}
function unavailable(message: string): never {
  throw new BudgetContinuationUnavailableError(message);
}

export function budgetContinuationAccess(ports: Ports): {
  resolve: BudgetContinuationResolver;
  handoff: BudgetContinuationHandoffResolver;
} {
  const assertOwner = async (owner: BudgetContinuationOwner) => {
    budgetContinuationOwnerSchema.parse(owner);
    const projection = await ports.states.read(owner.changeRequestId);
    const definition = await ports.definitions.readDefinition(owner.changeRequestId);
    if (
      projection === null ||
      activeBudgetContinuationOwner(projection.state, owner, definition) === null
    )
      unavailable('Continuation no longer owns the active execution');
  };
  const limits = async (owner: BudgetContinuationOwner) => {
    await assertOwner(owner);
    const frozen = await ports.frozen.read(owner.changeRequestId);
    await assertOwner(owner);
    return {
      maxBytes: frozenValue(frozen, HEADLESS_CONTINUATION_EVIDENCE_MAX_BYTES),
      updateDeadlineMs: frozenValue(frozen, HEADLESS_CONTINUATION_UPDATE_TIMEOUT_MS),
    };
  };
  const resolve = (owner: BudgetContinuationOwner): BudgetContinuations => {
    const delegate = async (requested: BudgetContinuationOwner) => {
      if (!sameBudgetOwner(owner, requested))
        unavailable('Continuation delegate belongs to another execution');
      return createBudgetContinuations({ ...ports, ...(await limits(owner)), assertOwner });
    };
    return {
      async persistCheckpoint(requested, snapshot) {
        const store = await delegate(requested);
        return store.persistCheckpoint(requested, snapshot);
      },
      async loadCheckpoint(ref, requested) {
        const store = await delegate(requested);
        return store.loadCheckpoint(ref, requested);
      },
      async persistPartial(header, snapshot) {
        const store = await delegate(header.owner);
        return store.persistPartial(header, snapshot);
      },
      async findPartial(header) {
        const store = await delegate(header.owner);
        return store.findPartial(header);
      },
      async reserve(source, options) {
        const store = await delegate(source.owner);
        return store.reserve(source, options);
      },
      async load(ref, requested) {
        const store = await delegate(requested);
        return store.load(ref, requested);
      },
    };
  };
  const handoff = async (
    owner: BudgetContinuationOwner,
    sourceRecordId: string,
    ref: BudgetContinuationRef,
  ) => {
    await assertOwner(owner);
    const records = await ports.records.listForChangeRequest(owner.changeRequestId);
    await assertOwner(owner);
    const current = records.find((record) => record.id === owner.activityRecordId);
    const source = records.find((record) => record.id === sourceRecordId);
    if (
      current?.changeRequestId !== owner.changeRequestId ||
      source?.changeRequestId !== owner.changeRequestId
    )
      unavailable('Continuation progress handoff records are unavailable');
    const currentOwner = budgetContinuationOwnerSchema.parse(
      current.inputData?.['budgetContinuationOwner'],
    );
    const sourceOwner = budgetContinuationOwnerSchema.parse(
      source.inputData?.['budgetContinuationOwner'],
    );
    if (
      !sameBudgetOwner(owner, currentOwner) ||
      sourceOwner.activityRecordId !== sourceRecordId ||
      sourceOwner.changeRequestId !== owner.changeRequestId ||
      sourceOwner.workflowId !== owner.workflowId ||
      source.activityType !== owner.activityType ||
      source.phaseId !== current.phaseId ||
      source.inputData?.['stepKey'] !== current.inputData?.['stepKey'] ||
      // Both placed: one run (activity-data-model 5.1); an unplaced one keeps the old checks.
      (source.runId != null && current.runId != null && source.runId !== current.runId) ||
      sourceOwner.generation !== owner.generation ||
      sourceOwner.executionEpoch > owner.executionEpoch ||
      sourceOwner.stepKey !== owner.stepKey ||
      sourceOwner.cycle !== owner.cycle ||
      sourceOwner.activityType !== owner.activityType ||
      sourceOwner.seat.kind !== 'single' ||
      sourceOwner.seat.key !== 'main' ||
      sourceRecordId === owner.activityRecordId
    )
      unavailable('Continuation progress handoff belongs to a different execution scope');
    const askId = current.inputData?.['answerTo'];
    let authorized = false;
    if (typeof askId === 'string') {
      const ask = await ports.asks.get(askId);
      await assertOwner(owner);
      authorized =
        ask?.changeRequestId === owner.changeRequestId &&
        ask.activityRecordId === sourceRecordId &&
        ask.activityType === owner.activityType &&
        ask.phaseId === current.phaseId &&
        ask.state === 'asked' &&
        ask.answeredAt !== null &&
        ask.answers !== null &&
        ask.stepKey === current.inputData?.['stepKey'];
    }
    if (!authorized) {
      const stepIns = await ports.stepIns.listForChangeRequest(owner.changeRequestId);
      await assertOwner(owner);
      authorized = stepIns.some(
        (stepIn) =>
          stepIn.mode === 'steer' &&
          stepIn.outcome === 'carried_on' &&
          stepIn.activityRecordId === sourceRecordId &&
          stepIn.carryOnRecordId === owner.activityRecordId &&
          stepIn.phaseId === current.phaseId &&
          stepIn.stepKey === current.inputData?.['stepKey'],
      );
    }
    if (!authorized)
      unavailable('Continuation progress handoff has no answered ask or claimed carry-on');
    const { maxBytes } = await limits(owner);
    const payload = await ports.evidence.load(owner.changeRequestId, ref.id);
    await assertOwner(owner);
    const snapshot = decodeBudgetContinuationCheckpoint(payload, sourceOwner, maxBytes);
    const digest = payload['digest'];
    if (typeof digest !== 'string')
      unavailable('Continuation progress checkpoint digest is unavailable');
    const row = await ports.evidence.findByKey(
      owner.changeRequestId,
      sourceOwner.generation,
      checkpointEvidenceKey(sourceOwner, digest),
    );
    await assertOwner(owner);
    if (
      row?.id !== ref.id ||
      row.kind !== 'record_bundle' ||
      canonicalJson(row.payload) !== canonicalJson(payload)
    )
      unavailable('Continuation progress checkpoint row kind or identity does not match');
    return snapshot;
  };
  return { resolve, handoff };
}
