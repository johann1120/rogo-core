import type { CrViewMergeOrder } from '@rogo/api-schemas';
import { canonicalJson } from '../../../shared/core/domain/content-digest.js';
import { writeThroughStore } from '../cr-store-facts/write.js';
import { stationOfProgress } from '../pipeline/in-flight/place-facts.js';
import type { CrRead, ICrStore } from '../ports/CrStore.port.js';
import type {
  IMergeOrders,
  MergeOrderCandidate,
  MergeOrderNotice,
} from '../ports/MergeOrders.port.js';

export interface MergeOrderDeps {
  store: ICrStore;
  notify: (notice: MergeOrderNotice) => Promise<void>;
}

interface ReviewDecision {
  first: string | null;
  basis: NonNullable<CrViewMergeOrder['basis']>;
}

function atReview(read: CrRead): boolean {
  const state = read.view.progress?.state;
  return (
    state !== undefined &&
    (stationOfProgress(state) === 'final_review' ||
      (state.lifecycle.kind === 'terminal' && state.lifecycle.outcome === 'completed'))
  );
}

function arrivalOf(order: CrViewMergeOrder, read: CrRead): string | null {
  const visits = (read.view.reviewArrivals ?? [])
    .map((entry) => entry.at)
    .toSorted((x, y) => x.localeCompare(y));
  const sinceScore = visits.find((at) => at >= order.scoredAt);
  if (sinceScore !== undefined) return sinceScore;
  // If already awaiting review when its partner joins, that existing review goes first.
  return atReview(read) ? (visits.at(-1) ?? null) : null;
}

// Older in-flight CRs may predate arrival stamps. One already at review precedes a member still
// building. With two unrecorded arrivals the stable CR id breaks the tie, explicitly.
function unrecordedDecision(order: CrViewMergeOrder, left: CrRead, right: CrRead): ReviewDecision {
  const leftAt = atReview(left);
  const rightAt = atReview(right);
  if (leftAt && rightAt) return { first: order.leftChangeRequestId, basis: 'unrecorded_review' };
  if (leftAt === rightAt) return { first: null, basis: 'awaiting_review' };
  return {
    first: leftAt ? order.leftChangeRequestId : order.rightChangeRequestId,
    basis: 'first_review',
  };
}

// No start timestamp can stand in for reaching review. The store stamps each actual entry using
// the progress checkpoint's existing time. A pair compares visits since its score, including
// an already-waiting review when its new partner joins.
function reviewDecision(order: CrViewMergeOrder, left: CrRead, right: CrRead): ReviewDecision {
  if (order.firstChangeRequestId !== null)
    return { first: order.firstChangeRequestId, basis: order.basis ?? 'first_review' };
  const a = arrivalOf(order, left);
  const b = arrivalOf(order, right);
  if (a === null && b === null) return unrecordedDecision(order, left, right);
  if (a === null && atReview(left))
    return { first: order.leftChangeRequestId, basis: 'unrecorded_review' };
  if (b === null && atReview(right))
    return { first: order.rightChangeRequestId, basis: 'unrecorded_review' };
  if (a === null) return { first: order.rightChangeRequestId, basis: 'first_review' };
  if (b === null) return { first: order.leftChangeRequestId, basis: 'first_review' };
  // Equal checkpoint timestamps are simultaneous at the stored precision; the pair's stable id
  // breaks that tie, never a start time or a guess about which design was older.
  return {
    first: a <= b ? order.leftChangeRequestId : order.rightChangeRequestId,
    basis: a === b ? 'simultaneous_review' : 'first_review',
  };
}

// The pair's order as decided now from `prior`: the decision once made never changes.
function decidedOrder(
  prior: CrViewMergeOrder,
  left: CrRead,
  right: CrRead,
  at: Date,
): CrViewMergeOrder {
  if (prior.firstChangeRequestId !== null) return prior;
  const decision = reviewDecision(prior, left, right);
  if (decision.first === null) return prior;
  return {
    ...prior,
    firstChangeRequestId: decision.first,
    basis: decision.basis,
    decidedAt: at.toISOString(),
  };
}

