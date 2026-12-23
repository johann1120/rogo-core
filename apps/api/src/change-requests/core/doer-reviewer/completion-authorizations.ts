// Acceptance is a control fact, never proof and never a submission-check waiver.
import type { CompletionAssessment, CompletionAuthorization } from '@rogo/api-schemas';
import { completionAuthorizationSchema } from '@rogo/api-schemas';

import type { VerificationDrift } from '../domain/check-fingerprint.js';
import { completionBindingReady, completionSubjectDigest } from './completion-assessment.js';
import { readDelivery, readDoerDelivery } from './delivery.js';

export class CompletionAuthorizationStaleError extends Error {
  constructor(
    readonly reason = 'The completion inputs changed before this acceptance',
    readonly drift?: VerificationDrift,
  ) {
    super('The completion inputs changed before this acceptance');
    this.name = 'CompletionAuthorizationStaleError';
  }
}

/** Legacy records keep their existing control path without acquiring a fabricated grant. */
export function authorizationForAssessment(input: {
  id: string;
  actor: string;
  reason: string;
  kind: 'gate_override' | 'closer_acceptance';
  generation: number;
  recordId: string;
  assessment: CompletionAssessment;
}): CompletionAuthorization | null {
  const assessment = input.assessment;
  if (
    assessment.binding.generation === null ||
    assessment.binding.conditionSetRevision === null ||
    assessment.targetAttempt === null
  )
    return null;
  if (!completionBindingReady(assessment.binding) && assessment.subjectDigest === undefined)
    return null;
  if (
    assessment.conditions !== undefined &&
    assessment.evidence !== undefined &&
    assessment.subjectDigest !==
      completionSubjectDigest({
        ...assessment,
        conditions: assessment.conditions,
        evidence: assessment.evidence,
      })
  )
    throw new CompletionAuthorizationStaleError();
  if (
    assessment.binding.generation !== input.generation ||
    assessment.targetAttempt !== input.recordId
  )
    throw new CompletionAuthorizationStaleError();
  if (assessment.unresolved.length === 0) return null;
  const closer = input.kind === 'closer_acceptance';
  if (
    closer
      ? assessment.transition !== 'close_phase'
      : !['approve_delivery', 'approve_aggregate'].includes(assessment.transition)
  )
    return null;
  return {
    id: input.id,
    actor: input.actor,
    reason: input.reason,
    kind: input.kind,
    transition: assessment.transition,
    targetAttempt: assessment.targetAttempt,
    conditionIds: assessment.unresolved.map((action) => action.conditionId),
    binding: assessment.binding,
    ...(assessment.subjectDigest === undefined ? {} : { subjectDigest: assessment.subjectDigest }),
  };
}

/** Evidence is immutable and referenced by the existing override control; it grants no new scope. */
export function completionAuthorizationsIn(payload: unknown): CompletionAuthorization[] {
  if (payload === null || typeof payload !== 'object') return [];
  const raw = Object.getOwnPropertyDescriptor(payload, 'completionAuthorizations')
    ?.value as unknown;
  if (raw === undefined) return [];
  const parsed = completionAuthorizationSchema.array().safeParse(raw);
  if (!parsed.success) throw new Error('The saved completion authorizations are unreadable');
  return parsed.data;
}

interface AuthorizationRecord {
  readonly id: string;
  readonly outputData: unknown;
}

/** A control selects explicit current receipts, never the newest entry in an assessment history. */
export function authorizationsForRecords(input: {
  id: string;
  actor: string;
  reason: string;
  kind: 'gate_override' | 'closer_acceptance';
  generation: number;
  targets: readonly AuthorizationRecord[];
  records: readonly AuthorizationRecord[];
}): CompletionAuthorization[] {
  const result: CompletionAuthorization[] = [];
  for (const record of input.targets) {
    const part = readDelivery(record.outputData).completion;
    if (part === null) throw new CompletionAuthorizationStaleError();
    const selected = new Set([
      part?.current ?? part?.handoff?.assessment.inputDigest,
      ...(part?.sourceAssessments ?? []).map((pointer) => pointer.inputDigest),
    ]);
    for (const assessment of part?.assessments ?? []) {
      if (!selected.has(assessment.inputDigest)) continue;
      assertBoundDeliveries(assessment, input.records);
      const grant = authorizationForAssessment({
        ...input,
        id: `${input.id}:${assessment.inputDigest}`,
        recordId: record.id,
        assessment,
      });
      if (grant !== null) result.push(grant);
    }
  }
  return result;
}

function assertBoundDeliveries(
  assessment: CompletionAssessment,
  records: readonly AuthorizationRecord[],
): void {
  const current = new Map(records.map((record) => [record.id, record]));
  for (const expected of assessment.binding.deliveryDigests ?? []) {
    const record = current.get(expected.recordId);
    if (
      record === undefined ||
      readDoerDelivery(record.outputData).delivered.payloadDigest !== expected.digest
    )
      throw new CompletionAuthorizationStaleError();
  }
}
