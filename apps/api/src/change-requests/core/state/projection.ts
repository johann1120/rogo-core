import type { CrProgressState } from '@rogo/api-schemas';
import type { WorkflowEvent } from '../domain/workflow.js';

// JSONB has no property order; equality and evidence retry checks must not depend on it.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).toSorted(([a], [b]) => a.localeCompare(b)));
  });
}
export function projectionEventId(state: CrProgressState): string {
  return `cr:${state.crId}:generation:${String(state.generation)}:seq:${String(state.seq)}`;
}
export function projectionEvent(
  state: CrProgressState,
  fromStatus: string,
  toStatus: string,
  occurredAt: string,
  correlationId: string,
  reason?: string,
  previous?: CrProgressState,
): WorkflowEvent {
  const retained = new Set(state.inputs.map((input) => input.id));
  const appliedInputs = previous?.inputs.filter((input) => !retained.has(input.id)) ?? [];
  const description =
    reason ?? appliedReason(appliedInputs, previous?.park != null && state.park === null);
  return {
    eventId: projectionEventId(state),
    type: 'cr.state.changed',
    correlationId,
    changeRequestId: state.crId,
    occurredAt,
    data: {
      fromStatus,
      toStatus,
      status: toStatus,
      previousParkId: previous?.park?.id ?? null,
      appliedInputs,
      generation: state.generation,
      seq: state.seq,
      park: state.park,
      position: state.position,
      definitionHash: state.definitionHash,
      ...(description === undefined ? {} : { reason: description }),
    },
  };
}

function appliedReason(
  inputs: CrProgressState['inputs'],
  clearedPark: boolean,
): string | undefined {
  if (clearedPark && inputs.some((input) => input.kind === 'decide_finding'))
    return 'finding decided';
  if (
    clearedPark &&
    inputs.some((input) => input.kind === 'resume' || input.kind === 'grant_rounds')
  )
    return 'resume from block';
  if (inputs.some((input) => input.kind === 'pause')) return 'pause signal';
  if (inputs.some((input) => input.kind === 'unpause')) return 'resume signal';
  if (inputs.some((input) => input.kind === 'redo')) return 'redo';
  if (inputs.some((input) => input.kind === 'override')) return 'gate overridden';
  return undefined;
}
