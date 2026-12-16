// Live selection reads the workflow checkpoint's position and park. Historical
// navigation resolves frozen-definition nodes and the selected record's own scope.

import {
  isRequestIntakeStep,
  phaseGroupId,
  phaseStepNodeId,
  renderableSteps,
} from '@/change-requests/components/WorkflowGraph/stepMeta';
import { stepRecords } from '@/change-requests/lib/panel';
import { runTreeReader } from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  InteractiveTicketRow,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';

export type LiveStepWhy = 'waiting' | 'running' | 'stopped' | 'closer';

export interface LiveStep {
  readonly activityType: string;
  // The phase the step runs in; null for a change-request step.
  readonly phaseId: string | null;
  // The node the step rail and the graph select for it; null for a CR-level
  // activity that sits in no step.
  readonly nodeId: string | null;
  // The stage strip's stage holding it — the phases stage for every phase step.
  readonly stageId: string | null;
  readonly why: LiveStepWhy;
}

export interface StepLocation {
  readonly nodeId: string | null;
  readonly stageId: string | null;
}

type LiveSnapshot = Pick<
  CrSnapshot,
  | 'projection'
  | 'changeRequest'
  | 'workflowDefinition'
  | 'phaseWorkflowDefinition'
  | 'phases'
  | 'crActivityRecords'
> &
  Partial<Pick<CrSnapshot, 'runs' | 'currentRunId' | 'unplaced' | 'earlierRecords'>>;

// Historical selection resolves record identities; live selection below uses position only.
function after(a: string | null, b: string | null): boolean {
  return a !== null && (b === null || a > b);
}
function latestBy<T>(items: readonly T[], stampOf: (item: T) => string | null): T | undefined {
  let best: T | undefined;
  for (const item of items)
    if (best === undefined || !after(stampOf(best), stampOf(item))) best = item;
  return best;
}

// The phases stage: the CR step that fans out into phases. Its id is the
// stage's (`buildStages`: a stage per renderable CR step, `id: step.id`).
export function phasesStageId(snapshot: LiveSnapshot): string | null {
  return (
    renderableSteps(snapshot.workflowDefinition.steps).find(
      (s) => s.kind === 'child_workflow' && s.config.workflowKind === 'phase',
    )?.id ?? null
  );
}

// The step an activity type belongs to: its own activity step (the intake for
// `request_intake`), else the gate that validates with it, else the gate it
// produces for when it has no node of its own.
function stepOwning(
  steps: readonly WorkflowStepRow[],
  activityType: string,
): WorkflowStepRow | null {
  return (
    steps.find((s) =>
      isRequestIntakeStep(s)
        ? activityType === 'request_intake'
        : s.kind === 'activity' && s.activityType === activityType,
    ) ??
    steps.find(
      (s) => s.kind === 'gate_cycle' && s.config.validatorActivityTypes.includes(activityType),
    ) ??
    steps.find((s) => s.kind === 'gate_cycle' && s.config.producerActivityType === activityType) ??
    null
  );
}

// An activity in no step (`refutation`, which runs inside a gate's round):
// the gate whose producer or validator started last at or before it started —
// the round it ran in. With no reference record (a ticket, no run yet), the
// gate that ran last. Null when no gate of the scope ran before it.
function gateOfRound(
  steps: readonly WorkflowStepRow[],
  records: readonly ActivityRecordRow[],
  reference: ActivityRecordRow | undefined,
): WorkflowStepRow | null {
  let best: { step: WorkflowStepRow; startedAt: string | null } | null = null;
  for (const step of steps) {
    if (step.kind !== 'gate_cycle') continue;
    const mine = new Set([step.config.producerActivityType, ...step.config.validatorActivityTypes]);
    for (const r of records) {
      if (r === reference || !mine.has(r.activityType)) continue;
      if (reference !== undefined && after(r.startedAt, reference.startedAt)) continue;
      if (best === null || !after(best.startedAt, r.startedAt)) {
        best = { step, startedAt: r.startedAt };
      }
    }
  }
  return best?.step ?? null;
}

