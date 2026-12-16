// The `rogo_design_review` tool server: one tool, `submit_design_review`.
//
// Thin, like every submit tool: the submit gate composed by the host is
// what decides whether a verdict is acceptable. A reviewer that got two
// different rejection voices for the same mistake would learn neither.

import {
  type agentDesignReviewVerdictSchema,
  agentDetailedDesignReviewVerdictSchema,
} from '@rogo/api-schemas';

import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';

import type { DesignReviewVerdict } from './schema.js';
import { advertisedDesignReviewSchema } from './server-filled.js';

export const DESIGN_REVIEW_SERVER = 'rogo_design_review';
export const SUBMIT_DESIGN_REVIEW = 'submit_design_review';
export const DESIGN_REVIEW_CONTRACT_ID = 'design_review@1';

// The detailed design's review (_plans/mvp-rework/07-design-split.md): the same verdict, its own
// contract and tool, so `cr:timing` counts its submits apart.
export const DETAILED_DESIGN_REVIEW_SERVER = 'rogo_detailed_design_review';
export const SUBMIT_DETAILED_DESIGN_REVIEW = 'submit_detailed_design_review';
export const DETAILED_DESIGN_REVIEW_CONTRACT_ID = 'detailed_design_review@1';

// What one review family's tool server is named and says.
export interface DesignReviewToolNames {
  contractId: string;
  serverName: string;
  submitTool: string;
  // What the verdict is a verdict on, in the tool's description: `design review`.
  what: string;
  // The agent's verdict schema the tool takes and advertises.
  schema: typeof agentDesignReviewVerdictSchema | typeof agentDetailedDesignReviewVerdictSchema;
}

export const DESIGN_REVIEW_TOOLS: DesignReviewToolNames = {
  contractId: DESIGN_REVIEW_CONTRACT_ID,
  serverName: DESIGN_REVIEW_SERVER,
  submitTool: SUBMIT_DESIGN_REVIEW,
  what: 'design review',
  // The high-level design states claims too (verified-review-cycle 11.1): its reviewers challenge a
  // verified one as the detail's do (3.5), so the verdict takes `claimChallenges`.
  schema: agentDetailedDesignReviewVerdictSchema,
};

export const DETAILED_DESIGN_REVIEW_TOOLS: DesignReviewToolNames = {
  contractId: DETAILED_DESIGN_REVIEW_CONTRACT_ID,
  serverName: DETAILED_DESIGN_REVIEW_SERVER,
  submitTool: SUBMIT_DETAILED_DESIGN_REVIEW,
  what: 'detailed design review',
  // A reviewer of the claim-stating detail may challenge a verified claim (verified-review-cycle
  // 3.5): its verdict takes `claimChallenges`.
  schema: agentDetailedDesignReviewVerdictSchema,
};

// The tool advertises the verdict schema's OWN shape. It used to hand-write
// one, on the Zod 3 belief that a `.refine()`d object is a ZodEffects with no
// `.shape` — under Zod 4 `.refine()` returns the ZodObject, shape intact, so
// the copy was only a way to drift. It did: `documentConformance` was never
// advertised, so the SDK stringified the key, the real schema rejected it
// `expected array, received string`, and every design review burned its turns
// retrying a call that could never parse. Deriving cannot drift.
//
// It is the AGENT's verdict (obligation-list-review 1.2): a comment is a `must_fix`, an
// out-of-scope `suggestion` or a `note_down` passed to the level below (design-levels-adoption
// 8.1), never a question. Stored verdicts keep every kind.
//
// The refinements still live only on the real schema, which the handler and
// the gate re-parse through, so nothing is loosened by advertising the object.

// The tool server for one review family.
export function designReviewToolsFor(
  names: DesignReviewToolNames,
): (input: ContractToolsInput) => ContractSessionConfig<DesignReviewVerdict> {
  return (input) => buildTools(input, names);
}

export const buildDesignReviewTools = designReviewToolsFor(DESIGN_REVIEW_TOOLS);

function buildTools(
  input: ContractToolsInput,
  names: DesignReviewToolNames,
): ContractSessionConfig<DesignReviewVerdict> {
  const state = new DraftState<DesignReviewVerdict>(names.contractId);
  return {
    sessionTools: {
      serverName: names.serverName,
      tools: [
        buildSubmitTool<DesignReviewVerdict>({
          contract: { schema: names.schema, submitTool: names.submitTool },
          description: `Submit the ${names.what} verdict. THIS CALL is the deliverable — chat prose is discarded. A revise needs at least one section-anchored comment; an approval with conditions needs at least one condition.`,
          // Less `revisionId`, which `normalise` stamps (model-step-tools 2.1).
          inputSchemaShape: advertisedDesignReviewSchema(names.schema).shape,
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          state,
        }),
      ],
    },
    state,
  };
}
