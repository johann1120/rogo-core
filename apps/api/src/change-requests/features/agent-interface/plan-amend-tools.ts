// `plan_amend` (_plans/plan-amend-step.md): the way to change ONE step of the accepted plan — its
// title, `does`, `doneMeans` or `verifies` — when the step is wrong, instead of a redo from the
// planner. The amendment is a CR store fact laid over the planner's delivery for every reader
// (`core/pipeline/plan-amendments/`); its reason is kept on it and audited (`agent.action_taken`).
//
// Always a person's approval (`GATED_TOOL_NAMES`, `personOnly`: not even a full-access Ask acts
// alone): the request shows the step's exact before and after. Its facts carry the step's digest,
// so an approval made after the plan moved on is STALE and nothing is written. It redoes and
// re-runs nothing: what runs next — `retry_step`, `resume_cr` — is the caller's.

import {
  type PlanAmendInput,
  type PlanStepAmendmentFields,
  planAmendInputSchema,
} from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { stepDigest } from '../../core/pipeline/owed-steps/owed-steps.js';
import {
  AmendRefusedError,
  previewAmendment,
  recordAmendment,
} from '../../core/pipeline/plan-amendments/plan-amendments.js';
import { type ActOutcome, type ActTool, actTool } from './act-tools.js';
import { changeRequestOf, factsOfCr, refusalOf, subjectOf } from './ticket-tools.js';

type Args = Pick<PlanAmendInput, 'title' | 'does' | 'doneMeans' | 'verifies'>;

function afterOf(args: Args): PlanStepAmendmentFields {
  return {
    ...(args.title !== undefined && { title: args.title }),
    ...(args.does !== undefined && { does: args.does }),
    ...(args.doneMeans !== undefined && { doneMeans: args.doneMeans }),
    ...(args.verifies !== undefined && { verifies: args.verifies }),
  };
}

function lines(fields: PlanStepAmendmentFields): string {
  return Object.entries(fields)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(' | ') : String(value)}`)
    .join('; ');
}

const planAmend = actTool({
  name: 'plan_amend',
  description:
    'Change ONE step of the accepted plan (`planPhaseId` e.g. `P1`, `stepId` e.g. `S6`): its `title`, `does`, `doneMeans` or `verifies` — name only the fields that change, each given whole. For a step that turned out wrong or depends on work outside the change request, instead of a redo from the planner. Always a person’s approval, shown the exact before and after; `reason` is kept on the amendment and audited. Every later reader — the developer, the completion checks, code review, the final and integration reviews — reads the amended step. Nothing is redone or re-run: after it is approved, `retry_step` / `resume_cr` the parked step to have it judged against the amended plan; `work_item_create` and `order_after` hand off what moved out. To drop a whole step, `skip_step`; to rewrite the plan, a redo from the planner. Refused for a closed phase, a step the plan does not have, or a change that changes nothing.',
  input: planAmendInputSchema,
  personOnly: () => true,
  async gather(_caller, args, viewer: Viewer) {
    const cr = await changeRequestOf(args.changeRequestId);
    const preview = await previewAmendment({
      changeRequest: cr,
      planPhaseId: args.planPhaseId,
      stepId: args.stepId,
      after: afterOf(args),
    });
    return {
      subject: subjectOf(cr),
      facts: {
        changeRequestId: cr.id,
        planPhaseId: args.planPhaseId,
        stepId: args.stepId,
        stepDigest: stepDigest(preview.step),
        before: preview.before,
        after: preview.after,
      },
      policyFacts: { cr: await factsOfCr(cr, viewer) },
    };
  },
  async act(args, { by, executionId }): Promise<ActOutcome> {
    try {
      const cr = await changeRequestOf(args.changeRequestId);
      const amendment = await recordAmendment({
        changeRequest: cr,
        planPhaseId: args.planPhaseId,
        stepId: args.stepId,
        after: afterOf(args),
        reason: args.reason,
        by: actorId(by),
        id: executionId,
      });
      return {
        status: 'done',
        says: `Step ${amendment.stepId} of ${amendment.planPhaseId} is amended (${lines(amendment.after)}). Nothing was re-run: retry or resume the parked step to have it judged against the amended plan.`,
        output: { amendment },
      };
    } catch (error) {
      if (error instanceof AmendRefusedError) {
        return { status: 'refused', says: error.message, output: null, refusal: error.code };
      }
      return refusalOf(error);
    }
  },
  describe: (args, facts) => {
    const before = facts['before'] as PlanStepAmendmentFields | undefined;
    return `Amend step ${args.stepId} of plan phase ${args.planPhaseId} on change request ${args.changeRequestId} — from: ${before === undefined ? '?' : lines(before)} — to: ${lines(afterOf(args))}. Reason: ${args.reason}`;
  },
});

export const PLAN_AMEND_TOOLS = {
  plan_amend: planAmend,
} as const satisfies Record<string, ActTool>;
