// The gate comment ledger's items (_plans/jev/jev-pilots-implementation.md 5.1, #21): what a
// gate's earlier rounds asked the producer to change, one item per ask, read from the gate trail —
// the step folders every reviewer delivers into, headless, hosted or in a person's own editor.
//
//   - A reviewer's verdict is read the way the reconciler reads it: its step's DeliverableSpec on
//     the file it committed (a `.md` the spec does not read, as the gate history reads it). Only a
//     rejection asks for anything.
//   - A structured rejection's items are its contract's asks (`reviewAsks`: findings, must-fixes,
//     questions); a finding the L3 refuter killed is none.
//   - A prose rejection (a `VERDICT:` file, a verifier's failed report) is split on its list items
//     — a report on its failing commands — and the text around them; else it is one item.
//   - An item that lists several asks is split on its sentences, one item per ask, the sentences
//     around an ask kept with it.
//   - An item's key is a hash of its normalised text and its anchor (a file, not its line; a
//     design section; a plan phase), so the same ask raised again — by the same reviewer or
//     another, in a later round — is one item.
//
// Pure, but for the line a contract that throws on its own input leaves.

import {
  type FindingHistoryRow,
  readDeliveryRunPart,
  readReviewerVerdict,
} from '@rogo/api-schemas';
import { collapseWhitespace } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../../logger.js';
import { shortDigest } from '../../../../shared/core/domain/content-digest.js';
import { getDeliverableSpec, hasDeliverableSpec } from '../../deliverables/roster.js';
import { parseVerdict } from '../../deliverables/verdict.js';
import { refutedIdsOf, reportOf } from '../../gate-history/digest.js';
import type { TrailEntry, TrailRound } from '../../gate-history/trail.js';
import { findingHistoryOf } from '../../review-protocol/finding-history.js';
import type { ReviewAsk } from '../../structured-contract/contract.js';
import { factsOf } from '../../structured-contract/history-text.js';
import { contractAsks } from './review-asks.js';

export interface LedgerItem {
  readonly originId?: string;
  readonly key: string;
  // The reviewer that raised it first.
  readonly reviewer: string;
  // Every round it was raised in, oldest first.
  readonly raisedIn: readonly number[];
  // Where it points, as the reviewer wrote it; null when nowhere in particular.
  readonly at: string | null;
  // The repository file it cites, when it cites one.
  readonly file: string | null;
  // The reviewer's weight on it (`must_fix`, `blocking`, …), when it has one.
  readonly weight: string | null;
  // The ask, in the reviewer's words.
  readonly text: string;
  // What the reviewer pointed at (quoted code, evidence, a condition); null when nothing.
  readonly evidence: string | null;
}

export type EntryVerdict = 'approved' | 'rejected' | 'no_verdict';

interface ReadEntry {
  readonly verdict: EntryVerdict;
  // The contract payload, for a structured step.
  readonly payload: Record<string, unknown> | null;
  // A prose verdict's comments or a report's body.
  readonly comments: string | null;
  readonly contractId: string | null;
}

const NO_VERDICT: ReadEntry = {
  verdict: 'no_verdict',
  payload: null,
  comments: null,
  contractId: null,
};

// A `.md` delivery the step's spec does not read — a verdict file written for a step that has since
// become a contract — read as the gate history reads it: its `VERDICT:` line or its
// `RESULT:` line.
function proseEntry(content: string): ReadEntry {
  const verdict = parseVerdict(content);
  if (verdict !== null) {
    const outcome = verdict.outcome;
    return {
      verdict: outcome === 'approved' || outcome === 'rejected' ? outcome : 'no_verdict',
      payload: null,
      comments: verdict.comments ?? null,
      contractId: null,
    };
  }
  const report = reportOf(content);
  if (report === null) return NO_VERDICT;
  const body = report.body.trim();
  return {
    verdict: report.passed ? 'approved' : 'rejected',
    payload: null,
    comments: body === '' ? null : body,
    contractId: null,
  };
}

