// The `rogo_planning_triage` tool server: one tool, `submit_planning_triage`.
//
// Thin by design (validate → record → persist). Everything that decides
// whether a submission is ACCEPTABLE lives in the submit gate, which the
// structured-contract host composes — a tool that also judged itself would
// give the model two different rejection voices for the same mistake.

import { submitPlanningTriageSchema } from '@rogo/api-schemas';

import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';

import type { SubmitPlanningTriageInput } from './schema.js';
import { advertisedPlanningTriageSchema } from './server-filled.js';

export const PLANNING_TRIAGE_SERVER = 'rogo_planning_triage';
export const SUBMIT_PLANNING_TRIAGE = 'submit_planning_triage';
export const PLANNING_TRIAGE_CONTRACT_ID = 'planning_triage@1';

export function buildPlanningTriageTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitPlanningTriageInput> {
  const state = new DraftState<SubmitPlanningTriageInput>(PLANNING_TRIAGE_CONTRACT_ID);
  return {
    sessionTools: {
      serverName: PLANNING_TRIAGE_SERVER,
      tools: [
        buildSubmitTool({
          contract: { schema: submitPlanningTriageSchema, submitTool: SUBMIT_PLANNING_TRIAGE },
          description:
            'Submit the planning triage. THIS CALL is the deliverable — chat prose is discarded. If the gate rejects it, fix exactly what the reason names and call again.',
          // The ADVERTISED shape: `designWasSkipped` and
          // `thinnestSlice.phaseId` are filled by the contract's `normalise`,
          // so the tool does not ask for them.
          inputSchemaShape: advertisedPlanningTriageSchema.shape,
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          state,
        }),
      ],
    },
    state,
  };
}
