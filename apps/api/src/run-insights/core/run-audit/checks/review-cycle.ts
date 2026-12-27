// The review cycle of one run (verified-review-cycle 0.5): its gates, each gate's review rounds,
// and what each round's blocking findings were made of — what the `audit@10` checks
// (`gates.rounds`, `findings.origin`, `fixes.bad`, `verdicts.flipped`, `findings.escaped`) read.
// Pure: the record view, and the contracts' reading of a delivery handed in
// (`ReviewProtocolReads`).
//
// A gate is a step id under which a review delivered: the step key `<gateStepId>--<type>/cycle-<n>`
// (`gateKeyOf`), a review being a run whose output attests (`upstreamConformance`, as the
// obligation ledger reads it). Never a panel member's run — its consolidator's stands for the
// panel (`foldedRuns`) — and only runs whose submit was accepted. The gate's producer is the doer
// it reviews: a type its reviews attest that delivered under the gate's step (a revise), else the
// attested type that delivered last before the gate's first review. Its key, `<producer>@<step>`
// (`detailed_design@default-cr-5`), is what the per-gate numbers are keyed by; `unknown@<step>`
// when its reviews attest no producer.
//
// A gate's deliveries are its producer's opening delivery (its latest before the gate's first
// review, wherever it ran) and every delivery of the producer and of a review under the gate's
// step, in the order they were decided. They are counted into rounds as the review protocol counts
// them (`review-protocol/deliveries.ts` `roundsOf`): a doer delivery opens the next round, a
// verdict belongs to the open one. Only the rounds a review delivered in are counted — a
// verify-only round (the reviews skipped because verification failed) is folded into the next —
// so round `n` is the gate's n-th review round, and "the revise before it" is every change from
// the delivery the round before judged to the one this round judges.

import { type FindingHistoryRow, furtherLocatorsOf, readDeliveryRunPart } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import type { ReviewProtocolReads } from '../ports/ReviewProtocolReads.port.js';
import {
  foldedRuns,
  type LandedAttestation,
  type ObligationEntry,
  obligationKey,
  obligationLedger,
} from './obligation-ledger.js';
import {
  type Answer,
  obligationAttestationsOf,
  type ReviewFinding,
  reviewFindingsOf,
} from './obligation-reads.js';
import {
  type ActivityRun,
  allowed,
  childrenOf,
  decidedAt,
  instantOf,
  isReviewerRecord,
  stampedAttestationsOf,
  textOf,
} from './reads.js';
import { gateKeyOf } from './review-reads.js';

export interface ReviewRound {
  // The gate's n-th review round, 1-based.
  round: number;
  // The doer delivery the round's reviews judged: the latest before them; null when the gate's
  // opening delivery is not in the record.
  doer: ActivityRun | null;
  // The reviews that delivered in it, in the order they were decided.
  reviews: ActivityRun[];
}

export interface ReviewGate {
  stepId: string;
  producer: string | null;
  key: string;
  rounds: ReviewRound[];
  // The producer's deliveries after its opening one: every revise, a verify-only one included.
  revises: number;
}

export interface ReviewGateTurns extends ReviewGate {
  reviewerRevisions: number;
  retries: number;
}

type ProducersOf = (reviews: readonly ActivityRun[]) => Set<string>;

function rankOf(run: ActivityRun): number {
  return instantOf(decidedAt(run.last)) ?? Number.NEGATIVE_INFINITY;
}

function byDecision(a: ActivityRun, b: ActivityRun): number {
  return rankOf(a) - rankOf(b) || a.activityRecordId.localeCompare(b.activityRecordId);
}

function startOf(run: ActivityRun): number {
  return instantOf(run.last.startedAt) ?? rankOf(run);
}

function isReviewerRevision(run: ActivityRun): boolean {
  const turn = run.last.inputData?.['flowTurn'];
  return isRecord(turn) && turn['role'] === 'publish';
}

