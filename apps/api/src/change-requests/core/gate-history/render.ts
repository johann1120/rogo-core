// The `## Gate history` prompt section (_plans/gate-cycle-history.md). Pure.
//
// The newest earlier round is the ask, so it renders in full; the round before
// it as digests; anything older as one line per round. The section is capped:
// the cap collapses and then drops rounds oldest first, and never cuts the
// newest round or the "Now" block — those are what the run acts on.

import type { CrGateBudgetSummary } from '@rogo/api-schemas';
import type { HistoryDetail } from '../structured-contract/contract.js';

import { digestEntry, refutedIdsOf } from './digest.js';
import { type DocsNow, renderDocsNow } from './docs-now.js';
import type { GatePosition } from './gate.js';
import { type GateNow, renderGateNow } from './now.js';
import { renderStillOpen, type StillOpenItem } from './still-open.js';
import type { GateTrail, TrailEntry, TrailRound } from './trail.js';
import { type RoundVerification, renderRoundVerification } from './verification.js';

export const GATE_HISTORY_CAP = 6000;

export interface RenderGateHistoryInput {
  position: GatePosition;
  // Null when the run cannot know its budget (`maxCyclesFor`).
  maxCycles?: number | null;
  gateBudget?: CrGateBudgetSummary | null;
  trail: GateTrail;
  // Repo-relative CR docs dir — where the full outputs are.
  crDocsDirRel: string;
  // True when the run is ALSO handed the newest round's rejection comments
  // verbatim, under `## Review Comments` (a producer's revise turn). The
  // newest round then renders its reviews as digests and points there, so
  // nothing reaches the prompt twice.
  reviewCommentsCarryNewest: boolean;
  now: GateNow | null;
  // The design and plan gates' block: the producer's documents, changed or
  // not since its previous round.
  docsNow?: DocsNow | null;
  // The phase gate's reviewer: what this round's verifiers found, before it
  // started (_plans/pipeline-efficiency.md #10). From cycle 1.
  verification?: RoundVerification | null;
  // A reviewer from round 2 on, once the gate comment ledger acts: the earlier
  // items judged still open against this delivery
  // (_plans/jev/jev-pilots-implementation.md 7.3). Absent — the switch off —
  // the section is exactly what it was without it.
  stillOpen?: readonly StillOpenItem[] | null;
  cap?: number;
}

type RoundDetail = HistoryDetail | 'collapsed';

// Null when there is nothing to show: no earlier round, and — in a gate's
// first round — nothing the gate already established about the work.
export function renderGateHistory(input: RenderGateHistoryInput): string | null {
  const rounds = input.trail.rounds;
  if (rounds.length === 0) return composeFirstRound(input);
  const cap = input.cap ?? GATE_HISTORY_CAP;

  const details: RoundDetail[] = rounds.map((_, i) => detailAt(i, rounds.length));
  let dropped = 0;
  let text = compose(input, details, dropped);
  // Collapse the digested round first, then drop the oldest — never the newest.
  if (text.length > cap && rounds.length >= 2) {
    details[rounds.length - 2] = 'collapsed';
    text = compose(input, details, dropped);
  }
  while (text.length > cap && dropped < rounds.length - 1) {
    dropped++;
    text = compose(input, details, dropped);
  }
  return text;
}

// The newest round in full, the one before as digests, older ones one line.
function detailAt(i: number, count: number): RoundDetail {
  if (i === count - 1) return 'full';
  return i === count - 2 ? 'digest' : 'collapsed';
}

function compose(input: RenderGateHistoryInput, details: RoundDetail[], dropped: number): string {
  const { position } = input;
  const label = position.label === null ? '' : ` (${position.label})`;
  const parts = [
    budgetHeading(input),
    `Every earlier round of this gate${label}, ` +
      `oldest first: what the producer delivered and what each reviewer decided. These are ` +
      `digests of the submitted results, not the sessions — the full outputs are in ` +
      `\`${input.crDocsDirRel}/steps/\`.`,
  ];
  const rounds = input.trail.rounds;
  if (dropped > 0) {
    const last = rounds[dropped - 1]?.cycle ?? dropped;
    const first = rounds[0]?.cycle ?? 1;
    const span = first === last ? String(first) : `${String(first)}–${String(last)}`;
    parts.push(`### Cycle ${span}\n(left out for length — see the step folders)`);
  }
  for (const [i, round] of rounds.entries()) {
    if (i < dropped) continue;
    const newest = i === rounds.length - 1;
    parts.push(renderRound(round, details.at(i) ?? 'collapsed', newest, input));
  }
  parts.push(...closingBlocks(input));
  return parts.join('\n\n');
}

