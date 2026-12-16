// Final review's aggregate adapter (plan-review-on-the-shared-doer-reviewer-base 5.5): the final
// review is no reviewer of one doer delivery. It judges the change request as one thing — every
// phase's accepted developer delivery, each attested on its own list (`developer@phase-<n>`), and,
// from its second round, the developer's fix at change-request scope — over the whole CR's tree.
// `cr_reviewer` is in no level's `reviewers`; its contract declares the level it aggregates
// (`AggregatingReviewer.aggregates`, `adapter.ts`), and this module turns what its run was handed
// into the deliveries it judges:
//
//   phases     each phase's delivery by its EXACT id — the workflow hands every phase's accepted
//              delivery (`workflows/upstream.ts`), one per phase; never the phase's newest record;
//   fix        the change-request-scope delivery (no phase), by its id; absent on the first round —
//              no CR-scope delivery exists yet, so the round is owned by the phase deliveries alone
//              (first-round ownership); once there is one, it is the delivery under review
//              (`ReviewProtocolGateContext.reviewed`), as a phase gate's latest is;
//   tree       the whole CR's tree identity: the tree the reviewer is dispatched on, taken with the
//              one delivery-only exclusion set (`delivered-tree.ts` `treeUnderReviewOf`), which its
//              verdict names (`reviewed.tree`).
//
// The refs at the aggregated level never stand in `UpstreamReads.deliveries`: a level doer's
// unscoped prior output is not the fix's whole record, so the per-phase attestations the final
// review makes — each phase's list under its own key — stay exactly as they were.
//
// Which contract aggregates is read off the registered contracts, never named here.

import type { UpstreamRef } from '@rogo/api-schemas';

import {
  completionTreeStalenessOf,
  type ReviewStaleness,
  type TreeUnderReview,
} from '../doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { UpstreamAggregate, UpstreamDelivery } from '../domain/prior-output.js';
import { listStructuredContracts } from '../structured-contract/registry.js';
import { UpstreamRefusedError, upstreamDeliveryOf } from './exact-design-delivery.js';

/**
 * The level an activity's registered reviewer contract aggregates (`AggregatingReviewer.aggregates`);
 * undefined for any other activity, or an unknown one.
 */
export function aggregatedLevelOf(activityType: string | undefined): string | undefined {
  if (activityType === undefined) return undefined;
  for (const contract of listStructuredContracts()) {
    if (
      contract.activityType !== activityType &&
      !(contract.alsoServes ?? []).includes(activityType)
    )
      continue;
    const adapter = contract.reviewProtocol;
    if (adapter?.side === 'reviewer' && adapter.aggregates !== undefined) return adapter.aggregates;
  }
  return undefined;
}

/**
 * The aggregate `refs` name at `level`, each read by id off the current run's `records`, ownership
 * checked as every upstream read is (`upstreamDeliveryOf`); null when no ref names the level.
 * Throws `UpstreamRefusedError` naming the record when two refs name one phase, two name the
 * change-request scope, or two name deliveries of different doers.
 */
export function aggregateUpstreamOf(
  level: string,
  refs: readonly UpstreamRef[],
  records: readonly ActivityRecordRow[],
  changeRequestId: string,
): UpstreamAggregate | null {
  const named = refs.filter((ref) => ref.level === level);
  if (named.length === 0) return null;
  let producer: string | undefined;
  const phases: (UpstreamDelivery & { phaseId: string })[] = [];
  let fix: UpstreamDelivery | null = null;
  for (const ref of named) {
    const record = upstreamDeliveryOf(ref, records, changeRequestId);
    if (producer !== undefined && record.activityType !== producer)
      throw new UpstreamRefusedError(
        `upstream ${level} aggregate names ${producer} and ${record.activityType} deliveries (record ${ref.recordId})`,
      );
    producer = record.activityType;
    const delivery = { recordId: record.id, output: record.outputData ?? {} };
    const phaseId = record.phaseId ?? null;
    if (phaseId === null) {
      if (fix !== null)
        throw new UpstreamRefusedError(
          `upstream ${level} aggregate names two change-request-scope deliveries (record ${ref.recordId})`,
        );
      fix = delivery;
      continue;
    }
    if (phases.some((entry) => entry.phaseId === phaseId))
      throw new UpstreamRefusedError(
        `upstream ${level} aggregate names two deliveries of phase ${phaseId} (record ${ref.recordId})`,
      );
    phases.push({ ...delivery, phaseId });
  }
  if (producer === undefined) return null;
  return { level, producer, phases, fix };
}

/**
 * Whether an aggregate's first-round verdict — on the phase deliveries alone, no change-request-
 * scope delivery yet (`judged` none) — is still on the delivery under review: stale when one has
 * arrived since its dispatch (`underReview`, the gate's latest delivery of its producer, read again
 * at the verdict). Pure.
 */
export function aggregateStalenessOf(
  aggregate: UpstreamAggregate | undefined,
  underReview: { readonly recordId: string; readonly activityType: string } | null,
  trees?: { captured: TreeUnderReview; current: TreeUnderReview },
): ReviewStaleness {
  if (underReview === null) {
    if (trees?.captured == null || 'unreadable' in trees.captured) return { status: 'current' };
    return completionTreeStalenessOf(
      trees.captured.tree,
      trees.captured.exclusion,
      trees.current,
      'the aggregate dispatch',
    );
  }
  const phases =
    aggregate === undefined
      ? 'every phase'
      : `every phase (${aggregate.phases.map((entry) => entry.recordId).join(', ')})`;
  return {
    status: 'stale',
    message:
      `stale review: the verdict judged the deliveries of ${phases} with no change-request-scope ` +
      `delivery, but the delivery under review is ${underReview.activityType} record ${underReview.recordId}`,
  };
}
