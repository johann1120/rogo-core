// A redo on today's CR definition (`currentDefinition`): the change request's frozen CR table
// replaced by the one a start would freeze now, so a step whose code changed since the CR started
// (the final review sending its fixes to the developer) runs as it is today. The frozen settings
// are kept, and the phase table too unless it is a restart from the first step, which runs every
// phase again on today's. Only from a CR step, and only when every step before it has the
// same id, kind and index in both tables — those steps' records and state stay valid, and the
// redo clears the rest. The new table is recorded on the row before the next run starts; the
// run's state carries its hash (`reserveRestartSeed`).

import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { hashDefinitions, type RecordedDefinition } from '../../domain/definition-snapshot.js';
import { getWorkflowDefinitionService } from '../../ports/WorkflowDefinitionService.port.js';
import { flowWiringFor } from '../flow-wiring.js';
import { freezeGateValidatorRoles } from '../freeze-gate-validator-roles.js';
import { freezeSettings } from '../freeze-settings.js';
import { withGateSettings } from '../gate-settings.js';

import type { RedoRefusal } from './refusal.js';

const CR_KEY_PREFIX = 'cr/';

// Today's CR table under the frozen phase table, or why the redo cannot take it from `stepKey`.
export async function currentDefinitionFor(
  cr: ChangeRequest,
  frozen: RecordedDefinition,
  stepKey: string,
): Promise<RecordedDefinition | RedoRefusal> {
  if (!stepKey.startsWith(CR_KEY_PREFIX)) {
    return {
      code: 'NO_SUCH_STEP',
      says: 'Today’s definition is taken only by a redo from a change request step, not a phase’s; nothing was done.',
    };
  }
  const stepId = stepKey.slice(CR_KEY_PREFIX.length);
  const settings = await freezeSettings(cr.id, cr.repositoryId);
  const tables = {
    cr: await getWorkflowDefinitionService().resolveDefault('cr'),
    phase: await getWorkflowDefinitionService().resolveDefault('phase'),
  };
  const flows = await flowWiringFor([tables.cr, tables.phase], {
    repositoryId: cr.repositoryId,
    changeRequestId: cr.id,
  });
  const today = freezeGateValidatorRoles(withGateSettings(tables.cr, settings, flows));
  const was = frozen.cr.steps.find((step) => step.id === stepId);
  const now = today.steps.find((step) => step.id === stepId);
  if (was === undefined || now?.stepIndex !== was.stepIndex) {
    return {
      code: 'NO_SUCH_STEP',
      says: `Today’s definition has no step ${stepId} where the frozen one has it; nothing was done.`,
    };
  }
  const before = (steps: RecordedDefinition['cr']['steps']) =>
    steps.filter((step) => step.stepIndex < was.stepIndex);
  const kept = before(frozen.cr.steps);
  const ours = before(today.steps);
  const shape = (steps: RecordedDefinition['cr']['steps']) =>
    steps.map((step) => `${String(step.stepIndex)}:${step.id}:${step.kind}`).join('|');
  const same = shape(kept) === shape(ours);
  if (!same) {
    return {
      code: 'NO_SUCH_STEP',
      says: `Today’s definition changed a step before ${stepId}; redo from an earlier step or start a new change request. Nothing was done.`,
    };
  }
  // From the first step (a restart) every phase runs again too, so it takes today's phase table.
  const fromFirst = kept.length === 0;
  const phase = fromFirst
    ? freezeGateValidatorRoles(withGateSettings(tables.phase, settings, flows))
    : frozen.phase;
  const snapshot = { cr: today, phase };
  return { ...snapshot, hash: hashDefinitions(snapshot) };
}
