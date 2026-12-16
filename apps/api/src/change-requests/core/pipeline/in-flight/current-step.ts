/* eslint-disable security/detect-object-injection -- Canonical step keys and positional indices are validated by CrState. */
// Where a change request is on the line: the step it is at, the station that
// step belongs to, its phase and its gate round
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "The current
// step"). Pure over one CR's facts.
//
// There is no step index on a record. Each record names its step in its step
// key (`<stepId>--<activityType>/cycle-<n>`, a phase step's id prefixed
// `phase-<n>--`), and the step id names its row in the CR's frozen definition.
// A CR step's station is its `status_on_entry`; every phase step is Build.

import {
  type InFlightChangeRequest,
  STATIONS,
  type StationId,
  stationOfStatus,
} from '@rogo/api-schemas';

import { parseMemberStepId, parsePhaseStepId, parseStepKey } from '../../deliverables/layout.js';
import type { GateCycleStepConfig, WorkflowStepRow } from '../../domain/workflow.js';
import { currentStepKey } from '../../state/status.js';
import type { CrStateView } from '../../state/view.js';
import { buildDefaultDefinition } from '../CodeWorkflowDefinitionService.js';
import type { ChangeRequestFacts, RecordFacts } from './facts.js';
import { stationOfProgress } from './place-facts.js';

// A record placed on the line.
export interface PlacedRecord {
  record: RecordFacts;
  station: StationId;
  // The step it ran as, as its folders name it: phase-prefixed at a phase
  // step (`phase-1--default-phase-2`). A gate round's records share it.
  stepId: string;
  phaseNumber: number | null;
  // Its row in the definition; null for a record with no step key that no
  // row runs.
  definitionStep: WorkflowStepRow | null;
  startedAt: Date;
}

export interface CurrentStep {
  station: StationId;
  step: InFlightChangeRequest['step'];
  // The records of the step it is at, oldest first. Empty for a draft, and
  // for a CR whose status has moved to a station no record has reached yet.
  records: PlacedRecord[];
}

// What a started CR runs: its frozen definitions. None for a draft.
function definitionSteps(cr: ChangeRequestFacts, kind: 'cr' | 'phase'): WorkflowStepRow[] {
  const definition = kind === 'cr' ? cr.definition?.cr : cr.definition?.phase;
  return definition?.steps ?? [];
}

// A step of the CR's own definition, else of the code's: a draft has none of
// its own, and a seeded CR's records include steps from before its slice.
function findStep(
  cr: ChangeRequestFacts,
  kind: 'cr' | 'phase',
  match: (step: WorkflowStepRow) => boolean,
): WorkflowStepRow | null {
  return (
    definitionSteps(cr, kind).find((s) => match(s)) ??
    buildDefaultDefinition(kind).steps.find((s) => match(s)) ??
    null
  );
}

function runs(step: WorkflowStepRow, activityType: string): boolean {
  switch (step.kind) {
    case 'activity': {
      return step.activityType === activityType;
    }
    case 'gate_cycle': {
      return (
        step.config.producerActivityType === activityType ||
        step.config.validatorActivityTypes.includes(activityType)
      );
    }
    case 'child_workflow': {
      return false;
    }
  }
}

// The review gate a park names: at CR level when it has no phase, in the
// phase definition when it has one; by its index, else by its producer.
export function gateStep(
  cr: ChangeRequestFacts,
  gate: { phaseId: string | null; producer: string },
  stepIndex: number | null,
): GateCycleStepConfig | null {
  const kind = gate.phaseId === null ? 'cr' : 'phase';
  const isGate = (s: WorkflowStepRow, byIndex: boolean): boolean =>
    s.kind === 'gate_cycle' &&
    s.config.producerActivityType === gate.producer &&
    (!byIndex || s.stepIndex === stepIndex);
  const found =
    (stepIndex === null ? null : definitionSteps(cr, kind).find((s) => isGate(s, true))) ??
    definitionSteps(cr, kind).find((s) => isGate(s, false));
  return found?.kind === 'gate_cycle' ? found.config : null;
}

