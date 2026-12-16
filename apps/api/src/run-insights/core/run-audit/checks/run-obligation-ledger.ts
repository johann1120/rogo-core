// `run.obligation_ledger@1` (`audit@4`, design-review-convergence 7.9): never fails. One row per
// obligation × step × attempt — `run.document_ledger` at obligation granularity:
//
//   doer          each obligation on the list the attempt stamped (one per answered document on a
//                 record from before the ledger): its level, its answer and whether the gate
//                 verified it; on a producer record's last attempt also where it stood (`standing`,
//                 on the chain's final record `final`), its disputes over the chain and whether
//                 they were resolved. A design panel member's rows (mvp-rework 09) are
//                 `panel_member`: the same columns, but the step's answer is its consolidator's
//   reviewer      each attestation an allowed attempt filed: the producer's attempt it lands on,
//   panel_member  the list digest it attested and whether that is the one the producer stamped,
//                 its assessment and reason, and its findings that name the obligation. A panel
//                 member's rows are kept; its attestation lands nowhere (its consolidator stands
//                 for the panel)
//
// Grafana counts disputes and resolutions per obligation and document across runs from these
// rows (`run_insights.v_obligation_ledger`, `v_obligation_stats`).

import { isPanelMember } from '../../../../change-requests/core/domain/activity-panel.js';
import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import {
  foldedRuns,
  type ObligationEntry,
  obligationLedger,
  producerAt,
} from './obligation-ledger.js';
import {
  answersOf,
  answerTo,
  attestedLedgersOf,
  doerListOf,
  obligationAttestationsOf,
  reviewFindingsOf,
} from './obligation-reads.js';
import { activityRuns, allowed, decidedAt, instantOf } from './reads.js';

const EMPTY: CheckRow = {
  producerAttemptId: null,
  n: null,
  level: null,
  ledgerDigest: null,
  digestMatch: null,
  answer: null,
  verified: null,
  locator: null,
  reason: null,
  assessment: null,
  findings: null,
  blockingFindings: null,
  standing: null,
  final: null,
  disputes: null,
  resolved: null,
};

function doerRows(
  attempt: AttemptView,
  standing: ReadonlyMap<string, ObligationEntry> | undefined,
): CheckRow[] {
  const list = doerListOf(attempt);
  if (list === null) return [];
  const answers = answersOf(attempt);
  // A producer panel's member (the design panel, mvp-rework 09) answered the list too, but its
  // consolidator's answers are the step's: its rows say whose they are.
  const role = isPanelMember(attempt.inputData) ? 'panel_member' : 'doer';
  return list.obligations.map((obligation): CheckRow => {
    const answer = answerTo(obligation, list, answers);
    const entry = standing?.get(obligation.id);
    return {
      ...EMPTY,
      attemptId: attempt.key,
      activityType: attempt.activityType,
      role,
      producer: attempt.activityType,
      producerAttemptId: attempt.key,
      obligationId: obligation.id,
      documentId: obligation.documentId,
      n: obligation.n,
      level: obligation.level,
      granularity: obligation.granularity,
      ledgerDigest: list.digest,
      answer: answer?.status ?? null,
      verified: answer?.verified ?? null,
      locator: answer?.locator ?? null,
      reason: answer?.reason ?? null,
      ...(entry !== undefined && {
        standing: entry.standing,
        final: entry.producer.final,
        disputes: entry.disputes,
        resolved: entry.resolved,
      }),
    };
  });
}

function reviewerRows(view: RecordView, attempt: AttemptView): CheckRow[] {
  const rows = allowed(attempt) ? obligationAttestationsOf(attempt) : null;
  if (rows === null) return [];
  const at = instantOf(decidedAt(attempt));
  const runs = foldedRuns(view);
  const ledgers = attestedLedgersOf(attempt);
  const findings = reviewFindingsOf(attempt);
  const role = isPanelMember(attempt.inputData) ? 'panel_member' : 'reviewer';
  // The last row for an obligation wins: a list attests each once.
  const byKey = new Map(rows.map((row) => [`${row.producer}\n${row.key}`, row]));
  return [...byKey.values()].map((row): CheckRow => {
    const producer = at === null ? null : producerAt(runs, row.producer, at);
    const list = producer === null ? null : doerListOf(producer.last);
    const obligation = list?.obligations.find((o) => o.id === row.key) ?? null;
    const attested = ledgers.get(row.producer) ?? null;
    const citing = findings.filter((f) => f.obligationId === row.key);
    return {
      ...EMPTY,
      attemptId: attempt.key,
      activityType: attempt.activityType,
      role,
      producer: row.producer,
      producerAttemptId: producer?.last.key ?? null,
      obligationId: row.key,
      documentId: row.documentId,
      n: obligation?.n ?? null,
      level: obligation?.level ?? null,
      granularity: row.key.includes('#') ? 'obligation' : 'document',
      ledgerDigest: attested,
      digestMatch: attested === null ? null : attested === (list?.digest ?? null),
      assessment: row.assessment,
      reason: row.reason,
      findings: citing.length,
      blockingFindings: citing.filter((f) => f.blocking).length,
    };
  });
}

function rowsOf(view: RecordView): CheckRow[] {
  const { entries } = obligationLedger(view);
  const standingOf = new Map<string, Map<string, ObligationEntry>>();
  for (const entry of entries) {
    const key = entry.producer.run.last.key;
    const byId = standingOf.get(key) ?? new Map<string, ObligationEntry>();
    byId.set(entry.obligation.id, entry);
    standingOf.set(key, byId);
  }
  const lastOf = new Set(activityRuns(view).map((run) => run.last.key));
  return view.attempts.flatMap((attempt) => [
    ...doerRows(attempt, lastOf.has(attempt.key) ? standingOf.get(attempt.key) : undefined),
    ...reviewerRows(view, attempt),
  ]);
}

export const runObligationLedger: AuditCheck = {
  id: 'run.obligation_ledger@1',
  title: 'Obligations × attempts: listed, answered, attested, standing',
  severity: 'advisory',
  run(view) {
    const rows = rowsOf(view);
    return { status: 'pass', findings: [], metrics: { rows: rows.length }, rows };
  },
};
