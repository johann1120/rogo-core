// What a delivery puts on the audit record of the checks a run went through
// (in-session-doer-validation 10.1) — the payloads, built here, pure; the engine emits them.
//
//   ready_check.completed  the ready-for-review turn: what it asked (the validation record's
//                          issued questions) against what the delivered `readyCheck` says;
//   obligation.judged      one per judge round: the judge's calls, and what the doer did about
//                          each it was, or would have been, told;
//   submit.rejected        the obligations a refusal named, bounded for the line;
//   review.decided         a verdict's attestation counts, a consolidator's overruled member
//                          disputes among them.
//
// The validation record is final at delivery — a round the worker died in is closed first
// (`closeUnfinishedRounds`), and the delivered answers are what say whether a call was fixed —
// so delivery is where the first two are built. A run that never delivers leaves neither.

import type { SubmitRejection } from '@rogo/api-schemas';
import { readyCheckItemSchema } from '@rogo/api-schemas';
import {
  type AuditEventInput,
  capList,
  fitPayload,
  JUDGED_OBLIGATIONS_MAX,
  type JudgeReplyOutcome,
  READY_CHECK_REFS_MAX,
  SUBMIT_OBLIGATION_IDS_MAX,
} from '@rogo/audit-events';

import type { PanelAttestation } from './panel/consolidate-mode.js';
import type { Consolidation } from './panel/disposition.js';
import {
  hasReply,
  type JudgedAnswer,
  type JudgedEntry,
  type ValidationRecord,
} from './validation-record.js';

type PayloadOf<TType extends AuditEventInput['type']> = Extract<
  AuditEventInput,
  { type: TType }
>['payload'];
export type ReadyCheckCompletedFact = PayloadOf<'ready_check.completed'>;
export type ObligationJudgedFact = PayloadOf<'obligation.judged'>;
export type ReviewAttestationCounts = NonNullable<PayloadOf<'review.decided'>['attestations']>;

// ── ready_check.completed ────────────────────────────────────────────────────

/**
 * The ready turn of a run as it ended: the distinct items its turns asked about, the `must`s
 * among them, and per item what the delivered payload's `readyCheck` said — the last entry on a
 * ref wins; an entry on an item never asked is not counted. Null when the run was never asked.
 */
export function readyCheckCompletedOf(
  contractId: string,
  record: ValidationRecord,
  delivered: unknown,
): ReadyCheckCompletedFact | null {
  if (record.readyCheck.length === 0) return null;
  const asked = new Map<string, boolean>();
  for (const turn of record.readyCheck) {
    for (const question of turn.questions) {
      asked.set(question.ref, (asked.get(question.ref) ?? false) || question.level === 'must');
    }
  }
  const outcomes = readyCheckOutcomesOf(delivered);
  const changedRefs: string[] = [];
  let confirmed = 0;
  let unanswered = 0;
  for (const ref of asked.keys()) {
    const outcome = outcomes.get(ref);
    if (outcome === undefined) unanswered += 1;
    else if (outcome === 'confirmed') confirmed += 1;
    else changedRefs.push(ref);
  }
  const changed = capList(changedRefs, READY_CHECK_REFS_MAX);
  return fitPayload<ReadyCheckCompletedFact>(
    {
      contractId,
      turns: record.readyCheck.length,
      asked: asked.size,
      mustAsked: [...asked.values()].filter(Boolean).length,
      confirmed,
      changed: changed.total,
      unanswered,
      ...(changed.items.length > 0 && { changedRefs: changed.items }),
    },
    ['changedRefs'],
  );
}

// The delivered payload's `readyCheck`, by ref; an entry that does not read as one is skipped.
function readyCheckOutcomesOf(delivered: unknown): Map<string, 'confirmed' | 'changed'> {
  const field =
    delivered !== null && typeof delivered === 'object'
      ? (delivered as Record<string, unknown>)['readyCheck']
      : undefined;
  const outcomes = new Map<string, 'confirmed' | 'changed'>();
  if (!Array.isArray(field)) return outcomes;
  for (const entry of field) {
    const parsed = readyCheckItemSchema.safeParse(entry);
    if (parsed.success) outcomes.set(parsed.data.ref, parsed.data.outcome);
  }
  return outcomes;
}

// ── obligation.judged ────────────────────────────────────────────────────────

/**
 * One fact per judge round of the record, in round order. `delivered`: the answers the delivery
 * carries that the judge reads (`judgedAnswersOf`) — what says a call was fixed; undefined for a
 * contract that answers no obligations, whose calls are then never `fixed`.
 */
