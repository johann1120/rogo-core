import { findingHistoryOf } from '../review-protocol/finding-history.js';
// The change request page's checkpoints (verified-review-cycle 5.9): each cycling gate's doer
// deliveries as the review protocol reads them (`gateDeliveriesOf` → `checkpointsOf`), each with
// its diff from the one before (`checkpointDiff`), what its round's reviewers raised on it, and
// where every concern of the round before stands — keyed by concern (`concernKeyOfEntry`), never
// by the words a reviewer used. The snapshot serves them (`CrSnapshot.gateCheckpoints`); the page
// only draws them.
//
// Which findings a checkpoint closed — THE SEAM (5.5):
//   1. the reviewer's own answer: a review of round N+1 carries one row per concern of its round-N
//      verdict, `payload.closedRows: [{ id: <concern key>, status: 'closed' | 'not_closed',
//      evidence: string[], note? }]` (`reviewerClosedRowsOf`, through the protocol's own reader
//      `closedRowsIn` and matcher `owedRowFor`). Its word is the answer
//      (`source: 'reviewer'`);
//   2. else derived (`source: 'derived'`): a concern raised again in round N+1 is not closed; one
//      not raised again, whose obligation a reviewer of round N+1 attested, is closed; one nobody
//      of round N+1 raised or attested is `unchecked`. A round with no review yet is `pending`.
//
// The concerns of a round are its reviewers' stamped failed entries (`outputData.failedList`,
// source `reviewer`, each with its resolved target — `structured-contract/obligations.ts`): the
// disputes the doer was sent back to fix. Verifier and person entries name no obligation and have
// no concern key; the rounds view shows those its own way.
//
// PURE but for the warn line an adapter that throws on a stored payload leaves: the records, the
// frozen definitions and the contract lookup are handed in.

