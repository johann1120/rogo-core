import { readStopPointExplanation } from '../../core/next-actions/read-stop-point.js';
// The park subject's reader and its `ParkControl` (_plans/next-actions.md 4.1): the reader over
// the CR projection, the view's parked gate and the redo preview; the control over the operations
// the routes call — `sendControlSignal`, `overrideReview`, `grantGateBudget`, the step-in
// service's carry-on, `redoFromStep`, `releaseChangeRequest`. A refusal of one of them (its domain
// error) is answered as a refusal with its sentence; anything else is a failure and is thrown.

import { errorMessage } from '@rogo/api-schemas/primitives';

import { actorId } from '../../../shared/core/domain/actor.js';
import { CrNotControllableError, DomainError } from '../../../shared/core/domain/errors.js';
import type { SubjectReader } from '../../../shared/core/next-actions/ports.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { whatARetryDrops } from '../../core/agent-interface/retry-drops.js';
import { type ParkState, parkVersionOf } from '../../core/next-actions/park.js';
import type { ParkControl, ParkControlOutcome } from '../../core/next-actions/park-control.js';
import { readCrStateView } from '../../core/pipeline/read-cr-state-view.js';
import { releaseChangeRequest } from '../../core/pipeline/release-change-request.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getCrControlInputs } from '../../core/ports/CrControlInputs.port.js';
import { type CrStateProjection, getCrStateReader } from '../../core/ports/CrStateReader.port.js';
import { deliverStoredCrInput } from '../../core/state/control-inputs.js';
import { getStepInService, StepInRefusedError } from '../../core/step-in/StepInService.js';
import {
  decideFinding,
  findingSource,
  grantGateBudget,
  redoFromStep,
  redoPreview,
  sendControlSignal,
} from '../control.js';
import { overrideReview, ParkedGateMovedError } from '../override-review.js';

// The durable source a park's resume is delivered under: one per execution.
function resumeSourceOf(executionId: string) {
  return { kind: 'control' as const, id: `act-resume-${executionId}` };
}

function versionOf(projection: CrStateProjection): string {
  const { state } = projection;
  return parkVersionOf({
    crId: state.crId,
    generation: projection.generation,
    lifecycle: state.lifecycle,
    position: state.position,
    park: state.park,
    paused: state.control.paused,
  });
}

export const crParkReader: SubjectReader<ParkState> = {
  async read(id) {
    const view = await readCrStateView(id);
    const park = view?.state.park ?? null;
    if (view === null || park === null) return null;
    const gated = view.parkedGate;
    const gate =
      gated === null
        ? null
        : {
            producer: gated.producer,
            phaseId: gated.phaseId,
            stepIndex: gated.stepIndex,
            closer: gated.closer !== undefined,
          };
    // A red base is fixed on the target branch, not by any step: its redo is a Restart from the
    // first CR step (prod CR-3 offered "Redo from Design Triage" on the same broken base).
    const restart = park.cause.code === 'base_red';
    const first = restart ? await firstCrActivityOf(id) : null;
    const activityType =
      first ?? gate?.producer ?? view.park?.activityType ?? view.state.position.activityType;
    const phaseId = first === null ? (gate?.phaseId ?? view.park?.phaseId ?? null) : null;
    return {
      version: versionOf(view.projection),
      state: {
        changeRequestId: id,
        generation: view.projection.generation,
        park,
        gate,
        redo: activityType === null ? null : await redoOf(id, activityType, phaseId),
        ...(restart && first !== null && { restart: true }),
        stepInId: park.sourceRef?.kind === 'step_in' ? park.sourceRef.id : null,
        paused: view.state.control.paused,
        stopExplanation: await readStopPointExplanation(id, view),
      },
    };
  },
};

// The CR's first step, as Restart aims it (`firstStepKeyOf`); null when its definition names none.
async function firstCrActivityOf(id: string): Promise<string | null> {
  const definition = await getChangeRequestService().readDefinition(id);
  return definition?.cr.steps.at(0)?.activityType ?? null;
}

