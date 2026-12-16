// Whether what a change request left behind may go (box-disk-maintenance 5.9):
// the one rule the leftover reaper applies, kept pure so it is tested alone.
//
// A CR is eligible when:
//   - it completed: `completed`, at once;
//   - it failed or was cancelled longer ago than the grace period: `failed`
//     or `cancelled`, with the time it ended (`failedAt` / `cancelledAt`, the
//     terminal checkpoint's `lifecycle.at`) STRICTLY older than
//     `failedGraceDays` days — at exactly the grace period it is still kept.
//     A cancelled CR keeps its worktree and branch for the same grace as a
//     failed one, so either can be redone (_plans/one-redo-always-available.md,
//     1.5). A grace of 0 turns the rule off: no failed or cancelled CR is
//     eligible. One whose end time is unknown is never eligible;
//   - it was force-killed: the row still says an active status, but Temporal
//     reports its workflow closed (terminated, or gone) — only while the
//     reconcile setting is on. Its workflow state is asked only then
//     (`wantsWorkflowState`); `unknown` is never closed.
// `draft` is never eligible: nothing ran, and a draft may already hold its
// branch and worktree (a start that failed after cutting it).
//
// Eligibility says only that the CR is over. Every removal still proves its
// own ownership first (labels, lock reason, local work) in the reaper.

import { CR_ACTIVE_STATUSES } from '@rogo/api-schemas';

import type { CleanupCr, CrWorkflowState } from '../ports/CrCleanupReader.port.js';

export const DAY_MS = 86_400_000;

export interface EligibilityPolicy {
  readonly now: Date;
  // 0 disables the failed- and cancelled-CR rule.
  readonly failedGraceDays: number;
  readonly reconcileForceKilled: boolean;
}

export type EligibleReason =
  | 'ended'
  | 'failed_past_grace'
  | 'cancelled_past_grace'
  | 'force_killed';
export type IneligibleReason =
  | 'draft'
  | 'failed_within_grace'
  | 'failed_rule_off'
  | 'failure_time_unknown'
  | 'cancelled_within_grace'
  | 'cancelled_rule_off'
  | 'cancel_time_unknown'
  | 'active'
  | 'workflow_open'
  | 'workflow_unknown';

export type Eligibility =
  | { readonly eligible: true; readonly reason: EligibleReason }
  | { readonly eligible: false; readonly reason: IneligibleReason };

type Facts = Pick<CleanupCr, 'status' | 'failedAt' | 'cancelledAt'>;

// Whether the rule needs Temporal's word on this CR's workflow: an active CR,
// with the reconcile on. Nothing else asks Temporal.
export function wantsWorkflowState(cr: Facts, policy: EligibilityPolicy): boolean {
  return policy.reconcileForceKilled && CR_ACTIVE_STATUSES.has(cr.status);
}

// `workflow` is what `workflowState` answered, or null when it was not asked.
export function eligibility(
  cr: Facts,
  policy: EligibilityPolicy,
  workflow: CrWorkflowState | null,
): Eligibility {
  if (cr.status === 'completed') return { eligible: true, reason: 'ended' };
  if (cr.status === 'failed') return graceEligibility(FAILED, cr.failedAt, policy);
  if (cr.status === 'cancelled') return graceEligibility(CANCELLED, cr.cancelledAt, policy);
  if (cr.status === 'draft') return { eligible: false, reason: 'draft' };
  if (!wantsWorkflowState(cr, policy)) return { eligible: false, reason: 'active' };
  if (workflow === 'closed') return { eligible: true, reason: 'force_killed' };
  if (workflow === 'open') return { eligible: false, reason: 'workflow_open' };
  return { eligible: false, reason: 'workflow_unknown' };
}

// The reasons one kept-for-grace outcome answers with.
interface GraceReasons {
  readonly past: EligibleReason;
  readonly within: IneligibleReason;
  readonly off: IneligibleReason;
  readonly unknown: IneligibleReason;
}

const FAILED: GraceReasons = {
  past: 'failed_past_grace',
  within: 'failed_within_grace',
  off: 'failed_rule_off',
  unknown: 'failure_time_unknown',
};

const CANCELLED: GraceReasons = {
  past: 'cancelled_past_grace',
  within: 'cancelled_within_grace',
  off: 'cancelled_rule_off',
  unknown: 'cancel_time_unknown',
};

function graceEligibility(
  reasons: GraceReasons,
  endedAt: Date | null,
  policy: EligibilityPolicy,
): Eligibility {
  if (policy.failedGraceDays <= 0) return { eligible: false, reason: reasons.off };
  if (endedAt === null) return { eligible: false, reason: reasons.unknown };
  const age = policy.now.getTime() - endedAt.getTime();
  return age > policy.failedGraceDays * DAY_MS
    ? { eligible: true, reason: reasons.past }
    : { eligible: false, reason: reasons.within };
}