// What a reviewer's delivery says, read by its step's DeliverableSpec — the reader the reconciler
// uses for a person's delivery and the executor's commit alike — or, for a `.md` file the spec
// does not read, as the gate history reads it. An end marker, a refused submit, or a file neither
// reads is no verdict.
export function readEntry(entry: TrailEntry): ReadEntry {
  const result = entry.result;
  if (result.kind === 'marker' || result.kind === 'refused') return NO_VERDICT;
  if (entry.record && readDeliveryRunPart(entry.record.outputData).findingProtocol === 2) {
    const stored = readReviewerVerdict(entry.record.outputData);
    if (stored.decision !== null)
      return {
        verdict: stored.decision,
        contractId: stored.contractId,
        comments: stored.comments,
        payload: stored.payload,
      };
  }
  const prose = (): ReadEntry => (result.kind === 'md' ? proseEntry(result.content) : NO_VERDICT);
  if (!hasDeliverableSpec(entry.activityType)) return prose();
  const spec = getDeliverableSpec(entry.activityType);
  const content = result.kind === 'json' ? JSON.stringify(result.payload) : result.content;
  let validation: ReturnType<typeof spec.validate>;
  try {
    validation = spec.validate(content);
  } catch (error) {
    // A contract this process never registered: the entry reads as prose.
    getLogger().debug(
      { err: error, stepActivityType: entry.activityType },
      'gate_ledger.entry.unvalidated',
    );
    return prose();
  }
  if (!validation.ok) return prose();
  const outcome = validation.result.outcome;
  return {
    verdict: outcome === 'approved' || outcome === 'rejected' ? outcome : 'no_verdict',
    payload: validation.result.payload,
    comments: validation.result.comments,
    contractId: spec.contractId ?? null,
  };
}

// ── Splitting ────────────────────────────────────────────────────────────────────────────────

const BULLETS = new Set(['-', '*', '•']);
const DIGITS = /^\d{1,3}$/;

// A list item's text (`- x`, `* x`, `• x`, `1. x`, `2) x`), or null for any other line.
export function listItemText(line: string): string | null {
  const trimmed = line.trimStart();
  const space = trimmed.search(/\s/);
  if (space <= 0) return null;
  const marker = trimmed.slice(0, space);
  const numbered =
    (marker.endsWith('.') || marker.endsWith(')')) && DIGITS.test(marker.slice(0, -1));
  if (!BULLETS.has(marker) && !numbered) return null;
  return trimmed.slice(space).trim();
}

// A verifier's command line, as `infrastructure/agents/system/verify.ts` writes it —
// `$ <command> (exit <n>)` — and its exit code; null for any other line.
function commandExit(line: string): number | null {
  const trimmed = line.trimEnd();
  if (!trimmed.startsWith('$ ') || !trimmed.endsWith(')')) return null;
  const open = trimmed.lastIndexOf('(exit ');
  if (open === -1) return null;
  const code = trimmed.slice(open + '(exit '.length, -1);
  return /^-?\d{1,4}$/.test(code) ? Number(code) : null;
}

const SENTENCE_BREAK = /(?<=[.!?])\s+(?=\S)/;

// The words a sentence that asks for something opens on.
const IMPERATIVES = new Set([
  'add',
  'answer',
  'assert',
  'bound',
  'change',
  'check',
  'cite',
  'clarify',
  'cover',
  'define',
  'delete',
  'describe',
  'document',
  'drop',
  'enforce',
  'ensure',
  'explain',
  'extract',
  'fix',
  'guard',
  'handle',
  'include',
  'keep',
  'limit',
  'link',
  'list',
  'log',
  'make',
  'mark',
  'merge',
  'move',
  'name',
  'record',
  'remove',
  'rename',
  'replace',
  'restore',
  'return',
  'say',
  'show',
  'specify',
  'split',
  'state',
  'stop',
  'test',
  'update',
  'use',
  'validate',
  'verify',
  'write',
]);
const MODAL = /\b(?:must|should|needs? to|has to|have to)\b/i;

function firstWords(sentence: string): string[] {
  return sentence
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.replaceAll(/[^a-z]/g, ''));
}

// A sentence that asks for something: it opens on an instruction, or says what must be done.
function isAsk(sentence: string): boolean {
  const [first = '', second = ''] = firstWords(sentence);
  const verb = first === 'please' ? second : first;
  return IMPERATIVES.has(verb) || MODAL.test(sentence);
}

// An item that lists several asks, one item per ask: the sentences before the first ask go with
// it, a sentence after an ask stays with that ask. Fewer than two asks: the item as it is.
export function splitCompound(text: string): string[] {
  const whole = collapseWhitespace(text);
  if (whole === '') return [];
  const sentences = whole.split(SENTENCE_BREAK).filter((s) => s !== '');
  if (sentences.filter((s) => isAsk(s)).length < 2) return [whole];
  const groups: string[][] = [];
  let lead: string[] = [];
  for (const sentence of sentences) {
    if (isAsk(sentence)) {
      groups.push([...lead, sentence]);
      lead = [];
    } else if (groups.length === 0) {
      lead.push(sentence);
    } else {
      groups.at(-1)?.push(sentence);
    }
  }
  return groups.map((g) => g.join(' '));
}

