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

import { isPanelMember } from '../../../../change-requests/core/domain/activity-panel.js';
import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import {
  type Answer,
  answersOf,
  answerTo,
  attestedLedgersOf,
  type DoerList,
  doerListOf,
  isOwed,
  type ListedObligation,
  type ObligationAttestation,
  obligationAttestationsOf,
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

function producersOf(runs: readonly ActivityRun[]): ProducerRecord[] {
  const producers = runs.flatMap((run): ProducerRecord[] => {
    if (!allowed(run.last)) return [];
    const list = doerListOf(run.last);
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
    private readonly runs: readonly ActivityRun[],
    private readonly producers: ReadonlyMap<string, ProducerRecord>,
  ) {}

  private producerFor(activityType: string, at: number): ActivityRun | null {
    return producerAt(this.runs, activityType, at);
  }

  private noteReviewer(record: ProducerRecord, reviewer: ActivityRun): void {
    if (!record.reviewers.includes(reviewer)) record.reviewers.push(reviewer);
  }

  land(reviewer: ActivityRun, at: number): void {
    this.landAttestations(reviewer, at);
    this.landLedgers(reviewer, at);
    this.landUndelivered(reviewer, at);
  }

  private recordFor(activityType: string, at: number): ProducerRecord | undefined {
    const run = this.producerFor(activityType, at);
    return run === null ? undefined : this.producers.get(run.activityRecordId);
  }

  private landAttestations(reviewer: ActivityRun, at: number): void {
    for (const row of obligationAttestationsOf(reviewer.last) ?? []) {
      const record = this.recordFor(row.producer, at);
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
  private landLedgers(reviewer: ActivityRun, at: number): void {
    for (const [producer, digest] of attestedLedgersOf(reviewer.last)) {
      const run = this.producerFor(producer, at);
      const record = run === null ? undefined : this.producers.get(run.activityRecordId);
      if (record !== undefined) this.noteReviewer(record, reviewer);
      const stamped = record?.list.digest ?? null;
      if (stamped !== digest) {
        this.mismatches.push({ reviewer, producer, attested: digest, stamped, producerRun: run });
      }
    }
  }

  private landUndelivered(reviewer: ActivityRun, at: number): void {
    for (const claim of lastDelivery(reviewer)?.claimsNotDelivered ?? []) {
      const record = this.recordFor(claim.activityType, at);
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
): Standing {
  if (latest.some((a) => a.row.assessment === 'disputed')) return 'disputed';
  if (latest.some((a) => a.row.assessment === 'confirmed')) return 'confirmed';
  if (!isOwed(obligation)) return 'not_owed';
  return record.reviewers.length > 0 ? 'unattested' : 'not_reviewed';
}

/** The runs the ledger folds: every activity record but a panel member's. */
export function foldedRuns(view: RecordView): ActivityRun[] {
  return activityRuns(view).filter((run) => !isPanelMember(run.last.inputData));
}

export function obligationLedger(view: RecordView): ObligationLedger {
  const runs = foldedRuns(view);
  const producers = producersOf(runs);
  const byId = new Map(producers.map((p) => [p.run.activityRecordId, p]));
  const reviewers = runs.filter(
    (run) => allowed(run.last) && obligationAttestationsOf(run.last) !== null,
  );
  const landing = new Landing(runs, byId);
  for (const reviewer of reviewers) {
    const at = instantOf(decidedAt(reviewer.last));
    if (at !== null) landing.land(reviewer, at);
  }

  const entries = producers.flatMap((record) => {
    const answers = answersOf(record.run.last);
    return record.list.obligations.map((obligation): ObligationEntry => {
      const attestations = landing.of(record, obligation.id);
      const latest = latestByType(attestations);
      return {
        producer: record,
        obligation,
        answer: answerTo(obligation, record.list, answers),
        attestations,
        standing: standingOf(record, obligation, latest),
        disputedBy: latest
          .filter((a) => a.row.assessment === 'disputed')
          .map((a) => a.by.activityType),
        disputes: 0,
        resolved: false,
      };
    });
  });

  // Disputes over the chain, and whether the final record still stands disputed.
  const disputesOf = new Map<string, number>();
  for (const entry of entries) {
    const key = `${entry.producer.chain}\n${entry.obligation.id}`;
    const disputed = entry.attestations.filter((a) => a.row.assessment === 'disputed').length;
    disputesOf.set(key, (disputesOf.get(key) ?? 0) + disputed);
  }
  for (const entry of entries) {
    entry.disputes = disputesOf.get(`${entry.producer.chain}\n${entry.obligation.id}`) ?? 0;
    entry.resolved = entry.disputes > 0 && entry.standing !== 'disputed';
  }

  return { producers, entries, reviewers, mismatches: landing.mismatches };
}