// A reviewer's first round: no earlier round, so only what the gate already
// knows about the work — this round's verification and the files really
// uncommitted. The cap does not apply: neither block is ever cut.
function composeFirstRound(input: RenderGateHistoryInput): string | null {
  const blocks = closingBlocks(input);
  if (blocks.length === 0) return null;
  const { position } = input;
  const label = position.label === null ? '' : ` (${position.label})`;
  return [
    budgetHeading(input),
    `The first round of this gate${label}: there is no earlier round. What the gate has ` +
      `already established about the work you are reviewing, from its own records:`,
    ...blocks,
  ].join('\n\n');
}

function budgetHeading(input: RenderGateHistoryInput): string {
  const budget = input.gateBudget;
  const counts =
    budget == null
      ? ''
      : `; reviews ${String(budget.reviewRounds)}/${String(budget.roundAllowance)}` +
        `; local check failures ${String(budget.checkFailures)}/${String(budget.checkAllowance)}`;
  return `## Gate history — attempt ${String(input.position.cycle)}${counts}`;
}

// The blocks that close the section, never cut by the cap: the items still
// open (when the ledger acts), this round's verification, then "Now".
function closingBlocks(input: RenderGateHistoryInput): string[] {
  const out: string[] = [];
  const stillOpen = input.stillOpen == null ? null : renderStillOpen(input.stillOpen);
  if (stillOpen !== null) out.push(stillOpen);
  if (input.verification != null) {
    out.push(renderRoundVerification(input.verification, input.position, input.crDocsDirRel));
  }
  out.push(...renderNowBlocks(input));
  return out;
}

/**
 * The "Now" blocks alone — the phase's uncommitted files, the producer's documents since its
 * last delivery: the state of the work as it is, read from git. What a revise keeps of the gate
 * history (verified-review-cycle 5.3): it is checkpoint N's tree, the one the revise edits.
 */
export function renderNowBlocks(input: Pick<RenderGateHistoryInput, 'now' | 'docsNow'>): string[] {
  return [
    ...(input.now === null ? [] : [renderGateNow(input.now)]),
    ...(input.docsNow == null ? [] : [renderDocsNow(input.docsNow)]),
  ];
}

function renderRound(
  round: TrailRound,
  detail: RoundDetail,
  newest: boolean,
  input: RenderGateHistoryInput,
): string {
  const refutedIds = refutedIdsOf(round.refuter);
  const pointToComments = newest && input.reviewCommentsCarryNewest;
  const heading = `### Cycle ${String(round.cycle)}${roundNote(newest, pointToComments)}`;
  const entries: TrailEntry[] = [
    ...(round.producer === null ? [] : [round.producer]),
    ...round.reviewers,
  ];

  if (detail === 'collapsed') {
    const line = entries
      .map((e) => `${e.activityType}: ${digestEntry(e, { detail: 'digest', refutedIds }).oneLine}`)
      .join('; ');
    return `${heading}\n${line}`;
  }

  const lines = [heading];
  for (const entry of entries) {
    // The producer's own delivery is never the ask; a review is, unless the
    // run already has it verbatim under Review Comments.
    const entryDetail: HistoryDetail =
      detail === 'full' && entry.role === 'reviewer' && !pointToComments ? 'full' : 'digest';
    const digest = digestEntry(entry, { detail: entryDetail, refutedIds });
    lines.push(`${entry.activityType}: ${digest.headline}`, ...digest.lines.map((l) => `  ${l}`));
  }
  if (round.refuter !== null) lines.push(refuterLine(round.refuter, refutedIds));
  return lines.join('\n');
}

function roundNote(newest: boolean, pointToComments: boolean): string {
  if (!newest) return '';
  return pointToComments
    ? ' (latest — the Review Comments below are the ask, verbatim)'
    : ' (latest)';
}

function refuterLine(refuter: TrailEntry, refutedIds: ReadonlySet<string>): string {
  if (refuter.result.kind !== 'json') {
    return `${refuter.activityType}: ${digestEntry(refuter, { detail: 'digest', refutedIds }).headline}`;
  }
  return refutedIds.size === 0
    ? `${refuter.activityType}: every finding survived`
    : `${refuter.activityType}: refuted ${[...refutedIds].join(', ')} — not asks`;
}