// Lines joined into paragraphs, a blank line between two.
function paragraphs(lines: readonly string[]): string[] {
  const out: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (current.length > 0) out.push(current.join(' '));
      current = [];
    } else {
      current.push(line.trim());
    }
  }
  if (current.length > 0) out.push(current.join(' '));
  return out;
}

// A verifier's failed report: one item per failing command, with the output under it, and the
// text before the first command. Null when the text names no command.
function commandItems(lines: readonly string[]): string[] | null {
  const starts = lines.flatMap((line, i) => (commandExit(line) === null ? [] : [i]));
  const first = starts.at(0);
  if (first === undefined) return null;
  const blocks = starts.map((start, n) => lines.slice(start, starts.at(n + 1) ?? lines.length));
  const failing = blocks
    // A command that passed is no ask.
    .filter((block) => commandExit(block[0] ?? '') !== 0)
    .map((block) =>
      block
        .filter((line) => line.trim() !== '')
        .map((line) => line.trimEnd())
        .join('\n')
        .trim(),
    );
  return [...paragraphs(lines.slice(0, first)), ...failing];
}

// A verdict's list: each item (its indented lines continue it), and each paragraph around the
// list an item of its own.
function listItems(lines: readonly string[]): string[] {
  const out: string[] = [];
  let prose: string[] = [];
  let item: string[] = [];
  const close = (): void => {
    if (item.length > 0) out.push(item.join(' '));
    item = [];
  };
  for (const line of lines) {
    const listed = listItemText(line);
    if (listed !== null) {
      out.push(...paragraphs(prose));
      prose = [];
      close();
      item = [listed];
    } else if (item.length > 0 && line.trim() !== '' && line !== line.trimStart()) {
      item.push(line.trim());
    } else {
      close();
      prose.push(line);
    }
  }
  close();
  out.push(...paragraphs(prose));
  return out.filter((s) => s !== '');
}

// A prose rejection, split: a report on its failing commands; a verdict on its list items, the
// paragraphs around the list each an item of their own; else the whole text, one item.
export function splitProse(text: string): string[] {
  const lines = text.split('\n');
  const commands = commandItems(lines);
  if (commands !== null) return commands;
  if (lines.some((line) => listItemText(line) !== null)) return listItems(lines);
  const whole = collapseWhitespace(text);
  return whole === '' ? [] : [whole];
}

// ── Keys ─────────────────────────────────────────────────────────────────────────────────────

const TRAILING = new Set(['.', '!', '?', ';', ':', ',']);

function normalise(text: string): string {
  let out = collapseWhitespace(text.normalize('NFKC').toLowerCase());
  out = listItemText(out) ?? out;
  let end = out.length;
  while (end > 0 && TRAILING.has(out.charAt(end - 1))) end -= 1;
  return out.slice(0, end).trimEnd();
}

export function itemKey(anchor: string | null, text: string): string {
  return shortDigest(`${normalise(anchor ?? '')}\n${normalise(text)}`, 16);
}

// ── Items ────────────────────────────────────────────────────────────────────────────────────

// One ask as one review raised it, in one round.
interface Raised {
  readonly originId?: string;
  readonly key: string;
  readonly reviewer: string;
  readonly cycle: number;
  readonly at: string | null;
  readonly file: string | null;
  readonly weight: string | null;
  readonly text: string;
  readonly evidence: string | null;
}

// An ask read out of prose: it points nowhere and has no id or rank, so it is never a panel's
// item (_plans/review-panels.md 1.3).
export function proseAsk(text: string): ReviewAsk {
  return {
    at: null,
    anchor: null,
    file: null,
    weight: null,
    id: null,
    rank: null,
    facts: [text],
    evidence: [],
  };
}

function asksOf(read: ReadEntry, refutedIds: ReadonlySet<string>): ReviewAsk[] {
  if (read.payload === null) return splitProse(read.comments ?? '').map((t) => proseAsk(t));
  const own =
    read.contractId === null ? null : contractAsks(read.contractId, read.payload, refutedIds);
  if (own !== null) return own;
  // A contract that names no asks: what its payload says in words.
  const words = [...factsOf(read.payload['comments']), ...factsOf(read.payload['summary'])];
  return words.flatMap((w) => splitProse(w)).map((t) => proseAsk(t));
}

