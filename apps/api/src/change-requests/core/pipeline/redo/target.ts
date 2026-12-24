// The step a redo lands on, read from the definition the change request froze at its start
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a). A redo names a CR step, the
// whole implementation (the phases step), or a step of the running phase. What it replaces is
// every step from there to the end; its records are found by step key prefix, the same key the
// executor files each activity under (`default-cr-<i>--<type>/cycle-<n>`,
// `phase-<P>--default-phase-<K>--<type>/cycle-<n>`).

import { activityTypeDefinition } from '../../activities/activity-types.js';
import { phaseStepId } from '../../deliverables/layout.js';
import type { RecordedDefinition } from '../../domain/definition-snapshot.js';
import type { WorkflowStepRow } from '../../domain/workflow.js';

// The redo target that names the whole implementation (9a "Redo the implementation").
export const IMPLEMENTATION = 'implementation';

// Any phase number, in a stored step key prefix.
const ANY_PHASE = '*';

export type RedoScope = 'cr' | 'implementation' | 'phase';

export interface RedoTarget {
  scope: RedoScope;
  // What the signal carries: the CR step's `stepIndex`, or the phase step's with `phaseId`.
  stepIndex: number;
  phaseId: string | null;
  // The phase a phase's own redo runs in; null otherwise.
  phaseNumber: number | null;
  // The target step's key prefix, with its separator; for `implementation`, every phase's first
  // step (`phase-*--default-phase-0--`).
  stepKey: string;
  label: string;
}

// A step of the definition, the key prefix its records carry and what the person reads.
export interface ReplayedStep {
  prefix: string;
  label: string;
  // The CR step it belongs to (the phases step for every phase step).
  crStepIndex: number;
  phaseNumber: number | null;
  row: WorkflowStepRow;
}

function displayName(activityType: string): string {
  return activityTypeDefinition(activityType)?.displayName ?? activityType;
}

export function stepLabel(step: WorkflowStepRow): string {
  switch (step.kind) {
    case 'activity': {
      return displayName(step.activityType);
    }
    case 'gate_cycle': {
      return step.config.label ?? `${displayName(step.config.producerActivityType)} review`;
    }
    case 'child_workflow': {
      return 'The implementation';
    }
  }
}

function crStep(definition: RecordedDefinition, stepIndex: number): WorkflowStepRow {
  const step = definition.cr.steps.find((s) => s.stepIndex === stepIndex);
  if (step === undefined) throw new Error(`the definition has no CR step ${String(stepIndex)}`);
  return step;
}

export function phasesStep(definition: RecordedDefinition): WorkflowStepRow | null {
  return definition.cr.steps.find((s) => s.kind === 'child_workflow') ?? null;
}

// The phase's first step a model runs: the implementation redo's instructions go to it. A system
// step (the phase planner renders the plan's slice) reads no prompt, so it would drop them.
function firstPhaseStep(definition: RecordedDefinition): WorkflowStepRow {
  const first =
    definition.phase.steps.find(
      (s) => s.kind !== 'activity' || activityTypeDefinition(s.activityType)?.mode !== 'system',
    ) ?? definition.phase.steps[0];
  if (first === undefined) throw new Error('the phase definition has no steps');
  return first;
}

// A step's key in the change request's state (`CrProgressState.steps`, `core/state/pipeline.ts`): a CR
// step `cr/<stepId>`, a phase's step `phase:<phaseId>/<stepId>`.
export interface StateStepKey {
  phaseId: string | null;
  stepId: string;
}

export function stateStepKey(key: StateStepKey): string {
  return key.phaseId === null ? `cr/${key.stepId}` : `phase:${key.phaseId}/${key.stepId}`;
}

// The parts of a state step key; null when it is neither form.
export function parseStateStepKey(key: string): StateStepKey | null {
  const cr = /^cr\/([^/]+)$/.exec(key);
  if (cr?.[1] !== undefined) return { phaseId: null, stepId: cr[1] };
  const phase = /^phase:([^/]+)\/([^/]+)$/.exec(key);
  if (phase?.[1] !== undefined && phase[2] !== undefined)
    return { phaseId: phase[1], stepId: phase[2] };
  return null;
}

// A CR-level redo; the phases step is the implementation.
export function crTarget(definition: RecordedDefinition, stepIndex: number): RedoTarget {
  const step = crStep(definition, stepIndex);
  if (step.kind === 'child_workflow') {
    return {
      scope: 'implementation',
      stepIndex,
      phaseId: null,
      phaseNumber: null,
      stepKey: `phase-${ANY_PHASE}--${firstPhaseStep(definition).id}--`,
      label: stepLabel(step),
    };
  }
  return {
    scope: 'cr',
    stepIndex,
    phaseId: null,
    phaseNumber: null,
    stepKey: `${step.id}--`,
    label: stepLabel(step),
  };
}

