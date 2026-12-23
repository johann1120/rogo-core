/* eslint-disable security/detect-object-injection -- Canonical step keys are validated by the CrState schema at the projection boundary. */
import type { CrState, CrStatus } from '@rogo/api-schemas';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { LastPark, ParkedGateView } from '../domain/park.js';
import { readPhaseCloserBlock } from '../domain/phase-closer-block.js';
import { isInterruptionCode } from '../domain/workflow.js';
import type { CrStateProjection } from '../ports/CrStateReader.port.js';
import { currentStepKey, statusOf } from './status.js';

export interface ProjectedParkedGate extends ParkedGateView {
  activityRecordIds: string[];
}
export interface CrStateView {
  projection: CrStateProjection;
  state: CrState;
  status: CrStatus;
  currentRecordIds: readonly string[];
  currentTicketIds: readonly string[];
  stopRelease: { at: string; by: string | null } | null;
  currentStepIndex: number;
  currentActivityType: string | null;
  currentPhaseId: string | null;
  currentPhaseIndex: number;
  totalPhases: number;
  isPaused: boolean;
  resumeRequested: boolean;
  errorMessage: string | null;
  // What kind of failure `errorMessage` is, read from the same evidence (the terminal failure,
  // or a parked step's `failure`; _plans/failure-logging-and-diagnosis.md, 6.4). Null when the
  // evidence carries none — a change request failed or parked before it was recorded.
  failure: CrViewFailure | null;
  definitionHash: string | null;
  parkedGate: ProjectedParkedGate | null;
  park: LastPark | null;
  stoppedAt: string | null;
  stopEpoch: number;
  steppedIn: { stepInId: string } | null;
}
export type CrFailureKind =
  | 'application'
  | 'timeout'
  | 'server'
  | 'cancelled'
  | 'terminated'
  | 'unknown';
const FAILURE_KINDS: readonly CrFailureKind[] = [
  'application',
  'timeout',
  'server',
  'cancelled',
  'terminated',
  'unknown',
];
// The failure facts a terminal failure or a parked step's evidence saves beside its reason.
export interface CrViewFailure {
  failureKind: CrFailureKind;
  // The ApplicationFailure type when there is one, else the error's type (`TimeoutFailure`, …).
  type: string | null;
  // A TimeoutFailure's type (`START_TO_CLOSE`, `HEARTBEAT`, …).
  timeoutType: string | null;
  // The activity that failed, as the workflow knew it.
  activityType: string | null;
}
export interface CrViewEvidence {
  reason?: Record<string, unknown> | undefined;
  terminal?: Record<string, unknown> | undefined;
  release?: Record<string, unknown> | undefined;
  recordIds?: readonly string[];
  ticketIds?: readonly string[];
}

