// The reviewer's checkpoint brief (verified-review-cycle 5.5, principle 3: "checkpoint N+1 is N
// plus edits; the reviewer sees the diff, confirms what was asked, and reviews only what
// changed"). Given from round 2 on to a reviewer that judged this gate before, beside the cycle
// brief, as a section of its own with its own bound — the cycle brief's 80 lines never cut it:
//
//   findings to answer  one row per finding of the reviewer's last verdict that reached the doer
//                       (`closed-rows.ts`): its id, obligation, target, `toHold` and the reason it
//                       was raised — every one shown, each cut to one line; the reviewer answers
//                       each in `closedRows`
//   open for review     the parts of checkpoint N+1 it reviews: the parts added and changed since
//                       checkpoint N, and the parts whose cited code changed — a claim whose
//                       verdict's reads (`ClaimVerdict.reads`, the digest of every file the one
//                       verifier read) differ between N and N+1, or that read a file the caller
//                       says changed; and a part a changed file names (the doer adapter's
//                       `partsAt`: a developer's `src/a.ts`). The removed parts are named apart
//   the diff            per part, its value before (checkpoint N) and after (N+1)
//                       (`checkpointDiff`), paged: each page at most `pageChars` characters, each
//                       value cut at `valueChars`. Page 1 is in the section; pages 2..P are one
//                       file the caller writes where the reviewer's Read reaches it
//                       (`pagesPath`, the run's step folder) — every page headed `## Page k of P`.
//                       Past `pages` pages, the parts left are named, their values in the delivered
//                       documents
//
// N is the doer delivery the reviewer's last verdict judged; N+1 the gate's latest. Nothing for
// round 1, a reviewer new to the gate (it reviews the whole delivery), a gate where nothing was
// delivered since its last verdict, or a delivery unchanged with nothing owed.
//
// PURE: the deliveries, the changed files and the pages' path are handed in.

import type { ClaimVerdict } from '@rogo/api-schemas';
import { andMore, countOf, oneLine } from '@rogo/api-schemas/primitives';

import { readDelivery, readDoerDelivery } from '../doer-reviewer/delivery.js';

import type { AdaptedDelivery } from './adapter.js';
import { partMatches } from './adapter.js';
import type { Checkpoint, CheckpointDiff, PartChange } from './checkpoint.js';
import { checkpointDiff, checkpointOf, claimPartOf } from './checkpoint.js';
import type { LastVerdictView, OwedClosedRow } from './closed-rows.js';
import { lastVerdictViewOf, owedClosedRowsOf } from './closed-rows.js';
import type { ReviewerRef } from './deliveries.js';

export const CHECKPOINT_BRIEF_LIMITS = {
  // The most characters one page of the diff takes; a part bigger than a page is a page alone.
  pageChars: 12_000,
  // The most pages: past them the parts left are named only.
  pages: 20,
  // The most characters of one value (before or after) shown.
  valueChars: 5000,
  // The most parts the open list names.
  openParts: 80,
  // One line of a row's text.
  text: 240,
} as const;

// The file pages 2..P are written to, in the run's step folder.
export const CHECKPOINT_DIFF_FILE = 'checkpoint-diff.md';

export interface CheckpointBriefInput {
  findingProtocol?: 2;
  run: ReviewerRef;
  // The round this run belongs to (1-based).
  round: number;
  // The gate's deliveries before this run, in the order they finished.
  deliveries: readonly AdaptedDelivery[];
  // The repository files whose content changed between checkpoint N and N+1, outside Rogo's own
  // records (the caller's tree diff of the two deliveries' `deliveredTree`). Absent: not known —
  // only the claim verdicts' reads say what cited code changed.
  changedFiles?: readonly string[];
  // The repo-relative path pages 2..P are written to. Absent: they cannot be written, and the
  // parts past page 1 are named only.
  pagesPath?: string;
}

// Why a part is open for review.
export type OpenReason = 'added' | 'changed' | 'cited_code_changed';

