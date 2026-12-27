// The obligation ledger of one run (design-review-convergence 7.9): the per-document ledger
// (`document-ledger.ts`) at obligation granularity. Per producer record — a doer whose allowed
// last attempt answered a list — every obligation on the list it stamped, its answer, every
// attestation of it by a later review, and where it stood when the run sealed. Pure.
//
// What it folds is what `audit@2` on folds: never a panel member's run — a member's attestation is
// one input to its consolidator, whose record stands for the panel. An attestation lands on the
// latest record of its producer's type that had started when the review decided, as before; it is
// keyed by its obligation id, or by its document on a record from before the ledger (a producer
// without a list is read as one obligation per answered document, `obligation-reads.ts`).
//
// A producer's records of one type in one phase are a chain (a send-back makes the next record);
// the latest is its final record, the one the run sealed with. An obligation's standing on a
// record: `disputed` when some review type's latest attestation disputes it, `confirmed` when one
// confirms it, `not_owed` for a guideline, `unattested` when a review attested this record and
// none attested the obligation, `not_reviewed` when no review attested the record at all.

import { reviewedDeliveryFor } from '@rogo/api-schemas';
import { isPanelMember } from '../../../../change-requests/core/domain/activity-panel.js';
import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import {
  type Answer,
  answersOf,
  answerTo,
  assessmentRowsOf,
  attestedLedgersOf,
  type DoerList,
  doerListOf,
  isOwed,
  type ListedObligation,
  type ObligationAttestation,
  proofOf,
} from './obligation-reads.js';
import {
  type ActivityRun,
  activityRuns,
  allowed,
  decidedAt,
  instantOf,
  lastDelivery,
} from './reads.js';

export type Standing = 'confirmed' | 'disputed' | 'unattested' | 'not_reviewed' | 'not_owed';

export interface LandedAttestation {
  by: AttemptView;
  at: number;
  row: ObligationAttestation;
}

export interface ProducerRecord {
  run: ActivityRun;
  // `<activityType>\n<phaseId>`: the records a send-back chains.
  chain: string;
  list: DoerList;
  // The latest record of its chain.
  final: boolean;
  // The reviews whose attestations, attested lists or undelivered claims land on this record.
  reviewers: ActivityRun[];
  // A pre-ledger claim a later review was not delivered, by document.
  notDeliveredTo: Map<string, AttemptView>;
}

export interface ObligationEntry {
  producer: ProducerRecord;
  obligation: ListedObligation;
  answer: Answer | null;
  // The attestations of it landing on this record, in decision order.
  attestations: LandedAttestation[];
  standing: Standing;
  // The review types whose latest attestation disputes it.
  disputedBy: string[];
  // Disputes of it on every record of the chain.
  disputes: number;
  // Disputed somewhere on the chain, and not disputed where it stands.
  resolved: boolean;
  reopened?: boolean;
  proof?: ReturnType<typeof proofOf>;
}

export interface LedgerMismatch {
  reviewer: ActivityRun;
  producer: string;
  // What the reviewer attested.
  attested: string;
  // The list's digest on the record the attestation lands on; null when it stamped none.
  stamped: string | null;
  producerRun: ActivityRun | null;
}

export interface ObligationLedger {
  producers: ProducerRecord[];
  entries: ObligationEntry[];
  // Every review of the runs folded: an allowed last attempt whose output attests.
  reviewers: ActivityRun[];
  mismatches: LedgerMismatch[];
}

function chainOf(run: ActivityRun): string {
  return `${run.activityType}\n${run.last.phaseId ?? ''}`;
}

// The latest record of the producer's type that had started by `at` (`document-ledger.ts`'s
// `no_members` rule): a member's record is never it, so `runs` holds none.
export function producerAt(
  runs: readonly ActivityRun[],
  activityType: string,
  at: number,
): ActivityRun | null {
  let found: ActivityRun | null = null;
  let foundStart = Number.NEGATIVE_INFINITY;
  for (const run of runs) {
    if (run.activityType !== activityType) continue;
    const start = instantOf(run.last.startedAt);
    if (start !== null && start > at) continue;
    const rank = start ?? Number.NEGATIVE_INFINITY;
    if (found === null || rank >= foundStart) {
      found = run;
      foundStart = rank;
    }
  }
  return found;
}

type ProducerLookup = (activityType: string) => ActivityRun | null;

