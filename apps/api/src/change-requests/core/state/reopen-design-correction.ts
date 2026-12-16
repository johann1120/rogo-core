import type { CrEvidenceRef, CrProgressGate, CrProgressState } from '@rogo/api-schemas';
import {
  correctionProducerOf,
  type RecordedDesignCorrectionBatch,
} from '../review-protocol/design-correction.js';
import { CrStateInvariantError } from './assert.js';
import { clearFor } from './clear.js';
import { initialCorrectionProgress } from './design-correction-progress.js';
import { mutateCrState } from './transition.js';

export interface ReopenOptions {
  // The correction's own review allowance (verified-review-cycle 7.2, `correctionAllowanceOf`):
  // true on a history that takes the `escaped-defect-correction` marker. False: every retained gate
  // keeps the allowance it had spent (a history recorded before it).
  ownAllowance?: boolean;
}

export function reopenDesignCorrection(
  state: CrProgressState,
  batch: RecordedDesignCorrectionBatch,
  options: ReopenOptions = {},
): CrProgressState {
  const operation = state.designCorrection;
  if (
    operation?.stage !== 'prepared' ||
    operation.ref.kind !== 'record_bundle' ||
    operation.generation !== state.generation ||
    operation.executionEpoch !== state.executionEpoch ||
    operation.originGateKey !== batch.origin.gateStepKey ||
    batch.origin.generation !== state.generation ||
    batch.origin.definitionHash !== state.definitionHash
  )
    throw new CrStateInvariantError('design correction does not own its prepared state');
  const cleared = clearFor(state, { kind: 'redo', targetStepKey: batch.rewindStepKey }).state;
  return mutateCrState(cleared, (candidate) => {
    candidate.executionEpoch += 1;
    const controls = state.inputs.filter((input) =>
      ['pause', 'unpause', 'cancel', 'redo'].includes(input.kind),
    );
    candidate.inputs = [
      ...candidate.inputs,
      ...controls.filter((input) => !candidate.inputs.some((retained) => retained.id === input.id)),
    ];
    candidate.designCorrection = {
      ...operation,
      stage: 'reopened',
      progress: operation.progress ?? initialCorrectionProgress(batch),
      executionEpoch: candidate.executionEpoch,
    };
    for (const [key, budget] of Object.entries(batch.budgets)) {
      if (!batch.clearStepKeys.includes(key)) continue;
      const step = new Map(Object.entries(candidate.steps)).get(key);
      if (step?.kind !== 'gate_cycle')
        throw new CrStateInvariantError('design correction retained an unknown gate');
      const cycle = budget.cycle + 1;
      if (!Number.isSafeInteger(cycle))
        throw new CrStateInvariantError('design correction physical cycle overflow');
      const retained: CrProgressGate = {
        ...budget,
        ...(options.ownAllowance === true && {
          roundAllowance: correctionAllowanceOf(budget, correctionScopeOf(batch, key)),
        }),
        cycle,
        at: 'validators',
        outcome: 'open',
        reviewReservedCycle: 0,
        reviewStartedCycle: 0,
        checkFailedCycle: 0,
        exhaustedBudget: null,
        exhaustedResumeAt: null,
        decisions: {},
        lastDecisions: {},
        failedListRef: null,
        escalationPublished: false,
        mustFixOutstanding: false,
        noVerdictRef: null,
        producerPanelSeats: [],
        overrideRef: null,
        // Its records start again at this cycle, though its next round is a send-back (8.4).
        entryCycle: cycle,
      };
      delete retained.reviewedDeliveriesRef;
      Reflect.set(candidate.gates, key, retained);
      step.cycle = cycle;
    }
    for (const target of batch.targets)
      setIncoming(candidate, target.stepKey, operation.ref, batch);
    const producer = correctionProducerOf(batch);
    if (producer.entryIndexes.length > 0)
      setIncoming(candidate, producer.stepKey, operation.ref, batch);
  });
}
// The correction's scope at a gate it reopens (verified-review-cycle 7.2): the entries it sends
// back to that gate's producer — the targets the gate reviews, the producer's at the origin gate —
// or null where the producer runs again whole (one the correction hands nothing: a design between
// the targets, the planner with no entry of its own), whose review is a whole review again.
function correctionScopeOf(batch: RecordedDesignCorrectionBatch, key: string): number | null {
  const reviewed = batch.targets
    .filter((target) => target.reviewGateKey === key)
    .reduce((sum, target) => sum + target.entryIndexes.length, 0);
  if (reviewed > 0) return reviewed;
  const producer = correctionProducerOf(batch);
  if (key === batch.origin.gateStepKey && producer.entryIndexes.length > 0)
    return producer.entryIndexes.length;
  return null;
}

/**
 * A reopened gate's review allowance (verified-review-cycle 7.2): its own rounds for the
 * correction, on top of the rounds it already spent — for `scope` entries sent back, one review per
 * entry plus one to confirm the last fix, at most the gate's base allowance (`baseRoundAllowance`,
 * else its allowance); for a producer that runs again whole (`scope` null), the base allowance.
 * Built by RAISING `roundAllowance`, never by resetting `reviewRounds` (the counter invariants,
 * `assert.ts`): an allowance already above that is kept.
 */
export function correctionAllowanceOf(
  gate: Pick<CrProgressGate, 'reviewRounds' | 'roundAllowance' | 'baseRoundAllowance'>,
  scope: number | null,
): number {
  const base = Math.max(1, gate.baseRoundAllowance ?? gate.roundAllowance);
  const rounds = scope === null ? base : Math.min(base, scope + 1);
  const allowance = gate.reviewRounds + rounds;
  if (!Number.isSafeInteger(allowance))
    throw new CrStateInvariantError('design correction allowance overflow');
  return Math.max(gate.roundAllowance, allowance);
}

function setIncoming(
  state: CrProgressState,
  key: string,
  ref: CrEvidenceRef,
  batch: RecordedDesignCorrectionBatch,
): void {
  const step = new Map(Object.entries(state.steps)).get(key);
  if (step?.kind !== 'activity')
    throw new CrStateInvariantError('design correction target has no opening');
  step.incomingCorrection = { ref, targetKey: key };
  step.assuranceLevel = batch.assurance.level;
  step.assurancePinned = batch.assurance.pinned;
  step.oneWayDoor = batch.assurance.oneWayDoor;
}