export interface OpenPart {
  part: string;
  reason: OpenReason;
  // The cited files that changed, for `cited_code_changed`.
  files?: string[];
}

export interface CheckpointBrief {
  // The section.
  text: string;
  // Pages 2..P, as the one file the caller writes to `pagesPath`; null when the diff is one page
  // or no path was given.
  pages: string | null;
  pageCount: number;
  rows: OwedClosedRow[];
  open: OpenPart[];
  removed: string[];
}

/** The reviewer's checkpoint brief for this run, or null when it has none (see the header). */
export function renderCheckpointBrief(input: CheckpointBriefInput): CheckpointBrief | null {
  if (input.round < 2) return null;
  const view = lastVerdictViewOf(input.deliveries, input.run, input.round);
  const latest = view?.since.at(-1);
  if (view === null || latest === undefined) return null;
  const rows = owedClosedRowsOf(input.deliveries, input.run, input.round) ?? [];
  const pair = comparable(view.judged?.delivery, latest.delivery);
  const before =
    pair === null || view.judged === null
      ? null
      : checkpointOf(pair.prev, { round: view.judged.round });
  const after =
    pair === null ? null : checkpointOf(pair.next, { round: latest.round, previous: before });
  const diff = before === null || after === null ? null : checkpointDiff(before, after);
  const open =
    diff === null || before === null || after === null
      ? []
      : openPartsOf(diff, before, after, latest.delivery, input.changedFiles ?? []);
  const removed = diff?.removed.map((change) => change.part) ?? [];
  if (diff !== null && rows.length === 0 && open.length === 0 && removed.length === 0) return null;
  const pages = diff === null ? [] : pagesOf(diff);
  const lines = [
    `## Checkpoint review (round ${String(input.round)})`,
    '',
    checkpointIntroduction(view.judged, latest, input.findingProtocol),
    ...rowLines(rows),
    ...openLines(diff, open, removed, input.findingProtocol),
    ...diffLines(input, pages),
  ];
  const overflow = input.pagesPath === undefined ? [] : filedPages(pages);
  return {
    text: lines.join('\n'),
    pages:
      overflow.length === 0
        ? null
        : overflow.map((page, i) => pageText(page, i + 2, pages.length)).join('\n\n'),
    pageCount: pages.length,
    rows,
    open,
    removed,
  };
}

/**
 * The two deliveries' delivered trees (`deliveredTree`, a worktree-writing doer's) — what the
 * caller diffs for `changedFiles`; null when either has none.
 */
export function deliveredTreesOf(
  input: Pick<CheckpointBriefInput, 'run' | 'round' | 'deliveries'>,
): {
  from: string;
  to: string;
} | null {
  if (input.round < 2) return null;
  const view = lastVerdictViewOf(input.deliveries, input.run, input.round);
  const from = treeOf(view?.judged?.delivery);
  const to = treeOf(view?.since.at(-1)?.delivery);
  return from === null || to === null || from === to ? null : { from, to };
}

function treeOf(delivery: AdaptedDelivery | undefined): string | null {
  const output = delivery?.record.outputData;
  const value =
    output === undefined || output === null
      ? null
      : readDoerDelivery(output).delivered.deliveredTree;
  return value !== null && value !== '' ? value : null;
}

function contractIdOf(delivery: AdaptedDelivery): string | null {
  const output = delivery.record.outputData;
  return output === null ? null : readDelivery(output).contractId;
}

// The two doer deliveries when they can be compared part by part: the same producer, the same
// contract, a doer adapter on both.
function comparable(
  prev: AdaptedDelivery | undefined,
  next: AdaptedDelivery,
): { prev: AdaptedDelivery; next: AdaptedDelivery } | null {
  if (prev === undefined) return null;
  if (prev.record.activityType !== next.record.activityType) return null;
  if (contractIdOf(prev) !== contractIdOf(next)) return null;
  if (prev.contract.reviewProtocol.side !== 'doer' || next.contract.reviewProtocol.side !== 'doer')
    return null;
  return { prev, next };
}