export function producersForReview(
  runs: readonly ActivityRun[],
  reviewer: AttemptView,
  at: number | null,
  exact: boolean,
): ProducerLookup {
  const linked = new Map<string, ActivityRun | null>();
  function lookup(activityType: string): ActivityRun | null {
    const ref = exact ? reviewedDeliveryFor(reviewer.inputData, activityType) : undefined;
    if (ref === undefined) return at === null ? null : producerAt(runs, activityType, at);
    if (ref === null) return null;
    const run = runs.find((candidate) => candidate.activityRecordId === ref.recordId);
    const attested = attestedLedgersOf(reviewer).get(activityType);
    return run?.activityType === activityType &&
      allowed(run.last) &&
      run.last.phaseId === reviewer.phaseId &&
      doerListOf(run.last)?.digest === ref.ledgerDigest &&
      (attested === undefined || attested === ref.ledgerDigest)
      ? run
      : null;
  }
  return (activityType) => {
    if (!linked.has(activityType)) linked.set(activityType, lookup(activityType));
    return linked.get(activityType) ?? null;
  };
}

function producersOf(runs: readonly ActivityRun[], exact: boolean): ProducerRecord[] {
  const producers = runs.flatMap((run): ProducerRecord[] => {
    if (!allowed(run.last)) return [];
    const list = doerListOf(run.last, exact);
    if (list === null) return [];
    return [
      { run, chain: chainOf(run), list, final: false, reviewers: [], notDeliveredTo: new Map() },
    ];
  });
  const latest = new Map<string, ProducerRecord>();
  for (const producer of producers) {
    const current = latest.get(producer.chain);
    const start = instantOf(producer.run.last.startedAt) ?? Number.NEGATIVE_INFINITY;
    const currentStart =
      current === undefined
        ? Number.NEGATIVE_INFINITY
        : (instantOf(current.run.last.startedAt) ?? Number.NEGATIVE_INFINITY);
    if (current === undefined || start >= currentStart) latest.set(producer.chain, producer);
  }
  for (const producer of latest.values()) producer.final = true;
  return producers;
}

class Landing {
  readonly byRecord = new Map<string, Map<string, LandedAttestation[]>>();
  readonly mismatches: LedgerMismatch[] = [];

  constructor(
    private readonly exact: boolean,
    private readonly runs: readonly ActivityRun[],
    private readonly producers: ReadonlyMap<string, ProducerRecord>,
  ) {}

  private noteReviewer(record: ProducerRecord, reviewer: ActivityRun): void {
    if (!record.reviewers.includes(reviewer)) record.reviewers.push(reviewer);
  }

  land(reviewer: ActivityRun, at: number): void {
    const producerFor = producersForReview(this.runs, reviewer.last, at, this.exact);
    this.landAttestations(reviewer, at, producerFor);
    this.landLedgers(reviewer, producerFor);
    this.landUndelivered(reviewer, producerFor);
  }

  private recordFor(run: ActivityRun | null): ProducerRecord | undefined {
    return run === null ? undefined : this.producers.get(run.activityRecordId);
  }

  private landAttestations(reviewer: ActivityRun, at: number, producerFor: ProducerLookup): void {
    for (const row of assessmentRowsOf(reviewer.last, this.exact) ?? []) {
      const record = this.recordFor(producerFor(row.producer));
      if (record === undefined) continue;
      this.noteReviewer(record, reviewer);
      const id = record.run.activityRecordId;
      const byKey = this.byRecord.get(id) ?? new Map<string, LandedAttestation[]>();
      const list = byKey.get(row.key) ?? [];
      list.push({ by: reviewer.last, at, row });
      byKey.set(row.key, list);
      this.byRecord.set(id, byKey);
    }
  }

  // A list attested under a digest the record it lands on did not stamp.
  private landLedgers(reviewer: ActivityRun, producerFor: ProducerLookup): void {
    for (const [producer, digest] of attestedLedgersOf(reviewer.last)) {
      const run = producerFor(producer);
      const record = this.recordFor(run);
      if (record !== undefined) this.noteReviewer(record, reviewer);
      const stamped = record?.list.digest ?? null;
      if (stamped !== digest) {
        this.mismatches.push({ reviewer, producer, attested: digest, stamped, producerRun: run });
      }
    }
  }

  private landUndelivered(reviewer: ActivityRun, producerFor: ProducerLookup): void {
    for (const claim of lastDelivery(reviewer)?.claimsNotDelivered ?? []) {
      const record = this.recordFor(producerFor(claim.activityType));
      if (record === undefined) continue;
      this.noteReviewer(record, reviewer);
      record.notDeliveredTo.set(claim.documentId, reviewer.last);
    }
  }