// The redo the park offers, from its preview; null when no redo can be aimed at the step.
async function redoOf(id: string, activityType: string, phaseId: string | null) {
  try {
    const preview = await redoPreview(id, activityType, phaseId ?? undefined, { fetch: false });
    return { activityType, phaseId, label: preview.target.label, drops: whatARetryDrops(preview) };
  } catch (error) {
    if (isRefusal(error)) return null;
    throw error;
  }
}

function isRefusal(error: unknown): boolean {
  return (
    error instanceof DomainError ||
    error instanceof HttpError ||
    error instanceof CrNotControllableError ||
    error instanceof ParkedGateMovedError ||
    error instanceof StepInRefusedError
  );
}

async function refusedOn(send: () => Promise<string>): Promise<ParkControlOutcome> {
  try {
    return { status: 'done', says: await send() };
  } catch (error) {
    if (isRefusal(error)) return { status: 'refused', reason: errorMessage(error, 'Refused.') };
    throw error;
  }
}

export const routeParkControl: ParkControl = {
  decideFinding: (id, answer, expected, { by, audit }) =>
    refusedOn(async () => {
      await decideFinding(id, answer, expected, actorId(by), audit);
      return 'Decision recorded. All other findings and checks still apply.';
    }),
  async findingEffect(id, executionId) {
    const row = await getCrControlInputs().findBySource(id, findingSource(executionId));
    if (row?.changeRequestId !== id || row.input.kind !== 'decide_finding') return 'not_done';
    const receipt = row.receipt ?? (await deliverStoredCrInput(row));
    return receipt.accepted && receipt.inputId === row.input.id ? 'done' : 'not_done';
  },
  async currentVersion(id) {
    const projection = await getCrStateReader().read(id);
    return projection?.state.park == null ? null : versionOf(projection);
  },
  // On the park it read, under the execution's own durable source (the environment park's resume
  // that `resume_cr` sent before, _plans/next-actions.md 4.6): a delivery cut off is found again.
  resume: (id, executionId, { by, audit }) =>
    refusedOn(async () => {
      const projection = await getCrStateReader().read(id);
      if (projection === null) throw new CrNotControllableError(id, 'state-unavailable');
      await sendControlSignal(id, 'resume', actorId(by), audit, {
        projection,
        source: resumeSourceOf(executionId),
      });
      return 'Resumed: the step runs again on the same branch.';
    }),
  async resumeEffect(id, executionId) {
    const row = await getCrControlInputs().findBySource(id, resumeSourceOf(executionId));
    if (row?.changeRequestId !== id || row.input.kind !== 'resume') return 'not_done';
    const receipt = row.receipt ?? (await deliverStoredCrInput(row));
    return receipt.accepted && receipt.inputId === row.input.id ? 'done' : 'not_done';
  },
  override: (id, reason, expected, { by, audit }) =>
    refusedOn(async () => {
      await overrideReview(id, reason, actorId(by), audit, expected ?? undefined);
      return 'Overridden: the work goes on as it stands.';
    }),
  grantRounds: (id, grant, { by }) =>
    refusedOn(async () => {
      await grantGateBudget(id, grant, actorId(by));
      return `Granted ${String(grant.rounds)} more and continued.`;
    }),
  carryOn: (stepInId, { by }) =>
    refusedOn(async () => {
      await getStepInService().carryOn(stepInId, {}, actorId(by));
      return 'Carried on: the step goes back to its run.';
    }),
  redo: (id, input, { by, audit }) =>
    refusedOn(async () => {
      const result = await redoFromStep(id, input, by, audit);
      return `Redo ${String(result.requestNumber)} started from ${input.activityType}.`;
    }),
  release: (id, acknowledged, { by, audit }) =>
    refusedOn(async () => {
      await releaseChangeRequest(id, {
        by: actorId(by),
        acknowledged,
        command: true,
        ...(audit === undefined ? {} : { audit }),
      });
      return 'Released into implementation.';
    }),
};
