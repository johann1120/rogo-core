// The `rogo_plan_review` tool server: one tool, `submit_plan_review`.

import { agentSubmitPlanReviewSchema } from '@rogo/api-schemas';

import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';

import type { SubmitPlanReviewInput } from './schema.js';

export const PLAN_REVIEW_SERVER = 'rogo_plan_review';
export const SUBMIT_PLAN_REVIEW = 'submit_plan_review';
export const PLAN_REVIEW_CONTRACT_ID = 'plan_review@1';

// The tool advertises the schema's OWN shape — see design-review/tools.ts for
// why a hand-written copy is not worth having: under Zod 4 a `.refine()`d
// object keeps its `.shape`, and the copy's only real effect was to drop
// `documentConformance`, a field the gate demands. It is the AGENT's verdict (obligation-list-
// review 1.2): a comment is a `must_fix`, an out-of-scope `suggestion` or a `note_down` passed to
// the developer (design-levels-adoption 8.1), never a question.
const advertisedShape = agentSubmitPlanReviewSchema.shape;

export function buildPlanReviewTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitPlanReviewInput> {
  const state = new DraftState<SubmitPlanReviewInput>(PLAN_REVIEW_CONTRACT_ID);
  return {
    sessionTools: {
      serverName: PLAN_REVIEW_SERVER,
      tools: [
        buildSubmitTool({
          contract: { schema: agentSubmitPlanReviewSchema, submitTool: SUBMIT_PLAN_REVIEW },
          description:
            'Submit the plan review verdict. THIS CALL is the deliverable. Approving requires accounting for every requirement no phase covers — either send the plan back, or accept each one as out of scope with a reason.',
          inputSchemaShape: advertisedShape,
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          state,
        }),
      ],
    },
    state,
  };
}
