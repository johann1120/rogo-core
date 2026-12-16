// The one owner of "the steps this phase owes" (_plans/agent-cr-wait-note-and-step-handoff.md,
// Phase 3): a plan phase's steps, minus the ones skipped. Every reader that once read the phase's
// steps on its own — the developer contract (`buildGateContext`, `prepareGate`), `phaseStepsOf`,
// the closer's `finalSteps` sources and the step lists `planStepCompletion` is given — reads them
// here, each from the source it read before (the accepted structured plan, or the plan file on the
// legacy path), so no reader knows about skips. With no skip recorded, `owed` is exactly the steps
// it was given.
//
// The skip is a CR store fact (`doc.skips`, `changes-skips.ts`), written and read only here, through
// `ICrStore` (`rogo/cr-facts-through-the-store`). A skip counts only while its step, in the steps
// the reader gives, still has the recorded digest: a redo that keeps the plan keeps it; a re-plan
// drops it unless the same step comes back unchanged, so a reused id never drops a different step.

import {
  type CrViewStepSkip,
  isTerminalCrStatus,
  type PlanFile,
  type PlanFileStep,
  type PlanStepSkip,
} from '@rogo/api-schemas';

import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { writeThroughStore } from '../../cr-store-facts/write.js';
import { crDocsDirRel } from '../../deliverables/layout.js';
import { CrChangeRefusedError } from '../../domain/cr-store/document.js';
import { findCrStore, getCrStore, type ICrStore } from '../../ports/CrStore.port.js';
import { getPlanFileStore, type IPlanFileStore } from '../../ports/PlanFileStore.port.js';

// A skipped step as its readers show it.
export interface SkippedStep {
  readonly stepId: string;
  readonly reason: string;
  readonly by: string;
  readonly byName?: string;
  readonly at: string;
}

export interface OwedSteps<S extends Pick<PlanFileStep, 'id'>> {
  readonly owed: S[];
  readonly skipped: SkippedStep[];
}

// The declared part of a step — what the planner wrote, never the developer's status or note — by
// which a skip is bound to the step it was made on.
export function stepDigest(step: PlanFileStep): string {
  return payloadDigest({
    id: step.id,
    title: step.title,
    does: step.does,
    files: step.files,
    doneMeans: step.doneMeans,
    after: step.after,
    verifiedBy: step.verifiedBy,
    verifies: step.verifies,
  });
}

// The digest of a phase's declared steps: the plan a skip was made on (`planRevision`).
function phaseDigest(steps: readonly PlanFileStep[]): string {
  return payloadDigest(steps.map((step) => stepDigest(step)));
}

function skippedOf(skip: CrViewStepSkip): SkippedStep {
  return {
    stepId: skip.stepId,
    reason: skip.reason,
    by: skip.by,
    ...(skip.byName !== undefined && { byName: skip.byName }),
    at: skip.at,
  };
}

// A change request's skips, read once: what a reader that needs many phases (or a pure assessment)
// holds and applies. Opaque — only `owed` reads it.
export class PhaseSkips {
  private constructor(private readonly skips: readonly CrViewStepSkip[]) {}

  static readonly NONE = new PhaseSkips([]);

  // A process with no CR store wired (a spec of a reader alone) has recorded no skip.
  static async of(
    changeRequestId: string | null | undefined,
    store: () => Pick<ICrStore, 'read'> | undefined = findCrStore,
  ): Promise<PhaseSkips> {
    if (changeRequestId === null || changeRequestId === undefined) return PhaseSkips.NONE;
    const reader = store();
    if (reader === undefined) return PhaseSkips.NONE;
    const read = await reader.read(changeRequestId);
    const skips = read?.view.skips ?? [];
    return skips.length === 0 ? PhaseSkips.NONE : new PhaseSkips(skips);
  }

