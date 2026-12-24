// The convergence rule (verified-review-cycle 8.1, 8.2): whether a gate's revise loop is getting
// anywhere. After a real fix attempt — the doer revised against the round before's failed list —
// this round's reviewers either closed what was sent back or did not, and either raised new
// concerns or did not. Counted per concern, never per word a reviewer used:
//
//   concern   a reviewer failed entry's stable concern id (`concern-key.ts` `concernIdOfEntry`):
//             obligation + target part or claim + normalised `toHold`. Two defects under one
//             obligation (another target, or another thing to hold) are two concerns; the same
//             one raised by two reviewers is one. Verifier and person entries name no obligation
//             and are not counted
//   fixed     a concern the revise was handed that this round left behind: its reviewer's closed
//             row (5.5) says `closed`, or — with no row — nobody raised it again. A `not_closed`
//             row, or the same concern id raised again, keeps it open
//   new       a concern raised this round that the revise was not handed
//   repeated  a concern raised again after a revise that claimed to fix it: its failed entry id
//             is named by one of the revise's `fixes` rows (5.4) — or the revise carries no
//             `fixes` at all (a doer that resubmits whole was handed "fix every entry", and
//             delivering is its claim)
//
// The decision (8.2): only after a real fix attempt with reviewer concerns still open. When new ≥
// fixed, or any concern repeats, the gate does not send another revise: it asks the person. A
// first rejection (nothing was handed, so nothing could be fixed) revises as today; a round with
// no reviewer concern open (0 new, 0 open) has nothing to ask — its approval passes, and a
// rejection by a check or a person revises as today.
//
// PURE and bundle-safe: the gate cycle (`shared-steps.ts`, the Temporal workflow) counts the round
// from the outputs it already holds. No clock, no randomness, no I/O. A record's payload — the
// doer's `fixes`, a reviewer's closed rows — is read through the contract reader
// (`readDeliveryPayloads`, `@rogo/api-schemas`, which the bundle already loads; a verdict's
// through `verdictPayloadsOf`), never by key (plan-review-on-the-shared-doer-reviewer-base 6.2).

import { type ClosedRow, readDeliveryPayloads } from '@rogo/api-schemas';
import { isRecord, truncate } from '@rogo/api-schemas/primitives';

import { closedRowIdNames, closedRowsIn } from './closed-row-read.js';
import { concernIdOfEntry, concernKeyOfEntry } from './concern-key.js';
import type { FailedEntry } from './failed-list.js';
import { failedEntryId, verdictPayloadsOf } from './failed-list.js';
import { outstandingFindings } from './finding-decisions.js';

type ReviewerEntry = Extract<FailedEntry, { source: 'reviewer' }>;

// One `fixes` row of the revise (5.4): an edited part, the failed entry ids it fixes, and why.
export interface ConvergenceFix {
  part: string;
  entries: string[];
  reason: string;
}

// One concern, as the rule counts it and the question names it.
export interface RoundConcern {
  origin?: ReviewerEntry['origin'];
  // The stable concern id (8.1).
  id: string;
  // Its failed entry id, as the doer's `fixes` rows name it.
  entryId: string;
  reviewer: string;
  producer: string;
  obligationId: string | null;
  target: string | null;
  toHold: string | null;
  reason: string;
  // The key its reviewer's closed row answers it by (5.5): obligation + target, no `toHold`.
  rowKey: string;
}

// One validator that delivered a verdict this round — approvals too: an approving reviewer's
// closed rows are what say its findings were fixed.
export interface RoundVerdictOutput {
  validator: string;
  outputData: Readonly<Record<string, unknown>> | null;
}

export interface RoundProgressInput {
  // The round just judged.
  round: number;
  // The failed list the revise before it was handed (the round before's).
  handed: readonly FailedEntry[];
  // The revise's `fixes` rows; null when it carries none.
  fixes: readonly ConvergenceFix[] | null;
  // This round's failed list.
  raised: readonly FailedEntry[];
  verdicts: readonly RoundVerdictOutput[];
}

export interface RoundProgress {
  round: number;
  // The concerns the revise was handed, split by where they stand now.
  fixed: RoundConcern[];
  stillOpen: RoundConcern[];
  // Of `stillOpen`: raised again although the revise claimed to fix it.
  repeated: RoundConcern[];
  // Raised this round, not handed to the revise.
  new: RoundConcern[];
  // Every concern this round raised, once each.
  open: RoundConcern[];
  // How many concerns the revise was handed.
  handed: number;
}

export type ConvergenceDecision =
  | { kind: 'revise'; because: 'first_rejection' | 'progress' }
  // Nothing of the review is open: its approval passes; a rejection by a check or a person
  // revises as today.
  | { kind: 'closed' }
  | { kind: 'ask'; because: ('no_progress' | 'repeat')[] };

