// cr:test seeds — which records a seed carries, and what the interpreter
// needs handed back when a CR is instantiated from it. Pure: rows in,
// selection out. Capture is a function of (CR, boundary), not of when the
// harness happened to poll.

import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import { type AssuranceLevel, hoistedAssuranceLevel } from '../domain/assurance-level.js';
import { skippedAtDepth, stepDepthOf } from '../domain/step-depth.js';
import type { StepDepth, WorkflowStepRow } from '../domain/workflow.js';

import {
  activityTypesOfStep,
  CREATION_BOUNDARY,
  INTAKE_RECORD_TYPE,
  stepsThrough,
} from './boundaries.js';
import type { SeedExecution, SeedManifest, SeedPriorResult, SeedRecord } from './manifest.js';

export type SeedPriorResultWithIds = SeedPriorResult & { activityRecordIds: string[] };

export interface SeedSelection {
  // Every CR-level record of an activity type a covered step owns — all
  // attempts and revise turns, so the instantiated CR reads as the seed's did.
  records: SeedRecord[];
  // The record ids behind `priorResults`, in the same order.
  priorResults: SeedPriorResultWithIds[];
  tip: SeedManifest['tip'] | null;
  assurance: SeedManifest['assurance'];
  execution: SeedExecution;
  // Covered steps with no `success` record — a seed cannot be cut here.
  missing: string[];
  activityTypes: string[];
}

type RowsByType = ReadonlyMap<string, ActivityRecordRow[]>;

interface StepOutcome {
  prior: SeedPriorResultWithIds | null;
  missing: string | null;
  assuranceLevel: AssuranceLevel | null;
  depth: string | null;
}

function iso(d: Date | null): string | null {
  return d === null ? null : d.toISOString();
}

function latestSuccess(rows: readonly ActivityRecordRow[]): ActivityRecordRow | undefined {
  return rows
    .filter((r) => r.status === 'success')
    .toSorted((a, b) => (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0))[0];
}

function executionOf(row: ActivityRecordRow): SeedExecution[string] {
  const exec = row.inputData?.['execution'];
  const e = exec !== null && typeof exec === 'object' ? (exec as Record<string, unknown>) : {};
  const str = (k: 'agentId' | 'harness' | 'model'): string | null => {
    // eslint-disable-next-line security/detect-object-injection -- k is one of three literal keys
    const v = e[k];
    return typeof v === 'string' ? v : null;
  };
  return { agentId: str('agentId'), harness: str('harness'), model: str('model') };
}

function toldAssurance(row: ActivityRecordRow): AssuranceLevel | null {
  const params = row.inputData?.['parameters'];
  const level =
    params !== null && typeof params === 'object'
      ? (params as Record<string, unknown>)['assuranceLevel']
      : undefined;
  return level === 1 || level === 2 || level === 3 ? level : null;
}

function toSeedRecord(stepIndex: number, r: ActivityRecordRow): SeedRecord {
  return {
    id: r.id,
    stepIndex,
    activityType: r.activityType,
    status: r.status,
    attemptNumber: r.attemptNumber,
    inputData: r.inputData,
    outputData: r.outputData,
    errorMessage: r.errorMessage,
    deliveredSha: r.deliveredSha ?? null,
    startedAt: iso(r.startedAt),
    completedAt: iso(r.completedAt),
  };
}

function activityOutcome(activityType: string, stepIndex: number, byType: RowsByType): StepOutcome {
  const latest = latestSuccess(byType.get(activityType) ?? []);
  if (!latest) return { prior: null, missing: activityType, assuranceLevel: null, depth: null };
  // The routing fact (`forWorkflow.depth`), either layout.
  const depth =
    latest.outputData === null ? undefined : readDoerDelivery(latest.outputData).forWorkflow.depth;
  const isTriage = activityType === 'design_triage';
  return {
    prior: {
      stepIndex,
      activityType,
      outputData: latest.outputData,
      activityRecordIds: [latest.id],
    },
    missing: null,
    // Only the triage hoists a level and states a depth; elsewhere both are null.
    assuranceLevel: isTriage ? hoistedAssuranceLevel(latest.outputData) : null,
    depth: isTriage && typeof depth === 'string' ? depth : null,
  };
}

// A gate that passed returns no output of its own (shared-steps.ts:
// `runGateCycle` success → outputData null); its validators' records are
// what the seed carries. Their `assuranceLevel` parameter is the level the
// gate resolved — the honest value to hand a later gate.
function gateOutcome(
  step: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>,
  stepRows: readonly ActivityRecordRow[],
): StepOutcome {
  const validators = stepRows.filter(
    (r) => r.activityType !== step.config.producerActivityType && r.status === 'success',
  );
  if (validators.length === 0) {
    const missing = step.config.label ?? `gate ${String(step.stepIndex)}`;
    return { prior: null, missing, assuranceLevel: null, depth: null };
  }
  const told = validators.map((r) => toldAssurance(r)).find((l) => l !== null) ?? null;
  return {
    prior: {
      stepIndex: step.stepIndex,
      activityType: null,
      outputData: null,
      activityRecordIds: validators.map((r) => r.id),
    },
    missing: null,
    assuranceLevel: told,
    depth: null,
  };
}