  // The steps of `planPhaseId` it owes: `steps` (the reader's own source) minus the skipped ones
  // whose digest still matches. A step given without its declaration (an id alone) is owed.
  owed<S extends Pick<PlanFileStep, 'id'>>(
    planPhaseId: string | null | undefined,
    steps: readonly S[],
  ): OwedSteps<S> {
    if (this.skips.length === 0 || planPhaseId === null || planPhaseId === undefined) {
      return { owed: [...steps], skipped: [] };
    }
    const owed: S[] = [];
    const skipped: SkippedStep[] = [];
    for (const step of steps) {
      const skip = this.skips.find(
        (entry) =>
          entry.planPhaseId === planPhaseId &&
          entry.stepId === step.id &&
          isDeclared(step) &&
          entry.stepDigest === stepDigest(step),
      );
      if (skip === undefined) owed.push(step);
      else skipped.push(skippedOf(skip));
    }
    return { owed, skipped };
  }

  // Of `ids`, the ones skipped in `planPhaseId` given the phase's declared `steps`: what a reader of
  // a submitted step list drops before holding it to the owed list.
  skippedIds(
    planPhaseId: string | null | undefined,
    steps: readonly PlanFileStep[],
  ): ReadonlySet<string> {
    return new Set(this.owed(planPhaseId, steps).skipped.map((skip) => skip.stepId));
  }
}

function isDeclared(step: Pick<PlanFileStep, 'id'>): step is PlanFileStep {
  return 'does' in step && 'doneMeans' in step;
}

// The steps a phase owes, its skips read now.
export async function owedSteps<S extends Pick<PlanFileStep, 'id'>>(input: {
  readonly changeRequestId: string;
  readonly planPhaseId: string | null;
  readonly steps: readonly S[];
}): Promise<OwedSteps<S>> {
  const skips = await PhaseSkips.of(input.changeRequestId);
  return skips.owed(input.planPhaseId, input.steps);
}

// The skips that hold on a plan, phase by phase, as the CR page shows them (the snapshot's
// `planSkips`, agent-cr-wait-note-and-step-handoff 5.1): each phase's steps through `owed`.
export async function planSkipsOf(
  changeRequestId: string,
  plan: Pick<PlanFile, 'phases'> | null,
): Promise<PlanStepSkip[]> {
  if (plan === null) return [];
  const skips = await PhaseSkips.of(changeRequestId);
  if (skips === PhaseSkips.NONE) return [];
  return plan.phases.flatMap((phase) =>
    skips.owed(phase.id, phase.steps).skipped.map((skip) => ({
      planPhaseId: phase.id,
      stepId: skip.stepId,
      reason: skip.reason,
      by: skip.byName ?? skip.by,
      at: skip.at,
    })),
  );
}

// ── Recording a skip ────────────────────────────────────────────────────────

export type SkipRefusal = 'NOT_IN_FLIGHT' | 'NO_SUCH_STEP' | 'PHASE_DONE' | 'STEP_DONE' | 'ALREADY';

export class SkipRefusedError extends Error {
  constructor(
    readonly code: SkipRefusal | 'NOT_SKIPPED',
    message: string,
  ) {
    super(message);
    this.name = 'SkipRefusedError';
  }
}

export interface SkipAsk {
  readonly changeRequest: Pick<
    ChangeRequest,
    'id' | 'status' | 'crNumber' | 'slug' | 'worktreePath'
  >;
  readonly planPhaseId: string;
  readonly stepId: string;
  readonly reason: string;
  readonly by: string;
  readonly byName?: string;
}

export interface SkipDeps {
  readonly store?: () => ICrStore;
  readonly plans?: () => Pick<IPlanFileStore, 'read'>;
  readonly now?: () => Date;
}