function turnProducers(reviews: readonly ActivityRun[]): Set<string> {
  return new Set(
    reviews.flatMap((run) => {
      const turn = run.last.inputData?.['flowTurn'];
      const producer = isRecord(turn) ? turn['producer'] : undefined;
      return typeof producer === 'string' ? [producer] : [];
    }),
  );
}

function attestedOrReviewed(reviews: readonly ActivityRun[]): Set<string> {
  const attested = attestedProducers(reviews);
  return attested.size > 0 ? attested : turnProducers(reviews);
}

function isReview(run: ActivityRun): boolean {
  return isReviewerRecord(run.last);
}

// The producer types a gate's reviews attest. A change-request-scope review names a phase's
// producer by its prior-output key (`developer@phase-1`): its activity type is what precedes `@`.
function attestedProducers(reviews: readonly ActivityRun[]): Set<string> {
  return new Set(
    reviews.flatMap((run) =>
      (obligationAttestationsOf(run.last) ?? []).map((row) => row.producer.split('@')[0] ?? ''),
    ),
  );
}

// The latest delivery of `type` outside the gate's step decided by `before`.
function latestBefore(
  runs: readonly ActivityRun[],
  type: string,
  inStep: ReadonlySet<ActivityRun>,
  before: number,
): ActivityRun | null {
  return (
    runs
      .filter((run) => run.activityType === type && !inStep.has(run) && rankOf(run) <= before)
      .toSorted(byDecision)
      .at(-1) ?? null
  );
}

function producerOf(
  runs: readonly ActivityRun[],
  inStep: readonly ActivityRun[],
  reviews: readonly ActivityRun[],
  producersOf: ProducersOf,
): string | null {
  const attested = producersOf(reviews);
  const revising = inStep.find((run) => !isReview(run) && attested.has(run.activityType));
  if (revising !== undefined) return revising.activityType;
  const firstReview = Math.min(...reviews.map((run) => startOf(run)));
  const step = new Set(inStep);
  const candidates = [...attested].flatMap((type) => {
    const run = latestBefore(runs, type, step, firstReview);
    return run === null ? [] : [run];
  });
  return candidates.toSorted(byDecision).at(-1)?.activityType ?? null;
}

function roundsOf(deliveries: readonly ActivityRun[], producer: string | null): ReviewRound[] {
  const rounds: ReviewRound[] = [];
  let doer: ActivityRun | null = null;
  let open: ReviewRound | null = null;
  for (const run of deliveries) {
    if (!isReview(run)) {
      if (run.activityType === producer) {
        doer = run;
        open = null;
      }
      continue;
    }
    if (open === null) {
      open = { round: rounds.length + 1, doer, reviews: [] };
      rounds.push(open);
    }
    open.reviews.push(run);
  }
  return rounds;
}

function firstReviewOf(gate: ReviewGate): number {
  return Math.min(...gate.rounds.flatMap((round) => round.reviews.map((run) => rankOf(run))));
}

/** The run's review gates, in the order their first review was decided. */
export function reviewGatesOf(view: RecordView): ReviewGate[] {
  return gateTurnsOf(view, attestedProducers).map(({ stepId, producer, key, rounds, revises }) => ({
    stepId,
    producer,
    key,
    rounds,
    revises,
  }));
}

export function reviewGateTurnsOf(view: RecordView): ReviewGateTurns[] {
  return gateTurnsOf(view, attestedOrReviewed);
}

