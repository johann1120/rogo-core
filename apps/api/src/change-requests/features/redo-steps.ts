// Every step a change request's page offers "Redo from here" on (_plans/one-redo-always-available.md,
// Phase 4): each step of the pipeline it froze at its start — its CR steps, and after the phases
// step each of its phases' steps — with whether a redo from it would be refused now, and why. The
// decision is the one `redoFrom` and the preview make (`redoRefusalOf`), asked per step, after the
// run: no run (Temporal has no workflow for it, or could not be asked) refuses every step with
// that reason and names no `runId`.
//
// Each step names the activity the preview and the redo route take (`activityType`, `phaseId`):
// one `findRedoStepIndex` resolves back to that very step — a gate is named by its producer, or by
// its first validator when the producer has a step of its own; the phases step is
// `implementation`.

import type { RedoStepRefusal, RedoStepsView } from '@rogo/api-schemas';

import { crLogger } from '../../logger.js';
import {
  getWorkflowEngine,
  type WorkflowRun,
} from '../../shared/core/ports/WorkflowEngine.port.js';
import { notFound } from '../../shared/features/_shared/httpErrors.js';
import { firstStepKeyOf } from '../core/agent-interface/recovery.js';
import type { RecordedDefinition } from '../core/domain/definition-snapshot.js';
import type { WorkflowStepRow } from '../core/domain/workflow.js';
import { workflowIdFor } from '../core/domain/workflow-id.js';
import { isRedoRefusal, redoRefusalOf } from '../core/pipeline/redo/refusal.js';
import { IMPLEMENTATION, stateStepKey, stepLabel } from '../core/pipeline/redo/target.js';
import {
  checkRestartable,
  RestartStrandedRefusedError,
} from '../core/pipeline/restart-stranded.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { getCrStateReader } from '../core/ports/CrStateReader.port.js';

import { findRedoStepIndex } from './control.js';

type RedoStep = RedoStepsView['steps'][number];

const TEMPORAL_UNREACHABLE: RedoStepRefusal = {
  code: 'TEMPORAL_UNREACHABLE',
  says: 'Temporal could not be asked; nothing was done.',
};
const NO_WORKFLOW: RedoStepRefusal = { code: 'STALE', says: 'Temporal has no workflow for it.' };
const NOT_STARTED: RedoStepRefusal = {
  code: 'NOT_STARTED',
  says: 'A draft: no workflow was ever started.',
};
const NO_DEFINITION: RedoStepRefusal = {
  code: 'NO_DEFINITION',
  says: 'It has no recorded definition to run again; nothing was done.',
};
const NO_ACTIVITY: RedoStepRefusal = {
  code: 'NO_SUCH_STEP',
  says: 'No activity names this step for a redo; nothing was done.',
};

// The activity a redo of `step` is sent with: the first that resolves back to it. Null when none
// does (a legacy intake step, never run, or a step another one shadows).
function redoActivityOf(steps: readonly WorkflowStepRow[], step: WorkflowStepRow): string | null {
  const candidates: string[] = [];
  switch (step.kind) {
    case 'activity': {
      candidates.push(step.activityType);
      break;
    }
    case 'gate_cycle': {
      candidates.push(step.config.producerActivityType, ...step.config.validatorActivityTypes);
      break;
    }
    case 'child_workflow': {
      if (step.config.workflowKind === 'phase') candidates.push(IMPLEMENTATION);
      break;
    }
  }
  return candidates.find((type) => findRedoStepIndex(steps, type) === step.stepIndex) ?? null;
}

interface ListedStep {
  step: WorkflowStepRow;
  phase: { id: string; number: number } | null;
  activityType: string | null;
}

// The frozen pipeline's steps in run order: the phases step followed by each phase's steps.
function pipelineSteps(
  definition: RecordedDefinition,
  phases: readonly { id: string; number: number }[],
): ListedStep[] {
  const out: ListedStep[] = [];
  const crSteps = definition.cr.steps.toSorted((a, b) => a.stepIndex - b.stepIndex);
  const phaseSteps = definition.phase.steps.toSorted((a, b) => a.stepIndex - b.stepIndex);
  for (const step of crSteps) {
    // A pre-4c intake child is in the definition but never ran: no row on the page either.
    if (step.kind === 'child_workflow' && step.config.workflowKind !== 'phase') continue;
    out.push({ step, phase: null, activityType: redoActivityOf(crSteps, step) });
    if (step.kind !== 'child_workflow') continue;
    for (const phase of phases.toSorted((a, b) => a.number - b.number)) {
      for (const pstep of phaseSteps) {
        out.push({ step: pstep, phase, activityType: redoActivityOf(phaseSteps, pstep) });
      }
    }
  }
  return out;
}