export function stationOfStep(step: WorkflowStepRow): StationId | null {
  const status = step.config.statusOnEntry;
  return status === undefined ? null : stationOfStatus(status);
}

// The record's place, or null for a record no step of the line runs (the
// intake result a CR is created with). A panel member's step id
// (`…--<type>~m1`) is read without its suffix, so a member is placed on the
// step its panel runs (_plans/review-panels.md, 3.9).
export function placeRecord(cr: ChangeRequestFacts, record: RecordFacts): PlacedRecord | null {
  const startedAt = record.startedAt ?? record.createdAt;
  const key = record.stepKey === null ? null : parseStepKey(record.stepKey);
  if (key !== null) {
    const ownStepId = parseMemberStepId(key.stepId)?.stepId ?? key.stepId;
    const suffix = `--${record.activityType}`;
    const stepId = ownStepId.endsWith(suffix) ? ownStepId.slice(0, -suffix.length) : ownStepId;
    const phase = parsePhaseStepId(stepId);
    if (phase !== null) {
      return {
        record,
        station: 'build',
        stepId,
        phaseNumber: phase.phaseNumber,
        definitionStep: findStep(cr, 'phase', (s) => s.id === phase.stepId),
        startedAt,
      };
    }
    const step = findStep(cr, 'cr', (s) => s.id === stepId);
    const station = step === null ? null : stationOfStep(step);
    return station === null
      ? null
      : { record, station, stepId, phaseNumber: null, definitionStep: step, startedAt };
  }
  // A record written before step keys existed: placed by its activity type.
  if (record.phaseId !== null) {
    return {
      record,
      station: 'build',
      stepId: `${record.phaseId}:${record.activityType}`,
      phaseNumber: null,
      definitionStep: findStep(cr, 'phase', (s) => runs(s, record.activityType)),
      startedAt,
    };
  }
  const step = findStep(cr, 'cr', (s) => runs(s, record.activityType));
  const station = step === null ? null : stationOfStep(step);
  return station === null || step === null
    ? null
    : { record, station, stepId: step.id, phaseNumber: null, definitionStep: step, startedAt };
}