// Records the skip on the step of the current accepted plan (the plan file, as the store holds it).
// Refused, in order: `NOT_IN_FLIGHT` (a draft, or an ended change request), `NO_SUCH_STEP` (no such
// phase or step in the plan), `PHASE_DONE` (the phase closed), `STEP_DONE` (the step is done),
// `ALREADY` (skipped before).
export async function recordSkip(ask: SkipAsk, deps: SkipDeps = {}): Promise<CrViewStepSkip> {
  const cr = ask.changeRequest;
  if (cr.status === 'draft' || isTerminalCrStatus(cr.status)) {
    throw new SkipRefusedError(
      'NOT_IN_FLIGHT',
      `Change request ${cr.id} is not in flight: nothing it owes can be skipped.`,
    );
  }
  // The CR folder as the runs name it (`intake-result-writer.ts`): under its worktree when it has one.
  const docs = crDocsDirRel(cr.crNumber, cr.slug);
  const plan = await (deps.plans ?? getPlanFileStore)().read(
    cr.worktreePath ?? '',
    cr.worktreePath === null ? docs : `${cr.worktreePath}/${docs}`,
    cr.id,
  );
  const phase = plan?.phases.find((entry) => entry.id === ask.planPhaseId);
  const step = phase?.steps.find((entry) => entry.id === ask.stepId);
  if (phase === undefined || step === undefined) {
    throw new SkipRefusedError(
      'NO_SUCH_STEP',
      `The accepted plan has no step ${ask.stepId} in phase ${ask.planPhaseId}.`,
    );
  }
  if (phase.status === 'completed') {
    throw new SkipRefusedError('PHASE_DONE', `Phase ${phase.id} is closed already.`);
  }
  if (step.status === 'done') {
    throw new SkipRefusedError('STEP_DONE', `Step ${step.id} is done already.`);
  }
  const skip: CrViewStepSkip = {
    planPhaseId: phase.id,
    stepId: step.id,
    planRevision: phaseDigest(phase.steps),
    stepDigest: stepDigest(step),
    reason: ask.reason,
    by: ask.by,
    ...(ask.byName !== undefined && { byName: ask.byName }),
    at: (deps.now ?? (() => new Date()))().toISOString(),
  };
  const store = (deps.store ?? getCrStore)();
  try {
    const written = await writeThroughStore(store, cr.id, (read) =>
      (read.view.skips ?? []).some(
        (entry) => entry.planPhaseId === skip.planPhaseId && entry.stepId === skip.stepId,
      )
        ? null
        : {
            opId: `skip:${skip.planPhaseId}:${skip.stepId}`,
            change: { kind: 'stepSkipped', skip },
          },
    );
    if (written.read === null) throw new Error(`Change request ${cr.id} is not in the CR store`);
    if (!written.applied) throw alreadySkipped(skip);
  } catch (error) {
    if (error instanceof CrChangeRefusedError) throw alreadySkipped(skip);
    throw error;
  }
  return skip;
}

function alreadySkipped(skip: Pick<CrViewStepSkip, 'planPhaseId' | 'stepId'>): SkipRefusedError {
  return new SkipRefusedError(
    'ALREADY',
    `Step ${skip.stepId} of ${skip.planPhaseId} is skipped already.`,
  );
}

// Takes a skip back (Notes: no tool or button for it in this plan). Refused `NOT_SKIPPED` when
// there is none.
export async function withdrawSkip(
  input: {
    readonly changeRequestId: string;
    readonly planPhaseId: string;
    readonly stepId: string;
  },
  deps: Pick<SkipDeps, 'store'> = {},
): Promise<void> {
  const store = (deps.store ?? getCrStore)();
  const written = await writeThroughStore(store, input.changeRequestId, (read) =>
    (read.view.skips ?? []).some(
      (entry) => entry.planPhaseId === input.planPhaseId && entry.stepId === input.stepId,
    )
      ? {
          opId: `skip-withdrawn:${input.planPhaseId}:${input.stepId}`,
          change: {
            kind: 'stepSkipWithdrawn',
            planPhaseId: input.planPhaseId,
            stepId: input.stepId,
          },
        }
      : null,
  );
  if (!written.applied) {
    throw new SkipRefusedError(
      'NOT_SKIPPED',
      `Step ${input.stepId} of ${input.planPhaseId} is not skipped.`,
    );
  }
}
