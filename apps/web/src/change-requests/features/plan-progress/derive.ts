// `derivePlanProgress(snapshot): PlanProgress` — pure, tested, never throws.
// Everything below it (`PlanChecklist.tsx`, `StageStrip.tsx`) takes the
// derived model only; this file and its two callers (`CrLiveView`,
// `PlanChecklist`) are the only places that read `CrSnapshot`.
//
// The checkpoint owns progress and reference identities; selected owning-store
// records provide plan content and historical evidence.

import {
  type PlanFilePhase,
  type PlanStepSkip,
  type ReleasePlanPhase,
  storedReleasePlanSchema,
  submitPlanningTriageSchema,
} from '@rogo/api-schemas';
import { asRecord, contractPayload } from '@/change-requests/components/cr-detail/stepPanelKit';
import {
  crStepState,
  phaseStepNodeId,
  primaryActivityType,
  ranActivityTypes,
  renderableSteps,
  stepTitle,
} from '@/change-requests/components/WorkflowGraph/stepMeta';
import { activityLabels } from '@/change-requests/lib/activityLabel';
import { deliveredFileChangesOf } from '@/change-requests/lib/delivery';
import { latestStepRecord } from '@/change-requests/lib/panel';
import {
  projectedPhaseStatus,
  projectedPhases,
  projectedStepState,
} from '@/change-requests/lib/projectedState';
import { requirementsOf } from '@/change-requests/lib/requirements';
import { type RunTreeReader, runTreeReader } from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  PhaseRow,
  PhaseSnapshot,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';
import { shortSha } from '@/change-requests/lib/stepState';

import {
  type DeveloperFileChange,
  type EvidenceContext,
  ITEM_EVIDENCE,
  type ScopeVerdictFile,
} from './evidence';
import { liveStepOf } from './live-step';
import type {
  CurrentStage,
  ItemGroup,
  ItemRow,
  ItemTick,
  PhaseProgress,
  PhaseStatusWord,
  PhaseStepDot,
  PlanClose,
  PlanProgress,
  Stage,
} from './types';

// A step record (`latestStepRecord`): a panel member's run is never the
// step's, whose payload is the consolidator's. `records` are the current run's
// (`runTree.ts`): an earlier run's delivery is never the plan's.
function latest(
  records: readonly ActivityRecordRow[],
  activityType: string,
): ActivityRecordRow | undefined {
  return latestStepRecord(records, activityType);
}

function releasePlan(snapshot: CrSnapshot): ReleasePlanPhase[] | null {
  const record = latest(runTreeReader(snapshot).currentRunRecords(null), 'release_planner') ?? null;
  const parsed = storedReleasePlanSchema.safeParse(contractPayload(record));
  return parsed.success ? parsed.data.phases : null;
}

function planningTriageRiskByPhaseId(snapshot: CrSnapshot): ReadonlyMap<string, string> {
  const record = latest(runTreeReader(snapshot).currentRunRecords(null), 'planning_triage') ?? null;
  const parsed = submitPlanningTriageSchema.safeParse(contractPayload(record));
  if (!parsed.success) return new Map();
  return new Map(
    parsed.data.phases.flatMap((p) =>
      p.riskiestPart === undefined ? [] : [[p.id, p.riskiestPart] as const],
    ),
  );
}

function buildStages(snapshot: CrSnapshot): Stage[] {
  const steps = renderableSteps(snapshot.workflowDefinition.steps);
  const labels = activityLabels(snapshot);
  const tree = runTreeReader(snapshot);
  return steps.map((step) => ({
    id: step.id,
    title: stepTitle(step, labels),
    // The same derivation the step rail uses — the two list the same steps
    // and must show the same dot.
    state: crStepState(step, snapshot),
    nodeId: step.id,
    activityType: primaryActivityType(step, ranActivityTypes(tree.step(step, null))),
  }));
}

// The stage the live step sits in — the same resolver the Focus panel opens
// on, so the chip and the panel cannot disagree. Not the first active stage: a
// gate that passed on exhaustion stays `active` while later work runs, and a
// change request stopped on a failure has no active stage at all.
function currentStageOf(snapshot: CrSnapshot, stages: readonly Stage[]): CurrentStage | null {
  const live = liveStepOf(snapshot, snapshot.openTickets);
  if (live === null) return null;
  const stage = stages.find((s) => s.id === live.stageId);
  if (stage === undefined) return null;
  return { id: stage.id, state: live.why === 'stopped' ? 'failed' : stage.state, why: live.why };
}

function wordForStep(step: WorkflowStepRow): PhaseStatusWord {
  if (step.kind === 'gate_cycle') return 'in review';
  if (step.kind === 'activity') {
    switch (step.activityType) {
      case 'remote_ci': {
        return 'verifying';
      }
      case 'phase_committer':
      case 'phase_closer': {
        return 'committing';
      }
      default: {
        return 'building';
      }
    }
  }
  return 'building';
}

