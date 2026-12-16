// One pure transition decision. Adapters collect source facts; the workflow executes actions.
import type {
  CompletionAction,
  CompletionAssessment,
  CompletionAssessmentInput,
  CompletionAuthorization,
  CompletionBinding,
  CompletionCondition,
  CompletionEvidence,
} from '@rogo/api-schemas';

import { payloadDigest } from '../../../shared/core/domain/content-digest.js';

export function sameCompletionBinding(a: CompletionBinding, b: CompletionBinding): boolean {
  return payloadDigest(a) === payloadDigest(b);
}

export function completionBindingReady(binding: CompletionBinding): boolean {
  if (
    binding.generation === null ||
    binding.conditionSetRevision === null ||
    binding.deliveries.length === 0
  )
    return false;
  const digests = new Map(
    (binding.deliveryDigests ?? []).map((entry) => [entry.recordId, entry.digest]),
  );
  return binding.deliveries.every((ref) => digests.has(ref.recordId));
}

function authorized(
  grant: CompletionAuthorization,
  condition: CompletionCondition,
  input: CompletionAssessmentInput,
): boolean {
  if (
    input.targetAttempt === null ||
    input.binding.generation === null ||
    input.binding.conditionSetRevision === null
  )
    return false;
  if (grant.subjectDigest !== undefined) {
    if (grant.subjectDigest !== completionSubjectDigest(input)) return false;
  } else if (condition.requiresInputIdentity === true || !completionBindingReady(input.binding))
    return false;
  if (
    grant.transition !== input.transition ||
    grant.targetAttempt !== input.targetAttempt ||
    !grant.conditionIds.includes(condition.id) ||
    !sameCompletionBinding(grant.binding, input.binding)
  )
    return false;
  if (grant.kind === 'check_waiver') return condition.source.kind === 'obligation';
  return grant.kind === 'closer_acceptance'
    ? input.transition === 'close_phase'
    : input.transition === 'approve_delivery' || input.transition === 'approve_aggregate';
}

function holds(evidence: CompletionEvidence | null): boolean {
  return (
    evidence !== null && ['proved', 'not_applicable', 'not_yet_required'].includes(evidence.state)
  );
}

function evidenceOf(
  input: CompletionAssessmentInput,
  condition: CompletionCondition,
): CompletionEvidence | null {
  if (
    condition.requiresInputIdentity === true &&
    (input.targetAttempt === null || !completionBindingReady(input.binding))
  )
    return null;
  const matching = input.evidence.filter(
    (evidence) =>
      evidence.conditionId === condition.id &&
      sameCompletionBinding(evidence.binding, input.binding),
  );
  // Conflicting or absent receipts are unknown, never an arbitrary first/last success.
  return matching.length === 1 ? (matching[0] ?? null) : null;
}

export function assessCompletion(input: CompletionAssessmentInput): CompletionAssessment {
  const ids = input.conditions.map((condition) => condition.id);
  if (new Set(ids).size !== ids.length)
    throw new Error('Completion conditions must have unique ids');
  const unresolved: CompletionAction[] = [];
  const advisory: CompletionAction[] = [];
  const used = new Map<string, CompletionAuthorization>();
  for (const condition of input.conditions) {
    if (!condition.transitions.includes(input.transition)) continue;
    const evidence = evidenceOf(input, condition);
    if (holds(evidence)) continue;
    const grant = input.authorizations.find((candidate) => authorized(candidate, condition, input));
    if (grant !== undefined) {
      used.set(grant.id, grant);
      continue;
    }
    const unknown =
      evidence === null || evidence.state === 'unavailable' || evidence.state === 'waived';
    const action: CompletionAction = {
      reasonId: `${condition.source.kind}.${unknown ? 'evidence_unavailable' : 'condition_failed'}`,
      conditionId: condition.id,
      owner: condition.owner,
      permittedWork: condition.permittedWork,
      evidence,
    };
    const mandatory = condition.enforcement === 'mandatory' && condition.admission !== 'advisory';
    (mandatory && (!unknown || condition.unknown === 'block') ? unresolved : advisory).push(action);
  }
  return {
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding: input.binding,
    inputDigest: payloadDigest(input),
    subjectDigest: completionSubjectDigest(input),
    eligible: unresolved.length === 0,
    unresolved,
    advisory,
    authorizations: [...used.values()],
    conditions: input.conditions,
    evidence: input.evidence,
    ...(input.settlements === undefined ? {} : { settlements: input.settlements }),
  };
}

/** Consume prepared source facts at another boundary; historical summaries need revalidation. */
export function reassessCompletion(
  assessment: CompletionAssessment,
  input: Pick<CompletionAssessmentInput, 'transition' | 'targetAttempt'> & {
    authorizations?: CompletionAuthorization[];
  },
): CompletionAssessment | null {
  if (assessment.conditions === undefined || assessment.evidence === undefined) return null;
  return assessCompletion({
    ...input,
    binding: assessment.binding,
    conditions: assessment.conditions,
    evidence: assessment.evidence,
    authorizations: input.authorizations ?? [],
    ...(assessment.settlements === undefined ? {} : { settlements: assessment.settlements }),
  });
}

/** The facts accepted by a person, independent of authorizations subsequently attached to them. */
export function completionSubjectDigest(
  input: Pick<
    CompletionAssessmentInput,
    'transition' | 'targetAttempt' | 'binding' | 'conditions' | 'evidence' | 'settlements'
  >,
): string {
  return payloadDigest({
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding: input.binding,
    conditions: input.conditions,
    evidence: input.evidence,
    ...(input.settlements === undefined ? {} : { settlements: input.settlements }),
  });
}
