// The one place that turns a workflow's (stepId, phaseId) into the id an
// activity actually writes its step folder under. Shared by the real
// ActivityExecutor and its in-memory fake so the two pipelines cannot drift
// apart on this again — they drifted once already: the fake reimplemented
// `stepKey` construction inline, missed the phase-scoping fix, and every
// integration test kept passing against the bug (CR-8, 2026-09-11).
//
// A CR-scoped step (phaseId undefined) keeps the id it was given. A phase
// step's id is the PHASE TEMPLATE's, the same for every phase that runs it
// (`default-phase-2` for phase 1 same as phase 5), so the phase number joins
// it — see `phaseStepId`.

import { getPhaseService } from '../ports/PhaseService.port.js';

import { phaseStepId } from './layout.js';

export async function resolveStepId(stepId: string, phaseId: string | undefined): Promise<string> {
  if (phaseId === undefined) return stepId;
  const phase = await getPhaseService().findById(phaseId);
  if (!phase) throw new Error(`phase ${phaseId} not found — cannot key its step folder`);
  return phaseStepId(phase.phaseNumber, stepId);
}
