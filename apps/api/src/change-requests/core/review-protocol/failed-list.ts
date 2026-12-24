// The failed list (obligation-list-review-and-scoped-revision Phase 2): what a failed review round
// failed on, one entry per rejection, handed to the next doer to fix on top of its previous work.
//
//   reviewer  an agent reviewer's dispute of one obligation on one producer's list, with the
//             reason, and `toHold` and the anchor of the blocking finding that names it — stamped
//             on the reviewer's own output by `structured-contract/obligations.ts` (`outputOf`).
//             A finding that names its files (a final review's issue) gives one entry per file,
//             anchored to it; so does each of the gate's own send-back reasons (a functional area
//             finding — final-review-sends-fixes-to-developer 1.2, 1.3)
//   verifier  a failed verification: its failing output, and the repository files it names
//   person    a person's send-back: one entry per comment of a structured verdict; the whole text
//             of a plain one
//
// The same obligation id on two producers' lists is two entries. A dispute aimed at an upstream
// producer (a code review disputing a design obligation) is still an entry: the current doer fixes
// it in its own work; the upstream producer's answers are not rewritten.
//
// PURE and deterministic: the gate cycle (`shared-steps.ts`, run in the Temporal workflow sandbox)
// builds the round's list with `failedListOfRound` from the outputs it already holds. A verdict's
// parts — its stamped lists, its comments, its verdict payload — are read through the contract
// reader (`readReviewerVerdict`, `@rogo/api-schemas`, which the workflow bundle already loads:
// `run-rounds.ts`), never by key (plan-review-on-the-shared-doer-reviewer-base 6.2); on every
// record it reads what the keys read, so a recorded history replays as it did.

import {
  type FailedEntryRecord,
  failedEntrySchema,
  readDeliveryPayloads,
  readReviewerVerdict,
} from '@rogo/api-schemas';
import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { completionFailedEntries } from '../doer-reviewer/completion-review-reasons.js';
import type { ReviseDirection } from './revise-direction.js';

export type { ReviewerFailedInput } from './finding-projection.js';

import {
  type FailedListFinding,
  type FailedListProducer,
  projectReviewerFindings,
  type ReviewerFailedInput,
} from './finding-projection.js';

// One entry, told apart by `source` — the one failed-entry schema's type (`failedEntrySchema`,
// `@rogo/api-schemas`, which the delivery reader and the web parse a stored list by):
//   plan      a planned failure: its phase and step, the delivery it failed in, the reason, the
//             files it names
//   reviewer  `reviewer` is the reviewer's activity type (`design_review_l2`), `producer` the
//             attested producer key (`solution_architect`, `developer@phase-2`); `ledgerDigest`
//             the producer's list digest the reviewer attested (`attestedLedgers`),
//             `deliveryRecordId` the producer delivery the review was made on, `reason` the
//             dispute's (its `upstreamConformance` row), `toHold` / `anchor` / `findingId` from
//             its blocking finding. `file`: the one file of the finding this entry is for, where
//             its finding named files — the same obligation then has an entry per file, told apart
//             by it. `target`: the one part of the reviewed delivery its blocking finding targets
//             (verified-review-cycle 5.2, `finding-target.ts`), in the doer's part vocabulary
//             (`file src/a.ts`, `claim k3`, `P2.S1`); absent, the finding was bound to no part — a
//             reviewer that takes no target, or an entry stamped before. Never part of the entry's
//             id; obligation + target is its concern (`concern-key.ts`)
//   verifier  `reviewer` is `local_verification`; `output` the failing output
//             (`outputData.comments`, `formatFailures`), `files` the repo-relative paths it names
//             (parsed; may be empty)
//   person    `reviewer` is the validator type the person answered for; `comment` one per comment
//             of a structured verdict, the whole text of a plain one
export type FailedEntry = FailedEntryRecord;

/**
 * A failed entry's id in its list (obligation-list-review-and-scoped-revision 3.2): what a revise
 * submit's `fixes` rows name. `<source>:<producer>:<obligationId>` for a reviewer's dispute;
 * `<source>:<reviewer>:<n>` for a verifier's or a person's, `n` its 1-based position in the list
 * — the number the doer's `failed_list` section shows it under.
 */