// Current progress comes only from the projected state. Definition rows label its identities;
// dereferenced immutable evidence supplies prose and the exact closer submission.
export function projectionStatus(
  projection: CrStateProjection,
  definition: DefinitionSnapshot | null,
  evidence: CrViewEvidence = {},
): CrStateView {
  const { state } = projection;
  const park = state.park;
  const stepKey = currentStepKey(state);
  const step = stepKey === null ? undefined : state.steps[stepKey];
  const phaseId = state.position.phaseId;
  const reasonData = state.lifecycle.kind === 'terminal' ? evidence.terminal : evidence.reason;
  const reason = typeof reasonData?.['reason'] === 'string' ? reasonData['reason'] : null;
  const failure = failureOf(reasonData?.['failure']);
  const parkedGate = projectedGate(state, definition, evidence, reason);
  const currentPark = projectedPark(state, parkedGate, reason);
  const sources = [
    park?.sourceRef,
    ...(park?.sourceRefs ?? []),
    park?.reasonRef,
    ...Object.values(step?.waitingRefs ?? {}),
  ];
  return {
    currentTicketIds: [
      ...new Set([
        ...(evidence.ticketIds ?? []),
        ...sources.flatMap((ref) => (ref?.kind === 'ticket' ? [ref.id] : [])),
      ]),
    ],
    stopRelease:
      typeof evidence.release?.['releasedAt'] === 'string'
        ? {
            at: evidence.release['releasedAt'],
            by: typeof evidence.release['by'] === 'string' ? evidence.release['by'] : null,
          }
        : null,
    projection,
    state,
    status: statusOf(state),
    currentRecordIds: [
      ...new Set([
        ...(evidence.recordIds ?? []),
        ...(state.gates[stepKey ?? '']?.recordIds ?? []),
        ...(step?.recordIds ?? []),
        ...(park?.recordIds ?? []),
      ]),
    ],
    currentStepIndex: state.position.crStepIndex,
    currentActivityType: state.position.activityType,
    currentPhaseId: phaseId,
    currentPhaseIndex: state.position.phaseIndex,
    totalPhases: state.phases.length,
    isPaused: state.control.paused,
    resumeRequested: state.inputs.some(
      (input) =>
        input.kind === 'resume' || input.kind === 'grant_rounds' || input.kind === 'decide_finding',
    ),
    errorMessage: reason,
    failure,
    definitionHash: state.definitionHash,
    parkedGate,
    park: currentPark,
    stoppedAt: park?.kind === 'stop_point' ? park.cause.code : null,
    stopEpoch: state.control.stop.epoch,
    steppedIn:
      park?.kind === 'stepped_in' && park.sourceRef?.kind === 'step_in'
        ? { stepInId: park.sourceRef.id }
        : null,
  };
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
// The evidence's `failure`, read defensively: it is stored JSON, and older evidence has none.
function failureOf(value: unknown): CrViewFailure | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const failure = value as Record<string, unknown>;
  const kind = failure['failureKind'];
  return {
    failureKind: FAILURE_KINDS.find((candidate) => candidate === kind) ?? 'unknown',
    type: text(failure['applicationType']) ?? text(failure['type']),
    timeoutType: text(failure['timeoutType']),
    activityType: text(failure['activityType']),
  };
}
function projectedGate(
  state: CrState,
  definition: DefinitionSnapshot | null,
  evidence: CrViewEvidence,
  reason: string | null,
): ProjectedParkedGate | null {
  const park = state.park;
  if (park === null || personWait(park.kind)) return null;
  const key = currentStepKey(state);
  const step = key === null ? undefined : state.steps[key];
  const rows = state.position.phaseId === null ? definition?.cr.steps : definition?.phase.steps;
  const row = rows?.find((candidate) => candidate.stepIndex === step?.stepIndex);
  if (row?.kind === 'gate_cycle')
    return {
      stepIndex: row.stepIndex,
      phaseId: state.position.phaseId,
      producer: row.config.producerActivityType,
      reason,
      activityRecordIds: [
        ...new Set([
          ...(evidence.recordIds ?? []),
          ...(state.gates[park.stepKey]?.recordIds ?? []),
          ...(step?.recordIds ?? []),
          ...park.recordIds,
        ]),
      ],
    };
  const closer = readPhaseCloserBlock(evidence.reason?.['closer']);
  if (park.kind !== 'closer' || closer === null || step === undefined) return null;
  // A closer reports on the preceding producer's work; it is not itself the redo target.
  const producer = rows
    ?.filter((candidate) => candidate.kind === 'gate_cycle' && candidate.stepIndex < step.stepIndex)
    .toSorted((a, b) => a.stepIndex - b.stepIndex)
    .at(-1);
  if (producer?.kind !== 'gate_cycle') return null;
  return {
    stepIndex: step.stepIndex,
    phaseId: state.position.phaseId,
    producer: producer.config.producerActivityType,
    reason,
    activityRecordIds: [...park.recordIds],
    closer,
  };
}
function projectedPark(
  state: CrState,
  parkedGate: ProjectedParkedGate | null,
  reason: string | null,
): LastPark | null {
  const park = state.park;
  if (park === null) return null;
  const key = currentStepKey(state);
  const step = key === null ? undefined : state.steps[key];
  const phaseId = state.position.phaseId;
  return {
    eventId: park.id,
    at: new Date(park.since),
    blockKind: personWait(park.kind) ? 'human' : 'error',
    reason,
    stepIndex: step?.stepIndex ?? null,
    activityType: state.position.activityType,
    phaseId,
    gate:
      parkedGate === null
        ? null
        : {
            phaseId,
            producer: parkedGate.producer,
            ...(parkedGate.closer === undefined ? {} : { closer: parkedGate.closer }),
          },
    ranOutOfCycles: park.kind === 'exhausted',
    ...(isInterruptionCode(park.cause.code) ? { cause: 'interrupted' as const } : {}),
  };
}
function personWait(kind: string): boolean {
  return ['verdict_wait', 'ask_wait', 'stop_point', 'preview_wait', 'stepped_in'].includes(kind);
}
