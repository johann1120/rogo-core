// The `rogo_cr_review` tool server: `submit_review`. The same hosted `run_check` the phase reviewer
// gets is a run tool (model-step-tools 1.1), named in the contract's `stepTools`.
//
// Thin, like every submit tool: the submit gate composed by the host is
// what decides whether a verdict is acceptable.

import type { ZodRawShape, ZodType } from 'zod';

import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';

import type { SubmitReviewInput } from './schema.js';
import { submitReviewGateSchema } from './schema.js';
import { advertisedCrReviewSchema } from './server-filled.js';

export const CR_REVIEW_SERVER = 'rogo_cr_review';
export const SUBMIT_REVIEW = 'submit_review';
export const CR_REVIEW_CONTRACT_ID = 'cr_review@1';

// The tool server for one pair of schemas: `gateSchema` is what the submit tool's handler
// re-parses with, `advertised` the shape it publishes. A run whose change request froze other
// caps gets both built for it (settings-registry 5.2a): the handler re-parses with its OWN schema,
// so with the default one a payload the per-run gate accepted would throw here.
export function crReviewToolsFor(
  gateSchema: ZodType<SubmitReviewInput>,
  advertised: { readonly shape: ZodRawShape },
): (input: ContractToolsInput) => ContractSessionConfig<SubmitReviewInput> {
  return (input) => {
    const state = new DraftState<SubmitReviewInput>(CR_REVIEW_CONTRACT_ID);
    return {
      sessionTools: {
        serverName: CR_REVIEW_SERVER,
        tools: [
          buildSubmitTool({
            // The gate variant: a NEW submission fits the run's caps; stored
            // payloads parse against the fixed ceiling (`storedReviewSchema`).
            contract: { schema: gateSchema, submitTool: SUBMIT_REVIEW },
            description:
              'Submit the final review verdict for the change request. THIS CALL is the deliverable — chat prose is discarded. A rejection names the specific blockers in issues; an approval carries no blocker. comments: a list of facts, one sentence each, the first its summary; an issue description is one fact per entry.',
            // The ADVERTISED shape: an issue's `id` is filled by the contract's
            // `normalise`, so the tool does not ask for it. Caps included.
            inputSchemaShape: advertised.shape,
            activityRecordId: input.activityRecordId,
            persister: input.persister,
            state,
          }),
        ],
      },
      state,
    };
  };
}

// At the default caps — what the registered contract builds.
export const buildCrReviewTools = crReviewToolsFor(
  submitReviewGateSchema,
  advertisedCrReviewSchema,
);