export function failedEntryId(entry: FailedEntry, index: number): string {
  if (entry.source === 'verifier' && entry.completion !== undefined)
    return `completion:${encodeURIComponent(entry.completion.action.conditionId)}`;
  if (entry.source === 'plan')
    return `plan:${encodeURIComponent(entry.phaseId)}:${encodeURIComponent(entry.stepId)}`;
  if (entry.source !== 'reviewer') return `${entry.source}:${entry.reviewer}:${String(index + 1)}`;
  if (entry.origin?.protocol === 2) return entry.origin.id;
  const about = entry.obligationId ?? `defect:${entry.findingId ?? String(index + 1)}`;
  const id = `reviewer:${entry.producer}:${about}`;
  return entry.file === undefined ? id : `${id}@${entry.file}`;
}

/** Each entry's id, in the list's order. */
export function failedEntryIds(entries: readonly FailedEntry[]): string[] {
  return entries.map((entry, index) => failedEntryId(entry, index));
}

// The output key a reviewer's list is stamped under (spelled out where it is read, as a literal).
export const FAILED_LIST_KEY = 'failedList';

/** The `failedList` field of a call, a context or a record: present only when it holds an entry. */
export function failedListField(entries: readonly FailedEntry[] | undefined): {
  failedList?: FailedEntry[];
} {
  return entries === undefined || entries.length === 0 ? {} : { failedList: [...entries] };
}

// The output key a person's send-back carries the gate's own send-back reasons under, as reviewer
// entries (a functional area finding the person's rejection leaves standing). Never `failedList`:
// a hosted session's agent verdict also comes back by the verdict slot, and its stamped list is
// the whole list.
export const GATE_FAILED_LIST_KEY = 'gateFailedList';

// What a person's send-back with no text says.
export const SENT_BACK_WITHOUT_COMMENTS = 'sent back without comments';

// ── reviewer ─────────────────────────────────────────────────────────────────

/**
 * A reviewer's failed entries: one per obligation it disputed, per producer, in its rows' order.
 * Each is joined to the blocking finding naming it the way the ledger rule joins them
 * (`dispute_without_blocking_finding`): by (producer, obligation id), or by the id alone where only
 * one attested list carries it.
 */
