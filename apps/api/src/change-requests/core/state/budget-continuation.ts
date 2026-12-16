// Who may carry a run on over its budget ceiling (budget continuation), judged off the CR state:
// the active execution the workflow allocated for it, at its step, in its generation and epoch.
//
// Which doer continues at all is its level's declaration (`LevelDefinition.continuesAcrossBudget`,
// plan-review-on-the-shared-doer-reviewer-base 5.1), carried on the frozen row it runs at
// (`continues_across_budget`) and read through the one legacy module (`pipeline/legacy-row-
// declarations.ts` `continuesAcrossBudget`), which answers for a row frozen before the field — as
// the workflow allocates the execution (`v9-workflow.ts` `continuationOwnerFor`). Never by an
// activity name.
//
// Pure, no I/O: it runs in the workflow bundle (`state-continuations.ts`) and on the activity side
// (`continuation-access.ts`), and gives the same answer on every recorded history.

import type { CrProgressState } from '@rogo/api-schemas';
import type {
  BudgetContinuationOwner,
  BudgetContinuationRefusal,
} from '../../../agent-execution/core/ports/BudgetContinuations.port.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { WorkflowStepRow } from '../domain/workflow.js';
import { continuesAcrossBudget } from '../pipeline/legacy-row-declarations.js';
import { currentStepKey } from './status.js';

// A CR step's key (`cr/<stepId>`) and a phase step's (`phase:<phaseId>/<stepId>`), as the
// workflow builds them (`state-runtime.ts` `crStepKey`).
const CR_STEP_KEY = /^cr\/([^/]+)$/;
const PHASE_STEP_KEY = /^phase:[^/]+\/([^/]+)$/;

/**
 * The frozen row a CR step key names: the change request's row for a `cr/<stepId>` key, the phase
 * template's for a `phase:<phaseId>/<stepId>` one; undefined where the definition has none.
 */
export function frozenRowAt(
  definition: DefinitionSnapshot,
  stepKey: string,
): WorkflowStepRow | undefined {
  const crStep = CR_STEP_KEY.exec(stepKey)?.[1];
  if (crStep !== undefined) return definition.cr.steps.find((row) => row.id === crStep);
  const phaseStep = PHASE_STEP_KEY.exec(stepKey)?.[1];
  if (phaseStep !== undefined) return definition.phase.steps.find((row) => row.id === phaseStep);
  return undefined;
}

/**
 * Whether an owner's doer continues over a budget ceiling at its step: the declaration its frozen
 * row carries (`definition`, the change request's frozen definition), else — a row frozen before
 * the field, a step the definition has no row for, or no definition held (null) — the legacy
 * answer, which equals today's declarations.
 */
export function ownerContinuesAcrossBudget(
  owner: Pick<BudgetContinuationOwner, 'stepKey' | 'activityType'>,
  definition: DefinitionSnapshot | null,
): boolean {
  const row = definition === null ? undefined : frozenRowAt(definition, owner.stepKey);
  return continuesAcrossBudget(row, owner.activityType);
}

export function sameBudgetContinuationOwner(
  a: BudgetContinuationOwner,
  b: BudgetContinuationOwner,
): boolean {
  return (
    a.workflowId === b.workflowId &&
    a.changeRequestId === b.changeRequestId &&
    a.generation === b.generation &&
    a.executionEpoch === b.executionEpoch &&
    a.stepKey === b.stepKey &&
    a.cycle === b.cycle &&
    a.activityType === b.activityType &&
    a.activityRecordId === b.activityRecordId &&
    a.seat.kind === b.seat.kind &&
    a.seat.key === b.seat.key
  );
}

/**
 * Why `owner` may not carry its run on over the budget ceiling now, or null when it may: it is the
 * eligible single seat of its step's active execution, in the state's generation, epoch, step and
 * cycle, and its doer continues across budget by its frozen row (`definition`: the change
 * request's frozen definition; null — none held — reads the legacy answer).
 */
export function budgetContinuationRefusal(
  state: CrProgressState,
  owner: BudgetContinuationOwner,
  definition: DefinitionSnapshot | null,
): BudgetContinuationRefusal | null {
  if (owner.changeRequestId !== state.crId || owner.generation !== state.generation)
    return 'stale_generation';
  if (owner.executionEpoch !== state.executionEpoch) return 'stale_epoch';
  if (owner.stepKey !== currentStepKey(state)) return 'stale_step';
  if (owner.cycle !== state.position.cycle) return 'stale_cycle';
  if (
    state.lifecycle.kind !== 'active' ||
    state.inputs.some((input) => input.kind === 'cancel' || input.kind === 'redo')
  )
    return 'stale_record';
  const step = Object.getOwnPropertyDescriptor(state.steps, owner.stepKey)?.value as
    | CrProgressState['steps'][string]
    | undefined;
  const active = Object.getOwnPropertyDescriptor(
    step?.activeExecutions ?? {},
    owner.activityRecordId,
  )?.value as NonNullable<CrProgressState['steps'][string]['activeExecutions']>[string] | undefined;
  if (
    step?.status !== 'running' ||
    active?.eligible !== true ||
    !ownerContinuesAcrossBudget(owner, definition) ||
    owner.seat.kind !== 'single' ||
    owner.seat.key !== 'main' ||
    !sameBudgetContinuationOwner(active.owner, owner)
  )
    return 'stale_record';
  return null;
}

export function activeBudgetContinuationOwner(
  state: CrProgressState,
  owner: BudgetContinuationOwner,
  definition: DefinitionSnapshot | null,
): BudgetContinuationOwner | null {
  if (budgetContinuationRefusal(state, owner, definition) !== null) return null;
  return owner;
}