function gateTurnsOf(view: RecordView, producersOf: ProducersOf): ReviewGateTurns[] {
  const runs = foldedRuns(view).filter((run) => allowed(run.last));
  const byStep = new Map<string, ActivityRun[]>();
  for (const run of runs) {
    const gate = gateKeyOf(run.last.stepKey, run.activityType);
    if (gate === null) continue;
    byStep.set(gate.stepId, [...(byStep.get(gate.stepId) ?? []), run]);
  }
  const gates = [...byStep].flatMap(([stepId, inStep]): ReviewGateTurns[] => {
    const reviews = inStep.filter((run) => isReview(run));
    if (reviews.length === 0) return [];
    const producer = producerOf(runs, inStep, reviews, producersOf);
    const doers = inStep.filter((run) => !isReview(run) && run.activityType === producer);
    const firstAt = Math.min(...inStep.map((run) => startOf(run)));
    const opening =
      producer === null ? null : latestBefore(runs, producer, new Set(inStep), firstAt);
    const deliveries = [...(opening === null ? [] : [opening]), ...doers, ...reviews].toSorted(
      byDecision,
    );
    const firstDoer = deliveries.find((run) => !isReview(run));
    const revises = deliveries.filter((run) => !isReview(run) && run !== firstDoer);
    return [
      {
        stepId,
        producer,
        key: `${producer ?? 'unknown'}@${stepId}`,
        rounds: roundsOf(deliveries, producer),
        revises: revises.length,
        reviewerRevisions: revises.filter((run) => isReviewerRevision(run)).length,
        retries: deliveries.reduce((sum, run) => sum + run.attempts.length - 1, 0),
      },
    ];
  });
  return gates.toSorted(
    (a, b) => firstReviewOf(a) - firstReviewOf(b) || a.key.localeCompare(b.key),
  );
}

// ── findings and their origin ─────────────────────────────────────────────

// Where a round-≥2 blocking finding came from:
//   repeat          the round before disputed the obligation it names (an attestation `disputed`,
//                   or a blocking finding naming it) — the same concern again, whatever changed
//   fix_introduced  else: its anchor names a part the revise before it changed
//   missed          else: on work the revise left alone, or anchored nowhere — there to find before
//   unknown         the contracts could not say what changed or what the anchor names
// `repeat` comes first: a dispute the doer tried and failed to fix is that dispute again, not a
// new one its fix made.
export const FINDING_ORIGINS = ['repeat', 'fix_introduced', 'missed', 'unknown'] as const;
export type FindingOrigin = (typeof FINDING_ORIGINS)[number];

export interface RoundFinding {
  history?: FindingHistoryRow;
  review: ActivityRun;
  finding: ReviewFinding;
  // Null in round 1: its findings are the gate's first, from no revise.
  origin: FindingOrigin | null;
}

export interface CycleRound extends ReviewRound {
  findings: RoundFinding[];
  // What the revise before it changed (`[]`: nothing, or round 1); null when the contracts could
  // not say.
  changed: string[] | null;
}

export interface CycleGate extends Omit<ReviewGate, 'rounds'> {
  rounds: CycleRound[];
}

function blockingFindingsOf(round: ReviewRound): { review: ActivityRun; finding: ReviewFinding }[] {
  return round.reviews.flatMap((review) =>
    reviewFindingsOf(review.last)
      .filter((finding) => finding.blocking)
      .map((finding) => ({ review, finding })),
  );
}

// The obligations a round disputed: by an attestation, or by a blocking finding naming one.
function disputedIn(round: ReviewRound): Set<string> {
  const ids = new Set<string>();
  for (const review of round.reviews) {
    for (const row of obligationAttestationsOf(review.last) ?? []) {
      if (row.assessment === 'disputed') ids.add(row.key);
    }
  }
  for (const { finding } of blockingFindingsOf(round)) {
    if (finding.obligationId !== null) ids.add(finding.obligationId);
  }
  return ids;
}

function changedIn(
  previous: ReviewRound,
  round: ReviewRound,
  reads: ReviewProtocolReads,
): string[] | null {
  if (round.doer === previous.doer) return [];
  const before = previous.doer?.last.outputData ?? null;
  const after = round.doer?.last.outputData ?? null;
  if (before === null || after === null) return null;
  return reads.changedParts(before, after);
}

