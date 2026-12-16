// The `rogo_design_triage` tool server: one tool, `submit_design_triage`.
//
// Thin by design (validate → record → persist). Everything that decides
// whether a submission is ACCEPTABLE lives in the submit gate, which the
// structured-contract host composes — a tool that also judged itself would
// give the model two different rejection voices for the same mistake.

import { submitDesignTriageSchema } from '@rogo/api-schemas';

import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';

import type { SubmitDesignTriageInput } from './schema.js';
import { advertisedDesignTriageSchema } from './server-filled.js';

export const DESIGN_TRIAGE_SERVER = 'rogo_design_triage';
export const SUBMIT_DESIGN_TRIAGE = 'submit_design_triage';
export const DESIGN_TRIAGE_CONTRACT_ID = 'design_triage@1';

export function buildDesignTriageTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitDesignTriageInput> {
  const state = new DraftState<SubmitDesignTriageInput>(DESIGN_TRIAGE_CONTRACT_ID);
  return {
    sessionTools: {
      serverName: DESIGN_TRIAGE_SERVER,
      tools: [
        buildSubmitTool({
          contract: { schema: submitDesignTriageSchema, submitTool: SUBMIT_DESIGN_TRIAGE },
          description:
            'Submit the design triage. THIS CALL is the deliverable — chat prose is discarded. If the gate rejects it, fix exactly what the reason names and call again.',
          // The ADVERTISED shape: `rigor` is filled by the contract's
          // `normalise`, so the tool does not ask for it.
          inputSchemaShape: advertisedDesignTriageSchema.shape,
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          state,
        }),
      ],
    },
    state,
  };
}
