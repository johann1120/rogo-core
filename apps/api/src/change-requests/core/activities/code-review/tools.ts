// The `rogo_code_review` tool server: one tool, `submit_code_review`. Its `run_check` is a run tool
// (model-step-tools 1.1), named in the contract's `stepTools` and bound by the engine.

import { submitCodeReviewGateSchema } from '@rogo/api-schemas';

import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';
import { buildSubmitTool, DraftState } from '../../structured-contract/index.js';

import type { SubmitCodeReviewInput } from './schema.js';

export const CODE_REVIEW_SERVER = 'rogo_code_review';
export const SUBMIT_CODE_REVIEW = 'submit_code_review';
export const CODE_REVIEW_CONTRACT_ID = 'code_review@1';

export function buildCodeReviewTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitCodeReviewInput> {
  const state = new DraftState<SubmitCodeReviewInput>(CODE_REVIEW_CONTRACT_ID);
  return {
    sessionTools: {
      serverName: CODE_REVIEW_SERVER,
      tools: [
        buildSubmitTool({
          // The gate variant: the stored-shape caps are the ceiling persisted
          // payloads parse against; a NEW submission fits the tighter ones.
          contract: { schema: submitCodeReviewGateSchema, submitTool: SUBMIT_CODE_REVIEW },
          description:
            'Submit the code review verdict. THIS CALL is the deliverable. Every finding carries file, line and a quoted source snippet — an uncited finding cannot be expressed, and one whose file the worktree does not have is dropped. summary: a list of facts, one sentence each, the first its summary; a finding is one fact per entry, what is wrong — the citation says where.',
          // The real shape (a `.refine()`d object keeps `.shape` in zod 4). A
          // hand-written one advertised `findings` as `unknown[]`, so every
          // finding's caps — the quote, the file, the fact totals — were
          // invisible in the tool schema (pipeline-efficiency #1c).
          inputSchemaShape: submitCodeReviewGateSchema.shape,
          activityRecordId: input.activityRecordId,
          persister: input.persister,
          state,
        }),
      ],
    },
    state,
  };
}