import { truncate } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import { readReviewerVerdict } from '../doer-reviewer/delivery.js';
import type { GatePosition } from '../gate-history/gate.js';
import type { AdaptedDelivery, ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import type { Checkpoint, PartChange, PartState } from '../review-protocol/checkpoint.js';
import { checkpointDiff, checkpointsOf } from '../review-protocol/checkpoint.js';
import type { OwedClosedRow } from '../review-protocol/closed-rows.js';
import { closedRowsIn, owedRowFor } from '../review-protocol/closed-rows.js';
import { concernKeyOfEntry } from '../review-protocol/concern-key.js';
import type { GateRecord, ProtocolContractLookup } from '../review-protocol/deliveries.js';
import { gateDeliveriesOf, protocolPositionOf, roundsOf } from '../review-protocol/deliveries.js';
import type { FailedEntry } from '../review-protocol/failed-list.js';
import type { DefinitionSnapshot } from './definition-snapshot.js';
import type {
  GateCheckpoints,
  SnapshotCheckpoint,
  SnapshotCheckpointDiff,
  SnapshotCheckpointFinding,
  SnapshotFindingClosure,
  SnapshotPartChange,
  SnapshotPartState,
} from './snapshot.js';

// A part's text is cut here: a changed part shows before and after, and a design section can be
// long. The cut is noted (`… [N more]`) and flagged.
export const CHECKPOINT_PART_TEXT_MAX = 6000;

export type CheckpointRecord = GateRecord & { runId?: string | null };

export interface GateCheckpointsInput {
  records: readonly CheckpointRecord[];
  // The definitions the change request runs on; undefined reads the code's (a draft).
  definition?: DefinitionSnapshot | null;
  lookup: ProtocolContractLookup<ReviewProtocolAdapter<unknown, unknown>>;
}

/** Every cycling gate's checkpoints, per run, in the order the gates first delivered. */
export function gateCheckpointsOf(input: GateCheckpointsInput): GateCheckpoints[] {
  const out: GateCheckpoints[] = [];
  for (const [runId, records] of byRun(input.records)) {
    for (const position of gatesOf(records, input.definition)) {
      const gate = gateOf(runId, records, position, input.lookup);
      if (gate !== null) out.push(gate);
    }
  }
  return out;
}

// ── one gate ─────────────────────────────────────────────────────────────────

function gateOf(
  runId: string | null,
  records: readonly CheckpointRecord[],
  position: GatePosition,
  lookup: GateCheckpointsInput['lookup'],
): GateCheckpoints | null {
  try {
    const deliveries = gateDeliveriesOf(records, position, lookup, null);
    const checkpoints = checkpointsOf(deliveries);
    if (checkpoints.length === 0) return null;
    const rounds = roundsOf(deliveries.map((delivery) => delivery.entry));
    const reviewsOf = (round: number): AdaptedDelivery[] =>
      deliveries.filter(
        (delivery, at) => delivery.entry.side === 'reviewer' && rounds.at(at) === round,
      );
    const findingHistory = findingHistoryOf(deliveries.map((delivery) => delivery.record));
    const history = new Map(findingHistory.map((row) => [row.id, row]));
    const shown: SnapshotCheckpoint[] = [];
    for (const [index, checkpoint] of checkpoints.entries()) {
      const before = index === 0 ? null : (checkpoints.at(index - 1) ?? null);
      shown.push(
        snapshotCheckpointOf(checkpoint, before, history, reviewsOf(checkpoint.round), (round) =>
          reviewsOf(round),
        ),
      );
    }
    const reconciliation = shown.flatMap((item) => item.reconciliation ?? []);
    const first = deliveries.find((delivery) => delivery.entry.side === 'doer');
    return {
      runId,
      gateStepId: position.gateStepId,
      phaseId: first?.record.phaseId ?? null,
      producer: position.producer,
      checkpoints: shown,
      ...(findingHistory.length > 0 && { findingHistory }),
      ...(reconciliation.length > 0 && { reconciliation }),
    };
  } catch (error) {
    getLogger().warn(
      { err: error, gateStepId: position.gateStepId, runId },
      'cr_snapshot.checkpoints.unread',
    );
    return null;
  }
}

function snapshotCheckpointOf(
  checkpoint: Checkpoint,
  before: Checkpoint | null,
  history: ReadonlyMap<string, ReturnType<typeof findingHistoryOf>[number]>,
  reviews: readonly AdaptedDelivery[],
  reviewsOf: (round: number) => AdaptedDelivery[],
): SnapshotCheckpoint {
  const reconciliation = reviews
    .filter((review) => missingRemedies(review))
    .map((review) => review.record.id);
  const beforeReviews = before === null ? [] : reviewsOf(before.round);
  const earlier = before === null ? [] : concernsOf(beforeReviews, null);
  const raised = concernsOf(
    reviews,
    before === null ? null : new Set(earlier.map((finding) => finding.key)),
  );
  return {
    ...(reconciliation.length > 0 && { reconciliation }),
    round: checkpoint.round,
    recordId: checkpoint.recordId,
    producer: checkpoint.activityType,
    payloadDigest: checkpoint.payloadDigest,
    wholePayload: checkpoint.wholePayload,
    parts: checkpoint.parts.map(({ part, digest }) => ({ part, digest })),
    changedClaims: checkpoint.changedClaims,
    reviewRecordIds: reviews.map((review) => review.record.id),
    ledger: checkpoint.ledger.map(({ producer, obligationId, standing }) => ({
      producer,
      obligationId,
      standing,
    })),
    diff: before === null ? null : diffOf(before, checkpoint),
    findingsRead: [...reviews, ...beforeReviews].every(
      (review) =>
        // Stamped: a list, an empty one included (the reader tells an absent list apart).
        review.record.outputData !== null &&
        readReviewerVerdict(review.record.outputData).failedList !== null,
    ),
    raised,
    previous: earlier.map((finding) => closureOf(finding, checkpoint, reviews, raised, history)),
  };
}

// ── the diff ─────────────────────────────────────────────────────────────────

function diffOf(before: Checkpoint, after: Checkpoint): SnapshotCheckpointDiff {
  const diff = checkpointDiff(before, after);
  return {
    fromRecordId: diff.from.recordId,
    fromRound: diff.from.round,
    added: diff.added.map((one) => partChangeOf(one)),
    changed: diff.changed.map((one) => partChangeOf(one)),
    removed: diff.removed.map((one) => partChangeOf(one)),
    unchanged: diff.unchanged,
    claims: diff.claims,
  };
}

function partChangeOf(change: PartChange): SnapshotPartChange {
  return { part: change.part, before: stateOf(change.before), after: stateOf(change.after) };
}

function stateOf(state: PartState | null): SnapshotPartState | null {
  if (state === null) return null;
  const full = textOf(state.value);
  const text = truncate(full, CHECKPOINT_PART_TEXT_MAX, { noting: true });
  return { digest: state.digest, text, truncated: text !== full };
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value, null, 2);
}

