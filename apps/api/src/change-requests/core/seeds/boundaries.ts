// cr:test seeds — boundaries (_plans/cr-test-seeds.md).
//
// A seed is "every CR-level step through <step> is done". The boundary is
// named after the step just completed: an activity by its activity type, a
// gate by the status it runs under (`design_review`, `plan_review`) — or, where an earlier gate
// already runs under that status, by its producer (`detailed_design_review`). Names
// are derived from the definition row, never from a second table, so a
// definition that renames a step renames its seeds with it.
//
// A step its row skips at the triage's depth (the detailed design and its review at `minimal`,
// design-levels-adoption 9.1) is still a boundary, named as ever: a seed cut there, or past it, is
// one whose covered steps include a step that ran nothing. Nothing is owed of such a step — no
// success record (`select.ts`), no document (`quality.ts`) — and the instantiated run, handed the
// triage's result, skips it again.
//
// The one boundary that is not a row is the CR's creation, `request_intake`
// (stage 2, chunks 4c and 4h): a CR is made with its intake result — its
// `request_intake` record, which every step after it reads — and no step of
// the table produces it. A seed cut there is instantiated through
// `ChangeRequestGateway` with the seed's result and starts from the first
// step. It keeps the name and the index (0) the intake step had, before the
// table's first row (1), so a seed recorded at either still reads as it did.

import type { WorkflowStepRow } from '../domain/workflow.js';
import { validatorsOf } from '../gate-history/gate.js';

export interface SeedBoundary {
  name: string;
  stepIndex: number;
}

// The record a CR is created with, and the boundary named after it.
export const INTAKE_RECORD_TYPE = 'request_intake';
export const CREATION_BOUNDARY: SeedBoundary = { name: INTAKE_RECORD_TYPE, stepIndex: 0 };

// `steps`: the table the step is in. A gate is named by the status it runs under unless an earlier
// gate of the table already runs under it — then by its producer, `<producer>_review`: the
// detailed design's gate runs under `design_review` like the high-level design's
// (_plans/mvp-rework/07-design-split.md), so it is `detailed_design_review`.
export function seedStepName(step: WorkflowStepRow, steps: readonly WorkflowStepRow[]): string {
  switch (step.kind) {
    case 'activity': {
      return step.activityType;
    }
    case 'gate_cycle': {
      const status = step.config.statusOnEntry;
      if (status === undefined) return `gate_${String(step.stepIndex)}`;
      const taken = steps.some(
        (other) =>
          other.kind === 'gate_cycle' &&
          other.stepIndex < step.stepIndex &&
          other.config.statusOnEntry === status,
      );
      return taken ? `${step.config.producerActivityType}_review` : status;
    }
    case 'child_workflow': {
      return 'implementation';
    }
  }
}

// Every boundary a seed can be captured at: the CR's creation, then the steps
// BEFORE the phases child. A boundary at or after it would carry
// implementation phases, which the phases step cannot skip (it transitions
// every phase from `pending`).
//
// Boundary names are unique, or this throws: a seed is addressed by its name.
export function seedableBoundaries(steps: readonly WorkflowStepRow[]): SeedBoundary[] {
  const out: SeedBoundary[] = [CREATION_BOUNDARY];
  for (const step of steps) {
    if (step.kind === 'child_workflow' && step.config.workflowKind === 'phase') break;
    const name = seedStepName(step, steps);
    if (out.some((boundary) => boundary.name === name)) {
      throw new Error(
        `seed boundary "${name}" names two steps (${String(out.find((b) => b.name === name)?.stepIndex)} and ${String(step.stepIndex)})`,
      );
    }
    out.push({ name, stepIndex: step.stepIndex });
  }
  return out;
}

export function boundaryFor(steps: readonly WorkflowStepRow[], name: string): SeedBoundary | null {
  return seedableBoundaries(steps).find((b) => b.name === name) ?? null;
}

// The activity types a step owns — what its records are recorded under. A gate's include the
// validators it has retired (`validatorsOf`): a CR that ran the design lenses keeps their records
// in a seed cut from it, and a seed made before keeps them when it is instantiated.
export function activityTypesOfStep(step: WorkflowStepRow): string[] {
  switch (step.kind) {
    case 'activity': {
      return [step.activityType];
    }
    case 'gate_cycle': {
      return [...new Set([step.config.producerActivityType, ...validatorsOf(step.config)])];
    }
    case 'child_workflow': {
      return [];
    }
  }
}

// The steps a seed at `boundaryStepIndex` covers, in order — after the
// creation, which every seed covers.
export function stepsThrough(
  steps: readonly WorkflowStepRow[],
  boundaryStepIndex: number,
): WorkflowStepRow[] {
  return steps.filter((s) => s.stepIndex <= boundaryStepIndex);
}

// The definition an instantiated CR runs: everything after the boundary.
export function sliceAfter<T extends { stepIndex: number }>(
  steps: readonly T[],
  boundaryStepIndex: number,
): T[] {
  return steps.filter((s) => s.stepIndex > boundaryStepIndex);
}

// The inverse of `sliceAfter`, for the VIEW only. A CR started from a seed
// runs a slice and records that slice on its row — redo indexes into it and
// `assertPastBoundary` counts positions in it, so the row is never rewritten.
// But the pipeline an operator is looking at did not begin at the boundary:
// the earlier steps happened in the run the seed was captured from, and the
// seed copied their records and documents onto this CR. Putting them back
// makes the rail show the whole pipeline, with `seededThroughStepIndex`
// saying which rows this run did not produce. Called for a seeded CR only —
// the CR's `metadata.seed` says it is one; a table that starts at 1 is every
// CR's since stage 2's chunk 4c.
export function rehydrateSlice(
  recorded: readonly WorkflowStepRow[],
  full: readonly WorkflowStepRow[],
): { steps: WorkflowStepRow[]; seededThroughStepIndex: number | null } {
  const first = recorded[0];
  if (first === undefined || first.stepIndex === 0) {
    return { steps: [...recorded], seededThroughStepIndex: null };
  }
  const before = stepsThrough(full, first.stepIndex - 1);
  if (before.length === 0) return { steps: [...recorded], seededThroughStepIndex: null };
  return { steps: [...before, ...recorded], seededThroughStepIndex: first.stepIndex - 1 };
}
