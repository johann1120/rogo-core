// Only the execution owner may publish or satisfy a reference to a managed run.
import type { CompletionAssessment } from '@rogo/api-schemas';

export function ownsManagedExecutionReceipt(
  assessment: CompletionAssessment,
  recordId: string,
): boolean {
  const conditions = assessment.conditions?.filter(
    (condition) => condition.source.kind === 'verification',
  );
  const evidence = assessment.evidence;
  return (
    (assessment.binding.verificationProfile === 'managed' ||
      assessment.binding.verificationProfile === 'phase') &&
    assessment.targetAttempt === recordId &&
    conditions !== undefined &&
    conditions.length > 0 &&
    conditions.every(
      (condition) =>
        condition.owner.recordId === recordId &&
        evidence?.some(
          (fact) => fact.conditionId === condition.id && fact.sourceRecordId === recordId,
        ) === true,
    )
  );
}
