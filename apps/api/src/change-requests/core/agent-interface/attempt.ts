// The failed attempt's story for `explain_cr` (_plans/cr-diagnosis-finds-the-cause.md 2.2-2.3):
// how its harness run ended — stop reason, turns, submits, cost — whether the failure came after
// the run, and the cause chain the executor kept. Pure: the rows come from `CrAttemptReader`.

import { type CrAttempt, type CrCauseEntry, crCauseEntrySchema } from '@rogo/api-schemas';

import { toolStatsOf } from '../timing/timing-report.js';
import type { CrAttemptRead } from './CrAttemptReader.port.js';

// The stop reasons a harness gives a run that ended on its own: it finished its turn, hit a
// ceiling, was stopped for making no progress, or was stepped into. `error` and `cancelled` are a
// run that died or was stopped. `no_progress` is the headless host's stop (one-citation-reader
// 1.4): its runner reports the turn it ended on, `end_turn`, so the session row reads that today.
const RUN_ENDED_ON_ITS_OWN: ReadonlySet<string> = new Set([
  'end_turn',
  'max_turns',
  'budget',
  'rejected_submits',
  'no_progress',
  'stepped_in',
]);

// The error a run that died on its own throws (`HeadlessRunError`, the headless-runner port): a
// chain that holds it failed inside the run, whatever stop reason its partial reads.
const RUN_DIED = 'HeadlessRunError';
// A cancel's or an interruption's name (`ActivityCancelledError`): as the innermost error it came
// from outside the run and may have stopped the run itself.
const ABORTED = 'AbortError';

// The record's cause chain as stored, outermost first; null when none was written or what is
// stored is not one. An entry that does not parse is skipped, never fails the read.
export function causeChainOf(errorDetail: unknown): CrCauseEntry[] | null {
  if (!Array.isArray(errorDetail)) return null;
  const chain = errorDetail.flatMap((entry) => {
    const parsed = crCauseEntrySchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  return chain.length === 0 ? null : chain;
}

// The innermost message of a chain — what actually failed; null for no chain.
export function innermostCauseOf(chain: readonly CrCauseEntry[] | null | undefined): string | null {
  const message = chain?.at(-1)?.message ?? '';
  return message === '' ? null : message;
}

// The evidence of the innermost link that carries one — the output the failure was decided on
// (a judge's reply; run-logging-and-error-handling 2.3, 2.11); null when no link kept any.
export function innermostEvidenceOf(
  chain: readonly CrCauseEntry[] | null | undefined,
): string | null {
  const evidence = chain?.findLast((entry) => (entry.evidence ?? '') !== '')?.evidence;
  return evidence ?? null;
}

// The chain without its evidence, which `explain_cr` sends once, as the problem's `evidence`.
export function withoutEvidence(chain: readonly CrCauseEntry[] | null): CrCauseEntry[] | null {
  return chain === null ? null : chain.map(({ evidence: _evidence, ...entry }) => entry);
}

// Whether `reason` already says the innermost cause, so a sentence does not repeat it.
export function saysCause(reason: string | null | undefined, cause: string): boolean {
  return reason?.includes(cause) === true;
}

// The attempt of a failed record that ran a harness; null for a record that did not fail, or one
// with no session (nothing ran, or it ran before sessions were kept).
//
// `failedAfterRun` is decided from what is stored, all four true:
// - the record failed with a thrown error (`error_detail` is present — the executor's catch writes
//   it; a run that RETURNS failed, on a ceiling or with no submit, has none);
// - the latest session's harness reported a stop reason of a run that ended on its own
//   (`RUN_ENDED_ON_ITS_OWN`; written at the session's end from the result, or from the partial
//   the driver attaches once the run returned — cr-diagnosis-finds-the-cause 1.3, 2.1);
// - no error in the chain is a `HeadlessRunError` (the run died inside — a crashed Claude run's
//   partial still reads `end_turn`, its accumulator's default);
// - the innermost error is no `AbortError` (a cancel or a worker shutdown from outside, which may
//   have stopped the run itself).
export function attemptOf(read: CrAttemptRead): CrAttempt | null {
  if (read.status !== 'failed') return null;
  const latest = read.sessions.at(-1);
  if (latest === undefined) return null;
  const chain = causeChainOf(read.errorDetail);
  const stats = toolStatsOf(read.toolCalls).get(read.activityRecordId);
  const reported = read.sessions.flatMap((s) => (s.numTurns === null ? [] : [s.numTurns]));
  const priced = read.sessions.flatMap((s) => (s.costUsd === null ? [] : [s.costUsd]));
  return {
    activityRecordId: read.activityRecordId,
    harness: latest.harness,
    model: latest.model,
    stopReason: latest.stopReason,
    turns: reported.length === 0 ? null : reported.reduce((a, b) => a + b, 0),
    turnsRecorded: read.turnsRecorded,
    submits: read.submitAttempts ?? stats?.submits ?? 0,
    rejectedSubmits: read.submitRejections ?? stats?.rejected ?? 0,
    costUsd: priced.length === 0 ? null : priced.reduce((a, b) => a + b, 0),
    failedAfterRun: failedAfterRun(latest.stopReason, chain),
  };
}

function failedAfterRun(stopReason: string | null, chain: CrCauseEntry[] | null): boolean {
  if (chain === null || stopReason === null || !RUN_ENDED_ON_ITS_OWN.has(stopReason)) return false;
  if (chain.some((entry) => entry.name === RUN_DIED)) return false;
  return chain.at(-1)?.name !== ABORTED;
}

// `1 submit`, `2 submits (1 rejected)`.
function submitWords(attempt: Pick<CrAttempt, 'submits' | 'rejectedSubmits'>): string {
  const n = attempt.submits;
  const rejected =
    attempt.rejectedSubmits > 0 ? ` (${String(attempt.rejectedSubmits)} rejected)` : '';
  return `${String(n)} ${n === 1 ? 'submit' : 'submits'}${rejected}`;
}

// The turns as one count: the harness's own, else the captured ones; null when neither has any.
function turnCountOf(attempt: Pick<CrAttempt, 'turns' | 'turnsRecorded'>): number | null {
  if (attempt.turns !== null) return attempt.turns;
  return attempt.turnsRecorded > 0 ? attempt.turnsRecorded : null;
}

// The run in one sentence for `says`: "Its run (claude_code, sonnet) ended end_turn after 61
// turns, 1 submit, $3.70; the failure came after the run."
export function attemptSentence(attempt: CrAttempt): string {
  const on = [attempt.harness, attempt.model].filter((part) => part !== null).join(', ');
  const ran = on === '' ? 'Its run' : `Its run (${on})`;
  const ended = attempt.stopReason === null ? 'ended' : `ended ${attempt.stopReason}`;
  const turns = turnCountOf(attempt);
  const parts = [
    ...(turns === null ? [] : [`${String(turns)} ${turns === 1 ? 'turn' : 'turns'}`]),
    submitWords(attempt),
    ...(attempt.costUsd === null ? [] : [`$${attempt.costUsd.toFixed(2)}`]),
  ];
  const after = attempt.failedAfterRun ? '; the failure came after the run' : '';
  return `${ran} ${ended} after ${parts.join(', ')}${after}.`;
}
