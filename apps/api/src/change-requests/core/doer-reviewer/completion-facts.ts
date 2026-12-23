// Prepared domain facts, kept apart from the pure transition decision and its renderers.
import type {
  CompletionAssessment,
  CompletionAssessmentInput,
  CompletionBinding,
  CompletionCondition,
  CompletionEvidence,
  SubmittedStep,
  UpstreamRef,
} from '@rogo/api-schemas';
import type { UpstreamReads } from '../domain/prior-output.js';
import type { VerificationInterpretation } from '../domain/verification-policy.js';
import type { VerificationCheck, VerificationResult } from '../ports/VerificationRunner.port.js';
import { assessCompletion, completionBindingReady } from './completion-assessment.js';
import { readDoerDelivery } from './delivery.js';

/** Unknown provenance remains explicit. It cannot inherit a person authorization. */
export function completionBindingOf(
  input: Pick<CompletionBinding, 'conditionSetRevision'> & Partial<CompletionBinding>,
): CompletionBinding {
  const binding: CompletionBinding = {
    generation: null,
    deliveries: [],
    deliveryDigests: [],
    planRevision: null,
    tree: null,
    treeExclusion: null,
    verificationProfile: null,
    verificationFingerprint: null,
    settings: null,
    commands: [],
    environment: null,
    ...input,
  };
  const refs = new Set(binding.deliveries.map((ref) => ref.recordId));
  return {
    ...binding,
    deliveryDigests: (binding.deliveryDigests ?? []).filter((entry) => refs.has(entry.recordId)),
  };
}

/** Saved producer fingerprints, never a later parser's reconstruction of a legacy delivery. */
export function completionDeliveryDigests(
  reads: UpstreamReads | undefined,
): NonNullable<CompletionBinding['deliveryDigests']> {
  if (reads === undefined) return [];
  const sources = [
    ...(reads.deliveriesById?.values() ?? []),
    ...reads.deliveries.values(),
    ...(reads.aggregate?.phases ?? []),
    ...(reads.aggregate?.fix == null ? [] : [reads.aggregate.fix]),
    ...(reads.acceptedPhases?.phases ?? []),
  ];
  const digests = new Map<string, string>();
  for (const source of sources) {
    const digest = readDoerDelivery(source.output).delivered.payloadDigest;
    if (digest !== null) digests.set(source.recordId, digest);
  }
  return [...digests].map(([recordId, digest]) => ({ recordId, digest }));
}

/** Only inputs of the selected delivery/aggregate, including each source's recorded ancestors. */
export function completionSourceReferences(
  reads: UpstreamReads | undefined,
  input: { readonly reviewed?: UpstreamRef; readonly aggregate?: boolean },
): UpstreamRef[] {
  if (reads === undefined) return [];
  const sources =
    input.aggregate === true && reads.aggregate !== undefined
      ? [
          ...reads.aggregate.phases,
          ...(reads.aggregate.fix === null ? [] : [reads.aggregate.fix]),
        ].map((source) => ({ ...source, level: reads.aggregate?.level ?? '' }))
      : [...reads.deliveries.values()]
          .filter((source) => source.recordId === input.reviewed?.recordId)
          .map((source) => ({ ...source, level: input.reviewed?.level ?? '' }));
  const refs = new Map<string, UpstreamRef>();
  for (const source of sources) {
    for (const ref of [
      ...readDoerDelivery(source.output).upstream,
      { level: source.level, recordId: source.recordId },
    ])
      refs.set(ref.recordId, ref);
  }
  return [...refs.values()];
}

export interface PlanStepCompletionInput {
  readonly requireBinding?: boolean;
  readonly transition: CompletionAssessmentInput['transition'];
  readonly targetAttempt: string | null;
  readonly binding: CompletionBinding;
  readonly level: string;
  readonly recordId: string | null;
  readonly sourceRevision: string;
  readonly steps: readonly SubmittedStep[];
  // Only authoritative plan/correction facts may supply these. A reported file is not a grant.
  readonly permittedWork: readonly string[];
}