export function obligationJudgedOf(
  contractId: string,
  record: ValidationRecord,
  delivered?: readonly JudgedAnswer[],
): ObligationJudgedFact[] {
  const deliveredDigests =
    delivered === undefined
      ? undefined
      : new Map(delivered.map((answer) => [answer.obligation.id, answer.workDigest]));
  const replyOf = (entry: JudgedEntry): JudgeReplyOutcome =>
    replyOutcome(record, entry, deliveredDigests);
  return record.judge.rounds
    .toSorted((a, b) => a.round - b.round)
    .map((round) => {
      const entries = record.judge.results.filter((entry) => entry.round === round.round);
      const of = (result: JudgedEntry['result']) =>
        entries.filter((entry) => entry.result === result);
      const supports = of('supports').map((entry) => entry.obligationId);
      const contradicts = of('contradicts').map((entry) => ({
        obligationId: entry.obligationId,
        reply: replyOf(entry),
      }));
      const unsupported = of('unsupported').map((entry) => ({
        obligationId: entry.obligationId,
        reply: replyOf(entry),
      }));
      const notChecked = of('not_checked').map((entry) => ({
        obligationId: entry.obligationId,
        ...(entry.reason !== undefined && entry.reason !== '' && { reason: entry.reason }),
      }));
      const dropped = of('dropped').map((entry) => ({
        obligationId: entry.obligationId,
        ...(entry.call !== undefined && entry.call !== 'supports' && { call: entry.call }),
        ...(entry.reason !== undefined && entry.reason !== '' && { bound: entry.reason }),
        reply: replyOf(entry),
      }));
      return fitPayload<ObligationJudgedFact>(
        {
          contractId,
          round: round.round,
          calls: round.calls,
          ...(round.exchange !== undefined && { exchange: round.exchange }),
          ...(entries.some((entry) => entry.reason === 'interrupted') && { interrupted: true }),
          counts: {
            supports: supports.length,
            contradicts: contradicts.length,
            unsupported: unsupported.length,
            notChecked: notChecked.length,
            dropped: dropped.length,
          },
          supports: supports.slice(0, JUDGED_OBLIGATIONS_MAX),
          contradicts: contradicts.slice(0, JUDGED_OBLIGATIONS_MAX),
          unsupported: unsupported.slice(0, JUDGED_OBLIGATIONS_MAX),
          notChecked: notChecked.slice(0, JUDGED_OBLIGATIONS_MAX),
          dropped: dropped.slice(0, JUDGED_OBLIGATIONS_MAX),
        },
        ['supports', 'contradicts', 'unsupported', 'notChecked', 'dropped'],
      );
    });
}

// What the doer did about one call: `fixed` when the answer moved on from the judged one — a
// later round judged another answer on the obligation, or the delivered answer is another (or no
// longer a `must` answered holds); else `answered` when it replied to that round's call; else
// `none`.
function replyOutcome(
  record: ValidationRecord,
  entry: JudgedEntry,
  deliveredDigests: ReadonlyMap<string, string> | undefined,
): JudgeReplyOutcome {
  // Judged again on other work: a new answer or locator (the work digest), or the same locator
  // over text the doer rewrote (the excerpt digest) — a fixed section keeps its locator.
  const judgedLater = record.judge.results.some(
    (later) =>
      later.obligationId === entry.obligationId &&
      later.round > entry.round &&
      (later.workDigest !== entry.workDigest ||
        (later.excerptDigest !== undefined &&
          entry.excerptDigest !== undefined &&
          later.excerptDigest !== entry.excerptDigest)),
  );
  const deliveredOther =
    deliveredDigests !== undefined && deliveredDigests.get(entry.obligationId) !== entry.workDigest;
  if (judgedLater || deliveredOther) return 'fixed';
  return hasReply(record, entry.obligationId, entry.round) ? 'answered' : 'none';
}

// ── submit.rejected ──────────────────────────────────────────────────────────

/** A refusal's codes and the obligations it named, as the line carries them: ids bounded. */
export function rejectionFactsOf(
  rejection: Pick<SubmitRejection, 'codes' | 'obligationIds' | 'checks'>,
): Pick<PayloadOf<'submit.rejected'>, 'codes' | 'obligationIds' | 'obligationIdsTotal' | 'checks'> {
  const ids = capList(rejection.obligationIds ?? [], SUBMIT_OBLIGATION_IDS_MAX);
  return {
    ...(rejection.codes !== undefined && { codes: rejection.codes }),
    ...(rejection.checks !== undefined && { checks: rejection.checks.slice(0, 50) }),
    ...(ids.items.length > 0 && { obligationIds: ids.items }),
    ...(ids.total > ids.items.length && { obligationIdsTotal: ids.total }),
  };
}

// ── review.decided ───────────────────────────────────────────────────────────

/**
 * What a verdict said of its producers' obligations: its `upstreamConformance` rows confirmed,
 * confirmed with no reason, and disputed — and, for a consolidator, how many of its members'
 * disputes its own rows confirm (each a member × producer × obligation). Null for a review that
 * hoisted no rows.
 */
export function attestationCountsOf(
  upstream: unknown,
  consolidator?: { consolidation: Consolidation; payload: unknown },
): ReviewAttestationCounts | null {
  if (!Array.isArray(upstream) || upstream.length === 0) return null;
  const rows = upstream.map((row) =>
    row !== null && typeof row === 'object' ? (row as Record<string, unknown>) : {},
  );
  const confirmed = rows.filter((row) => row['assessment'] === 'confirmed');
  return {
    confirmed: confirmed.length,
    confirmedWithoutReason: confirmed.filter((row) => !hasText(row['reason'])).length,
    disputed: rows.filter((row) => row['assessment'] === 'disputed').length,
    ...(consolidator !== undefined && {
      memberDisputesConfirmed: memberDisputesConfirmed(
        consolidator.consolidation,
        consolidator.payload,
      ),
    }),
  };
}

function memberDisputesConfirmed(consolidation: Consolidation, payload: unknown): number {
  const own = consolidation.attestationsOf?.(payload) ?? [];
  const confirmedByYou = new Set(
    own.filter((row) => row.assessment === 'confirmed').map((row) => attestationKey(row)),
  );
  return consolidation.members
    .flatMap((member) => member.disputes)
    .filter((dispute) => confirmedByYou.has(attestationKey(dispute))).length;
}

// The producer and the obligation together — two producers may list the same id (as the
// disposition rule keys them).
function attestationKey(row: Pick<PanelAttestation, 'producer' | 'obligationId'>): string {
  return `${row.producer}\u0000${row.obligationId}`;
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}