export function trailFindings(rounds: readonly TrailRound[]): FindingHistoryRow[] {
  return findingHistoryOf(
    rounds.flatMap((round) =>
      [round.producer, ...round.reviewers].flatMap((entry) =>
        entry?.record ? [entry.record] : [],
      ),
    ),
  );
}

function findingAsks(
  entry: TrailEntry,
  cycle: number,
  refutedIds: ReadonlySet<string>,
): Raised[] | null {
  const record = entry.record;
  if (!record || readDeliveryRunPart(record.outputData).findingProtocol !== 2) return null;
  return findingHistoryOf([record])
    .filter((row) => !refutedIds.has(row.findingId) && !refutedIds.has(row.id))
    .map((row) => ({
      key: row.id,
      originId: row.id,
      cycle,
      reviewer: row.reviewer,
      at: row.anchor ?? null,
      file: row.files?.at(0) ?? null,
      weight: 'blocking',
      text: row.problem,
      evidence: row.toHold,
    }));
}

// What one reviewer's delivery in one round asked for: nothing unless it rejected.
export function raisedBy(
  entry: TrailEntry,
  cycle: number,
  refutedIds: ReadonlySet<string> = new Set(),
): Raised[] {
  const read = readEntry(entry);
  if (read.verdict !== 'rejected') return [];
  const findings = findingAsks(entry, cycle, refutedIds);
  if (findings !== null) return findings;
  return asksOf(read, refutedIds).flatMap((ask) => {
    const evidence = ask.evidence.filter((e) => e.trim() !== '').join('\n');
    return splitCompound(ask.facts.join(' ')).map((text) => ({
      key: itemKey(ask.anchor, text),
      reviewer: entry.activityType,
      cycle,
      at: ask.at,
      file: ask.file,
      weight: ask.weight,
      text,
      evidence: evidence === '' ? null : evidence,
    }));
  });
}

// What a round's reviews asked for, every reviewer's.
export function raisedIn(round: TrailRound): Raised[] {
  const refutedIds = refutedIdsOf(round.refuter);
  return round.reviewers.flatMap((entry) => raisedBy(entry, round.cycle, refutedIds));
}

// The ledger of the rounds given: every item their rejections asked for, once each, in the order
// first raised.
export function ledgerItems(rounds: readonly TrailRound[]): LedgerItem[] {
  const byKey = new Map<string, LedgerItem>();
  const ordered = rounds.toSorted((a, b) => a.cycle - b.cycle);
  const resolved = new Set(
    trailFindings(ordered)
      .filter((row) => row.owner === null)
      .map((row) => row.id),
  );
  for (const round of ordered) {
    for (const raised of raisedIn(round)) {
      if (raised.originId !== undefined && resolved.has(raised.originId)) continue;
      const known = byKey.get(raised.key);
      if (known === undefined) {
        const { cycle, ...rest } = raised;
        byKey.set(raised.key, { ...rest, raisedIn: [cycle] });
      } else if (!known.raisedIn.includes(raised.cycle)) {
        byKey.set(raised.key, { ...known, raisedIn: [...known.raisedIn, raised.cycle] });
      }
    }
  }
  return [...byKey.values()];
}

// ── The round's verdict ──────────────────────────────────────────────────────────────────────

// Whether a rejection had findings and the refuter killed every one: the gate passes it.
function refutedAway(entry: TrailEntry, cycle: number, refutedIds: ReadonlySet<string>): boolean {
  if (refutedIds.size === 0) return false;
  return raisedBy(entry, cycle).length > 0 && raisedBy(entry, cycle, refutedIds).length === 0;
}

// The gate's own verdict on a round, from what its reviewers delivered: every reviewer approving
// under the gate's policy (a rejection the refuter emptied counts as passed, as the gate counts
// it); a rejection otherwise; no verdict when nobody reviewed, or a reviewer delivered none and
// nobody rejected.
export function roundVerdict(round: TrailRound, policy: 'all' | 'majority'): EntryVerdict {
  const refutedIds = refutedIdsOf(round.refuter);
  const verdicts = round.reviewers.map((entry): EntryVerdict => {
    const verdict = readEntry(entry).verdict;
    return verdict === 'rejected' && refutedAway(entry, round.cycle, refutedIds)
      ? 'approved'
      : verdict;
  });
  if (verdicts.length === 0) return 'no_verdict';
  const approvals = verdicts.filter((v) => v === 'approved').length;
  const approved =
    policy === 'all' ? approvals === verdicts.length : approvals > verdicts.length / 2;
  if (approved) return 'approved';
  return verdicts.includes('rejected') ? 'rejected' : 'no_verdict';
}