function pending(pair: MergeOrderCandidate, at: string): CrViewMergeOrder {
  const ordered = pair.leftChangeRequestId < pair.rightChangeRequestId;
  return {
    ...pair,
    leftChangeRequestId: ordered ? pair.leftChangeRequestId : pair.rightChangeRequestId,
    leftRef: ordered ? pair.leftRef : pair.rightRef,
    rightChangeRequestId: ordered ? pair.rightChangeRequestId : pair.leftChangeRequestId,
    rightRef: ordered ? pair.rightRef : pair.leftRef,
    recordedAt: at,
    firstChangeRequestId: null,
    decidedAt: null,
    basis: 'awaiting_review',
  };
}

// The left member's order for the pair, decided against `right` when it is still pending.
function authorityChange(read: CrRead, observed: CrViewMergeOrder, right: CrRead, at: Date) {
  const saved = read.view.mergeOrders?.find((order) => order.pairKey === observed.pairKey);
  const next = decidedOrder(saved ?? observed, read, right, at);
  return saved !== undefined && canonicalJson(saved) === canonicalJson(next)
    ? null
    : {
        opId: `merge-order:${next.pairKey}:${next.firstChangeRequestId ?? 'pending'}`,
        change: { kind: 'mergeOrderRecorded' as const, order: next },
      };
}

// The right member's copy of the authority's order, unless it already holds it — or holds a
// decided order while the authority's is still pending.
function mirrorChange(read: CrRead, order: CrViewMergeOrder) {
  const prior = read.view.mergeOrders?.find((one) => one.pairKey === order.pairKey);
  return prior !== undefined &&
    (canonicalJson(prior) === canonicalJson(order) ||
      (prior.firstChangeRequestId !== null && order.firstChangeRequestId === null))
    ? null
    : {
        opId: `merge-order:${order.pairKey}:${order.firstChangeRequestId ?? 'pending'}`,
        change: { kind: 'mergeOrderRecorded' as const, order },
      };
}

export class MergeOrderService implements IMergeOrders {
  constructor(private readonly deps: MergeOrderDeps) {}

  async reconcile(input: Parameters<IMergeOrders['reconcile']>[0]): Promise<number> {
    const initial = await this.deps.store.readMany(input.changeRequestIds);
    const pairs = new Map<string, CrViewMergeOrder>();
    for (const read of initial.values())
      for (const order of read.view.mergeOrders ?? []) pairs.set(order.pairKey, order);
    for (const pair of input.pairs)
      if (!pairs.has(pair.pairKey)) pairs.set(pair.pairKey, pending(pair, input.at.toISOString()));
    let written = 0;
    for (const observed of pairs.values()) written += await this.reconcilePair(input, observed);
    return written;
  }

  // One pair: decide it on its left member, mirror it onto its right, notify both. Returns the
  // number of records written.
  private async reconcilePair(
    input: Parameters<IMergeOrders['reconcile']>[0],
    observed: CrViewMergeOrder,
  ): Promise<number> {
    const ids = [observed.leftChangeRequestId, observed.rightChangeRequestId];
    const both = await this.deps.store.readMany(ids);
    const left = both.get(observed.leftChangeRequestId);
    const right = both.get(observed.rightChangeRequestId);
    if (left === undefined || right === undefined) return 0;
    let written = 0;
    // One authority per pair. If the mirror was interrupted, the next pass copies the same
    // authority again; competing evaluations cannot choose opposing priorities.
    const authority = await writeThroughStore(
      this.deps.store,
      observed.leftChangeRequestId,
      (read) => authorityChange(read, observed, right, input.at),
    );
    if (authority.applied) written += 1;
    const order = authority.read?.view.mergeOrders?.find((one) => one.pairKey === observed.pairKey);
    if (order === undefined) return written;
    const mirror = await writeThroughStore(this.deps.store, order.rightChangeRequestId, (read) =>
      mirrorChange(read, order),
    );
    if (mirror.applied) written += 1;
    // Repeating these calls is intentional: the signal outbox's cause-key uniqueness repairs a
    // crash between persistence and either notification, without sending another notification.
    const latest = await this.deps.store.read(order.leftChangeRequestId);
    const current = latest?.view.mergeOrders?.find((one) => one.pairKey === order.pairKey) ?? order;
    for (const changeRequestId of ids)
      await this.deps.notify({
        customerId: input.customerId,
        changeRequestId,
        order: current,
        at: input.at,
      });
    return written;
  }
}