// ── open for review ─────────────────────────────────────────────────────────

function openPartsOf(
  diff: CheckpointDiff,
  before: Checkpoint,
  after: Checkpoint,
  latest: AdaptedDelivery,
  changedFiles: readonly string[],
): OpenPart[] {
  const open: OpenPart[] = [
    ...diff.changed.map((change) => ({ part: change.part, reason: 'changed' as const })),
    ...diff.added.map((change) => ({ part: change.part, reason: 'added' as const })),
  ];
  const seen = new Set(open.map((entry) => entry.part));
  const cited = citedChanges(before, after, latest, changedFiles);
  for (const part of after.parts) {
    const files = cited.get(part.part);
    if (files !== undefined && !seen.has(part.part)) {
      const sorted = [...files].toSorted((a, b) => a.localeCompare(b));
      open.push({ part: part.part, reason: 'cited_code_changed', files: sorted });
    }
  }
  return open;
}

// Each part of `after` whose cited code changed, with the files: a claim whose verifier read a
// file whose digest moved between the checkpoints, or a file the caller says changed; and a part a
// changed file names (a developer's reported file).
function citedChanges(
  before: Checkpoint,
  after: Checkpoint,
  latest: AdaptedDelivery,
  changedFiles: readonly string[],
): Map<string, Set<string>> {
  const cited = new Map<string, Set<string>>();
  const cite = (part: string, file: string): void => {
    const files = cited.get(part) ?? new Set<string>();
    files.add(file);
    cited.set(part, files);
  };
  const changed = new Set(changedFiles);
  const earlier = new Map(before.claimVerdicts.map((verdict) => [verdict.claimId, verdict]));
  for (const verdict of after.claimVerdicts) {
    for (const file of movedReads(earlier.get(verdict.claimId), verdict, changed)) {
      cite(claimPartOf(verdict.claimId), file);
    }
  }
  const adapter = latest.contract.reviewProtocol;
  if (adapter.side !== 'doer' || adapter.partsAt === undefined) return cited;
  for (const file of changedFiles) {
    const patterns = adapter.partsAt(file, latest.payload);
    for (const part of after.parts) {
      if (partMatches(part.part, patterns)) cite(part.part, file);
    }
  }
  return cited;
}

// The files a claim's verdict read that the caller says changed, or — where the earlier checkpoint
// has a verdict on it — whose digest is not the one that verdict read, or that it read and this
// one no longer does. A claim new since then is open as an added or changed part already.
function movedReads(
  prev: ClaimVerdict | undefined,
  next: ClaimVerdict,
  changed: ReadonlySet<string>,
): string[] {
  const earlier = new Map((prev?.reads ?? []).map((read) => [read.path, read.digest]));
  const moved = (path: string, digest: string | null): boolean =>
    changed.has(path) || (prev !== undefined && earlier.get(path) !== digest);
  const files = new Set<string>();
  for (const read of next.reads) if (moved(read.path, read.digest)) files.add(read.path);
  if (prev !== undefined) {
    const now = new Set(next.reads.map((read) => read.path));
    for (const read of prev.reads) if (!now.has(read.path)) files.add(read.path);
  }
  return [...files];
}

// ── rendering ───────────────────────────────────────────────────────────────

type CheckpointDelivery = LastVerdictView<AdaptedDelivery>['last'];