function developerFileChanges(record: ActivityRecordRow | undefined): DeveloperFileChange[] {
  const raw = deliveredFileChangesOf(record);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const row = asRecord(entry);
    const filePath = row?.['filePath'];
    const operation = row?.['operation'];
    if (typeof filePath !== 'string' || typeof operation !== 'string') return [];
    return [{ filePath, operation, isTest: row?.['isTest'] === true }];
  });
}

function scopeVerdictFiles(record: ActivityRecordRow | undefined): ScopeVerdictFile[] {
  const verdict = asRecord(record?.outputData?.['scopeVerdict']);
  if (verdict?.['kind'] !== 'checked') return [];
  const files = verdict['files'];
  if (!Array.isArray(files)) return [];
  return files.flatMap((entry) => {
    const row = asRecord(entry);
    const path = row?.['path'];
    const status = row?.['status'];
    if (typeof path !== 'string' || (status !== 'in-scope' && status !== 'out-of-scope')) return [];
    return [{ path, status, area: typeof row?.['area'] === 'string' ? row['area'] : '' }];
  });
}

function phaseReceiptSha7(
  phaseRow: PhaseRow,
  phaseRecords: readonly ActivityRecordRow[],
): string | null {
  if (phaseRow.status !== 'completed') return null;
  const closer = latest(phaseRecords, 'phase_closer');
  const closerSha = closer?.outputData?.['commitSha'];
  const sha = typeof closerSha === 'string' ? closerSha : phaseRow.commitSha;
  return sha === null ? null : shortSha(sha);
}

// The activity types that could plausibly host a ticket for this step. A gate
// node's OWN `activityType` (`primaryActivityType`) is whichever validator has
// already run, or the first one before anything has — but a ticket can be
// open on the producer or on any validator, and `deriveStepStatus` already
// lights the gate up as 'waiting' for any of them (see `deriveGateCycleState`).
// Matching only `primaryActivityType`'s single pick here would silently drop
// the action slot's ticket for every other one.
function ticketableActivityTypes(step: WorkflowStepRow): string[] {
  if (step.kind === 'activity') return [step.activityType];
  if (step.kind === 'gate_cycle') {
    return [step.config.producerActivityType, ...step.config.validatorActivityTypes];
  }
  return [];
}

function buildPhaseSteps(
  phase: PhaseSnapshot,
  phaseWorkflowSteps: readonly WorkflowStepRow[],
  openTickets: CrSnapshot['openTickets'],
  projection: CrSnapshot['projection'],
  tree: RunTreeReader,
): PhaseStepDot[] {
  return renderableSteps(phaseWorkflowSteps).map((step) => {
    // What ran in THIS step of the phase, in the current run.
    const activityType = primaryActivityType(
      step,
      ranActivityTypes(tree.step(step, phase.phase.id)),
    );
    const candidates = ticketableActivityTypes(step);
    const ticket = openTickets.find(
      (t) => t.phaseId === phase.phase.id && candidates.includes(t.activityType),
    );
    return {
      id: step.id,
      title: stepTitle(step),
      state: projectedStepState(step, projection, phase.phase.id),
      nodeId: phaseStepNodeId(phase.phase.id, step.id),
      activityType,
      openTicket:
        ticket === undefined
          ? null
          : { id: ticket.id, kind: ticket.kind, vscodeDeepLink: ticket.vscodeDeepLink ?? null },
    };
  });
}

function derivePhaseStatus(
  phaseRow: PhaseRow,
  steps: readonly PhaseStepDot[],
  // The word depends on the step's KIND/activityType, which a derived dot
  // doesn't carry — resolved by id against the phase workflow's own steps.
  stepsById: ReadonlyMap<string, WorkflowStepRow>,
): { status: PhaseStatusWord; waitingStepTitle: string | null } {
  switch (phaseRow.status) {
    case 'pending': {
      return { status: 'not started', waitingStepTitle: null };
    }
    case 'blocked': {
      return { status: 'blocked', waitingStepTitle: null };
    }
    case 'failed': {
      return { status: 'failed', waitingStepTitle: null };
    }
    case 'cancelled': {
      return { status: 'cancelled', waitingStepTitle: null };
    }
    case 'completed': {
      return { status: 'done', waitingStepTitle: null };
    }
    case 'in_progress': {
      const waitingStep = steps.find((s) => s.state === 'waiting');
      if (waitingStep !== undefined) {
        return { status: 'waiting for you', waitingStepTitle: waitingStep.title };
      }
      const activeStep = steps.find((s) => s.state === 'active');
      const activeWorkflowStep =
        activeStep === undefined ? undefined : stepsById.get(activeStep.id);
      return {
        status: activeWorkflowStep === undefined ? 'building' : wordForStep(activeWorkflowStep),
        waitingStepTitle: null,
      };
    }
  }
}