function locate(
  snapshot: LiveSnapshot,
  activityType: string,
  phaseId: string | null,
  reference: ActivityRecordRow | undefined,
): StepLocation {
  const tree = runTreeReader(snapshot);
  // The workflow step the run tree placed the reference in (the final review's fixer is the
  // final review's, never another step that runs its type); else the rules below.
  const placedId = reference === undefined ? null : tree.stepIdOfRecord(reference.id);
  if (phaseId === null) {
    const steps = renderableSteps(snapshot.workflowDefinition.steps);
    const step =
      steps.find((s) => s.id === placedId) ??
      stepOwning(steps, activityType) ??
      gateOfRound(steps, stepRecords(tree.currentRunRecords(null)), reference);
    return step === null ? { nodeId: null, stageId: null } : { nodeId: step.id, stageId: step.id };
  }
  const steps = renderableSteps(snapshot.phaseWorkflowDefinition.steps);
  const records = stepRecords(tree.currentRunRecords(phaseId));
  const step =
    steps.find((s) => s.id === placedId) ??
    stepOwning(steps, activityType) ??
    gateOfRound(steps, records, reference);
  return {
    nodeId: step === null ? phaseGroupId(phaseId) : phaseStepNodeId(phaseId, step.id),
    stageId: phasesStageId(snapshot),
  };
}

// The node and stage of any step, by the rules `liveStepOf` maps with — what
// the strip marks as the shown step's stage (Phase 4.3). An activity in no
// step is placed by its latest step record's round.
export function stageOfStep(
  snapshot: LiveSnapshot,
  activityType: string,
  phaseId: string | null,
): StepLocation {
  // The current run's (`runTree.ts`).
  const scope = runTreeReader(snapshot).currentRunRecords(phaseId);
  const reference = latestBy(
    stepRecords(scope).filter((r) => r.activityType === activityType),
    (r) => r.startedAt,
  );
  return locate(snapshot, activityType, phaseId, reference);
}

// The phases stage's pick when the live step is no phase step (Phase 3.3):
// the phase step record that started last — the latest phase's last record.
// Null before any phase started. Members never count.
export function latestPhaseStep(
  snapshot: Pick<CrSnapshot, 'projection' | 'phaseWorkflowDefinition'>,
): { readonly activityType: string; readonly phaseId: string } | null {
  const state = snapshot.projection.state;
  if (state.position.phaseId !== null && state.position.activityType !== null) {
    return { activityType: state.position.activityType, phaseId: state.position.phaseId };
  }
  for (const phase of state.phases.toReversed()) {
    for (const step of snapshot.phaseWorkflowDefinition.steps.toReversed()) {
      const saved = Object.entries(state.steps).find(
        ([key]) => key === `phase:${phase.id}/${step.id}`,
      )?.[1];
      if (saved !== undefined && saved.status !== 'pending' && saved.activityType !== null)
        return { activityType: saved.activityType, phaseId: phase.id };
    }
  }
  return null;
}

export function liveStepOf(
  snapshot: LiveSnapshot,
  _openTickets: readonly InteractiveTicketRow[],
): LiveStep | null {
  const state = snapshot.projection.state;
  const activityType = state.position.activityType;
  if (activityType === null || state.lifecycle.kind === 'draft') return null;
  const phaseId = state.position.phaseId;
  const key = state.position.phaseStepKey ?? state.position.crStepKey;
  if (key === null) return null;
  const stepId = key.slice(key.indexOf('/') + 1);
  let why: LiveStepWhy = 'running';
  if (state.lifecycle.kind === 'terminal') {
    if (state.lifecycle.outcome !== 'completed') return null;
    why = 'closer';
  } else if (state.park !== null) {
    why = ['verdict_wait', 'ask_wait', 'stop_point'].includes(state.park.kind)
      ? 'waiting'
      : 'stopped';
  } else if (state.control.paused) why = 'waiting';
  return {
    activityType,
    phaseId,
    nodeId: phaseId === null ? stepId : phaseStepNodeId(phaseId, stepId),
    stageId: phaseId === null ? stepId : phasesStageId(snapshot),
    why,
  };
}