function checkpointIntroduction(
  judged: CheckpointDelivery | null,
  latest: CheckpointDelivery,
  protocol?: 2,
) {
  if (judged === null)
    return `The round-${String(latest.round)} delivery is the one in front of you.`;
  if (protocol === 2)
    return `Compare the delivery you judged (record \`${judged.delivery.record.id}\`) with this delivery (record \`${latest.delivery.record.id}\`). Check open findings, changes and affected dependencies. This comparison does not replace a full recheck or a phase-base comparison.`;
  return `You last judged the round-${String(judged.round)} delivery (record \`${judged.delivery.record.id}\`). The round-${String(latest.round)} delivery (record \`${latest.delivery.record.id}\`) is that checkpoint plus the doer's edits. Confirm what your findings asked, and review what is open below; a part not open is as you judged it, and so is the code it cites.`;
}

function rowLines(rows: readonly OwedClosedRow[]): string[] {
  if (rows.length === 0) return [];
  return [
    '',
    `### Findings to answer (${countOf(rows.length, 'row')})`,
    '',
    rows.some((row) => row.origin !== undefined)
      ? 'Answer each id once in closedRows. Use closed with evidence locators for a proved fix, accepted_dispute with a reason in note for convincing counterevidence, or not_closed with the unmet condition in note. For each not_closed keep one blocking finding with predecessor set to the listed id. Do not close a missing dependency.'
      : 'Your last verdict sent these back, and the doer revised on them. Answer every one in `closedRows`, by its id: `{ id, status, evidence, note? }` — `closed` when the revised work now holds what its `toHold` asks, `evidence` naming the places that show it (a part of the work, `claim:<id>`, a `path:line`); `not_closed` when it does not, and keep its dispute and blocking finding. A row left out, an id not listed here, or `closed` without evidence is refused.',
    '',
    ...rows.map((row) => {
      const on = row.target === null ? '' : ` on \`${row.target}\``;
      const show = (text: string) =>
        row.origin === undefined ? oneLine(text, CHECKPOINT_BRIEF_LIMITS.text) : text;
      const hold = row.toHold === null ? '' : ` — to hold: ${show(row.toHold)}`;
      const response =
        row.response === undefined
          ? ''
          : ' — ' +
            row.response.status +
            ': ' +
            row.response.proof +
            ' ' +
            row.response.parts.join(', ');
      const about =
        row.obligationId === null ? 'a defect in this change' : `\`${row.obligationId}\``;
      return `- \`${row.id}\` — ${about} (${row.producer})${on}${hold} — you said: ${show(row.reason)}${response}`;
    }),
  ];
}

function openLines(
  diff: CheckpointDiff | null,
  open: readonly OpenPart[],
  removed: readonly string[],
  findingProtocol?: 2,
): string[] {
  if (diff === null) {
    return [
      '',
      '### Open for review',
      '',
      'The delivery cannot be compared with the one you judged part by part (its producer or contract changed): review it whole.',
    ];
  }
  const lines = ['', '### Open for review', ''];
  if (open.length === 0) {
    lines.push(
      findingProtocol === 2
        ? 'The comparison identified no changed parts or cited files. Check outstanding findings even without an edit.'
        : 'No part changed and no cited code changed since the delivery you judged.',
    );
  } else {
    lines.push(
      findingProtocol === 2
        ? `${countOf(open.length, 'part')} changed or cite changed code:`
        : `${countOf(open.length, 'part')} — review these; every other part is unchanged, and so is the code it cites:`,
      '',
      ...andMore(
        open.map((entry) => `- \`${oneLine(entry.part, 160)}\` — ${reasonText(entry)}`),
        CHECKPOINT_BRIEF_LIMITS.openParts,
      ),
    );
  }
  if (removed.length > 0) {
    lines.push(
      '',
      `Removed: ${andMore(
        removed.map((part) => `\`${oneLine(part, 160)}\``),
        CHECKPOINT_BRIEF_LIMITS.openParts,
      ).join(', ')}.`,
    );
  }
  return lines;
}

function reasonText(entry: OpenPart): string {
  if (entry.reason !== 'cited_code_changed') return entry.reason;
  const files = (entry.files ?? []).map((file) => `\`${file}\``);
  return `unchanged, but code it cites changed: ${andMore(files, 5).join(', ')}`;
}

