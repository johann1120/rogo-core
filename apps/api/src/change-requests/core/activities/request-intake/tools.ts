// The request-intake contract's hosted tools: the assessment's two dialogue
// tools (ask_owner, record_decision — request-intake design §5.1–5.2) and the
// submit tool, over ONE draft state. The submit gate is composed by the
// engine from `contract.gate` (never registered here).
//
// `ask_owner` is hosted here but only USABLE where an owner can answer: a
// headless host's `awaitOwnerAnswer` rejects correctively (session-tools.ts),
// which is the corrective "record an assumption instead" the analyst needs.

import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import { advertisedAssessmentSchema } from '../../intake/assessment/server-filled.js';
import { AssessmentSessionState } from '../../intake/assessment/state.js';
import {
  ASSESSMENT_SERVER_NAME,
  buildAssessmentDialogueTools,
} from '../../intake/assessment/tools.js';
import { advertisedSubmitShape } from '../../structured-contract/advertised-shape.js';
import type { ContractSessionConfig, ContractToolsInput } from '../../structured-contract/index.js';

import { type SubmitAssessmentInput, submitAssessmentSchema } from './schema.js';

export const REQUEST_INTAKE_SERVER = ASSESSMENT_SERVER_NAME;
export const SUBMIT_REQUEST_INTAKE = 'submit_assessment';

export function buildRequestIntakeTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitAssessmentInput> {
  const state = new AssessmentSessionState();
  const persistDraft = async (): Promise<void> => {
    await input.persister.mergeOutputData(input.activityRecordId, state.draftPatch());
  };

  const submit: SessionToolDefinition = {
    name: SUBMIT_REQUEST_INTAKE,
    description:
      'Submit the completed assessment. The deliverable is THIS call — never chat prose. After submitting, stay idle; amendments arrive as your next message.',
    // ADVERTISED, not enforced (`advertised-shape.ts`): the strict shape made
    // the host refuse a `null` optional (`decisions.N.questionId`) with a
    // -32602 before `gateSubmit` — and its shape repairs — ever saw it. And it
    // is the shape without the criterion ids the contract's `normalise`
    // numbers (`server-filled.ts`).
    inputSchema: advertisedSubmitShape(advertisedAssessmentSchema.shape),
    handler: async (raw) => {
      const parsed = submitAssessmentSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`${SUBMIT_REQUEST_INTAKE} input invalid: ${parsed.error.message}`);
      }
      state.recordToolCall(SUBMIT_REQUEST_INTAKE, raw);
      // Advance the R-id high-water mark and amendment baseline BEFORE
      // persisting so the draft patch carries the new mark (stable-ID rule);
      // the full draft plus the submission is what a crash must find.
      state.recordSubmission(parsed.data);
      await input.persister.mergeOutputData(input.activityRecordId, {
        ...state.draftPatch(),
        submitted: parsed.data,
      });
      return {
        submitted: true,
        note: 'Owner is reviewing. Stay idle; amendments arrive as your next message.',
      };
    },
  };

  return {
    sessionTools: {
      serverName: REQUEST_INTAKE_SERVER,
      tools: [...buildAssessmentDialogueTools(state, persistDraft), submit],
    },
    state,
  };
}
