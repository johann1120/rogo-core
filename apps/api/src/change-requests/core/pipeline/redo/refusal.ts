// Whether a change request can be redone from a step, as the one redo (`CrRecovery.redoFrom`,
// _plans/one-redo-always-available.md 1.3) decides it from its checkpoint: refused only when
// nothing can run — a draft, completed, no frozen definition, no such step, no worktree — or a
// step before it did not finish (success or skipped); the step the change request is on always
// passes. The redo preview (`GET …/redo/preview`, `redo_preview`) and every caller's call-time
// check ask it, so a preview is never shown for a redo that would be refused (plan 3.2).
//
// It reads what `redoFrom` reads, in its order, after its run check (the run is the caller's:
// `describeRun`). `redoFrom` (`core/agent-interface/recovery.ts`) asks it too: one decision.

import type { CrProgressState } from '@rogo/api-schemas';

import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import type { RecordedDefinition } from '../../domain/definition-snapshot.js';
import type { WorkflowStepRow } from '../../domain/workflow.js';
import type { RecoveryRefusal } from '../../ports/CrRecovery.port.js';
import { pipelineOf } from '../../state/index.js';

import { crTarget, parseStateStepKey, phaseTarget, type RedoTarget } from './target.js';

export interface RedoRefusal {
  code: RecoveryRefusal;
  says: string;
}

// The step a redo runs again from, and its target.
interface RedoStepFound {
  step: WorkflowStepRow;
  target: RedoTarget;
}

// A step's state that counts as finished for a redo after it.
const FINISHED_STEP = new Set(['success', 'skipped']);

export const COMPLETED_WORDS =
  'It is completed: its work has landed, and a new change request redoes it. Nothing was done.';

export function isRedoRefusal(found: RedoRefusal | object): found is RedoRefusal {
  return 'code' in found;
}

// The step `stepKey` names in the change request's checkpoint `state` and frozen `definition`, or
// the refusal `redoFrom` would answer.
export async function redoRefusalOf(
  cr: Pick<ChangeRequest, 'id' | 'repositoryId'>,
  state: CrProgressState,
  definition: RecordedDefinition | null,
  stepKey: string,
): Promise<RedoRefusal | RedoStepFound> {
  if (state.lifecycle.kind === 'draft') {
    return { code: 'NOT_STARTED', says: 'A draft: no workflow was ever started.' };
  }
  if (state.lifecycle.kind === 'terminal' && state.lifecycle.outcome === 'completed') {
    return { code: 'COMPLETED', says: COMPLETED_WORDS };
  }
  if (definition === null) {
    return {
      code: 'NO_DEFINITION',
      says: 'It has no recorded definition to run again; nothing was done.',
    };
  }
  const found = stepToRedo(definition, state, stepKey);
  if (isRedoRefusal(found)) return found;
  if ((await getGitService().worktreeHead(cr.repositoryId, cr.id)) === null) {
    return {
      code: 'NO_WORKTREE',
      says: 'Its worktree is gone (an ended change request keeps it only for its grace period); nothing was done.',
    };
  }
  return found;
}

// The step `stepKey` names — a CR step, or a step of one of its phases — or the refusal. A step
// passes when it is the one the change request is on, or every step before it in pipeline order
// finished.
function stepToRedo(
  definition: RecordedDefinition,
  state: CrProgressState,
  stepKey: string,
): RedoRefusal | RedoStepFound {
  const noSuchStep: RedoRefusal = {
    code: 'NO_SUCH_STEP',
    says: `It has no step ${stepKey} (cr/<stepId>, or phase:<phaseId>/<stepId> of one of its phases); nothing was done.`,
  };
  const parsed = parseStateStepKey(stepKey);
  if (parsed === null) return noSuchStep;
  const held = new Map(Object.entries(state.steps)).get(stepKey);
  const rows = parsed.phaseId === null ? definition.cr.steps : definition.phase.steps;
  const step = rows.find((row) => row.id === parsed.stepId);
  const phase =
    parsed.phaseId === null ? null : state.phases.find((row) => row.id === parsed.phaseId);
  if (held === undefined || step === undefined || phase === undefined) return noSuchStep;
  const found: RedoStepFound = {
    step,
    target:
      phase === null
        ? crTarget(definition, step.stepIndex)
        : phaseTarget(definition, step.stepIndex, { id: phase.id, phaseNumber: phase.number }),
  };
  if ((state.position.phaseStepKey ?? state.position.crStepKey) === stepKey) return found;
  const unfinished = unfinishedBefore(state, stepKey);
  if (unfinished !== undefined) {
    return {
      code: 'PREDECESSOR_NOT_FINISHED',
      says: `The step before it, ${unfinished[0]}, is ${unfinished[1]}, not finished: a redo runs again from a step whose steps before it finished. Nothing was done.`,
    };
  }
  return found;
}

// The first step before `stepKey`, in pipeline order, that did not finish, and its status. A CR
// step is checked against the CR steps before it; a phase's step against every step before it,
// leaving out the phases step that owns it (it runs while its phases do).
function unfinishedBefore(state: CrProgressState, stepKey: string): [string, string] | undefined {
  const steps = new Map(Object.entries(state.steps));
  const pipeline = pipelineOf(state).steps;
  const at = pipeline.findIndex((entry) => entry.key === stepKey);
  const target = pipeline.at(at);
  if (target === undefined) return undefined;
  const before = pipeline
    .slice(0, at)
    .filter((entry) =>
      target.phaseId === null ? entry.phaseId === null : entry.key !== target.crStepKey,
    );
  for (const entry of before) {
    const status = steps.get(entry.key)?.status;
    if (status !== undefined && !FINISHED_STEP.has(status)) return [entry.key, status];
  }
  return undefined;
}
