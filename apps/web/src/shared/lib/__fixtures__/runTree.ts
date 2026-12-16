// Run tree builders (_plans/activity-data-model.md 5.4) for the web specs: runs → steps → rounds
// → child steps → records by id, as the api's `runTreeOf` serves them. Costs are zero — no spec
// here is about cost.

import { NO_USAGE } from '@rogo/api-schemas';

import type {
  ActivityRecordRow,
  CostRollup,
  RecordSeat,
  RunNode,
  RunRecordRef,
  RunStepNode,
  StepRoundNode,
} from '../../../change-requests/lib/snapshotTypes';

const NO_COST: CostRollup = {
  usd: 0,
  estimatedUsd: 0,
  records: 0,
  unpricedRecords: 0,
  unpricedKnownUsd: 0,
  unpricedKnownEstimatedUsd: 0,
  partialRecords: 0,
  tokens: { in: 0, cached: 0, out: 0 },
  unknownCachedSessions: 0,
  usage: NO_USAGE,
};

const SINGLE: RecordSeat = { kind: 'single', key: 'main' };

/** A record's ref in its round; a single agent's seat unless told. */
export function ref(record: ActivityRecordRow, seat: RecordSeat | null = SINGLE): RunRecordRef {
  return {
    id: record.id,
    activityType: record.activityType,
    seat,
    status: record.status,
    attemptNumber: record.attemptNumber,
    createdAt: record.startedAt ?? '2026-01-01T00:00:00Z',
    cost: null,
  };
}

/** A round holding records (single seats) and child steps. */
export function round(
  id: string,
  number: number,
  records: readonly ActivityRecordRow[],
  over?: Partial<StepRoundNode>,
): StepRoundNode {
  return {
    id,
    number,
    openedBy: number === 1 ? 'first' : 'send_back',
    redoRequestId: null,
    gateCycle: null,
    phaseId: null,
    openedAt: '2026-01-01T00:00:00Z',
    source: 'workflow',
    childSteps: [],
    records: records.map((r) => ref(r)),
    cost: NO_COST,
    ...over,
  };
}

/** A run step: a workflow step id (`phase-<n>` for a phase) and its rounds. */
export function runStep(
  stepKey: string,
  rounds: readonly StepRoundNode[],
  over?: Partial<RunStepNode>,
): RunStepNode {
  return {
    id: `step-${stepKey}-${rounds[0]?.id ?? 'none'}`,
    stepKey,
    kind: 'activity',
    phaseNumber: null,
    stepIndex: 0,
    rounds: [...rounds],
    cost: NO_COST,
    ...over,
  };
}

/** A run and its top-level steps. */
export function run(
  id: string,
  number: number,
  steps: readonly RunStepNode[],
  over?: Partial<RunNode>,
): RunNode {
  return {
    id,
    number,
    reason: number === 1 ? 'start' : 'restart',
    redoRequestId: null,
    startedAt: '2026-01-01T00:00:00Z',
    startedBy: null,
    endedAt: null,
    endReason: null,
    source: 'workflow',
    current: false,
    steps: [...steps],
    cost: NO_COST,
    ...over,
  };
}
