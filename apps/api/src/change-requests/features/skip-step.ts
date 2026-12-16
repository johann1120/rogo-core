// Skipping one step of the accepted plan (_plans/agent-cr-wait-note-and-step-handoff.md 4.1): the
// one act `skip_step` and the CR page's Skip both call. It records the skip with the owner of "the
// steps this phase owes" (`recordSkip`), so the developer's check, the review and the closer no
// longer hold the step; then makes it happen now:
//
//   - that phase's developer is running: it is told, as Rogo (`noteToRun`) — a refused note (its
//     harness takes none) changes nothing, the submit does not owe the step anyway;
//   - the change request is parked on that phase's review gate or closer: the parked step runs
//     again through the park's own resume (`routeParkControl.resume`, what the page's Resume
//     sends) — the re-run decides with the step not owed, and parks again on anything else;
//   - otherwise the skip is recorded, and holds when the phase runs.
//
// No workflow change, no override, no second accept path. It lives in features so core calls no
// features code (`arch.structure`; D).

import type { CrViewStepSkip } from '@rogo/api-schemas';

import type { ActionAuditContext } from '../../shared/core/domain/action-audit.js';
import { actorId, type RecordedActor } from '../../shared/core/domain/actor.js';
import { notFound } from '../../shared/features/_shared/httpErrors.js';
import { developerLevel } from '../core/activities/developer/level.js';
import { crDocsDirRel } from '../core/deliverables/layout.js';
import { parkPolicy } from '../core/next-actions/park.js';
import { recordSkip } from '../core/pipeline/owed-steps/owed-steps.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { getPhaseService } from '../core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../core/ports/PlanFileStore.port.js';
import { findStepInService, StepInRefusedError } from '../core/step-in/StepInService.js';
import { crParkReader, routeParkControl } from './next-actions/park-adapters.js';

export interface SkipStepInput {
  readonly changeRequestId: string;
  // The plan's phase id (`P1`) and the step's id.
  readonly planPhaseId: string;
  readonly stepId: string;
  readonly reason: string;
  readonly by: RecordedActor;
  // The words a person is shown it was skipped by; the actor id when absent.
  readonly byName?: string;
  readonly audit?: ActionAuditContext;
}

// What Rogo did after recording the skip.
export type SkipFollowUp = 'recorded' | 'noted_run' | 'resumed_park';

export interface SkipStepResult {
  readonly skip: CrViewStepSkip;
  readonly did: SkipFollowUp;
  readonly says: string;
}

// Rogo's own name on the note it sends a running step.
const ROGO = { by: 'rogo', byName: 'Rogo' } as const;

export async function skipStep(input: SkipStepInput): Promise<SkipStepResult> {
  const cr = await getChangeRequestService().findById(input.changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', input.changeRequestId);
  const skip = await recordSkip({
    changeRequest: cr,
    planPhaseId: input.planPhaseId,
    stepId: input.stepId,
    reason: input.reason,
    by: actorId(input.by),
    ...(input.byName !== undefined && { byName: input.byName }),
  });
  const recorded = `Step ${skip.stepId} of ${skip.planPhaseId} is skipped: the phase no longer owes it.`;
  const phaseRowId = await phaseRowOf(cr, input.planPhaseId);
  if (phaseRowId === null) return { skip, did: 'recorded', says: recorded };

  const noted = await noteRunningDeveloper(cr.id, phaseRowId, skip);
  if (noted !== null) return { skip, did: noted.did, says: `${recorded} ${noted.says}` };

  const resumed = await resumeParkOn(cr.id, phaseRowId, input, skip);
  if (resumed !== null) return { skip, did: resumed.did, says: `${recorded} ${resumed.says}` };
  return {
    skip,
    did: 'recorded',
    says: `${recorded} Nothing runs or waits on it now; the phase runs without it.`,
  };
}

// The change request's phase row the plan phase is worked in: the plan's phases are its rows by
// position (`planPhaseAt`), so the plan phase's index names the row's number. Null when the plan or
// the row is not there yet (the phase has not been laid out): the skip holds when it is.
async function phaseRowOf(
  cr: { id: string; crNumber: number; slug: string; worktreePath: string | null },
  planPhaseId: string,
): Promise<string | null> {
  const docs = crDocsDirRel(cr.crNumber, cr.slug);
  const plan = await getPlanFileStore().read(
    cr.worktreePath ?? '',
    cr.worktreePath === null ? docs : `${cr.worktreePath}/${docs}`,
    cr.id,
  );
  const index = plan?.phases.findIndex((phase) => phase.id === planPhaseId) ?? -1;
  if (index === -1) return null;
  const rows = await getPhaseService().findByCrId(cr.id);
  return rows.find((row) => row.phaseNumber === index + 1)?.id ?? null;
}

// The phase's developer, running: told the step is skipped, as Rogo. Null when none runs.
async function noteRunningDeveloper(
  changeRequestId: string,
  phaseRowId: string,
  skip: CrViewStepSkip,
): Promise<{ did: SkipFollowUp; says: string } | null> {
  const service = findStepInService();
  if (service === undefined) return null;
  const running = await service.runningAttempt(changeRequestId);
  if (running?.activityType !== developerLevel.doer || running.phaseId !== phaseRowId) return null;
  try {
    await service.noteToRun(changeRequestId, {
      activityRecordId: running.activityRecordId,
      text: `${skip.stepId} is skipped: ${skip.reason} Do not do it, and leave it out of the submit's \`steps\`.`,
      ...ROGO,
    });
    return {
      did: 'noted_run',
      says: 'The running developer was told; it reads the note at its next tool call.',
    };
  } catch (error) {
    if (!(error instanceof StepInRefusedError)) throw error;
    return {
      did: 'recorded',
      says: `The running developer could not be told (${error.code}); its submit does not owe the step anyway.`,
    };
  }
}

// The change request parked on that phase's review gate or closer: the parked step runs again
// through the park's own resume. Null when it is parked on neither.
async function resumeParkOn(
  changeRequestId: string,
  phaseRowId: string,
  input: SkipStepInput,
  skip: CrViewStepSkip,
): Promise<{ did: SkipFollowUp; says: string } | null> {
  const park = await crParkReader.read(changeRequestId);
  if (park === null) return null;
  const { state } = park;
  const onPhase = (state.gate?.phaseId ?? state.redo?.phaseId ?? null) === phaseRowId;
  const onGate = state.gate !== null || state.park.kind === 'closer';
  if (!onPhase || !onGate) return null;
  if (!parkPolicy(state).includes('resume')) {
    return {
      did: 'recorded',
      says: 'It is parked on this phase, but the park offers no resume: a person decides it.',
    };
  }
  const outcome = await routeParkControl.resume(
    changeRequestId,
    `skip-${skip.planPhaseId}-${skip.stepId}-${skip.at}`,
    { by: input.by, ...(input.audit !== undefined && { audit: input.audit }) },
  );
  return outcome.status === 'done'
    ? { did: 'resumed_park', says: 'The parked step runs again, without the step.' }
    : { did: 'recorded', says: `The park could not be resumed: ${outcome.reason}` };
}
