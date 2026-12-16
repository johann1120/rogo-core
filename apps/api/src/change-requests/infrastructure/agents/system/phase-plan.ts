// phase_planner handler (pipeline-efficiency #3). Renders `phase-plan.md` from
// `plan.yaml`'s slice for the running phase — no model, no prompt, the same
// document every time for the same plan.
//
// Delivered the way every document producer's file is: returned as an
// artifact, which the executor writes to the CR docs root (where the
// `phase_plan_doc` directive reads it) with a copy in the step folder, then
// commits in the step's own path-scoped commit beside its `result.md`
// (`VERDICT: completed`, the roster's prose-producer spec). Nothing is written
// at the worktree root: the stray root copy a model planner once wrote there
// (cr:test CR-7) was a bug, not a reader.
//
// A plan that cannot be read, or that has no entry for this phase, FAILS the
// step with the reason. There is nothing sensible to render instead, and a
// phase plan invented from nothing is what this handler exists to stop.

import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { planPhaseAt, renderPhasePlan } from '../../../core/activities/phase-planner/render.js';
import { crPhasePlanRel, crPlanFileRel } from '../../../core/deliverables/index.js';
import { owedSteps } from '../../../core/pipeline/owed-steps/owed-steps.js';
import type { IPlanFileStore } from '../../../core/ports/PlanFileStore.port.js';

const ARTIFACT_TYPE = 'phase_plan_doc';

function failed(errorMessage: string): AgentResult {
  return { status: 'failed', outputData: null, artifacts: [], errorMessage };
}

export async function phasePlanHandler(
  context: AgentContext,
  plans: IPlanFileStore,
): Promise<AgentResult> {
  const phase = context.phase;
  if (!phase) return failed('phase_planner ran outside a phase workflow (no phase context)');

  const planPath = crPlanFileRel(context.changeRequestNumber, context.changeRequestSlug);
  const plan = await plans.read(context.worktreePath, context.crDocsDir, context.changeRequestId);
  if (plan === null) {
    return failed(
      `phase_planner: ${planPath} is missing or does not parse, so there is no plan to lay out phase ${String(phase.phaseNumber)} from`,
    );
  }
  const planPhase = planPhaseAt(plan, phase.phaseNumber);
  if (planPhase === null) {
    return failed(
      `phase_planner: phase ${String(phase.phaseNumber)} has no entry in ${planPath}, which plans ${String(plan.phases.length)} (${plan.phases.map((p) => p.id).join(', ')})`,
    );
  }

  const documentPath = crPhasePlanRel(context.changeRequestNumber, context.changeRequestSlug);
  // The steps the phase no longer owes, marked where they stand (agent-cr-wait-note-and-step-
  // handoff 3.3); none recorded: the document as before.
  const { skipped } = await owedSteps({
    changeRequestId: context.changeRequestId,
    planPhaseId: planPhase.id,
    steps: planPhase.steps,
  });
  const content = renderPhasePlan({
    cr: plan.cr,
    phase: planPhase,
    phaseNumber: phase.phaseNumber,
    totalPhases: phase.totalPhases,
    delivers: phase.description,
    planPath,
    ...(skipped.length > 0 && { skipped }),
  });
  return {
    status: 'success',
    outputData: {
      shape: 'document',
      documentPath,
      summary: `Phase ${String(phase.phaseNumber)} of ${String(phase.totalPhases)} (${planPhase.id}): ${String(planPhase.steps.length)} step${planPhase.steps.length === 1 ? '' : 's'}, rendered from plan.yaml`,
    },
    artifacts: [{ relativePath: documentPath, content, artifactType: ARTIFACT_TYPE }],
  };
}