// null before cr_closer has run at all; once it has, absent reads as `true`
// (see deriveClose's call site — a record from before this shipped never
// carries the key, and always took today's path).
function closerIntegrated(
  output: Record<string, unknown> | null,
  integrated: unknown,
): boolean | null {
  if (output === null) return null;
  return typeof integrated === 'boolean' ? integrated : true;
}

// Exported on its own: the CR header's secondary line shows the PR sentence
// without needing the whole progress model.
export function deriveClose(snapshot: CrSnapshot): PlanClose {
  const ref = snapshot.projection.state.delivery.closeRecordRef;
  const record = snapshot.crActivityRecords.find((row) => row.id === ref?.id) ?? null;
  const output = record?.outputData ?? null;
  const merged = output?.['merged'];
  const prUrl = output?.['prUrl'];
  const mergeSha = output?.['mergeSha'];
  const integrated = output?.['integrated'];
  return {
    prUrl: snapshot.projection.state.delivery.pr?.url ?? (typeof prUrl === 'string' ? prUrl : null),
    merged: typeof merged === 'boolean' ? merged : null,
    mergeSha7: typeof mergeSha === 'string' ? shortSha(mergeSha) : null,
    integrated: closerIntegrated(output, integrated),
  };
}

// A step counts as done once it reached `success`, or was routed around — a
// skipped step is not pending, and a phase that skipped one still finishes.
function stepsDoneOf(steps: readonly PhaseStepDot[]): number {
  return steps.filter((s) => s.state === 'success' || s.state === 'skipped').length;
}

// The counting model, in one place. `done`/`planned` count PLANNED rows only:
// an unplanned file (`planned: false`, always a `warning`) is evidence the
// plan missed something, not evidence the phase skipped work — counting it in
// the denominator made a phase that touched every file it named read `5 of 8`
// forever. `flagged` is every warning row, planned or not: a planned file the
// completed phase never touched, plus each extra.
function countItems(groups: readonly ItemGroup[]): {
  done: number;
  planned: number;
  flagged: number;
} {
  const rows = groups.flatMap((g) => [...g.items]);
  const plannedRows = rows.filter((i) => i.planned !== false);
  return {
    done: plannedRows.filter((i) => i.tick === 'done').length,
    planned: plannedRows.length,
    flagged: rows.filter((i) => i.tick === 'warning').length,
  };
}

// The `files` group alone — the header's figure. Named files, and how many of
// them the phase's own records say it touched.
function countFiles(groups: readonly ItemGroup[]): { done: number; planned: number } {
  const files = groups.find((g) => g.kind === 'files');
  const counts = countItems(files === undefined ? [] : [files]);
  return { done: counts.done, planned: counts.planned };
}

// The phase's steps, as rows. Ticks map straight off the file's own status
// words, with ONE reconciliation: a done CR has no worktree, so its plan is
// read back from the release planner's produced document — the ORIGINAL
// submission, every step still `pending`. The phase ROW is the durable record
// of what actually finished (it outlives the worktree in Postgres), so a
// completed phase ticks its steps rather than showing a finished phase as
// untouched (`plan-phases-and-steps.md` recommendation 2).
//
// A skipped step (`planSkips`, agent-cr-wait-note-and-step-handoff 5.1) is no longer owed: its row
// says so, with the reason and who. An open step — not done, not skipped, in a phase not closed —
// carries what the CR page's Skip names (5.2).
function planStepRows(
  planPhase: PlanFilePhase | undefined,
  phaseRow: { status: string },
  skips: readonly PlanStepSkip[],
): ItemRow[] {
  if (planPhase === undefined) return [];
  const phaseCompleted = phaseRow.status === 'completed';
  return planPhase.steps.map((step) => {
    const id = `step-${planPhase.id}-${step.id}`;
    const label = `${step.id} — ${step.title}`;
    const skipped = skips.find(
      (skip) => skip.planPhaseId === planPhase.id && skip.stepId === step.id,
    );
    if (skipped !== undefined) {
      return {
        id,
        label,
        tick: 'skipped',
        detail: `Skipped: ${skipped.reason} — ${skipped.by}`,
        muted: true,
        planned: true,
      };
    }
    const status = phaseCompleted && step.status === 'pending' ? 'done' : step.status;
    const detail = detailOf(status, step.note);
    const open = !phaseCompleted && status !== 'done';
    return {
      id,
      label,
      // eslint-disable-next-line security/detect-object-injection -- `status` is a closed union from planFileSchema
      tick: STEP_TICK[status] ?? 'pending',
      ...(detail === undefined ? {} : { detail }),
      ...(open && { skippable: { planPhaseId: planPhase.id, stepId: step.id } }),
      planned: true,
    };
  });
}

