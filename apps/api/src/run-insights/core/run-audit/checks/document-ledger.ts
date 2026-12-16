// The document ledger of one run (_plans/cr-retro/run-audit-service.md, `run.document_ledger`):
// per producer record and document, what the producer claimed, and what the latest review to
// attest it said — rogo-admin's `document_ledger`, folded from the record instead of from log
// facts. A reviewer's row lands on the latest record of the producer's activity type that had
// started when the review decided; the latest attestation wins. Pure.
//
// Two folds, one per set (_plans/review-panels.md, 5.3): `audit@1`'s checks fold every run, as
// they always have — a set never changes (`check-sets.ts`), so a member's record is any run there,
// a reviewer, a claimant and a producer an attestation can land on; their `@2` versions in
// `audit@2` fold only the runs that are not a panel member's, so a panel counts once, through its
// consolidator, and an attestation never lands on a member (3.6 holds from `audit@2` on).

import { isPanelMember } from '../../../../change-requests/core/domain/activity-panel.js';
import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import {
  type ActivityRun,
  activityRuns,
  allowed,
  attestationsOf,
  type ConformanceRow,
  conformanceOf,
  decidedAt,
  instantOf,
  lastDelivery,
} from './reads.js';

export interface Attested {
  assessment: string | null;
  reason: string | null;
  by: AttemptView;
  at: number;
}

export interface NotDelivered {
  reviewer: AttemptView;
  at: number;
}

export interface LedgerEntry {
  producer: ActivityRun;
  documentId: string;
  // As delivered to the producer, else as its row carried it.
  severity: string | null;
  // The row its allowed last attempt filed; null when it filed none for this document.
  claim: ConformanceRow | null;
  attestation: Attested | null;
  // A later review this claim missed under its delivery cap.
  notDeliveredTo: NotDelivered | null;
}

// Which runs a ledger folds. `every_run`: every activity record, member or not (the `@1` checks,
// as before panels). `no_members`: a panel member's record claims nothing, attests nothing, is no
// reviewer and no producer — its output is one input to its consolidator, whose record stands for
// the panel (the `@2` checks).
export type LedgerRuns = 'every_run' | 'no_members';

export interface DocumentLedger {
  entries: LedgerEntry[];
  // The records that attest producers: of the runs the ledger folds, an allowed last attempt
  // whose output has `upstreamConformance` (design, plan, code and integration review).
  reviewers: ActivityRun[];
}

function severityIn(run: ActivityRun, documentId: string): string | null {
  return lastDelivery(run)?.delivered.find((d) => d.id === documentId)?.severity ?? null;
}

// The latest record of the producer's type that had started by `at`, of the runs the ledger
// folds. Under `no_members` (`audit@2`) a panel member's record is never it — the panel's output
// is its consolidator's (_plans/review-panels.md, 3.6). Under `every_run` (`audit@1`, frozen as it
// was before panels) a member's record is any run: the latest by start, member or not.
function producerAt(
  runs: readonly ActivityRun[],
  folds: LedgerRuns,
  activityType: string,
  at: number | null,
) {
  let found: ActivityRun | null = null;
  let foundStart = Number.NEGATIVE_INFINITY;
  for (const run of runs) {
    if (run.activityType !== activityType) continue;
    if (folds === 'no_members' && isPanelMember(run.last.inputData)) continue;
    const start = instantOf(run.last.startedAt);
    if (start !== null && at !== null && start > at) continue;
    const rank = start ?? Number.NEGATIVE_INFINITY;
    if (found === null || rank >= foundStart) {
      found = run;
      foundStart = rank;
    }
  }
  return found;
}

class Ledger {
  readonly entries = new Map<string, LedgerEntry>();

  entry(producer: ActivityRun, documentId: string): LedgerEntry {
    const key = `${producer.activityRecordId}\n${documentId}`;
    const existing = this.entries.get(key);
    if (existing !== undefined) return existing;
    const created: LedgerEntry = {
      producer,
      documentId,
      severity: severityIn(producer, documentId),
      claim: null,
      attestation: null,
      notDeliveredTo: null,
    };
    this.entries.set(key, created);
    return created;
  }
}

function addClaims(ledger: Ledger, runs: readonly ActivityRun[]): void {
  for (const run of runs) {
    if (!allowed(run.last)) continue;
    for (const row of conformanceOf(run.last) ?? []) {
      const entry = ledger.entry(run, row.documentId);
      entry.claim = row;
      entry.severity ??= row.severity;
    }
  }
}

function addAttestations(
  ledger: Ledger,
  runs: readonly ActivityRun[],
  folds: LedgerRuns,
  reviewer: ActivityRun,
  at: number,
): void {
  for (const row of attestationsOf(reviewer.last) ?? []) {
    const producer = producerAt(runs, folds, row.activityType, at);
    if (producer === null) continue;
    const entry = ledger.entry(producer, row.documentId);
    if (entry.attestation === null || at >= entry.attestation.at) {
      entry.attestation = { assessment: row.assessment, reason: row.reason, by: reviewer.last, at };
    }
  }
  for (const claim of lastDelivery(reviewer)?.claimsNotDelivered ?? []) {
    const producer = producerAt(runs, folds, claim.activityType, at);
    if (producer === null) continue;
    const entry = ledger.entry(producer, claim.documentId);
    if (entry.notDeliveredTo === null || at >= entry.notDeliveredTo.at) {
      entry.notDeliveredTo = { reviewer: reviewer.last, at };
    }
  }
}

export function documentLedger(view: RecordView, folds: LedgerRuns = 'every_run'): DocumentLedger {
  const every = activityRuns(view);
  const runs =
    folds === 'every_run' ? every : every.filter((run) => !isPanelMember(run.last.inputData));
  const reviewers = runs.filter((run) => allowed(run.last) && attestationsOf(run.last) !== null);
  const ledger = new Ledger();
  addClaims(ledger, runs);
  for (const reviewer of reviewers) {
    const at = instantOf(decidedAt(reviewer.last));
    if (at !== null) addAttestations(ledger, runs, folds, reviewer, at);
  }
  return { entries: [...ledger.entries.values()], reviewers };
}