export function planStepCompletion(input: PlanStepCompletionInput): CompletionAssessment {
  const conditions: CompletionCondition[] = input.steps.map((step) => ({
    id: `plan.step:${step.step}@${input.recordId ?? input.sourceRevision}`,
    source: { kind: 'plan', id: step.step, revision: input.sourceRevision },
    owner: {
      level: input.level,
      recordId: input.recordId,
      capability: input.permittedWork.length > 0 ? 'scoped_revise' : 'person_correction',
    },
    transitions: ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    proof: 'final_status',
    enforcement: 'mandatory',
    admission: 'existing',
    unknown: 'block',
    permittedWork: [...input.permittedWork],
    ...(input.requireBinding === true && { requiresInputIdentity: true }),
  }));
  const evidence: CompletionEvidence[] = input.steps.map((step) => ({
    conditionId: `plan.step:${step.step}@${input.recordId ?? input.sourceRevision}`,
    sourceRecordId: input.recordId,
    receiptId: null,
    state: step.status === 'done' ? 'proved' : 'failed',
    attribution: 'none',
    reason: step.note ?? step.status,
    binding: input.binding,
  }));
  if (input.requireBinding === true && input.steps.length === 0) {
    const id = `plan.source@${input.recordId ?? input.sourceRevision}`;
    conditions.push({
      id,
      source: { kind: 'plan', id: 'accepted_delivery', revision: input.sourceRevision },
      owner: { level: input.level, recordId: input.recordId, capability: 'person_correction' },
      transitions: ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate'],
      proof: 'inspection',
      enforcement: 'mandatory',
      admission: 'existing',
      unknown: 'block',
      permittedWork: [],
      requiresInputIdentity: true,
    });
    evidence.push({
      conditionId: id,
      sourceRecordId: input.recordId,
      receiptId: null,
      state: completionBindingReady(input.binding) ? 'proved' : 'unavailable',
      attribution: 'none',
      reason: 'The referenced phase explicitly owes no steps',
      binding: input.binding,
    });
  }
  return assessCompletion({
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding: input.binding,
    conditions,
    evidence,
    authorizations: [],
  });
}

export interface VerificationCompletionInput {
  readonly requireBinding?: boolean;
  readonly transition: CompletionAssessmentInput['transition'];
  readonly targetAttempt: string | null;
  readonly binding: CompletionBinding;
  readonly level: string;
  readonly recordId: string | null;
  readonly interpretation: VerificationInterpretation;
  readonly result: VerificationResult;
  readonly permittedWork: readonly string[];
}

/** The verification policy owns attribution. This adapter only links its facts to conditions. */
export function verificationCompletion(input: VerificationCompletionInput): CompletionAssessment {
  const checks = input.result.checks.length > 0 ? input.result.checks : [null];
  const facts = checks.map((check, index) => verificationCommandFacts(input, check, index));
  return assessCompletion({
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding: input.binding,
    conditions: facts.map((fact) => fact.condition),
    evidence: facts.map((fact) => fact.evidence),
    authorizations: [],
  });
}

function verificationCommandFacts(
  input: VerificationCompletionInput,
  check: VerificationCheck | null,
  index: number,
): { condition: CompletionCondition; evidence: CompletionEvidence } {
  const finding =
    check === null
      ? input.interpretation.findings[0]
      : input.interpretation.findings.find((entry) => entry.check === check);
  const id = `verification.command:${String(index)}@${input.recordId ?? input.binding.verificationFingerprint ?? 'unbound'}`;
  const repairable = finding?.action === 'repair_here';
  const repairRoute = input.permittedWork.length > 0 ? 'repair_here' : 'person_correction';
  const condition: CompletionCondition = {
    id,
    source: {
      kind: 'verification',
      id: check?.command ?? 'execution',
      revision: input.binding.verificationFingerprint ?? 'unbound',
    },
    owner: {
      level: input.level,
      recordId: input.recordId,
      capability: repairable ? repairRoute : 'environment_recovery',
    },
    transitions: ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    proof: 'execution',
    enforcement: 'mandatory',
    admission: 'existing',
    unknown: 'block',
    permittedWork: repairable ? [...input.permittedWork] : [],
    ...(input.requireBinding === true && { requiresInputIdentity: true }),
  };
  let state: CompletionEvidence['state'] = check === null ? 'not_applicable' : 'proved';
  let attribution: CompletionEvidence['attribution'] = 'none';
  let reason = check?.command ?? input.result.skipped ?? 'execution';
  if (finding !== undefined) {
    state = finding.kind === 'not_run' ? 'unavailable' : 'failed';
    attribution = finding.kind === 'not_run' ? 'unknown' : finding.kind;
    reason = `${finding.reasonId}: ${finding.reason}`;
  }
  if (
    input.requireBinding === true &&
    check !== null &&
    input.result.inputFingerprint === undefined
  ) {
    state = 'unavailable';
    reason = 'The execution receipt has no captured input fingerprint';
  }
  return {
    condition,
    evidence: {
      conditionId: id,
      sourceRecordId: input.recordId,
      receiptId: input.binding.verificationFingerprint,
      ...(input.result.verificationDrift && { verificationDrift: input.result.verificationDrift }),
      state,
      attribution,
      reason,
      binding: input.binding,
    },
  };
}