// Every placed record, oldest first by start.
export function placedRecords(cr: ChangeRequestFacts): PlacedRecord[] {
  return cr.records
    .flatMap((record) => {
      const placed = placeRecord(cr, record);
      return placed === null ? [] : [placed];
    })
    .toSorted((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
}

// A status that says how a CR is (blocked, paused) and not where is placed by
// the step it stopped at.
export function currentStep(
  cr: ChangeRequestFacts,
  names: ReadonlyMap<string, string>,
  placed: readonly PlacedRecord[] = placedRecords(cr),
  view?: CrStateView,
): CurrentStep {
  const state = view?.state ?? cr.projection?.state;
  if (state === undefined)
    throw new Error(`Change request ${cr.id} has no durable state projection`);
  if (state.lifecycle.kind === 'draft')
    return {
      station: 'queued',
      step: { activityType: null, label: labelOf('queued') },
      records: [],
    };
  const key = currentStepKey(state);
  const projected = key === null ? undefined : state.steps[key];
  const phase =
    state.position.phaseId === null ? undefined : state.phases[state.position.phaseIndex];
  const station = stationOfProgress(state);
  const definition = phase === undefined ? cr.definition?.cr.steps : cr.definition?.phase.steps;
  const row = definition?.find((candidate) => candidate.stepIndex === projected?.stepIndex);
  const activityType = state.position.activityType;
  const gate = key === null ? undefined : state.gates[key];
  let label = activityType === null ? labelOf(station) : (names.get(activityType) ?? activityType);
  if (row?.kind === 'gate_cycle')
    label =
      row.config.label ??
      names.get(row.config.producerActivityType) ??
      row.config.producerActivityType;
  const step: InFlightChangeRequest['step'] = {
    activityType,
    label,
    ...(phase === undefined ? {} : { phase: { number: phase.number, of: state.phases.length } }),
    ...(gate === undefined ? {} : { cycle: { number: gate.cycle, of: gate.roundAllowance } }),
  };
  const ids = new Set(view?.currentRecordIds ?? gate?.recordIds ?? projected?.recordIds);
  return { station, step, records: placed.filter((record) => ids.has(record.record.id)) };
}

function labelOf(station: StationId): string {
  return STATIONS.find((s) => s.id === station)?.label ?? station;
}

// When its first step started (a draft: when it was created).
export function enteredAt(cr: ChangeRequestFacts, placed: readonly PlacedRecord[]): Date {
  return placed.at(0)?.startedAt ?? cr.startedAt ?? cr.createdAt;
}

// Where the time went: each station's time, in the line's order. A station
// holds from the start of its first record until the next station's starts;
// the last one runs to the end (completion, or now). A draft's time is all
// queued; a started CR's time before its first step is not on the line.
export function stationHistory(
  cr: ChangeRequestFacts,
  placed: readonly PlacedRecord[],
  now: Date,
): InFlightChangeRequest['history'] {
  const end = cr.completedAt ?? now;
  if (cr.status === 'draft') {
    return [{ station: 'queued', ms: Math.max(0, now.getTime() - cr.createdAt.getTime()) }];
  }
  const totals = new Map<StationId, number>();
  let from = placed.at(0);
  for (const p of [...placed.slice(1), null]) {
    if (from === undefined) break;
    if (p !== null && p.station === from.station) continue;
    const until = p?.startedAt ?? end;
    totals.set(
      from.station,
      (totals.get(from.station) ?? 0) + Math.max(0, until.getTime() - from.startedAt.getTime()),
    );
    if (p !== null) from = p;
  }
  return STATIONS.flatMap(({ id }) => {
    const ms = totals.get(id);
    return ms === undefined ? [] : [{ station: id, ms: Math.round(ms) }];
  });
}

// The steps of the station it is at, for the flight card: the CR steps whose
// status on entry is that station, or at Build the phase's steps, each done,
// now or ahead of the step it is at. Nothing at Queued or Done.
export function stationSteps(
  cr: ChangeRequestFacts,
  current: CurrentStep,
  names: ReadonlyMap<string, string>,
): InFlightChangeRequest['stationSteps'] {
  const { station } = current;
  if (station === 'queued' || station === 'done' || station === 'intake') return [];
  const kind = station === 'build' ? 'phase' : 'cr';
  const steps = definitionSteps(cr, kind).filter(
    (step) =>
      step.kind !== 'child_workflow' && (kind === 'phase' || stationOfStep(step) === station),
  );
  const projection = cr.projection?.state;
  if (projection === undefined)
    throw new Error(`Change request ${cr.id} has no durable state projection`);
  const activeKey = currentStepKey(projection);
  const active = activeKey === null ? undefined : projection.steps[activeKey];
  const nowIndex = steps.findIndex((step) => step.stepIndex === active?.stepIndex);
  return steps.map((step, i) => {
    let state: 'done' | 'now' | 'ahead' = 'ahead';
    if (i === nowIndex) state = 'now';
    else {
      const prefix = kind === 'phase' ? `phase:${projection.position.phaseId ?? ''}/` : 'cr/';
      const fact = projection.steps[`${prefix}${step.id}`];
      if (fact?.status === 'success' || fact?.status === 'skipped') state = 'done';
    }
    const activityType = step.kind === 'activity' ? step.activityType : null;
    let label = step.id;
    if (step.kind === 'gate_cycle') {
      label = step.config.label ?? names.get(step.config.producerActivityType) ?? step.id;
    } else if (step.kind === 'activity') {
      label = names.get(step.activityType) ?? step.activityType;
    }
    return { label, activityType, state };
  });
}