/** A round's progress against the failed list its revise was handed (8.1). */
export function roundProgressOf(input: RoundProgressInput): RoundProgress {
  const handed = concernsOf(input.handed);
  const answers = input.verdicts.map((verdict) => {
    const payloads = verdictPayloadsOf(verdict.outputData);
    return { reviewer: verdict.validator, rows: closedRowsIn(payloads.stored ?? payloads.copy) };
  });
  const outstanding = outstandingFindings(input.handed, input.raised, answers);
  const raised = concernsOf([
    ...input.raised.filter((entry) => entry.source !== 'reviewer' || entry.origin === undefined),
    ...outstanding,
  ]);
  const raisedIds = new Set(raised.map((concern) => concern.id));
  const predecessors = new Set(raised.map((concern) => concern.origin?.predecessor));
  const handedIds = new Set(handed.map((concern) => concern.id));
  const claimed = claimedEntryIds(input.fixes);
  const fixed: RoundConcern[] = [];
  const stillOpen: RoundConcern[] = [];
  const repeated: RoundConcern[] = [];
  for (const concern of handed) {
    const raisedAgain = raisedIds.has(concern.id) || predecessors.has(concern.id);
    const row = concern.origin === undefined ? closedRowStatus(concern, input.verdicts) : null;
    if (!raisedAgain && row !== 'not_closed') {
      fixed.push(concern);
      continue;
    }
    stillOpen.push(concern);
    if (raisedAgain && repeatedFix(concern, claimed, answers, predecessors)) repeated.push(concern);
  }
  return {
    round: input.round,
    fixed,
    stillOpen,
    repeated,
    new: raised.filter((concern) => !handedIds.has(concern.origin?.predecessor ?? concern.id)),
    open: raised,
    handed: handed.length,
  };
}

function repeatedFix(
  concern: RoundConcern,
  claimed: ReturnType<typeof claimedEntryIds>,
  answers: readonly { reviewer: string; rows: readonly ClosedRow[] }[],
  predecessors: ReadonlySet<string | undefined>,
): boolean {
  if (concern.origin === undefined) return claimed.all || claimed.ids.has(concern.entryId);
  return (
    claimed.ids.has(concern.entryId) &&
    (predecessors.has(concern.id) ||
      answers.some(
        (answer) =>
          answer.reviewer === concern.reviewer &&
          answer.rows.some((row) => row.id === concern.id && row.status === 'not_closed'),
      ))
  );
}

/** What the gate does with a rejected round's progress (8.2). */
export function convergenceDecisionOf(progress: RoundProgress): ConvergenceDecision {
  if (progress.open.length === 0) return { kind: 'closed' };
  if (progress.handed === 0) return { kind: 'revise', because: 'first_rejection' };
  const because: ('no_progress' | 'repeat')[] = [];
  if (progress.new.length >= progress.fixed.length) because.push('no_progress');
  if (progress.repeated.length > 0) because.push('repeat');
  return because.length === 0 ? { kind: 'revise', because: 'progress' } : { kind: 'ask', because };
}

/** The `fixes` rows a doer delivery carries on its payload (`outputData.payload.fixes`); null for none. */
export function fixesOfDelivery(
  outputData: Readonly<Record<string, unknown>> | null,
): ConvergenceFix[] | null {
  // The payload as stored (null without one), in either layout.
  const payload = readDeliveryPayloads(outputData, 'doer').payloads.stored;
  const raw: unknown = isRecord(payload) ? payload['fixes'] : undefined;
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((row: unknown): ConvergenceFix[] => {
    if (!isRecord(row)) return [];
    const part = row['part'];
    if (typeof part !== 'string' || part.trim() === '') return [];
    const entries = Array.isArray(row['entries'])
      ? row['entries'].filter((entry): entry is string => typeof entry === 'string')
      : [];
    const reason = typeof row['reason'] === 'string' ? row['reason'] : '';
    return [{ part: part.trim(), entries, reason }];
  });
}

// ── the question (8.2) ───────────────────────────────────────────────────────

export interface ConvergenceQuestionInput {
  producer: string;
  progress: RoundProgress;
  decision: Extract<ConvergenceDecision, { kind: 'ask' }>;
  fixes: readonly ConvergenceFix[] | null;
  // The two checkpoints' text — the per-part diff from the checkpoint the round before judged to
  // the one this round judged — or why it could not be read.
  checkpoints: { text: string } | { unavailable: string };
}

// How long the question may grow: the findings and the fixes rows come first, the checkpoint
// diff fills what is left.
export const CONVERGENCE_QUESTION_MAX_CHARS = 24_000;
const ROW_MAX_CHARS = 600;
const NOTED = { noting: true } as const;

