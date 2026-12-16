// Pure routing of prepared remedies. Existing parks and controls own every recovery action.
import type { CompletionRoute, FailedEntryRecord } from '@rogo/api-schemas';
import type { StepParkOutcome } from './step-park-outcome.js';

export const COMPLETION_REASON_ROUTING_PATCH = 'completion-reason-routing';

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