// ── concerns ─────────────────────────────────────────────────────────────────

type ReviewerEntry = Extract<FailedEntry, { source: 'reviewer' }>;

// The concerns a round's reviewers raised, one per concern key in the order first raised, each
// with every reviewer that raised it. `isNew` against the round before's keys (null: there is no
// round before, and every concern is new).
function concernsOf(
  reviews: readonly AdaptedDelivery[],
  earlierKeys: ReadonlySet<string> | null,
): SnapshotCheckpointFinding[] {
  const byKey = new Map<string, SnapshotCheckpointFinding>();
  for (const review of reviews) {
    for (const entry of reviewerEntriesOf(review)) {
      const key = concernKeyOfEntry(entry);
      if (key === null) continue;
      const known = byKey.get(key);
      if (known === undefined) byKey.set(key, findingOf(key, entry, review, earlierKeys));
      else raisedAgain(known, entry.reviewer, review.record.id);
    }
  }
  return [...byKey.values()];
}

function findingOf(
  key: string,
  entry: ReviewerEntry,
  review: AdaptedDelivery,
  earlierKeys: ReadonlySet<string> | null,
): SnapshotCheckpointFinding {
  const findings = review.entry.side === 'reviewer' ? review.entry.findings : [];
  const finding = findings.find((one) => one.id === entry.findingId);
  return {
    key,
    ...(entry.origin !== undefined && { originId: entry.origin.id }),
    producer: entry.producer,
    obligationId: entry.obligationId,
    target: entry.target ?? entry.file ?? null,
    reviewers: [entry.reviewer],
    reviewRecordIds: [review.record.id],
    findingId: entry.findingId,
    text: finding?.text ?? null,
    reason: entry.reason,
    toHold: entry.toHold,
    anchor: entry.anchor,
    isNew: earlierKeys?.has(entry.origin?.predecessor ?? key) !== true,
  };
}

// Another reviewer of the round raised the same concern: it is one concern, raised by both.
function raisedAgain(known: SnapshotCheckpointFinding, reviewer: string, recordId: string): void {
  if (!known.reviewers.includes(reviewer)) known.reviewers.push(reviewer);
  if (!known.reviewRecordIds.includes(recordId)) known.reviewRecordIds.push(recordId);
}

function reviewerEntriesOf(review: AdaptedDelivery): ReviewerEntry[] {
  // The verdict's stamped failed list (its `failedList` part), the reviewer-sourced entries.
  const output = review.record.outputData;
  const stamped: readonly unknown[] =
    output === null ? [] : (readReviewerVerdict(output).failedList ?? []);
  return stamped.filter(
    (entry): entry is ReviewerEntry =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { source?: unknown }).source === 'reviewer',
  );
}