// A blocked step always says so, with its reason when it has one; every other
// step shows its note or nothing at all.
function detailOf(status: string, note: string | undefined): string | undefined {
  if (status === 'blocked') return note === undefined ? 'blocked' : `blocked: ${note}`;
  return note;
}

// The file's four step statuses → the checklist's four ticks.
const STEP_TICK: Record<string, ItemTick> = {
  pending: 'pending',
  in_progress: 'started',
  done: 'done',
  blocked: 'warning',
};

export function derivePlanProgress(snapshot: CrSnapshot): PlanProgress {
  const stages = buildStages(snapshot);
  const plan = releasePlan(snapshot);
  const riskByPhaseId = planningTriageRiskByPhaseId(snapshot);
  const phaseWorkflowStepById = new Map(
    renderableSteps(snapshot.phaseWorkflowDefinition.steps).map((s) => [s.id, s]),
  );
  const requirementTitles = new Map(requirementsOf(snapshot).map((r) => [r.id, r.title]));
  const tree = runTreeReader(snapshot);

  const phases: PhaseProgress[] = projectedPhases(snapshot).map((phaseSnapshot, index) => {
    const phaseRow = {
      ...phaseSnapshot.phase,
      status: projectedPhaseStatus(snapshot.projection, phaseSnapshot.phase.id),
    };
    // eslint-disable-next-line security/detect-object-injection -- index is our own cursor into a local array
    const planned = plan?.[index] ?? null;
    const steps = buildPhaseSteps(
      phaseSnapshot,
      snapshot.phaseWorkflowDefinition.steps,
      snapshot.openTickets,
      snapshot.projection,
      tree,
    );
    const { status, waitingStepTitle } = derivePhaseStatus(phaseRow, steps, phaseWorkflowStepById);

    // The phase's latest delivery of each in the current run, whichever step ran it (a code
    // review's revise is the developer's newest file list).
    const phaseRecords = tree.currentRunRecords(phaseSnapshot.phase.id);
    const developerRecord = latest(phaseRecords, 'developer');
    const committerRecord = latest(phaseRecords, 'phase_committer');
    const ctx: EvidenceContext = {
      phaseCompleted: phaseRow.status === 'completed',
      developerFileChanges: developerFileChanges(developerRecord),
      scopeVerdictFiles: scopeVerdictFiles(committerRecord),
      requirementTitles,
    };

    const itemGroups = planned === null ? [] : ITEM_EVIDENCE.map((build) => build(planned, ctx));
    const counts = countItems(itemGroups);
    // By POSITION, like everything else that joins a phase row to the plan:
    // the synthesizer creates one row per plan phase, in order.
    const planSteps = planStepRows(
      // eslint-disable-next-line security/detect-object-injection -- index is our own cursor into a local array
      snapshot.plan?.phases[index],
      phaseRow,
      snapshot.planSkips ?? [],
    );

    return {
      id: phaseRow.id,
      phaseNumber: phaseRow.phaseNumber,
      title: phaseRow.phaseName,
      delivers: planned?.delivers ?? null,
      // The planner's own (08), else — a plan from before the planner sliced — the triage's.
      riskiestPart:
        planned === null ? null : (planned.riskiestPart ?? riskByPhaseId.get(planned.id) ?? null),
      status,
      waitingStepTitle,
      receiptSha7: phaseReceiptSha7(phaseRow, phaseRecords),
      steps,
      stepsDone: stepsDoneOf(steps),
      stepsTotal: steps.length,
      itemGroups,
      planSteps,
      itemsDone: counts.done,
      itemsPlanned: counts.planned,
      itemsFlagged: counts.flagged,
    };
  });

  return {
    stages,
    currentStage: currentStageOf(snapshot, stages),
    planWritten: plan !== null,
    phases,
    currentPhaseIndex:
      snapshot.projection.state.position.phaseIndex >= 0
        ? snapshot.projection.state.position.phaseIndex
        : null,
    stepsDone: phases.reduce((sum, p) => sum + p.stepsDone, 0),
    stepsTotal: phases.reduce((sum, p) => sum + p.stepsTotal, 0),
    itemsDone: phases.reduce((sum, p) => sum + p.itemsDone, 0),
    itemsPlanned: phases.reduce((sum, p) => sum + p.itemsPlanned, 0),
    itemsFlagged: phases.reduce((sum, p) => sum + p.itemsFlagged, 0),
    filesDone: phases.reduce((sum, p) => sum + countFiles(p.itemGroups).done, 0),
    filesPlanned: phases.reduce((sum, p) => sum + countFiles(p.itemGroups).planned, 0),
    mismatch: plan !== null && plan.length !== snapshot.projection.state.phases.length,
    close: deriveClose(snapshot),
  };
}
