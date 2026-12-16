// The model analysis activities (_plans/cr-retro/run-analysis-service.md, 6.5): thin calls into
// the model analyst. "No slot free" leaves as a retryable failure for the workflow's backoff;
// every other failure has already ended the analysis.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { ApplicationFailure } from '@temporalio/activity';
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';

import {
  AnalysisSlotBusyError,
  getModelAnalyst,
  type ModelAnalysisOutcome,
} from '../../../core/run-analysis/model/model-analyst.js';

export interface RunModelAnalysisInput {
  analysisId: string;
  caps?: HeadlessRunCaps;
}

export async function runModelAnalysisFn(
  input: RunModelAnalysisInput,
): Promise<ModelAnalysisOutcome> {
  try {
    return await getModelAnalyst().run(
      input.analysisId,
      input.caps === undefined ? {} : { caps: input.caps },
    );
  } catch (error) {
    if (error instanceof AnalysisSlotBusyError) {
      throw ApplicationFailure.retryable(error.message, 'AnalysisSlotBusyError');
    }
    // `cause` kept: `activity.attempt.failed` logs the error's stack and chain, not only its
    // message (run-logging 12.1).
    throw ApplicationFailure.create({
      message: errorMessage(error),
      type: 'RunAnalysisError',
      nonRetryable: true,
      ...(error instanceof Error && { cause: error }),
    });
  }
}

// Ends an analysis the workflow gave up on (its retries spent, or a non-retryable failure).
export async function failModelAnalysisFn(
  input: RunModelAnalysisInput & { error: string },
): Promise<void> {
  await getModelAnalyst().fail(input.analysisId, input.error);
}