function originOf(
  entry: { review: ActivityRun; finding: ReviewFinding },
  round: ReviewRound,
  changed: string[] | null,
  disputedBefore: ReadonlySet<string>,
  reads: ReviewProtocolReads,
): FindingOrigin {
  const { review, finding } = entry;
  if (finding.obligationId !== null && disputedBefore.has(finding.obligationId)) return 'repeat';
  if (changed === null) return 'unknown';
  if (changed.length === 0) return 'missed';
  const output = review.last.outputData;
  const anchors = output === null ? null : reads.findingAnchorsOf(output);
  if (anchors === null) return 'unknown';
  const anchor = anchors.get(finding.id) ?? null;
  if (anchor === null || anchor.trim() === '') return 'missed';
  const reviewed = round.doer?.last.outputData ?? null;
  const hit = reviewed === null ? null : reads.partsChangedAt(anchor, reviewed, changed);
  if (hit === null) return 'unknown';
  return hit.length > 0 ? 'fix_introduced' : 'missed';
}

function projectedFindings(view: RecordView, reads: ReviewProtocolReads) {
  const accepted = foldedRuns(view)
    .filter((run) => allowed(run.last))
    .toSorted(byDecision);
  const rows = reads.findingHistoryOf(
    accepted.map((run) => ({
      id: run.activityRecordId,
      activityType: run.activityType,
      inputData: run.last.inputData,
      outputData: run.last.outputData,
    })),
  );
  const byRecord = new Map<string, FindingHistoryRow[]>();
  for (const row of rows) byRecord.set(row.recordId, [...(byRecord.get(row.recordId) ?? []), row]);
  return byRecord;
}

function explicitOrigin(row: FindingHistoryRow): FindingOrigin {
  if (row.predecessor !== undefined) return 'repeat';
  if (row.relevance?.missedOriginal !== undefined) return 'missed';
  if (row.relevance?.sinceReview !== undefined) return 'fix_introduced';
  return 'unknown';
}

function findingsIn(
  round: ReviewRound,
  history: ReadonlyMap<string, FindingHistoryRow[]>,
): Omit<RoundFinding, 'origin'>[] {
  return round.reviews.flatMap((review): Omit<RoundFinding, 'origin'>[] => {
    if (readDeliveryRunPart(review.last.outputData).findingProtocol !== 2)
      return blockingFindingsOf({ ...round, reviews: [review] });
    return (history.get(review.activityRecordId) ?? []).map((row) => ({
      review,
      history: row,
      finding: {
        id: row.findingId,
        weight: 'blocking',
        blocking: true,
        obligationId: row.obligationId,
        text: row.problem,
        file: row.files?.at(0) ?? null,
      },
    }));
  });
}

/** The run's gates with every round's blocking findings, each round-≥2 one classified. */
export function reviewCycleOf(view: RecordView, reads: ReviewProtocolReads): CycleGate[] {
  const history = projectedFindings(view, reads);
  return reviewGatesOf(view).map((gate) => ({
    ...gate,
    rounds: gate.rounds.map((round, index): CycleRound => {
      const previous = index === 0 ? undefined : gate.rounds.at(index - 1);
      const found = findingsIn(round, history);
      if (previous === undefined) {
        return { ...round, changed: [], findings: found.map((f) => ({ ...f, origin: null })) };
      }
      const changed = changedIn(previous, round, reads);
      const disputedBefore = disputedIn(previous);
      return {
        ...round,
        changed,
        findings: found.map((f) => ({
          ...f,
          origin: f.history
            ? explicitOrigin(f.history)
            : originOf(f, round, changed, disputedBefore, reads),
        })),
      };
    }),
  }));
}

// ── assessments across rounds and gates ───────────────────────────────────

// Where a review sits: its gate and round.
export interface Position {
  gate: string;
  round: number;
}

/** Each review's gate and round, by its activity record. */
export function positionsOf(gates: readonly ReviewGate[]): Map<string, Position> {
  const out = new Map<string, Position>();
  for (const gate of gates) {
    for (const round of gate.rounds) {
      for (const review of round.reviews) {
        out.set(review.activityRecordId, { gate: gate.key, round: round.round });
      }
    }
  }
  return out;
}

