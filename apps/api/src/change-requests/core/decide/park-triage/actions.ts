// What a person may do at a park, computed in code (_plans/jev/jev-pilots-implementation.md
// 4.1): Resume; Redo of each step at the park's level up to the parked one (a phase park's from
// the phase definition, in its phase); Override for exhausted reviews or blocked-step phase completion. These are
// `next_action`'s options, with `ask_requester` and `unknown` beside them, and what a person's
// action at the park is labelled as (4.3).
//
// An option's key is code's own word: `resume`, `override`, `ask_requester`, `unknown`, and
// `redo:<stepIndex>` for a step at the park's level. A redo at another level — a change request
// step from a phase park — is no option: its label is `redo:cr:<stepIndex>` or
// `redo:phase:<phaseId>:<stepIndex>`, an observation outside the options, as a cancel is.

import type { LastPark } from '../../domain/park.js';
import type { WorkflowStepRow } from '../../domain/workflow.js';
import { type ParkState, parkPolicy } from '../../next-actions/park.js';

export const RESUME = 'resume';
export const OVERRIDE = 'override';
export const ASK_REQUESTER = 'ask_requester';
export const CANCEL = 'cancel';
const REDO_PREFIX = 'redo:';

export type ParkActionKind = 'resume' | 'redo' | 'override';

export interface ParkAction {
  readonly key: string;
  readonly kind: ParkActionKind;
  // A redo's step, at the park's level; null for the others.
  readonly step: WorkflowStepRow | null;
}

export function redoKey(stepIndex: number): string {
  return `${REDO_PREFIX}${String(stepIndex)}`;
}

// The step index a `redo:<n>` key names; null for any other key.
export function redoStepOf(key: string): number | null {
  const match = /^redo:(\d+)$/.exec(key);
  return match?.[1] === undefined ? null : Number(match[1]);
}

// A person's redo, as a label: an option's key at the park's level, else where it went.
export function redoLabel(
  park: Pick<LastPark, 'phaseId'>,
  target: { stepIndex: number; phaseId: string | null },
): string {
  if (target.phaseId === park.phaseId) return redoKey(target.stepIndex);
  return target.phaseId === null
    ? `${REDO_PREFIX}cr:${String(target.stepIndex)}`
    : `${REDO_PREFIX}phase:${target.phaseId}:${String(target.stepIndex)}`;
}

// The steps at the park's level: the phase definition's for a phase's park.
export function stepsAtLevel(
  park: Pick<LastPark, 'phaseId'>,
  definition: {
    cr: { steps: readonly WorkflowStepRow[] };
    phase: { steps: readonly WorkflowStepRow[] };
  },
): readonly WorkflowStepRow[] {
  return park.phaseId === null ? definition.cr.steps : definition.phase.steps;
}

export function legalActions(
  park: Pick<LastPark, 'stepIndex'>,
  steps: readonly WorkflowStepRow[],
  state: ParkState,
): ParkAction[] {
  const offered = parkPolicy(state);
  const actions: ParkAction[] = offered.includes('resume')
    ? [{ key: RESUME, kind: 'resume', step: null }]
    : [];
  if (park.stepIndex !== null && offered.includes('redo')) {
    const parked = park.stepIndex;
    for (const step of steps
      .filter((s) => s.stepIndex <= parked)
      .toSorted((a, b) => a.stepIndex - b.stepIndex)) {
      actions.push({ key: redoKey(step.stepIndex), kind: 'redo', step });
    }
  }
  if (offered.includes('override')) actions.push({ key: OVERRIDE, kind: 'override', step: null });
  return actions;
}

// What a step is called in a question: its activity, its gate's label, or the implementation.
export function stepWords(step: WorkflowStepRow): string {
  switch (step.kind) {
    case 'activity': {
      return step.activityType;
    }
    case 'gate_cycle': {
      const label = step.config.label ?? `${step.config.producerActivityType} review`;
      return `${label} (review gate: ${step.config.producerActivityType} reviewed by ${step.config.validatorActivityTypes.join(', ')})`;
    }
    case 'child_workflow': {
      return 'the implementation (every phase)';
    }
  }
}

// The step an activity runs in, at one level: its own step, else the gate that hosts it (a
// reviewer is no step of its own). Null when no step at that level runs it.
export function stepIndexOfActivity(
  steps: readonly WorkflowStepRow[],
  activityType: string,
): number | null {
  const direct = steps.find((s) => s.kind === 'activity' && s.activityType === activityType);
  if (direct !== undefined) return direct.stepIndex;
  const hosting = steps.find(
    (s) =>
      s.kind === 'gate_cycle' &&
      (s.config.producerActivityType === activityType ||
        s.config.validatorActivityTypes.includes(activityType)),
  );
  return hosting?.stepIndex ?? null;
}

// The phases step's index at the change request's level; null when it has none.
export function phasesStepIndex(steps: readonly WorkflowStepRow[]): number | null {
  return steps.find((s) => s.kind === 'child_workflow')?.stepIndex ?? null;
}