  of(record: ProducerRecord, key: string): LandedAttestation[] {
    return (this.byRecord.get(record.run.activityRecordId)?.get(key) ?? []).toSorted(
      (a, b) => a.at - b.at,
    );
  }
}

// Each review type's latest word on it.
function latestByType(attestations: readonly LandedAttestation[]): LandedAttestation[] {
  const latest = new Map<string, LandedAttestation>();
  for (const attestation of attestations) latest.set(attestation.by.activityType, attestation);
  return [...latest.values()];
}

function standingOf(
  record: ProducerRecord,
  obligation: ListedObligation,
  latest: readonly LandedAttestation[],
  proof: ObligationEntry['proof'],
): Standing {
  if (proof) {
    if (proof.assessment) return proof.assessment;
    if (!proof.reviewOwed) return 'not_owed';
  } else {
    if (latest.some((a) => a.row.assessment === 'disputed')) return 'disputed';
    if (latest.some((a) => a.row.assessment === 'confirmed')) return 'confirmed';
    if (!isOwed(obligation)) return 'not_owed';
  }
  return record.reviewers.length > 0 ? 'unattested' : 'not_reviewed';
}

/** The runs the ledger folds: every activity record but a panel member's. */
export function foldedRuns(view: RecordView): ActivityRun[] {
  return activityRuns(view).filter((run) => !isPanelMember(run.last.inputData));
}

export function obligationLedger(view: RecordView, exact = false): ObligationLedger {
  const runs = foldedRuns(view);
  const producers = producersOf(runs, exact);
  const byId = new Map(producers.map((p) => [p.run.activityRecordId, p]));
  const reviewers = runs.filter(
    (run) => allowed(run.last) && assessmentRowsOf(run.last, exact) !== null,
  );
  const landing = new Landing(exact, runs, byId);
  for (const reviewer of reviewers) {
    const at = instantOf(decidedAt(reviewer.last));
    if (at !== null) landing.land(reviewer, at);
  }

  const entries = producers.flatMap((record) => {
    const answers = answersOf(record.run.last);
    return record.list.obligations.map((obligation): ObligationEntry => {
      const attestations = landing.of(record, obligation.id);
      const latest = latestByType(attestations);
      const answer = answerTo(obligation, record.list, answers);
      const proof = exact
        ? proofOf(
            obligation,
            answer,
            latest.flatMap((a) => a.row.assessment ?? []),
          )
        : null;
      return {
        producer: record,
        obligation,
        answer,
        ...(exact && { proof }),
        attestations,
        standing: standingOf(record, obligation, latest, proof),
        disputedBy: latest
          .filter((a) => a.row.assessment === 'disputed')
          .map((a) => a.by.activityType),
        disputes: 0,
        resolved: false,
      };
    });
  });

  // Disputes over the chain, and whether the final record still stands disputed.
  const histories = new Map<string, ObligationEntry[]>();
  for (const entry of entries) {
    const key = obligationKey(entry, exact);
    const history = histories.get(key) ?? [];
    history.push(entry);
    histories.set(key, history);
  }
  for (const history of histories.values()) {
    if (exact) applyHistory(history);
    else applyLegacyHistory(history);
  }
  return { producers, entries, reviewers, mismatches: landing.mismatches };
}

function applyLegacyHistory(entries: ObligationEntry[]): void {
  const disputes = entries
    .flatMap((entry) => entry.attestations)
    .filter((a) => a.row.assessment === 'disputed').length;
  for (const entry of entries) {
    entry.disputes = disputes;
    entry.resolved = disputes > 0 && entry.standing !== 'disputed';
  }
}

function applyHistory(entries: ObligationEntry[]): void {
  let disputes = 0;
  let resolved = false;
  let reopened = false;
  for (const entry of entries) {
    const open = new Set<string>();
    for (const { row, by } of entry.attestations) {
      if (row.assessment === 'disputed') {
        open.add(by.activityType);
        disputes++;
        if (resolved) reopened = true;
        resolved = false;
      } else if (row.assessment === 'confirmed') {
        open.delete(by.activityType);
        resolved = disputes > 0 && open.size === 0;
      }
    }
    entry.disputes = disputes;
    entry.resolved = disputes > 0 && entry.standing === 'confirmed';
    entry.reopened = reopened;
  }
}

export function obligationKey(entry: ObligationEntry, exact: boolean): string {
  return [entry.producer.chain, entry.obligation.id, exact ? entry.obligation.digest : null].join(
    '\n',
  );
}
