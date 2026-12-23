// Prior acceptance settles its exact source condition; it grants no authority over a new tree.
import type {
  CompletionAssessment,
  CompletionAuthorization,
  CompletionCondition,
  CompletionEvidence,
  CompletionSettlement,
} from '@rogo/api-schemas';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import {
  assessCompletion,
  completionBindingReady,
  sameCompletionBinding,
} from './completion-assessment.js';

export interface ModernAcceptedCompletion {
  readonly assessment: CompletionAssessment;
  readonly authorization: CompletionAuthorization;
}
export interface LegacyAcceptedCompletion {
  readonly legacyControl: NonNullable<CompletionSettlement['legacyControl']>;
}
export type AcceptedCompletion = ModernAcceptedCompletion | LegacyAcceptedCompletion;

export function settledCompletion(
  assessment: CompletionAssessment,
  receipts: readonly AcceptedCompletion[],
): CompletionAssessment {
  if (
    assessment.conditions === undefined ||
    assessment.evidence === undefined ||
    assessment.unresolved.length === 0
  )
    return assessment;
  const settlements: CompletionSettlement[] = [...(assessment.settlements ?? [])];
  const byCondition = new Map<string, AcceptedCompletion>();
  for (const action of assessment.unresolved) {
    const condition = assessment.conditions.find((entry) => entry.id === action.conditionId);
    if (condition === undefined) continue;
    const accepted = receipts.find((receipt) =>
      'legacyControl' in receipt
        ? condition.source.kind === 'plan' &&
          condition.owner.recordId === receipt.legacyControl.sourceRecordId
        : settles(condition, assessment, receipt),
    );
    if (accepted === undefined) continue;
    byCondition.set(condition.id, accepted);
    settlements.push(settlementOf(accepted, assessment, condition.id));
  }
  if (byCondition.size === 0) return assessment;
  return assessCompletion({
    transition: assessment.transition,
    targetAttempt: assessment.targetAttempt,
    binding: assessment.binding,
    conditions: assessment.conditions.map((condition) => {
      const accepted = byCondition.get(condition.id);
      return accepted !== undefined && 'legacyControl' in accepted
        ? { ...condition, requiresInputIdentity: false }
        : condition;
    }),
    authorizations: assessment.authorizations,
    settlements,
    evidence: assessment.evidence.map((fact) => {
      const accepted = byCondition.get(fact.conditionId);
      if (accepted === undefined || !sameCompletionBinding(fact.binding, assessment.binding))
        return fact;
      const grant = 'legacyControl' in accepted ? accepted.legacyControl : accepted.authorization;
      return {
        ...fact,
        state: 'not_applicable',
        receiptId: 'controlId' in grant ? grant.controlId : grant.id,
        reason:
          'controlId' in grant
            ? `This historical phase was accepted by ${grant.actor}: ${grant.reason}; its original assessment identity is unavailable`
            : `This source condition was accepted for ${grant.transition} of ${grant.targetAttempt} by ${grant.actor}: ${grant.reason}`,
      };
    }),
  });
}

function settles(
  condition: CompletionCondition,
  current: CompletionAssessment,
  accepted: ModernAcceptedCompletion,
): boolean {
  const { assessment: original, authorization } = accepted;
  if (condition.source.kind === 'verification') {
    const fact = evidenceOf(current, condition.id);
    if (
      fact === null ||
      fact.verificationDrift !== undefined ||
      !sameCompletionBinding(original.binding, current.binding) ||
      payloadDigest(fact) !== payloadDigest(evidenceOf(original, condition.id))
    )
      return false;
  }
  if (
    original.conditions === undefined ||
    original.evidence === undefined ||
    !completionBindingReady(original.binding)
  )
    return false;
  if (
    original.binding.generation !== current.binding.generation ||
    original.binding.conditionSetRevision !== current.binding.conditionSetRevision ||
    !authorization.conditionIds.includes(condition.id)
  )
    return false;
  const prior = original.conditions.find((entry) => entry.id === condition.id);
  if (
    prior?.source.kind !== condition.source.kind ||
    prior.source.id !== condition.source.id ||
    prior.source.revision !== condition.source.revision ||
    prior.owner.level !== condition.owner.level ||
    prior.owner.recordId !== condition.owner.recordId
  )
    return false;
  const now = new Map(
    (current.binding.deliveryDigests ?? []).map((entry) => [entry.recordId, entry.digest]),
  );
  if (
    (original.binding.deliveryDigests ?? []).some(
      (entry) => now.get(entry.recordId) !== entry.digest,
    )
  )
    return false;
  return assessCompletion({
    transition: original.transition,
    targetAttempt: original.targetAttempt,
    binding: original.binding,
    conditions: original.conditions,
    evidence: original.evidence,
    authorizations: [authorization],
    ...(original.settlements === undefined ? {} : { settlements: original.settlements }),
  }).eligible;
}

function settlementOf(
  accepted: AcceptedCompletion,
  current: CompletionAssessment,
  conditionId: string,
): CompletionSettlement {
  if ('legacyControl' in accepted)
    return {
      conditionId,
      sourceAssessmentDigest: null,
      authorization: null,
      legacyControl: accepted.legacyControl,
      originalEvidence: evidenceOf(current, conditionId),
    };
  return {
    conditionId,
    sourceAssessmentDigest: accepted.assessment.inputDigest,
    authorization: accepted.authorization,
    originalEvidence: evidenceOf(accepted.assessment, conditionId),
  };
}

function evidenceOf(assessment: CompletionAssessment, id: string): CompletionEvidence | null {
  const matching =
    assessment.evidence?.filter(
      (fact) => fact.conditionId === id && sameCompletionBinding(fact.binding, assessment.binding),
    ) ?? [];
  return matching.length === 1 ? (matching[0] ?? null) : null;
}