async function runOf(id: string): Promise<WorkflowRun | RedoStepRefusal> {
  try {
    return (await getWorkflowEngine().describeRun(workflowIdFor(id))) ?? NO_WORKFLOW;
  } catch (error) {
    crLogger(id, { op: 'redo_steps' }).warn({ err: error }, 'cr.redo.temporal_describe_failed');
    return TEMPORAL_UNREACHABLE;
  }
}

// `redoFrom`'s refusal of a redo from `stepKey`, as the page reads it; null when it would run.
async function stepRefusal(
  cr: Parameters<typeof redoRefusalOf>[0],
  state: Parameters<typeof redoRefusalOf>[1],
  definition: RecordedDefinition,
  stepKey: string,
): Promise<RedoStepRefusal | null> {
  const found = await redoRefusalOf(cr, state, definition, stepKey);
  return isRedoRefusal(found) ? { code: found.code, says: found.says } : null;
}

// Restart for a change request with no state record: a draft never started; a started one is
// stranded on an older workflow version and goes back to a draft and starts again
// (`restartStrandedCr`), refused as that would refuse it.
async function strandedRestart(id: string, status: string): Promise<RedoStepRefusal | null> {
  if (status === 'draft') return NOT_STARTED;
  try {
    await checkRestartable(id);
    return null;
  } catch (error) {
    if (!(error instanceof RestartStrandedRefusedError)) throw error;
    crLogger(id).debug({ err: error }, 'redo_steps.restart_refused');
    return { code: error.code, says: error.message };
  }
}

/** Every step of the change request's frozen pipeline, each with its redo refusal or none. */
export async function redoStepsOf(id: string): Promise<RedoStepsView> {
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const projection = await getCrStateReader().read(id);
  // No state record: no step is listed; a stranded one is restarted all the same.
  if (projection === null) {
    return { runId: null, restart: { refusal: await strandedRestart(id, cr.status) }, steps: [] };
  }
  if (projection.state.lifecycle.kind === 'draft') {
    return { runId: null, restart: { refusal: NOT_STARTED }, steps: [] };
  }
  const definition = await getChangeRequestService().readDefinition(id);
  if (definition === null) return { runId: null, restart: { refusal: NO_DEFINITION }, steps: [] };
  const run = await runOf(id);
  const runRefusal = 'code' in run ? run : null;
  const { state } = projection;
  const steps: RedoStep[] = [];
  for (const listed of pipelineSteps(definition, state.phases)) {
    const stepKey = stateStepKey({ phaseId: listed.phase?.id ?? null, stepId: listed.step.id });
    const base = stepLabel(listed.step);
    const label = listed.phase === null ? base : `Phase ${String(listed.phase.number)}: ${base}`;
    const refusal =
      runRefusal ??
      (listed.activityType === null
        ? NO_ACTIVITY
        : await stepRefusal(cr, state, definition, stepKey));
    steps.push({
      stepKey,
      activityType: listed.activityType ?? listed.step.activityType ?? '',
      phaseId: listed.phase?.id ?? null,
      stepIndex: listed.step.stepIndex,
      label,
      refusal,
    });
  }
  // Restart is a redo from the first CR step.
  const first = firstStepKeyOf(definition);
  const listedFirst = steps.find((step) => step.stepKey === first);
  let firstRefusal: RedoStepRefusal | null = NO_DEFINITION;
  if (listedFirst !== undefined) firstRefusal = listedFirst.refusal;
  else if (first !== null) {
    firstRefusal = runRefusal ?? (await stepRefusal(cr, state, definition, first));
  }
  return {
    runId: 'code' in run ? null : run.runId,
    restart: { refusal: firstRefusal },
    steps,
  };
}