// Where one concern of the round before stands at `checkpoint`: the reviewer's row, else derived.
function closureOf(
  finding: SnapshotCheckpointFinding,
  checkpoint: Checkpoint,
  reviews: readonly AdaptedDelivery[],
  raised: readonly SnapshotCheckpointFinding[],
  history: ReadonlyMap<string, ReturnType<typeof findingHistoryOf>[number]>,
): SnapshotFindingClosure {
  const none = { evidence: [], note: null, answeredBy: null };
  if (reviews.length === 0) return { finding, status: 'pending', source: null, ...none };
  if (finding.originId !== undefined) {
    const row = history.get(finding.originId);
    if (!row?.decision || !reviews.some((review) => review.record.id === row.decisionRecordId))
      return { finding, status: 'unchecked', source: null, ...none };
    return {
      finding,
      status: row.decision.status,
      source: 'reviewer',
      evidence: row.decision.evidence,
      note: row.decision.note ?? null,
      answeredBy: row.reviewer,
    };
  }
  for (const review of reviews) {
    const row = reviewerClosedRowsOf(review.record.outputData).find((one) =>
      rowNames(one, finding),
    );
    if (row === undefined) continue;
    return {
      finding,
      status: row.status,
      source: 'reviewer',
      evidence: row.evidence,
      note: row.note,
      answeredBy: review.record.activityType,
    };
  }
  if (raised.some((one) => one.key === finding.key)) {
    return { finding, status: 'not_closed', source: 'derived', ...none };
  }
  const attested = checkpoint.ledger.some(
    (row) => row.producer === finding.producer && row.obligationId === finding.obligationId,
  );
  return { finding, status: attested ? 'closed' : 'unchecked', source: 'derived', ...none };
}

// ── the reviewer's closed rows (5.5) ─────────────────────────────────────────

export interface ReviewerClosedRow {
  // The concern key of the reviewer's own earlier failed entry (`concernKeyOfEntry`), as written —
  // the key itself or its readable form (`closed-rows.ts`, `owedRowFor`).
  id: string;
  status: 'accepted_dispute' | 'closed' | 'not_closed';
  evidence: string[];
  note: string | null;
}

/**
 * A reviewer record's 5.5 rows off its stored payload (`payload.closedRows`), through the review
 * protocol's own reader (`closedRowsIn`): a row that does not read is left out, and a record from
 * before 5.5 reads as none.
 */
export function reviewerClosedRowsOf(
  outputData: Readonly<Record<string, unknown>> | null,
): ReviewerClosedRow[] {
  const payload =
    outputData === null ? undefined : readReviewerVerdict(outputData).read.payloads.stored;
  return closedRowsIn(payload).map((row) => ({
    id: row.id,
    status: row.status,
    evidence: [...row.evidence],
    note: row.note !== undefined && row.note.trim() !== '' ? row.note : null,
  }));
}

// Whether a row names this concern — by the one matcher the rule uses (`owedRowFor`): the key, or
// its readable form.
function rowNames(row: ReviewerClosedRow, finding: SnapshotCheckpointFinding): boolean {
  const owed: OwedClosedRow = {
    id: finding.key,
    entryId: '',
    producer: finding.producer,
    obligationId: finding.obligationId,
    target: finding.target,
    toHold: finding.toHold,
    reason: finding.reason,
    anchor: finding.anchor,
    raisedBy: { recordId: finding.reviewRecordIds.at(0) ?? '', round: 0 },
  };
  return owedRowFor(row.id, [owed]) !== undefined;
}

// ── grouping ─────────────────────────────────────────────────────────────────

function byRun(records: readonly CheckpointRecord[]): Map<string | null, CheckpointRecord[]> {
  const out = new Map<string | null, CheckpointRecord[]>();
  for (const record of records) {
    const runId = record.runId ?? null;
    const list = out.get(runId) ?? [];
    list.push(record);
    out.set(runId, list);
  }
  return out;
}

// The gates the records sit in, each once, in the order first seen: read off each record's step
// key, as a run of the protocol reads its own (`protocolPositionOf`).
function gatesOf(
  records: readonly CheckpointRecord[],
  definition: DefinitionSnapshot | null | undefined,
): GatePosition[] {
  const seen = new Map<string, GatePosition>();
  for (const record of records) {
    const stepKey = record.inputData?.['stepKey'];
    if (typeof stepKey !== 'string') continue;
    const position = protocolPositionOf(stepKey, record.activityType, definition);
    if (position === null || seen.has(position.gateStepId)) continue;
    seen.set(position.gateStepId, position);
  }
  return [...seen.values()];
}

function missingRemedies(review: AdaptedDelivery) {
  if (review.entry.side !== 'reviewer') return false;
  const entries = reviewerEntriesOf(review);
  return review.entry.findings.some(
    (finding) => finding.blocking && !entries.some((item) => item.findingId === finding.id),
  );
}
