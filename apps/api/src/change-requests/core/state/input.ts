import type {
  CrFindingDecision,
  CrProgressState,
  CrStateInput,
  CrStateRejected,
} from '@rogo/api-schemas';
import { CR_STATE_REJECTED_LIMIT } from '@rogo/api-schemas/cr-state-values';

import type { CrInputReceipt } from '../ports/CrControlInputs.port.js';
import { currentStepKey } from './status.js';
import { mutateCrState } from './transition.js';

export type CrControlInputReceipt = CrInputReceipt;
export interface CrInputAcceptance {
  state: CrProgressState;
  receipt: CrControlInputReceipt;
}

const NON_RELEASE_CONTROLS = new Set<CrStateInput['kind']>([
  'pause',
  'unpause',
  'cancel',
  'redo',
  'session_cap',
  'step_in',
]);

// Durable source-row disposition is supplied by the adapter on delivery/reconciliation. It keeps
// deduplication after application and continue-as-new without accumulating identities in state.
export function acceptInput(
  state: CrProgressState,
  input: CrStateInput,
  known?: CrControlInputReceipt,
): CrInputAcceptance {
  if (known !== undefined) return { state, receipt: known };
  const queued = state.inputs.find((entry) => entry.id === input.id || sameSource(entry, input));
  if (queued !== undefined) {
    const identical = JSON.stringify({ ...queued, id: input.id }) === JSON.stringify(input);
    if (identical) return { state, receipt: receiptOf(state, queued.id, true) };
    return refuse(state, input, 'source_conflict');
  }
  const refused = state.rejected.find((entry) => entry.inputId === input.id);
  if (refused !== undefined)
    return { state, receipt: receiptOf(state, input.id, false, refused.reason) };
  const reason = refusalFor(state, input);
  if (reason !== null) return refuse(state, input, reason);
  const next = mutateCrState(state, (candidate) => {
    candidate.inputs.push(input);
  });
  return { state: next, receipt: receiptOf(next, input.id, true) };
}

export function refusalFor(
  state: CrProgressState,
  input: CrStateInput,
): CrStateRejected['reason'] | null {
  if (state.lifecycle.kind === 'terminal') return 'terminal';
  if (input.generation !== state.generation) return 'generation_mismatch';
  if (input.parkId !== (state.park?.id ?? null)) return 'park_mismatch';
  if (
    input.position.stepKey !== currentStepKey(state) ||
    input.position.cycle !== state.position.cycle
  )
    return 'position_mismatch';
  if (state.park === null && input.position.seq !== state.seq) return 'position_mismatch';
  if (state.park?.kind === 'exhausted' && input.kind === 'resume')
    return 'exhausted_requires_grant';
  if (
    state.park !== null &&
    !NON_RELEASE_CONTROLS.has(input.kind) &&
    !state.park.allowedInputs.includes(input.kind)
  )
    return 'kind_not_allowed';
  if (state.park === null && !NON_RELEASE_CONTROLS.has(input.kind)) return 'kind_not_allowed';
  if (
    state.park?.finding !== undefined &&
    !NON_RELEASE_CONTROLS.has(input.kind) &&
    state.inputs.some(
      (entry) =>
        entry.parkId === input.parkId &&
        (entry.kind === 'decide_finding' || entry.kind === 'override'),
    )
  )
    return 'source_conflict';
  return sourceRefusalFor(state, input);
}

export function answersFinding(state: CrProgressState, answer: CrFindingDecision): boolean {
  const park = state.park;
  if (park?.kind !== 'gate_blocked' || !park.allowedInputs.includes('decide_finding')) return false;
  const finding = park.finding;
  const gate = new Map(Object.entries(state.gates)).get(park.stepKey);
  if (
    gate?.findingProtocol !== 2 ||
    gate.outcome !== 'open' ||
    gate.findingDecision !== undefined ||
    finding?.findingId !== answer.findingId ||
    finding.deliveryRecordId !== answer.deliveryRecordId ||
    (answer.decision === 'accept_dispute' && finding.status !== 'disputed')
  )
    return false;
  const frame = park.stepKey.slice(0, park.stepKey.indexOf('/') + 1);
  return Object.entries(state.steps).some(
    ([key, step]) =>
      key.startsWith(frame) && step.deliveryRecordRef?.id === answer.deliveryRecordId,
  );
}

function sourceRefusalFor(
  state: CrProgressState,
  input: CrStateInput,
): CrStateRejected['reason'] | null {
  if (
    input.kind === 'decide_finding' &&
    (input.source.kind !== 'control' || !answersFinding(state, input))
  )
    return 'wrong_source';
  if (
    input.kind === 'grant_rounds' &&
    (state.park?.kind !== 'exhausted' || input.budget !== (state.park.exhaustedBudget ?? 'review'))
  )
    return 'kind_not_allowed';
  if (
    input.kind === 'ask_answer' &&
    (state.park?.kind !== 'ask_wait' ||
      !sourceMatches(state, 'ask', input.askId) ||
      input.source.kind !== 'ask' ||
      input.source.id !== input.askId)
  )
    return 'wrong_source';
  if (
    input.kind === 'carry_on' &&
    (state.park?.kind !== 'stepped_in' ||
      !sourceMatches(state, 'step_in', input.stepInId) ||
      input.source.kind !== 'step_in' ||
      input.source.id !== input.stepInId)
  )
    return 'wrong_source';
  if (
    input.kind === 'verdict' &&
    (state.park?.kind !== 'verdict_wait' ||
      input.source.kind !== 'ticket' ||
      !sourceMatches(state, 'ticket', input.source.id))
  )
    return 'wrong_source';
  if (
    input.kind === 'stop_release' &&
    (state.park?.kind !== 'stop_point' || input.epoch !== state.control.stop.epoch)
  )
    return 'wrong_stop';
  return null;
}

function sameSource(a: CrStateInput, b: CrStateInput): boolean {
  return a.source.kind === b.source.kind && a.source.id === b.source.id;
}

function receiptOf(
  state: CrProgressState,
  inputId: string,
  accepted: boolean,
  reason?: string,
): CrControlInputReceipt {
  return {
    accepted,
    inputId,
    generation: state.generation,
    seq: state.seq,
    ...(reason === undefined ? {} : { reason }),
  };
}

function refuse(
  state: CrProgressState,
  input: CrStateInput,
  reason: CrStateRejected['reason'],
): CrInputAcceptance {
  // A closed CR cannot advance even to record a refused control; the source disposition owns it.
  if (state.lifecycle.kind === 'terminal')
    return { state, receipt: receiptOf(state, input.id, false, reason) };
  const next = mutateCrState(state, (candidate) => {
    candidate.rejected.push({
      inputId: input.id,
      source: input.source,
      reason,
      atSeq: state.seq + 1,
    });
    candidate.rejected = candidate.rejected.slice(-CR_STATE_REJECTED_LIMIT);
  });
  return { state: next, receipt: receiptOf(next, input.id, false, reason) };
}

function sourceMatches(state: CrProgressState, kind: string, id: string): boolean {
  const refs = [state.park?.sourceRef, ...(state.park?.sourceRefs ?? [])];
  return refs.some((ref) => ref?.kind === kind && ref.id === id);
}
