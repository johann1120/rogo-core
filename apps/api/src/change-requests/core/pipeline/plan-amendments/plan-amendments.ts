// The one owner of "the accepted plan, amended" (_plans/plan-amend-step.md): a person-approved
// change to one step of the accepted plan, recorded as a CR store fact (`doc.amendments`,
// `changes-plan-amendments.ts`) and laid over the plan wherever it is read. The planner's delivery
// is never rewritten — its digests stay what was accepted; `amendedPhases` projects the amendments
// onto the phases a reader holds (`acceptedPlanOf`), and `recordAmendment` also writes the amended
// step into the plan file, the export the CR page and the developer read.
//
// An amendment binds to the step by `beforeDigest`, the step's digest as the plan held it when it
// was made: amendments apply in order, each only while the step still has its digest, so a re-plan
// that changes the step drops them and a reused id never takes another step's amendment.

import {
  type CrViewPlanAmendment,
  isTerminalCrStatus,
  type PlanFilePhase,
  type PlanFileStep,
  type PlanStepAmendmentFields,
} from '@rogo/api-schemas';

import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { writeThroughStore } from '../../cr-store-facts/write.js';
import { crDocsDirRel } from '../../deliverables/layout.js';
import { CrChangeRefusedError } from '../../domain/cr-store/document.js';
import { findCrStore, getCrStore, type ICrStore } from '../../ports/CrStore.port.js';
import { getPlanFileStore, type IPlanFileStore } from '../../ports/PlanFileStore.port.js';
import { stepDigest } from '../owed-steps/owed-steps.js';

// ── Reading ─────────────────────────────────────────────────────────────────

// A change request's amendments, oldest first; none when no CR store is wired (a spec of a reader
// alone) or the change request is not in it.
export async function planAmendmentsOf(
  changeRequestId: string | null | undefined,
  store: () => Pick<ICrStore, 'read'> | undefined = findCrStore,
): Promise<readonly CrViewPlanAmendment[]> {
  if (changeRequestId === null || changeRequestId === undefined) return [];
  const reader = store();
  if (reader === undefined) return [];
  const read = await reader.read(changeRequestId);
  return read?.view.amendments ?? [];
}

function overlay<S extends PlanFileStep>(step: S, fields: PlanStepAmendmentFields): S {
  return {
    ...step,
    ...(fields.title !== undefined && { title: fields.title }),
    ...(fields.does !== undefined && { does: fields.does }),
    ...(fields.doneMeans !== undefined && { doneMeans: fields.doneMeans }),
    ...(fields.verifies !== undefined && { verifies: fields.verifies }),
  };
}

// One step with the amendments that hold on it applied, in order.
export function amendedStep<S extends PlanFileStep>(
  planPhaseId: string,
  step: S,
  amendments: readonly CrViewPlanAmendment[],
): S {
  let current = step;
  for (const amendment of amendments) {
    if (amendment.planPhaseId !== planPhaseId || amendment.stepId !== current.id) continue;
    if (stepDigest(current) !== amendment.beforeDigest) continue;
    current = overlay(current, amendment.after);
  }
  return current;
}

// The plan's phases with every amendment that holds applied. The same phases when there is none.
export function amendedPhases<P extends Pick<PlanFilePhase, 'id' | 'steps'>>(
  phases: readonly P[],
  amendments?: readonly CrViewPlanAmendment[],
): P[] {
  if (amendments === undefined || amendments.length === 0) return [...phases];
  return phases.map((phase) => ({
    ...phase,
    steps: phase.steps.map((step) => amendedStep(phase.id, step, amendments)),
  }));
}

// The amendments that hold on the plan as given: what a review is told were settled by a person.
export function holdingAmendments(
  phases: readonly Pick<PlanFilePhase, 'id' | 'steps'>[],
  amendments: readonly CrViewPlanAmendment[] | undefined,
): CrViewPlanAmendment[] {
  if (amendments === undefined || amendments.length === 0) return [];
  const holding: CrViewPlanAmendment[] = [];
  for (const phase of phases) {
    for (const original of phase.steps) {
      let current = original;
      for (const amendment of amendments) {
        if (amendment.planPhaseId !== phase.id || amendment.stepId !== current.id) continue;
        if (stepDigest(current) !== amendment.beforeDigest) continue;
        current = overlay(current, amendment.after);
        holding.push(amendment);
      }
    }
  }
  return holding;
}

// ── Recording ───────────────────────────────────────────────────────────────

export type AmendRefusal = 'NOT_IN_FLIGHT' | 'NO_SUCH_STEP' | 'PHASE_DONE' | 'NO_CHANGE';

export class AmendRefusedError extends Error {
  constructor(
    readonly code: AmendRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'AmendRefusedError';
  }
}

export interface AmendAsk {
  readonly changeRequest: Pick<
    ChangeRequest,
    'id' | 'status' | 'crNumber' | 'slug' | 'worktreePath'
  >;
  readonly planPhaseId: string;
  readonly stepId: string;
  readonly after: PlanStepAmendmentFields;
  readonly reason: string;
  readonly by: string;
  // Makes a retried call one amendment (the approval's execution id, when there is one).
  readonly id: string;
}

