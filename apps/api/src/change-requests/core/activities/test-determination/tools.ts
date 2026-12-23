import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';
import { type SubmitTestDeterminationInput, submitTestDeterminationSchema } from './schema.js';

export const TEST_DETERMINATION_SERVER = 'rogo_test_determination';
export const SUBMIT_TEST_DETERMINATION = 'submit_test_determination';
export const TEST_DETERMINATION_CONTRACT_ID = 'test_determination@1';

export function buildTestDeterminationTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitTestDeterminationInput> {
  const state = new DraftState<SubmitTestDeterminationInput>(TEST_DETERMINATION_CONTRACT_ID);
  return {
    sessionTools: {
      serverName: TEST_DETERMINATION_SERVER,
      tools: [
        buildSubmitTool({
          contract: {
            schema: submitTestDeterminationSchema,
            submitTool: SUBMIT_TEST_DETERMINATION,
          },
          description:
            'Submit the test decision. THIS CALL is the deliverable — chat prose is discarded. Every required id is named by a case; a reused or strengthened test exists in the repository under the title you quote. If the gate rejects it, fix exactly what the reason names and call again.',
          inputSchemaShape: submitTestDeterminationSchema.shape,
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          state,
        }),
      ],
    },
    state,
  };
}
