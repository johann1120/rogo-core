// The `rogo_release_plan` tool server: one tool, `submit_release_plan`.
//
// Thin by design (validate → record → persist). Everything that decides
// whether a submission is ACCEPTABLE lives in the submit gate, which the
// structured-contract host composes — a tool that also judged itself would
// give the model two different rejection voices for the same mistake.

import type { ZodRawShape, ZodType } from 'zod';

import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';

import { advertisedReleasePlanSchema } from './normalise.js';
import type { SubmitReleasePlanInput } from './schema.js';
import { submitReleasePlanSchema } from './schema.js';

export const RELEASE_PLAN_SERVER = 'rogo_release_plan';
export const SUBMIT_RELEASE_PLAN = 'submit_release_plan';
export const RELEASE_PLAN_CONTRACT_ID = 'release_plan@1';

// The tool server for one pair of schemas: `schema` is what the submit tool's handler re-parses
// with, `advertised` the shape it publishes. A run whose change request froze another cap gets
// both built for it (settings-registry 5.1): the handler re-parses with its OWN schema, so with the
// default one a payload the per-run gate accepted would throw here.
export function releasePlanToolsFor(
  schema: ZodType<SubmitReleasePlanInput>,
  advertised: { readonly shape: ZodRawShape },
): (input: ContractToolsInput) => ContractSessionConfig<SubmitReleasePlanInput> {
  return (input) => {
    const state = new DraftState<SubmitReleasePlanInput>(RELEASE_PLAN_CONTRACT_ID);
    return {
      sessionTools: {
        serverName: RELEASE_PLAN_SERVER,
        tools: [
          buildSubmitTool({
            contract: { schema, submitTool: SUBMIT_RELEASE_PLAN },
            description:
              'Submit the release plan. THIS CALL is the deliverable — chat prose is discarded, and plan.yaml is rendered from this payload. A statement about what the repository has today — a script a step runs, a file or symbol a phase builds on — goes in `claims`, one each; the gate checks each against the code and refuses one the code contradicts, with what is there. If the gate rejects it, fix exactly what the reason names and call again.',
            // The ADVERTISED shape: a phase's `beyondCode` is asked for as ids
            // from the triage's list, which the contract's `normalise` expands.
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
export const buildReleasePlanTools = releasePlanToolsFor(
  submitReleasePlanSchema,
  advertisedReleasePlanSchema,
);