// A redo inside the running phase, at its step `stepIndex`.
export function phaseTarget(
  definition: RecordedDefinition,
  stepIndex: number,
  phase: { id: string; phaseNumber: number },
): RedoTarget {
  const step = definition.phase.steps.find((s) => s.stepIndex === stepIndex);
  if (step === undefined) throw new Error(`the phase definition has no step ${String(stepIndex)}`);
  return {
    scope: 'phase',
    stepIndex,
    phaseId: phase.id,
    phaseNumber: phase.phaseNumber,
    stepKey: `${phaseStepId(phase.phaseNumber, step.id)}--`,
    label: `Phase ${String(phase.phaseNumber)}: ${stepLabel(step)}`,
  };
}

// Whether `stepKey` (a record's or a ticket's) is under `prefix`; `*` stands for any phase number.
export function underPrefix(prefix: string, stepKey: string): boolean {
  const star = prefix.indexOf(ANY_PHASE);
  if (star === -1) return stepKey.startsWith(prefix);
  const head = prefix.slice(0, star);
  const tail = prefix.slice(star + 1);
  if (!stepKey.startsWith(head)) return false;
  const rest = stepKey.slice(head.length);
  const digits = /^\d+/.exec(rest)?.[0];
  return digits !== undefined && rest.slice(digits.length).startsWith(tail);
}

// Every step the redo runs again, in the frozen definition's order, the phases step expanded into
// each phase's steps (`phaseNumbers`, ascending). A CR-level redo runs from its step to the end;
// the implementation from phase 1's first step to the end; a phase's own redo, that phase's steps
// from its step, every later phase and the CR steps after the phases.
export function replayedSteps(
  definition: RecordedDefinition,
  target: RedoTarget,
  phaseNumbers: readonly number[],
): ReplayedStep[] {
  const phaseRows = (phaseNumber: number, from: number, crStepIndex: number): ReplayedStep[] =>
    definition.phase.steps.slice(from).map((row) => ({
      prefix: `${phaseStepId(phaseNumber, row.id)}--`,
      label: `Phase ${String(phaseNumber)}: ${stepLabel(row)}`,
      crStepIndex,
      phaseNumber,
      row,
    }));
  if (target.scope === 'phase') {
    const from = definition.phase.steps.findIndex((s) => s.stepIndex === target.stepIndex);
    const holder = phasesStep(definition);
    const holderIndex = holder?.stepIndex ?? -1;
    const own = target.phaseNumber ?? 0;
    return [
      ...phaseRows(own, Math.max(0, from), holderIndex),
      ...phaseNumbers.filter((n) => n > own).flatMap((n) => phaseRows(n, 0, holderIndex)),
      ...definition.cr.steps
        .filter((row) => holder !== null && row.stepIndex > holder.stepIndex)
        .map((row) => ({
          prefix: `${row.id}--`,
          label: stepLabel(row),
          crStepIndex: row.stepIndex,
          phaseNumber: null,
          row,
        })),
    ];
  }
  const from = definition.cr.steps.findIndex((s) => s.stepIndex === target.stepIndex);
  const out: ReplayedStep[] = [];
  for (const row of definition.cr.steps.slice(Math.max(0, from))) {
    if (row.kind === 'child_workflow') {
      for (const n of phaseNumbers) out.push(...phaseRows(n, 0, row.stepIndex));
      continue;
    }
    out.push({
      prefix: `${row.id}--`,
      label: stepLabel(row),
      crStepIndex: row.stepIndex,
      phaseNumber: null,
      row,
    });
  }
  return out;
}

// The phase numbers the records name (`phase-<P>--…`), ascending.
export function phaseNumbersOf(stepKeys: readonly (string | null)[]): number[] {
  const numbers = new Set<number>();
  for (const key of stepKeys) {
    const n = key === null ? undefined : /^phase-(\d+)--/.exec(key)?.[1];
    if (n !== undefined) numbers.add(Number.parseInt(n, 10));
  }
  return [...numbers].toSorted((a, b) => a - b);
}

// Whether a redo starts the change request over (_plans/conversation-windows-and-detail-level.md
// Phase 6): its target is the definition's first step — Restart, the redo dialog's first step,
// recovery's restart. Its branch starts at the target branch's head, not at a reset point, and
// there is nothing to update from main.
export function startsOver(
  definition: RecordedDefinition,
  target: Pick<RedoTarget, 'scope' | 'stepIndex'>,
): boolean {
  return target.scope === 'cr' && definition.cr.steps.at(0)?.stepIndex === target.stepIndex;
}

// Whether a CR-level redo replaces the phases: its step is at or before the phases step.
export function supersedesPhases(definition: RecordedDefinition, target: RedoTarget): boolean {
  if (target.scope === 'phase') return false;
  if (target.scope === 'implementation') return true;
  const holder = phasesStep(definition);
  if (holder === null) return false;
  const steps = definition.cr.steps;
  const at = steps.findIndex((s) => s.stepIndex === target.stepIndex);
  return at !== -1 && at <= steps.indexOf(holder);
}