// One confirm or dispute of an obligation, where its review sat, and the producer record (and
// answer) it landed on.
export interface Assessment {
  landed: LandedAttestation;
  entry: ObligationEntry;
  assessment: 'confirmed' | 'disputed';
  position: Position;
}

// One obligation of one producer chain, with every confirm and dispute of it by a review in a
// gate, over every record of the chain, in the order they were decided.
export interface AssessedObligation {
  producer: string;
  obligationId: string;
  assessments: Assessment[];
}

/** Every obligation a gate's review confirmed or disputed, by producer chain. */
export function assessedObligationsOf(
  view: RecordView,
  positions: ReadonlyMap<string, Position>,
  exact = false,
): AssessedObligation[] {
  const groups = new Map<string, AssessedObligation>();
  for (const entry of obligationLedger(view, exact).entries) {
    const key = obligationKey(entry, exact);
    const group = groups.get(key) ?? {
      producer: entry.producer.run.activityType,
      obligationId: entry.obligation.id,
      assessments: [],
    };
    for (const landed of entry.attestations) {
      if (landed.row.carriedFrom) continue;
      const { assessment } = landed.row;
      const position = positions.get(landed.by.activityRecordId);
      if (position === undefined) continue;
      if (assessment !== 'confirmed' && assessment !== 'disputed') continue;
      group.assessments.push({ landed, entry, assessment, position });
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.assessments.length > 0)
    .map((group) => ({
      ...group,
      assessments: group.assessments.toSorted(
        (a, b) =>
          a.landed.at - b.landed.at ||
          a.landed.by.activityRecordId.localeCompare(b.landed.by.activityRecordId),
      ),
    }));
}

export function samePosition(a: Position, b: Position): boolean {
  return a.gate === b.gate && a.round === b.round;
}

// What an answer's digest hashes (`answerDigest`): its status, its locator and its further
// locators. Two answers with the same facets have the same digest.
function facetsOf(answer: Answer | null): string {
  if (answer === null) return 'null';
  const locator = answer.locator ?? '';
  const further = furtherLocatorsOf({ locator, locators: answer.locators });
  return JSON.stringify([answer.status, locator, further]);
}

/** Whether two assessments were made on the same answer: one record, or an unchanged digest. */
export function sameAnswer(a: Assessment, b: Assessment): boolean {
  if (a.entry.producer === b.entry.producer) return true;
  return facetsOf(a.entry.answer) === facetsOf(b.entry.answer);
}

// The cited files an attestation row was stamped with at attest time (`citedFiles`, a confirm
// under `review-and-ship.recheckScope: failed`), path → digest; null when the row carries none.
function citedFilesOf(
  attempt: AttemptView,
  producer: string,
  obligationId: string,
): Map<string, string | null> | null {
  const row = (stampedAttestationsOf(attempt) ?? []).find(
    (candidate) =>
      textOf(candidate, 'activityType') === producer &&
      textOf(candidate, 'obligationId') === obligationId,
  );
  if (row === undefined || !Array.isArray(row['citedFiles'])) return null;
  return new Map(
    childrenOf(row, 'citedFiles').flatMap((file) => {
      const path = textOf(file, 'path');
      return path === null ? [] : [[path, textOf(file, 'digest')] as const];
    }),
  );
}

/**
 * Whether the files two assessments rest on are unchanged: `same` when both rows carry the stamp
 * and every file has the digest it had, `changed` when both carry it and one moved (or could not
 * be read), `unknown` when either carries none — a dispute is never stamped.
 */
export function citedFilesBetween(
  a: Assessment,
  b: Assessment,
  producer: string,
  obligationId: string,
): 'same' | 'changed' | 'unknown' {
  const before = citedFilesOf(a.landed.by, producer, obligationId);
  const after = citedFilesOf(b.landed.by, producer, obligationId);
  if (before === null || after === null) return 'unknown';
  if (before.size !== after.size) return 'changed';
  for (const [path, digest] of before) {
    if (digest === null || after.get(path) !== digest) return 'changed';
  }
  return 'same';
}