export interface AmendDeps {
  readonly store?: () => ICrStore;
  readonly plans?: () => Pick<IPlanFileStore, 'read' | 'update'>;
  readonly now?: () => Date;
}

// The fields `after` names, as `step` holds them: the side of the diff the person is shown.
function fieldsOf(step: PlanFileStep, after: PlanStepAmendmentFields): PlanStepAmendmentFields {
  return {
    ...(after.title !== undefined && { title: step.title }),
    ...(after.does !== undefined && { does: step.does }),
    ...(after.doneMeans !== undefined && { doneMeans: step.doneMeans }),
    ...(after.verifies !== undefined && step.verifies !== undefined && { verifies: step.verifies }),
  };
}

// The step as the plan holds it now, and what the amendment would make it: the diff a person
// approves. Refused as `recordAmendment` refuses.
export async function previewAmendment(
  ask: Omit<AmendAsk, 'by' | 'id' | 'reason'>,
  deps: Pick<AmendDeps, 'plans'> = {},
): Promise<{
  readonly step: PlanFileStep;
  readonly before: PlanStepAmendmentFields;
  readonly after: PlanStepAmendmentFields;
}> {
  const cr = ask.changeRequest;
  if (cr.status === 'draft' || isTerminalCrStatus(cr.status)) {
    throw new AmendRefusedError(
      'NOT_IN_FLIGHT',
      `Change request ${cr.id} is not in flight: its plan cannot be amended.`,
    );
  }
  const plan = await (deps.plans ?? getPlanFileStore)().read(...planPathOf(cr), cr.id);
  const phase = plan?.phases.find((entry) => entry.id === ask.planPhaseId);
  const step = phase?.steps.find((entry) => entry.id === ask.stepId);
  if (phase === undefined || step === undefined) {
    throw new AmendRefusedError(
      'NO_SUCH_STEP',
      `The accepted plan has no step ${ask.stepId} in phase ${ask.planPhaseId}.`,
    );
  }
  if (phase.status === 'completed') {
    throw new AmendRefusedError('PHASE_DONE', `Phase ${phase.id} is closed already.`);
  }
  const before = fieldsOf(step, ask.after);
  if (JSON.stringify(before) === JSON.stringify(fieldsOf(overlay(step, ask.after), ask.after))) {
    throw new AmendRefusedError('NO_CHANGE', `Step ${step.id} already reads that way.`);
  }
  return { step, before, after: ask.after };
}

// Records the amendment on the step of the current accepted plan, then writes the amended step into
// the plan file. Refused, in order: `NOT_IN_FLIGHT`, `NO_SUCH_STEP`, `PHASE_DONE`, `NO_CHANGE`. A
// second call with the same id records nothing more and answers the first, and finishes its
// the plan file write — so a call that stopped between the two writes is completed by its retry (the
// export's write is idempotent: the amendment applies only while the step has its digest).
export async function recordAmendment(
  ask: AmendAsk,
  deps: AmendDeps = {},
): Promise<CrViewPlanAmendment> {
  const store = (deps.store ?? getCrStore)();
  const current = await store.read(ask.changeRequest.id);
  const earlier = current?.view.amendments?.find((entry) => entry.id === ask.id);
  if (earlier !== undefined) {
    await exportAmendment(ask.changeRequest, earlier, deps);
    return earlier;
  }
  const { step, before, after } = await previewAmendment(ask, deps);
  const amendment: CrViewPlanAmendment = {
    id: ask.id,
    planPhaseId: ask.planPhaseId,
    stepId: step.id,
    beforeDigest: stepDigest(step),
    before,
    after,
    reason: ask.reason,
    by: ask.by,
    at: (deps.now ?? (() => new Date()))().toISOString(),
  };
  const cr = ask.changeRequest;
  try {
    const written = await writeThroughStore(store, cr.id, () => ({
      opId: `plan-amend:${amendment.id}`,
      change: { kind: 'planStepAmended', amendment },
    }));
    if (written.read === null) throw new Error(`Change request ${cr.id} is not in the CR store`);
  } catch (error) {
    if (!(error instanceof CrChangeRefusedError)) throw error;
  }
  await exportAmendment(cr, amendment, deps);
  return amendment;
}

async function exportAmendment(
  cr: AmendAsk['changeRequest'],
  amendment: CrViewPlanAmendment,
  deps: AmendDeps,
): Promise<void> {
  await (deps.plans ?? getPlanFileStore)().update(
    ...planPathOf(cr),
    (plan) => ({ ...plan, phases: amendedPhases(plan.phases, [amendment]) }),
    cr.id,
  );
}

// The CR folder as the runs name it (`intake-result-writer.ts`): under its worktree when it has one.
function planPathOf(
  cr: Pick<ChangeRequest, 'crNumber' | 'slug' | 'worktreePath'>,
): [string, string] {
  const docs = crDocsDirRel(cr.crNumber, cr.slug);
  return [cr.worktreePath ?? '', cr.worktreePath === null ? docs : `${cr.worktreePath}/${docs}`];
}
