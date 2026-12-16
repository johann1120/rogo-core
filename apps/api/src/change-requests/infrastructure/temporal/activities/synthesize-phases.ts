// Turns the planner's output into implementation_phases rows.
//
// Repeat property: idempotent per phase. `IPhaseSynthesizer.synthesize`
// reuses the row that already holds a spec's phaseNumber and creates only the
// missing ones, so a retry after a crash between two creates completes the
// set and returns the same rows, sorted by phaseNumber — the
// `@@unique([changeRequestId, phaseNumber])` index makes a duplicate
// impossible even if two attempts overlap.
//
// On `reset` (an operator redo re-entering this step), `plan.yaml` is
// rewritten from the (possibly re-submitted) producer output, through
// `releasePlanContract.render` — the same conversion the first render used —
// so a redo's phases and steps all come back `pending` even when nothing
// upstream actually resubmitted. Written through `IPlanFileStore.write`, the
// same seam `transition-phase-state` updates through: two writers of the same
// file that disagreed on how to reach it would defeat the point of having
// one. This keeps the write off a `cr-workflow.ts` change while that file has
// an unrelated edit in flight — no new activity input, no new workflow call.
// The write goes to the CR store first and then out to the worktree, whose
// `plan.yaml` is its export (one-cr-store 9.3).

import type { PlanFile, SubmitReleasePlanInput } from '@rogo/api-schemas';
import { planFileSchema, storedReleasePlanSchema } from '@rogo/api-schemas';
import { parse as parseYaml } from 'yaml';
import { crLogger, getLogger } from '../../../../logger.js';
import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import { releasePlanContract } from '../../../core/activities/release-plan/index.js';
import { crDocsDirRel } from '../../../core/deliverables/index.js';
import type { PhaseRow } from '../../../core/domain/workflow.js';
import type { RenderContext } from '../../../core/structured-contract/index.js';

import { withActivity } from './_correlation.js';

// The planner's output by reference, loaded here so it never travels through Temporal
// (_plans/raise-temporal-limits.md, Phase 4): its activity record, and the record bundle that
// holds the step's result when the step has one — the same two places `StateRuntime.hydrate`
// reads a step's output from, in the same order.
export interface PlannerOutputRef {
  activityRecordId: string;
  resultRef: { id: string } | null;
}

export interface SynthesizePhasesInput {
  correlationId: string;
  changeRequestId: string;
  producer?: PlannerOutputRef;
  // What a workflow sent before `producer` existed; an attempt scheduled then still carries it.
  producerOutput?: Record<string, unknown> | null;
  // Re-entry after an operator redo (Phase 7): the phases already run are
  // superseded (archived, `superseded_at`) and a fresh set is created.
  reset?: boolean;
}

export function makeSynthesizePhasesFn(
  ports: Pick<
    WorkerPorts,
    | 'phaseSynthesizer'
    | 'crChanges'
    | 'changeRequests'
    | 'git'
    | 'planFileStore'
    | 'activityRecords'
    | 'crEvidence'
  >,
) {
  return function synthesizePhasesFn(input: SynthesizePhasesInput): Promise<PhaseRow[]> {
    return withActivity(input.correlationId, async () => {
      const producerOutput =
        input.producer === undefined
          ? (input.producerOutput ?? null)
          : await loadPlannerOutput(ports, input.changeRequestId, input.producer);
      const rows = await ports.phaseSynthesizer.synthesize(input.changeRequestId, producerOutput, {
        reset: input.reset === true,
      });

      if (input.reset === true) {
        await rewritePlanFile(ports, input.changeRequestId, producerOutput);
      }

      // The phase set is what the plan checklist renders; one bump for the
      // batch, after every row exists.
      await ports.crChanges.bump(input.changeRequestId, 'phases.synthesized');
      return rows;
    });
  };
}

async function loadPlannerOutput(
  ports: Pick<WorkerPorts, 'activityRecords' | 'crEvidence'>,
  changeRequestId: string,
  producer: PlannerOutputRef,
): Promise<Record<string, unknown> | null> {
  if (producer.resultRef !== null) {
    const bundle = await ports.crEvidence.load(changeRequestId, producer.resultRef.id);
    const result = bundle['result'] as { outputData: Record<string, unknown> | null } | undefined;
    if (result !== undefined) return result.outputData;
  }
  const rows = await ports.activityRecords.listForChangeRequest(changeRequestId);
  const row = rows.find((candidate) => candidate.id === producer.activityRecordId);
  if (row === undefined)
    throw new Error(
      `activity record ${producer.activityRecordId} not found for ${changeRequestId}`,
    );
  return row.outputData;
}

async function rewritePlanFile(
  ports: Pick<WorkerPorts, 'changeRequests' | 'git' | 'planFileStore'>,
  changeRequestId: string,
  producerOutput: Record<string, unknown> | null,
): Promise<void> {
  const parsed = storedReleasePlanSchema.safeParse(producerOutput);
  if (!parsed.success) {
    // No valid submission to rewrite from (e.g. the redo target is before
    // release_planner ever ran) — the step that actually re-renders the plan
    // is release_planner's own normal contract run, not this one.
    getLogger().warn(
      { changeRequestId, err: parsed.error },
      'synthesize_phases.reset.no_plan_to_rewrite',
    );
    return;
  }
  const cr = await ports.changeRequests.findById(changeRequestId);
  if (!cr) throw new ChangeRequestNotFoundError(changeRequestId);
  const worktreePath = await ports.git.resolveWorktreePath(cr.repositoryId, cr.id);
  const crDocsDir = `${worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`;
  const planFile = renderToPlanFile(parsed.data, cr);
  if (planFile === null) return;
  await ports.planFileStore.write(worktreePath, crDocsDir, planFile, changeRequestId);
  crLogger(changeRequestId).info('synthesize_phases.reset.plan_file_rewritten');
}

// `releasePlanContract.render` is the sanctioned way to turn a submission
// into the file's content (the barrel deliberately exposes only the
// contract, not its renderer internals) — this re-parses that content back
// into the object `IPlanFileStore.write` takes. Double serialization for a
// small file, in exchange for one writer for the whole feature.
function renderToPlanFile(
  payload: SubmitReleasePlanInput,
  cr: { crNumber: number; slug: string; title: string },
): PlanFile | null {
  const ctx: RenderContext = {
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    crTitle: cr.title,
    degraded: false,
    today: new Date().toISOString().slice(0, 10),
  };
  // `render`'s interface type carries a third `gateCtx` param for contracts
  // that need one, but `renderDocs` (release-plan's renderer) ignores it —
  // there is no gate context to build here, only a plan to re-render.
  const [artifact] = releasePlanContract.render(
    payload,
    ctx,
    undefined as unknown as Parameters<typeof releasePlanContract.render>[2],
  );
  if (!artifact) return null;
  return planFileSchema.parse(parseYaml(artifact.content));
}