function outcomeOf(
  step: WorkflowStepRow,
  byType: RowsByType,
  stepRows: readonly ActivityRecordRow[],
): StepOutcome | null {
  switch (step.kind) {
    case 'activity': {
      return activityOutcome(step.activityType, step.stepIndex, byType);
    }
    case 'gate_cycle': {
      return gateOutcome(step, stepRows);
    }
    case 'child_workflow': {
      return null;
    }
  }
}

interface Carry {
  records: SeedRecord[];
  execution: SeedExecution;
  // A gate owns its producer too (the revise turns run inside it), so the
  // producer's records would be carried twice: once for the activity step,
  // once for the gate. First owner wins.
  carried: Set<string>;
}

// Carry every record of these activity types (first owner wins) under the
// step index that owns them, and return the step's own rows, owned or not,
// for its outcome.
function carryTypes(
  stepIndex: number,
  types: readonly string[],
  byType: RowsByType,
  carry: Carry,
): ActivityRecordRow[] {
  const stepRows: ActivityRecordRow[] = [];
  for (const t of types) {
    const rowsOfType = byType.get(t) ?? [];
    if (rowsOfType.length === 0) continue;
    stepRows.push(...rowsOfType);
    if (carry.carried.has(t)) continue;
    carry.carried.add(t);
    const latest = latestSuccess(rowsOfType);
    // eslint-disable-next-line security/detect-object-injection -- activity types come from the definition row
    if (latest) carry.execution[t] = executionOf(latest);
    carry.records.push(...rowsOfType.map((r) => toSeedRecord(stepIndex, r)));
  }
  return stepRows;
}

export function selectSeedRecords(
  steps: readonly WorkflowStepRow[],
  boundaryStepIndex: number,
  rows: readonly ActivityRecordRow[],
): SeedSelection {
  const byType = new Map<string, ActivityRecordRow[]>();
  for (const r of rows) {
    if (r.phaseId !== null) continue;
    byType.set(r.activityType, [...(byType.get(r.activityType) ?? []), r]);
  }

  const carry: Carry = { records: [], execution: {}, carried: new Set() };
  const priorResults: SeedPriorResultWithIds[] = [];
  const missing: string[] = [];
  let assuranceLevel: AssuranceLevel | null = null;
  let depth: string | null = null;

  // The creation first: the intake record every CR is made with.
  carryTypes(CREATION_BOUNDARY.stepIndex, [INTAKE_RECORD_TYPE], byType, carry);
  const outcomes: StepOutcome[] = [
    activityOutcome(INTAKE_RECORD_TYPE, CREATION_BOUNDARY.stepIndex, byType),
  ];
  // The triage's depth, once a covered step stated it: a step its row skips at that depth (the
  // detailed design and its review at `minimal`, design-levels-adoption 9.1) ran nothing, so it is
  // owed no success. Whatever records it does have (a run from before the skip) are carried.
  let covered: StepDepth | null = null;
  for (const step of stepsThrough(steps, boundaryStepIndex)) {
    const stepRows = carryTypes(step.stepIndex, activityTypesOfStep(step), byType, carry);
    const outcome = outcomeOf(step, byType, stepRows);
    if (outcome === null) continue;
    if (outcome.missing !== null && skippedAtDepth(step, covered)) continue;
    outcomes.push(outcome);
    covered = stepDepthOf({ depth: outcome.depth }) ?? covered;
  }
  for (const outcome of outcomes) {
    if (outcome.missing !== null) missing.push(outcome.missing);
    if (outcome.prior !== null) priorResults.push(outcome.prior);
    assuranceLevel = outcome.assuranceLevel ?? assuranceLevel;
    depth = outcome.depth ?? depth;
  }

  // The tip: the latest delivered commit among the carried records. A seed
  // is pinned to it, so capturing an hour after the boundary yields the same
  // seed as capturing the second it was passed.
  const { records, execution, carried } = carry;
  const delivered = records
    .filter((r) => r.deliveredSha !== null && r.completedAt !== null)
    .toSorted((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))[0];
  const tip: SeedManifest['tip'] | null =
    delivered?.deliveredSha == null
      ? null
      : { sha: delivered.deliveredSha, source: 'deliveredSha' };

  return {
    records,
    priorResults,
    tip,
    assurance: { level: assuranceLevel, depth },
    execution,
    missing,
    activityTypes: [...carried],
  };
}