export function reviewerFailedEntries(input: ReviewerFailedInput): FailedEntry[] {
  if (input.findingReviewId !== undefined) {
    return [
      ...projectReviewerFindings(input, input.findingReviewId),
      ...completionFailedEntries(input.reviewer, input.completionReasons ?? []),
    ];
  }
  const lists = listsByObligation(input.producers);
  const seen = new Set<string>();
  const out: FailedEntry[] = [];
  for (const row of input.attestations) {
    if (row.assessment !== 'disputed' || row.obligationId === undefined) continue;
    const obligationId = row.obligationId;
    const key = `${row.activityType}\u0000${obligationId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ambiguous = (lists.get(obligationId) ?? 0) > 1;
    const finding = bestFinding(
      input.findings.filter(
        (candidate) =>
          candidate.blocking &&
          candidate.obligationId === obligationId &&
          (candidate.activityType === undefined
            ? !ambiguous
            : candidate.activityType === row.activityType),
      ),
    );
    const producer = input.producers.find((entry) => entry.producer === row.activityType);
    const entry: Extract<FailedEntry, { source: 'reviewer' }> = {
      source: 'reviewer',
      reviewer: input.reviewer,
      producer: row.activityType,
      obligationId,
      ledgerDigest: producer?.digest ?? null,
      deliveryRecordId: input.deliveryRecordIds?.[row.activityType] ?? null,
      reason: textOr(row.reason, 'disputed without a reason'),
      toHold: textOrNull(finding?.toHold),
      anchor: textOrNull(finding?.anchor),
      findingId: finding?.id ?? null,
      ...targetOf(finding),
    };
    out.push(...perFile(entry, filesOf(finding?.files)));
  }
  for (const reason of input.sendBackReasons ?? []) {
    const key = `${reason.producer}\u0000${reason.obligationId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const finding = bestFinding(
      input.findings.filter(
        (candidate) => candidate.blocking && candidate.obligationId === reason.obligationId,
      ),
    );
    const entry: Extract<FailedEntry, { source: 'reviewer' }> = {
      source: 'reviewer',
      reviewer: input.reviewer,
      producer: reason.producer,
      obligationId: reason.obligationId,
      ledgerDigest: null,
      deliveryRecordId: input.deliveryRecordIds?.[reason.producer] ?? null,
      reason: textOr(reason.reason, 'sent back by the gate'),
      toHold: textOrNull(finding?.toHold),
      anchor: null,
      findingId: finding?.id ?? null,
      ...targetOf(finding),
    };
    out.push(...perFile(entry, filesOf(reason.files)));
  }
  return [...out, ...completionFailedEntries(input.reviewer, input.completionReasons ?? [])];
}

// The target a finding was resolved to, where it was.
function targetOf(finding: FailedListFinding | undefined): { target?: string } {
  const target = textOrNull(finding?.target);
  return target === null ? {} : { target };
}

// One entry per file, each anchored to it; the entry as it is when there is none.
function perFile(
  entry: Extract<FailedEntry, { source: 'reviewer' }>,
  files: readonly string[],
): Extract<FailedEntry, { source: 'reviewer' }>[] {
  return files.length === 0 ? [entry] : files.map((file) => ({ ...entry, anchor: file, file }));
}

// The non-blank files, each once, in their order.
function filesOf(files: readonly string[] | undefined): string[] {
  return [
    ...new Set(
      (files ?? []).flatMap((file) => {
        const text = textOrNull(file);
        return text === null ? [] : [text];
      }),
    ),
  ];
}

// The finding a dispute is handed with: one with `toHold` and an anchor (or files), else one with
// `toHold`, else the first.
function bestFinding(joined: readonly FailedListFinding[]): FailedListFinding | undefined {
  const held = joined.filter((finding) => textOrNull(finding.toHold) !== null);
  return (
    held.find(
      (finding) => textOrNull(finding.anchor) !== null || filesOf(finding.files).length > 0,
    ) ??
    held[0] ??
    joined[0]
  );
}

// How many attested lists carry each obligation id.
function listsByObligation(producers: readonly FailedListProducer[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const producer of producers) {
    for (const id of new Set(producer.obligationIds)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

// ── verifier ─────────────────────────────────────────────────────────────────

export interface RoundVerdict {
  // The validator type that answered.
  validator: string;
  recordId: string | null;
  outputData: Readonly<Record<string, unknown>> | null;
  // A person's verdict: it came back from the verdict slot, not from an agent's run.
  byPerson?: boolean;
}

/** A failed verification's one entry: its failing output and the files that output names. */
export function verifierFailedEntry(verdict: RoundVerdict): FailedEntry {
  const output = textOr(verdict.outputData?.['comments'], 'verification failed');
  return {
    source: 'verifier',
    reviewer: verdict.validator,
    recordId: verdict.recordId,
    output,
    files: filesNamedIn(output),
  };
}

// What separates one token of a failing output from the next: whitespace, quotes, brackets,
// commas — so `src/a.ts(14,3)` and `"src/a.ts"` both leave `src/a.ts`.
const TOKEN_SEPARATORS = /[\s'"`()[\]{}<>,]+/;
// One path segment: no slash, not `.` or `..`.
const SEGMENT = /^[\w@+-][\w@.+-]*$/;
// A file name's extension.
const EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,7}$/;
const MAX_FILES = 50;

/**
 * The repository files a failing output names — conservatively: a relative path with a folder and
 * an extension, standing on its own (a `:line` after it is dropped). An absolute path (an eslint
 * report), a URL, a `../` path and anything under `node_modules` are left out; so is anything past
 * the first fifty. In the order they first appear.
 */
export function filesNamedIn(output: string): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  for (const token of output.split(TOKEN_SEPARATORS)) {
    const file = repoPathOf(token);
    if (file === null || seen.has(file)) continue;
    seen.add(file);
    files.push(file);
    if (files.length === MAX_FILES) break;
  }
  return files;
}

// The repo-relative file a token names, or null: the text before its first `:`, less a trailing
// full stop or semicolon, as a repo path (`normalizeRepoPath`: a leading `./`, a `\` and a `//`
// read as the one path; absolute and `..` paths are none), then this reader's own filters — a
// folder, plain segments, no `node_modules`, an extension.
function repoPathOf(token: string): string | null {
  const path = normalizeRepoPath(trimTrailing(token.split(':')[0] ?? '', '.;'));
  if (path === null) return null;
  const segments = path.split('/');
  if (segments.length < 2) return null;
  if (!segments.every((segment) => SEGMENT.test(segment) && segment !== 'node_modules')) {
    return null;
  }
  return EXTENSION.test(segments.at(-1) ?? '') ? path : null;
}

// The text without the characters of `chars` at its end (a sentence's full stop).
function trimTrailing(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

// ── a verdict's payload ──────────────────────────────────────────────────────

/** A gate verdict's payload as the gate reads it: the stored one, and the verdict copy. */
export interface VerdictPayloads {
  // The payload as stored; null without one.
  readonly stored: unknown;
  // The verdict copy: a legacy record's `structuredVerdict`, a record in the delivery layout's
  // payload, the hosted verdict signal's `structuredVerdict`; null or undefined without one.
  readonly copy: unknown;
}

/**
 * A verdict's payloads, through the contract reader (`readDeliveryPayloads`: `stored`, and
 * `verdictOnly` as the copy) — but for the hosted verdict signal (`hoistedRouting`,
 * `contract-finalize.ts`), the outputData a person's or a hosted session's verdict reaches the
 * gate with: it carries the reviewer's payload under `structuredVerdict` and no `payload` (transport
 * only, plan-review-on-the-shared-doer-reviewer-base 2.2), and keeps the record's `identity`, so
 * the reader reads it as a record in the delivery layout that holds no payload. Where the reader
 * finds no copy, the copy is the signal's own key — the one read by key left here, exempted in
 * eslint.config.js. On every input each consumer reads what it read off the keys before
 * (`personFailedEntries`, the gate's must-fix test, the convergence rule's closed rows).
 */
export function verdictPayloadsOf(
  outputData: Readonly<Record<string, unknown>> | null,
): VerdictPayloads {
  const { payloads } = readDeliveryPayloads(outputData, 'reviewer');
  return {
    stored: payloads.stored,
    copy: payloads.verdictOnly ?? outputData?.['structuredVerdict'],
  };
}

// ── person ───────────────────────────────────────────────────────────────────

/**
 * A person's send-back: one entry per comment of the structured verdict it carries
 * (`structuredVerdict` or `payload` — a design or plan review's `comments`, a code review's
 * `findings`, a final review's `issues`) but a `note_down`; with none, one entry for its plain
 * text — or that it was sent back without comments.
 */
export function personFailedEntries(verdict: RoundVerdict): FailedEntry[] {
  // The verdict copy first, then the stored payload; its comments are the decision part's.
  const read = readReviewerVerdict(verdict.outputData);
  const payloads = verdictPayloadsOf(verdict.outputData);
  const structured = recordOf(payloads.copy) ?? recordOf(payloads.stored);
  const comments = structured === null ? [] : structuredComments(structured);
  const base = {
    source: 'person' as const,
    reviewer: verdict.validator,
    recordId: verdict.recordId,
  };
  if (comments.length > 0) return comments.map((comment) => ({ ...base, ...comment }));
  return [
    {
      ...base,
      comment: textOr(read.comments, textOr(structured?.['summary'], SENT_BACK_WITHOUT_COMMENTS)),
      anchor: null,
      toHold: null,
    },
  ];
}

function structuredComments(
  verdict: Readonly<Record<string, unknown>>,
): { comment: string; anchor: string | null; toHold: string | null }[] {
  // The first of them that holds a comment object: a final review's `comments` is a list of
  // plain facts, and its comments to fix are its `issues`.
  const list = [verdict['comments'], verdict['findings'], verdict['issues']]
    .map((value) => listOf(value))
    .find((items) => items?.some((item) => recordOf(item) !== null) === true);
  return (list ?? []).flatMap((item: unknown) => {
    const fields = recordOf(item);
    if (fields === null) return [];
    // A `note_down` is passed down to the level below, never sent back (design-levels-adoption
    // 8.1): it is no entry to fix.
    if (fields['kind'] === 'note_down') return [];
    const comment =
      factsText(fields['comment']) ??
      factsText(fields['finding']) ??
      factsText(fields['description']) ??
      factsText(fields['text']);
    if (comment === null) return [];
    const toHold = textOrNull(fields['toHold']);
    // A final review's issue names its files: one entry per file, anchored to it.
    const files = Array.isArray(fields['files'])
      ? filesOf(fields['files'].filter((file): file is string => typeof file === 'string'))
      : [];
    if (files.length > 0) return files.map((file) => ({ comment, anchor: file, toHold }));
    return [{ comment, anchor: commentAnchor(fields), toHold }];
  });
}

function listOf(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) ? value : null;
}

// Where a comment points, as its contract's adapter writes it: a design section, a plan phase or
// step, a file and line.
function commentAnchor(fields: Readonly<Record<string, unknown>>): string | null {
  const own = textOrNull(fields['anchor']) ?? textOrNull(fields['sectionId']);
  if (own !== null) return own;
  const phase = textOrNull(fields['phaseId']);
  if (phase !== null) {
    const step = textOrNull(fields['stepId']);
    return step === null ? phase : `${phase}.${step}`;
  }
  const file = textOrNull(fields['file']);
  if (file === null) return null;
  const line = fields['line'];
  return typeof line === 'number' ? `${file}:${String(line)}` : file;
}

// ── the round ────────────────────────────────────────────────────────────────

/**
 * The round's failed list, from the verdicts that REJECTED, in the gate's order:
 *
 *   - an agent reviewer's stamped list (`outputData.failedList` — on a hosted session's verdict
 *     too, which reaches the gate through the verdict slot), every entry named for the validator
 *     that ran;
 *   - a failed verification's one entry (`shape: 'system_result'`);
 *   - a person's entries (`byPerson`), then the gate's own send-back reasons their verdict
 *     carried (`gateFailedList`).
 *
 * A rejection with none of them — an agent's output stamped by no ledger capability, or recorded
 * before the stamp — adds no entry; its comments still reach the doer as review comments.
 */
export function failedListOfRound(rejected: readonly RoundVerdict[]): FailedEntry[] {
  return rejected.flatMap((verdict): FailedEntry[] => {
    // The verdict's parts through the reader: a list it stamped (null: none — an absent list and
    // an empty one are told apart), its envelope's shape.
    const read = readReviewerVerdict(verdict.outputData);
    const stamped = read.failedList;
    if (stamped !== null) {
      return stamped.flatMap((entry: unknown) => stampedFailedEntries(entry, verdict.validator));
    }
    if (read.shape === 'system_result') return [verifierFailedEntry(verdict)];
    if (verdict.byPerson !== true) return [];
    // A person's entries, then the gate's own send-back reasons their verdict carried.
    const gate = read.gateFailedList;
    const gateEntries = Array.isArray(gate)
      ? gate.flatMap((entry: unknown) => stampedFailedEntries(entry, verdict.validator))
      : [];
    return [...personFailedEntries(verdict), ...gateEntries];
  });
}

function stampedFailedEntries(entry: unknown, reviewer: string): FailedEntry[] {
  if (isReviewerEntry(entry)) return [{ ...entry, reviewer }];
  // Current typed system reasons are distinct from ledger disputes. Do not turn arbitrary
  // historical verification-looking objects into scope grants or drop this validated remedy.
  const parsed = failedEntrySchema.safeParse(entry);
  return parsed.success && parsed.data.source === 'verifier' && parsed.data.completion !== undefined
    ? [{ ...parsed.data, reviewer }]
    : [];
}

function isReviewerEntry(entry: unknown): entry is Extract<FailedEntry, { source: 'reviewer' }> {
  const fields = recordOf(entry);
  return (
    fields !== null &&
    fields['source'] === 'reviewer' &&
    typeof fields['producer'] === 'string' &&
    (typeof fields['obligationId'] === 'string' ||
      (fields['obligationId'] === null && recordOf(fields['origin']) !== null))
  );
}

// ── the prompt ───────────────────────────────────────────────────────────────

/** The doer's `failed_list` prompt section: what failed, each entry's reason and what holds it. */
export function renderFailedList(
  entries: readonly FailedEntry[],
  direction?: ReviseDirection,
): string {
  const lines = entries.map((entry, index) => renderEntry(entry, index + 1));
  if (entries.some((entry) => entry.source === 'reviewer' && entry.origin?.protocol === 2)) {
    return [
      '## Failed list (answer every finding)',
      '',
      direction === undefined
        ? 'Work on top of the previous delivery. Answer every reviewer finding with a fix, counterevidence or a specific blocker. Complete other failed entries within their declared scope.'
        : `Work on top of the previous delivery. ${direction.direction} Answer every reviewer finding with a fix, counterevidence or a specific blocker. ${direction.answers} ${direction.citedLocations}`,
      ...(entries.some((entry) => entry.source === 'plan')
        ? ['Report every planned step’s final status.']
        : []),
      '',
      ...lines,
    ].join('\n');
  }
  return [
    '## Failed list (fix every entry)',
    '',
    legacyIntro(entries, direction),
    '',
    ...lines,
  ].join('\n');
}

function legacyIntro(entries: readonly FailedEntry[], direction?: ReviseDirection): string {
  const planned = entries.some((entry) => entry.source === 'plan');
  if (direction !== undefined) {
    return (
      `The last review round failed on these. Work on top of your previous work. ${direction.direction} ${direction.citedLocations}` +
      (planned
        ? ' Complete each planned step your previous delivery left blocked and report every planned step’s final status.'
        : ' Where an entry says what would make it hold, that is what it takes.')
    );
  }
  return planned
    ? 'Fix these review failures and the planned work your previous delivery left blocked. Work on top of that delivery; what is not listed here stands. Complete each planned step within its declared file scope and report every planned step’s final status.'
    : 'The last review round failed on these. Fix each one in your own work, on top of your ' +
        'previous work; what is not listed here stands. Where an entry says what would make it ' +
        'hold, that is what it takes.';
}

function findingDetail(entry: Extract<FailedEntry, { source: 'reviewer' }>): string[] {
  if (entry.origin?.protocol !== 2) return [];
  return [
    ...(entry.problem === undefined ? [] : [`   Problem: ${entry.problem}`]),
    ...(entry.files?.length ? [`   Files: ${entry.files.join(', ')}`] : []),
  ];
}

function renderEntry(entry: FailedEntry, n: number): string {
  switch (entry.source) {
    case 'plan': {
      return [
        `${String(n)}. \`${failedEntryId(entry, n - 1)}\` — the base delivery \`${entry.deliveryRecordId}\` left this planned step blocked: ${entry.reason}`,
        '   Complete this step and report its final status in this revision.',
        `   Declared files: ${entry.files.length === 0 ? 'none (no file changes granted)' : entry.files.join(', ')}`,
      ].join('\n');
    }
    case 'reviewer': {
      // Its id, the part its finding targets and what makes it hold (verified-review-cycle 5.3):
      // the edit that fixes it names the id, on that part, to that test.
      return [
        entry.obligationId === null
          ? `${String(n)}. \`${failedEntryId(entry, n - 1)}\` — a defect in this change (${entry.producer}), found by ${entry.reviewer}: ${entry.reason}`
          : `${String(n)}. \`${failedEntryId(entry, n - 1)}\` — \`${entry.obligationId}\` (${entry.producer}), disputed by ${entry.reviewer}: ${entry.reason}`,
        ...findingDetail(entry),
        entry.target === undefined
          ? '   Target: none named — the finding was bound to no one part'
          : `   Target: \`${entry.target}\``,
        `   To hold: ${entry.toHold ?? 'not stated by the reviewer'}`,
        ...(entry.anchor === null ? [] : [`   Where: ${entry.anchor}`]),
      ].join('\n');
    }
    case 'verifier': {
      return [
        `${String(n)}. ${entry.reviewer} failed:`,
        '',
        '```',
        entry.output,
        '```',
        ...(entry.files.length === 0 ? [] : ['', `   Files named: ${entry.files.join(', ')}`]),
      ].join('\n');
    }
    case 'person': {
      return [
        `${String(n)}. A person (${entry.reviewer}): ${entry.comment}`,
        ...(entry.toHold === null ? [] : [`   To hold: ${entry.toHold}`]),
        ...(entry.anchor === null ? [] : [`   Where: ${entry.anchor}`]),
      ].join('\n');
    }
    default: {
      return entry satisfies never;
    }
  }
}

// ── readers ──────────────────────────────────────────────────────────────────

function recordOf(value: unknown): Readonly<Record<string, unknown>> | null {
  return isRecord(value) ? value : null;
}

// A string, or a list of strings (a facts field), as one line of text; null when blank.
function factsText(value: unknown): string | null {
  if (typeof value === 'string') return textOrNull(value);
  if (!Array.isArray(value)) return null;
  const parts = value.flatMap((part: unknown) => {
    const text = textOrNull(part);
    return text === null ? [] : [text];
  });
  return parts.length === 0 ? null : parts.join(' ');
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function textOr(value: unknown, fallback: string): string {
  return textOrNull(value) ?? fallback;
}
