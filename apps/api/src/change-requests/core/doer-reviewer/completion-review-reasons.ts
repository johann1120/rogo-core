// Prepared system reasons remain separate from a repository's obligation ledger.
import type {
  CompletionAssessment,
  CompletionReviewReason,
  FailedEntryRecord,
} from '@rogo/api-schemas';

export function completionReviewReasons(
  assessments: readonly (CompletionAssessment | null | undefined)[],
): CompletionReviewReason[] {
  return assessments.flatMap((assessment) =>
    assessment == null
      ? []
      : assessment.unresolved.map((action) => {
          const condition = assessment.conditions?.find((entry) => entry.id === action.conditionId);
          return {
            assessmentDigest: assessment.inputDigest,
            targetAttempt: assessment.targetAttempt,
            action,
            ...(condition === undefined ? {} : { source: condition.source }),
          };
        }),
  );
}

/** The existing verifier list carries a compact typed remedy, never an invented obligation. */
export function completionFailedEntries(
  reviewer: string,
  reasons: readonly CompletionReviewReason[],
): FailedEntryRecord[] {
  return reasons.map(({ assessmentDigest, targetAttempt, action, source }) => {
    const { evidence, ...remedy } = action;
    const sourceText =
      source === undefined
        ? ''
        : `; source ${source.kind} ${source.id}, revision ${source.revision}`;
    return {
      source: 'verifier',
      reviewer,
      recordId: targetAttempt,
      output: `${action.conditionId}: ${evidence?.reason ?? action.reasonId} (${action.owner.capability})${sourceText}`,
      files: [...action.permittedWork],
      completion: {
        assessmentDigest,
        action: {
          ...remedy,
          ...(evidence?.verificationDrift && { verificationDrift: evidence.verificationDrift }),
        },
      },
    };
  });
}

/** Domain findings and prepared system conditions are distinct, legitimate send-back reasons. */
export function reviewSendBackReasonPresent(
  hasDomainFinding: boolean,
  reasons?: readonly CompletionReviewReason[],
): boolean {
  return hasDomainFinding || (reasons?.length ?? 0) > 0;
}
