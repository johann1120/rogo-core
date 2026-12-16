// What a change request's steps can be redone from (_plans/one-redo-always-available.md, Phase 4):
// the redo dialog's Step list, the step rows' "Redo from here", the control bar's Redo, and the
// step a Dispatcher's suggestion names (`?act=redo&step=design|plan|implementation`).
//
// The list is the api's (`GET …/redo/steps`): every step of the pipeline the change request froze
// at its start — its CR steps, the phases step as the whole implementation, every phase's steps —
// each with the activity its redo is sent with and whether a redo from it is refused now, and why.
// The labels and what a selected step is redone as (`covers`) are read from the snapshot's
// definitions.

import type { RedoTarget as DispatchRedoStep, RedoStepsView } from '@rogo/api-schemas';

import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import type {
  CrSnapshot,
  GateCycleStepConfig,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';

import type { RedoTargetOption } from '../RedoDialog';

export const IMPLEMENTATION = 'implementation';

type Labels = ReturnType<typeof activityLabels>;

function gateTypes(config: GateCycleStepConfig): string[] {
  return [
    ...new Set([
      config.producerActivityType,
      ...config.validatorActivityTypes,
      ...Object.values(config.validatorsByLevel ?? {}).flat(),
    ]),
  ];
}

function keyOf(phaseId: string | null, activityType: string): string {
  return `${phaseId ?? 'cr'}:${activityType}`;
}

// A step's label and the activity types a selected one is redone as it for.
function labelled(
  step: WorkflowStepRow | undefined,
  activityType: string,
  labels: Labels,
): { label: string; covers: string[] } {
  if (activityType === IMPLEMENTATION) return { label: 'The implementation', covers: [] };
  if (step?.kind === 'gate_cycle') {
    return {
      label:
        step.config.label ?? `${activityLabel(labels, step.config.producerActivityType)} review`,
      covers: gateTypes(step.config),
    };
  }
  return { label: activityLabel(labels, activityType), covers: [activityType] };
}

/**
 * Every step of the change request's pipeline, in the order they run, each with its refusal
 * (null: it can be redone from now). Empty until the api's list is read.
 */
export function redoTargets(snapshot: CrSnapshot, view: RedoStepsView | null): RedoTargetOption[] {
  if (view === null) return [];
  const labels = activityLabels(snapshot);
  // The definition's first step: a redo from it starts over on the latest target branch.
  const first = snapshot.workflowDefinition.steps.at(0)?.stepIndex;
  const out: RedoTargetOption[] = [];
  for (const step of view.steps) {
    const steps =
      step.phaseId === null
        ? snapshot.workflowDefinition.steps
        : snapshot.phaseWorkflowDefinition.steps;
    const row = steps.find((s) => s.stepIndex === step.stepIndex);
    const { label, covers } = labelled(row, step.activityType, labels);
    const phaseNumber =
      step.phaseId === null
        ? null
        : snapshot.phases.find((p) => p.phase.id === step.phaseId)?.phase.phaseNumber;
    let shown = label;
    if (step.phaseId !== null) {
      shown = phaseNumber == null ? step.label : `${label}, phase ${String(phaseNumber)}`;
    }
    out.push({
      key: keyOf(step.phaseId, step.activityType),
      activityType: step.activityType,
      phaseId: step.phaseId,
      stepIndex: step.stepIndex,
      label: shown,
      covers,
      refusal: step.refusal,
      startsOver:
        step.phaseId === null && step.activityType !== IMPLEMENTATION && step.stepIndex === first,
    });
  }
  return out.filter((target, index) => out.findIndex((t) => t.key === target.key) === index);
}

/** The steps a redo can be sent from now: the ones the api does not refuse. */
export function redoableTargets(targets: readonly RedoTargetOption[]): RedoTargetOption[] {
  return targets.filter((t) => t.refusal == null);
}

/**
 * The target a selected step is redone as: its own, the gate that hosts it, or — for a phase's
 * step with none — the whole implementation. A phase's step named without its phase (a link) is
 * the latest phase's. Null when it has none.
 */
export function targetForStep(
  targets: readonly RedoTargetOption[],
  activityType: string,
  phaseId: string | null,
): RedoTargetOption | null {
  const inPhase = (id: string | null) =>
    targets.find((t) => t.phaseId === id && t.covers.includes(activityType));
  const latestPhase =
    phaseId === null
      ? targets.findLast((t) => t.phaseId !== null && t.covers.includes(activityType))?.phaseId
      : undefined;
  const covering = inPhase(phaseId) ?? (latestPhase == null ? undefined : inPhase(latestPhase));
  if (covering !== undefined) return covering;
  if (activityType === IMPLEMENTATION || phaseId !== null) {
    return targets.find((t) => t.activityType === IMPLEMENTATION) ?? null;
  }
  return null;
}

// The CR step whose review gate is entered at `status`, and its producer.
function producerReviewedAt(snapshot: CrSnapshot, status: string): string | null {
  const gate = snapshot.workflowDefinition.steps.find(
    (s) => s.kind === 'gate_cycle' && s.config.statusOnEntry === status,
  );
  return gate?.kind === 'gate_cycle' ? gate.config.producerActivityType : null;
}

/**
 * The target a Dispatcher's suggestion names (`step=high_level_design|detailed_design|plan|
 * implementation`): the high-level design is the architect's step, the detailed design its own
 * (_plans/mvp-rework/10-cr-orchestration.md, step 2) — none on a change request frozen before
 * the design split — the plan what plan review reviews. A brief is not redone on a started change
 * request, so it names none.
 */
export function targetForDispatchStep(
  snapshot: CrSnapshot,
  targets: readonly RedoTargetOption[],
  step: DispatchRedoStep | null,
): RedoTargetOption | null {
  if (step === null || step === 'brief') return null;
  if (step === 'implementation') return targetForStep(targets, IMPLEMENTATION, null);
  if (step === 'high_level_design') return targetForStep(targets, 'solution_architect', null);
  if (step === 'detailed_design') return targetForStep(targets, 'detailed_design', null);
  const producer = producerReviewedAt(snapshot, 'plan_review');
  return producer === null ? null : targetForStep(targets, producer, null);
}

/** The target a redo request was for: the step it signalled, in its phase for a phase's own. */
export function targetAtStep(
  targets: readonly RedoTargetOption[],
  stepIndex: number,
  phaseId: string | null,
): RedoTargetOption | null {
  return targets.find((t) => t.stepIndex === stepIndex && t.phaseId === phaseId) ?? null;
}

/** What a redo opens on when nothing names a step: the release plan, else the first there is. */
export function defaultRedoTarget(
  snapshot: CrSnapshot,
  targets: readonly RedoTargetOption[],
): RedoTargetOption | null {
  return targetForDispatchStep(snapshot, targets, 'plan') ?? targets[0] ?? null;
}
