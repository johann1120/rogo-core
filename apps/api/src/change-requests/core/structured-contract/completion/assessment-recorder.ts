// A run-bound receipt sink records current evidence without executing or interpreting it again.
import type { CompletionAssessment } from '@rogo/api-schemas';
import { advanceCompletionPart } from '../../doer-reviewer/delivery.js';
import type { DraftStateView } from '../contract.js';

export function completionAssessmentRecorder(input: {
  state: Pick<DraftStateView, 'completionPart' | 'recordCompletionPart'>;
  persist?: (patch: Record<string, unknown>) => Promise<void>;
}): (assessment: CompletionAssessment) => Promise<void> {
  return async (assessment) => {
    const current = input.state.completionPart?.();
    const part = advanceCompletionPart(current, {
      assessments: [assessment],
      current: assessment.inputDigest,
      ...(current?.handoff === undefined ? {} : { handoff: current.handoff }),
      sourceAssessments: [
        ...new Set(assessment.conditions?.map((condition) => condition.source.kind)),
      ].map((source) => ({ source, inputDigest: assessment.inputDigest })),
    });
    input.state.recordCompletionPart?.(part);
    await input.persist?.({ completion: part });
  };
}
