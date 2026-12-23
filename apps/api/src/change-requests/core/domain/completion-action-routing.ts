// Pure routing of prepared remedies. Existing parks and controls own every recovery action.
import {
  type CompletionRoute,
  completionEvidenceSchema,
  type FailedEntryRecord,
  readCompletionSourceReceipt,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { VerificationDrift } from './check-fingerprint.js';
import type { StepParkOutcome } from './step-park-outcome.js';

export const COMPLETION_REASON_ROUTING_PATCH = 'completion-reason-routing';

export interface VerificationRefresh {
  tree: string;
  declared: string;
  deliveryRecordId: string | null;
  deliveryDigests?: { recordId: string; digest: string }[];
  checkRecordId: string;
  drift: VerificationDrift;
}

export function supersededVerification(
  entry: FailedEntryRecord,
  refresh: VerificationRefresh | undefined,
): boolean {
  if (entry.source !== 'verifier' || refresh === undefined) return false;
  const action = entry.completion?.action;
  return (
    action?.owner.capability === 'environment_recovery' &&
    action.owner.recordId === refresh.checkRecordId &&
    action.verificationDrift?.before === refresh.drift.before
  );
}

export function verificationRefreshOf(
  check: { activityRecordId: string | null; outputData: Record<string, unknown> | null },
  rejected: readonly FailedEntryRecord[],
  producer: string | null | undefined,
): VerificationRefresh | null {
  const { activityRecordId, outputData } = check;
  if (activityRecordId === null || outputData === null) return null;
  const direct = completionEvidenceSchema.shape.verificationDrift.safeParse(
    outputData['verificationDrift'],
  );
  if (!direct.success) return null;
  const actions = rejected.flatMap((entry) =>
    entry.source === 'verifier' && entry.completion !== undefined ? [entry.completion.action] : [],
  );
  const drift = direct.data ?? actions.find((a) => a.verificationDrift)?.verificationDrift;
  if (
    drift === undefined ||
    (drift.kind !== 'environment' && drift.kind !== 'policy') ||
    !drift.after ||
    !drift.before ||
    drift.before === drift.after ||
    drift.before !== outputData['inputFingerprint'] ||
    drift.fields.length === 0 ||
    actions.some(
      (action) =>
        action.owner.capability === 'environment_recovery' &&
        (action.owner.recordId !== activityRecordId ||
          action.verificationDrift?.before !== drift.before ||
          action.verificationDrift.after !== drift.after ||
          action.verificationDrift.kind !== drift.kind),
    )
  )
    return null;
  const parts = outputData['inputFingerprintParts'];
  if (
    !isRecord(parts) ||
    typeof parts['tree'] !== 'string' ||
    !parts['tree'] ||
    typeof parts['declared'] !== 'string'
  )
    return null;
  const receipt = readCompletionSourceReceipt(outputData, 'verification');
  if (receipt.outcome === 'unreadable' || receipt.outcome === 'external') return null;
  let deliveryRecordId = producer ?? null;
  if (receipt.outcome === 'saved') {
    const { binding, targetAttempt, conditions } = receipt.assessment;
    if (
      targetAttempt !== activityRecordId ||
      binding.verificationFingerprint !== drift.before ||
      binding.tree !== parts['tree']
    )
      return null;
    const level = conditions?.find((condition) => condition.source.kind === 'verification')?.owner
      .level;
    const owners = binding.deliveries.filter((ref) => ref.level === level);
    const bound = owners.length === 1 ? owners[0]?.recordId : undefined;
    if (bound !== undefined && producer != null && producer !== bound) return null;
    deliveryRecordId = bound ?? deliveryRecordId;
  }
  return {
    tree: parts['tree'],
    declared: parts['declared'],
    deliveryRecordId,
    ...(receipt.outcome === 'saved' &&
      receipt.assessment.binding.deliveryDigests !== undefined && {
        deliveryDigests: receipt.assessment.binding.deliveryDigests,
      }),
    checkRecordId: activityRecordId,
    drift,
  };
}

export function usesVerificationReceipt(output: Record<string, unknown> | null): boolean {
  return readCompletionSourceReceipt(output, 'verification').outcome !== 'absent';
}

const ROUTES: Record<CompletionRoute, StepParkOutcome> = {
  repair_here: { kind: 'failure', reason: 'unknown' },
  scoped_revise: { kind: 'failure', reason: 'unknown' },
  design_correction: { kind: 'failure', reason: 'design_correction' },
  person_correction: { kind: 'failure', reason: 'design_correction' },
  environment_recovery: { kind: 'failure', reason: 'environment' },
  final_fix_design_change: { kind: 'failure', reason: 'design_correction' },
  person_acceptance: { kind: 'failure', reason: 'unknown' },
};

/** Only an actual rejected review offers the gate's existing override control. */
export function completionRoutePark(
  route: CompletionRoute,
  origin: 'attempt' | 'review_rejection' = 'attempt',
): StepParkOutcome {
  if (route === 'person_acceptance' && origin === 'review_rejection')
    return { kind: 'review_verdict', reason: 'rejected' };
  // eslint-disable-next-line security/detect-object-injection -- a closed CompletionRoute key
  return { ...ROUTES[route] };
}

// The park reason's fixed tail per route. Recorded park reasons carry these exact words, so they
// are never reworded here; `completion-reason-text.ts` reads them back for people.
export const COMPLETION_RECOVERY: Readonly<Record<CompletionRoute, string>> = {
  repair_here: 'Repair only the authorized work.',
  scoped_revise: 'Revise only the authorized work.',
  design_correction: 'Correct the accepted upstream design, then redo the affected work.',
  person_correction: 'Resolve this condition through its owning flow, then redo the affected work.',
  environment_recovery: 'Repair the environment or finish diagnosis, then resume this step.',
  final_fix_design_change:
    'Correct the accepted design, then redo the affected work; this fix has not been applied.',
  person_acceptance: 'Accept this exact blocked work through the gate override, or redo it.',
};

export interface CompletionGateHandoff {
  readonly parkOutcome: StepParkOutcome;
  readonly reason: string;
  readonly assessmentDigest: string;
  readonly assessmentDigests: readonly string[];
  readonly conditionIds: readonly string[];
  readonly mayUseDesignCorrection: boolean;
}

/** A non-repairable reason parks before another producer turn; the saved failed list stays whole. */
export function completionGateHandoffOf(
  entries: readonly FailedEntryRecord[],
): CompletionGateHandoff | null {
  const typed = entries.flatMap((entry) =>
    entry.source === 'verifier' && entry.completion !== undefined
      ? [{ entry, completion: entry.completion }]
      : [],
  );
  const waiting = typed.filter(
    ({ completion }) =>
      !['repair_here', 'scoped_revise'].includes(completion.action.owner.capability),
  );
  const primary =
    waiting.find(
      ({ completion }) => completion.action.owner.capability === 'environment_recovery',
    ) ??
    waiting.find(({ completion }) => completion.action.owner.capability !== 'person_acceptance') ??
    waiting[0];
  if (primary === undefined) return null;
  const route = primary.completion.action.owner.capability;
  return {
    parkOutcome: completionRoutePark(route, 'review_rejection'),
    reason: typed
      .map(({ entry, completion }) => {
        const capability = completion.action.owner.capability;
        // eslint-disable-next-line security/detect-object-injection -- a closed CompletionRoute key
        return `${entry.output} ${COMPLETION_RECOVERY[capability]}`;
      })
      .join('; '),
    assessmentDigest: primary.completion.assessmentDigest,
    assessmentDigests: [...new Set(typed.map(({ completion }) => completion.assessmentDigest))],
    conditionIds: typed.map(({ completion }) => completion.action.conditionId),
    mayUseDesignCorrection: waiting.every(
      ({ completion }) =>
        completion.action.owner.capability === 'design_correction' &&
        entries.some(
          (entry) =>
            entry.source === 'reviewer' &&
            entry.ledgerDigest !== null &&
            entry.deliveryRecordId !== null &&
            entry.deliveryRecordId === completion.action.owner.recordId,
        ),
    ),
  };
}