/** The one question the gate asks the person instead of another revise. */
export function renderConvergenceQuestion(input: ConvergenceQuestionInput): string {
  const { progress, decision } = input;
  const repeats =
    progress.repeated.length === 0
      ? ''
      : `; ${String(progress.repeated.length)} raised again after the revise claimed to fix it`;
  const head = [
    `The ${input.producer} review is not converging: round ${String(progress.round)} fixed ` +
      `${String(progress.fixed.length)} of the ${String(progress.handed)} concern(s) sent back, ` +
      `raised ${String(progress.new.length)} new, and ${String(progress.open.length)} stay open` +
      `${repeats}.`,
    // The problem only: what can be done about it is the park's offers (_plans/next-actions.md 4.4).
    `Rogo did not send another revise (${decision.because.map((reason) => becauseText(reason)).join('; ')}).`,
  ];
  const sections = [
    concernSection('Raised again after a revise that claimed to fix it', progress.repeated),
    concernSection('New this round', progress.new),
    concernSection(
      'Still open',
      progress.stillOpen.filter((concern) => !progress.repeated.includes(concern)),
    ),
    concernSection('Fixed', progress.fixed),
    triedSection(input.fixes),
  ].filter((section) => section !== null);
  const body = [...head, ...sections].join('\n\n');
  const checkpoints =
    'text' in input.checkpoints
      ? `## The two checkpoints\n\n${input.checkpoints.text}`
      : `## The two checkpoints\n\nNot read: ${input.checkpoints.unavailable}`;
  return truncate(`${body}\n\n${checkpoints}`, CONVERGENCE_QUESTION_MAX_CHARS, NOTED);
}

function becauseText(reason: 'no_progress' | 'repeat'): string {
  return reason === 'no_progress'
    ? 'as many concerns were raised as were fixed'
    : 'a concern came back after a revise that claimed to fix it';
}

function concernSection(title: string, concerns: readonly RoundConcern[]): string | null {
  if (concerns.length === 0) return null;
  return [
    `## ${title}`,
    '',
    ...concerns.map((concern) =>
      [
        `- ${code(concern.entryId)} (${concern.reviewer}) — ${truncate(concern.reason, ROW_MAX_CHARS, NOTED)}`,
        `  Target: ${concern.target === null ? 'none named' : code(concern.target)}`,
        `  To hold: ${concern.toHold === null ? 'not stated' : truncate(concern.toHold, ROW_MAX_CHARS, NOTED)}`,
      ].join('\n'),
    ),
  ].join('\n');
}

function triedSection(fixes: readonly ConvergenceFix[] | null): string {
  if (fixes === null) {
    return '## What the revise tried\n\nIt named no `fixes` rows: it resubmitted its work whole against every finding.';
  }
  if (fixes.length === 0) return '## What the revise tried\n\nIt named no `fixes` rows.';
  return [
    '## What the revise tried',
    '',
    ...fixes.map(
      (row) =>
        `- ${code(row.part)} fixes ${row.entries.map((entry) => code(entry)).join(', ')}: ${truncate(row.reason, ROW_MAX_CHARS, NOTED)}`,
    ),
  ].join('\n');
}

// ── reading ──────────────────────────────────────────────────────────────────

// The reviewer concerns of a list, once each, in the order first raised.
function concernsOf(entries: readonly FailedEntry[]): RoundConcern[] {
  const byId = new Map<string, RoundConcern>();
  for (const [index, entry] of entries.entries()) {
    if (entry.source !== 'reviewer') continue;
    const id = concernIdOfEntry(entry);
    const rowKey = concernKeyOfEntry(entry);
    if (id === null || rowKey === null || byId.has(id)) continue;
    byId.set(id, concernOf(entry, { id, rowKey, entryId: failedEntryId(entry, index) }));
  }
  return [...byId.values()];
}

function concernOf(
  entry: ReviewerEntry,
  keys: { id: string; rowKey: string; entryId: string },
): RoundConcern {
  return {
    ...keys,
    ...(entry.origin !== undefined && { origin: entry.origin }),
    reviewer: entry.reviewer,
    producer: entry.producer,
    obligationId: entry.obligationId,
    target: entry.target ?? entry.file ?? null,
    toHold: entry.toHold,
    reason: entry.problem ?? entry.reason,
  };
}

// The failed entry ids the revise's `fixes` rows name; every one when it carries no rows.
function claimedEntryIds(fixes: readonly ConvergenceFix[] | null): {
  all: boolean;
  ids: ReadonlySet<string>;
} {
  return {
    all: fixes === null,
    ids: new Set((fixes ?? []).flatMap((row) => row.entries.map((entry) => entry.trim()))),
  };
}

// What the concern's own reviewer answered on its closed row this round (5.5): its row is keyed on
// obligation + target (`concernKeyOfEntry`, no `toHold`), read off the reviewer's payload — or a
// person's structured verdict. Null when it answered none.
function closedRowStatus(
  concern: RoundConcern,
  verdicts: readonly RoundVerdictOutput[],
): ClosedRow['status'] | null {
  for (const verdict of verdicts) {
    if (verdict.validator !== concern.reviewer) continue;
    // The stored payload's rows, then the verdict copy's (`verdictPayloadsOf`: a legacy record's
    // `structuredVerdict`, the hosted signal's; on a record in the delivery layout its payload
    // again — the first match is the payload's either way).
    const payloads = verdictPayloadsOf(verdict.outputData);
    const rows = [...closedRowsIn(payloads.stored), ...closedRowsIn(payloads.copy)];
    const row = rows.find((candidate) => closedRowIdNames(candidate.id, concern.rowKey));
    if (row !== undefined) return row.status;
  }
  return null;
}

function code(text: string): string {
  return `\`${text}\``;
}
