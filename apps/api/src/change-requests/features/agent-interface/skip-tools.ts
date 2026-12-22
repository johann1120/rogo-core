// `skip_step` (_plans/agent-cr-wait-note-and-step-handoff.md 4.2): the way to drop one step of the
// accepted plan — one call, Rogo doing the rest (`skipStep`, the act the CR page's Skip sends too):
// the skip is recorded, a running developer of that phase is told, a park on that phase's review
// gate or closer runs again, and nothing is redone. A redo is not how to drop one step.
//
// Acts alone (`ACT_ALONE_TOOL_NAMES`): a skip is recorded and audited (`agent.action_taken`, with
// the caller), and changes nothing already delivered.

import { skipStepInputSchema } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { SkipRefusedError } from '../../core/pipeline/owed-steps/owed-steps.js';
import { skipStep } from '../skip-step.js';
import { type ActOutcome, type ActTool, actTool } from './act-tools.js';
import { changeRequestOf, factsOfCr, refusalOf, subjectOf } from './ticket-tools.js';

// The name a person is shown it was skipped by: a System's, when the caller carries it (an act
// alone runs as the calling System); else none, and the actor id stands.
function nameOf(caller: ToolCaller): string | undefined {
  return caller.kind === 'system' && caller.name !== caller.systemId ? caller.name : undefined;
}

const skipStepTool = actTool({
  name: 'skip_step',
  description:
    'The way to drop one step of the accepted plan (`planPhaseId` the plan’s phase id, e.g. `P1`, and `stepId`, e.g. `S5`), whatever state it is in, with the reason shown where the step is. Rogo does the rest: the developer is no longer held to it, a running developer of that phase is told, a park on that phase’s review gate or closer runs again without it, and no review or closer holds it against the phase. Nothing is redone — a redo is not the way to drop one step. Acts at once; refused for a step that is done, a closed phase, a step skipped already or one the plan does not have.',
  input: skipStepInputSchema,
  async gather(_system, args, viewer: Viewer) {
    const cr = await changeRequestOf(args.changeRequestId);
    return {
      subject: subjectOf(cr),
      facts: {
        changeRequestId: cr.id,
        planPhaseId: args.planPhaseId,
        stepId: args.stepId,
      },
      policyFacts: { cr: await factsOfCr(cr, viewer) },
    };
  },
  async act(args, { by, audit }): Promise<ActOutcome> {
    try {
      const byName = nameOf(by);
      const result = await skipStep({
        changeRequestId: args.changeRequestId,
        planPhaseId: args.planPhaseId,
        stepId: args.stepId,
        reason: args.reason,
        by,
        ...(byName !== undefined && { byName }),
        audit,
      });
      return { status: 'done', says: result.says, output: { did: result.did, skip: result.skip } };
    } catch (error) {
      if (error instanceof SkipRefusedError) {
        return { status: 'refused', says: error.message, output: null, refusal: error.code };
      }
      return refusalOf(error);
    }
  },
  describe: (args) =>
    `Skip step ${args.stepId} of plan phase ${args.planPhaseId} on change request ${args.changeRequestId}: the phase no longer owes it, and nothing is redone.`,
});

export const SKIP_TOOLS = {
  skip_step: skipStepTool,
} as const satisfies Record<string, ActTool>;