// The diff as pages of part blocks.
function pagesOf(diff: CheckpointDiff): string[][] {
  const blocks = [...diff.changed, ...diff.added, ...diff.removed].map((change) => blockOf(change));
  const pages: string[][] = [];
  let page: string[] = [];
  let size = 0;
  for (const block of blocks) {
    if (page.length > 0 && size + block.length > CHECKPOINT_BRIEF_LIMITS.pageChars) {
      pages.push(page);
      page = [];
      size = 0;
    }
    page.push(block);
    size += block.length;
  }
  if (page.length > 0) pages.push(page);
  return pages;
}

function kindOf(change: PartChange): 'added' | 'removed' | 'changed' {
  if (change.before === null) return 'added';
  return change.after === null ? 'removed' : 'changed';
}

function blockOf(change: PartChange): string {
  const kind = kindOf(change);
  return [
    `${BLOCK_HEAD}\`${change.part}\` — ${kind}`,
    '',
    ...(change.before === null ? [] : ['Before:', '', ...valueLines(change.before.value), '']),
    ...(change.after === null ? [] : ['After:', '', ...valueLines(change.after.value)]),
  ]
    .join('\n')
    .trimEnd();
}

function valueLines(value: unknown): string[] {
  const markdown = typeof value === 'string';
  const text = markdown ? value : JSON.stringify(value ?? null, null, 2);
  const max = CHECKPOINT_BRIEF_LIMITS.valueChars;
  const shown =
    text.length <= max
      ? text
      : `${text.slice(0, max)}\n… (cut: ${String(text.length - max)} more characters — the whole part is in the delivered documents)`;
  // Four backticks: a value may hold a fenced block of its own.
  return [markdown ? '````markdown' : '````json', shown, '````'];
}

// The pages the file holds: 2 up to the last one the bound allows.
function filedPages(pages: readonly string[][]): string[][] {
  return pages.slice(1, CHECKPOINT_BRIEF_LIMITS.pages);
}

function diffLines(input: CheckpointBriefInput, pages: readonly string[][]): string[] {
  if (pages.length === 0) return [];
  const total = pages.length;
  const shown = input.pagesPath === undefined ? 1 : Math.min(total, CHECKPOINT_BRIEF_LIMITS.pages);
  const first = pages[0] ?? [];
  const lines = ['', `### The diff — page 1 of ${String(total)}`, ''];
  if (total > 1) lines.push(pagingLine(input.pagesPath, total, shown), '');
  lines.push(first.join('\n\n'));
  const unpaged = pages.slice(shown).flat();
  if (unpaged.length > 0) {
    lines.push(
      '',
      `Past page ${String(shown)}, ${countOf(unpaged.length, 'part')} not shown — read them in the delivered documents: ${andMore(
        unpaged.map((block) => block.split('\n', 1)[0]?.slice(BLOCK_HEAD.length) ?? ''),
        CHECKPOINT_BRIEF_LIMITS.openParts,
      ).join('; ')}.`,
    );
  }
  return lines;
}

// What each diff block's first line starts with: its part follows.
const BLOCK_HEAD = '#### ';

// Where pages 2..P are, or that they could not be given.
function pagingLine(pagesPath: string | undefined, total: number, shown: number): string {
  if (pagesPath === undefined) {
    return `The diff runs to ${String(total)} pages and only page 1 could be given: the parts past it are named below.`;
  }
  const where = shown === 2 ? 'page 2 is' : `pages 2–${String(shown)} are`;
  return `The diff runs to ${String(total)} pages: page 1 is below, ${where} in \`${pagesPath}\` — read it before you answer (\`cr_record\` part \`documents\`, \`id\` that path, where your tools include it); each page starts with \`## Page <k> of ${String(total)}\`.`;
}

function pageText(page: readonly string[], k: number, total: number): string {
  return [`## Page ${String(k)} of ${String(total)}`, '', page.join('\n\n')].join('\n');
}
