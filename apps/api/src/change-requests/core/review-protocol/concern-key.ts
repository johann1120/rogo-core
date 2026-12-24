// The key a review concern is read by across rounds (verified-review-cycle 5.2; 5.5's closed rows,
// 5.6's carry, 8.1's "the same finding twice"): the obligation it disputes — its producer and id,
// as a failed entry names them — and the one part or claim of the reviewed delivery it targets
// (`finding-target.ts`, the failed entry's `target`). Two defects under one obligation on two
// parts are two concerns; the same obligation on the same part, raised again, is the same one.
//
// 8.1's stable concern id adds the normalised `toHold` as a third component (`normaliseToHold`,
// `concernIdOfEntry`): the same obligation on the same part asking for a different thing to hold
// is a different defect. The closed rows (5.5) and the carry (5.6) keep keying on obligation +
// target alone (`concernKeyOfEntry` with no `toHold`): a reviewer answers its owed row by that id.
// No target — a reviewer that takes none, an entry stamped before targets — keys the concern on its
// obligation alone (and a final review's per-file entry on its file), which is what a failed
// entry's id keys on today. `failedEntryId` is never touched: the doer's `fixes` rows name it.
//
// PURE and bundle-safe (types, and the shared text primitives), so the gate cycle in the Temporal
// workflow may use it.

import { collapseWhitespace, fenceOpening, splitLines } from '@rogo/api-schemas/primitives';

import type { FailedEntry } from './failed-list.js';

export interface ConcernObligation {
  // The producer whose list carries the obligation (`detailed_design`, `developer@phase-2`).
  producer: string;
  obligationId: string;
}

// What stands for "no target" in a key.
const NO_TARGET = '-';

/**
 * A concern's key: `<producer>:<obligationId>@<target>`, each component URI-encoded, and
 * `~<toHold>` when 8.1's normalised `toHold` is given. `target` null: keyed on the obligation.
 */
export function concernKey(
  obligation: ConcernObligation,
  target: string | null,
  normalisedToHold?: string,
): string {
  const key = [
    encodeURIComponent(obligation.producer),
    ':',
    encodeURIComponent(obligation.obligationId),
    '@',
    target === null || target.trim() === '' ? NO_TARGET : encodeURIComponent(target.trim()),
  ].join('');
  return normalisedToHold === undefined ? key : `${key}~${encodeURIComponent(normalisedToHold)}`;
}

/**
 * A reviewer's failed entry's concern key: its producer and obligation, and its `target` — else
 * the file a per-file entry is for (a final review's issue). Null for any other entry: a
 * verifier's or a person's names no obligation.
 */
export function concernKeyOfEntry(entry: FailedEntry, normalisedToHold?: string): string | null {
  if (entry.source !== 'reviewer') return null;
  if (entry.origin !== undefined) return entry.origin.id;
  return concernKey(
    { producer: entry.producer, obligationId: entry.obligationId ?? 'defect' },
    entry.target ?? entry.file ?? null,
    normalisedToHold,
  );
}

/**
 * A reviewer's failed entry's stable concern id (verified-review-cycle 8.1): its obligation, its
 * target and its normalised `toHold` — "the same finding" across rounds. An entry with no `toHold`
 * (or one that normalises to nothing) is keyed on obligation + target alone. Null for an entry
 * that names no obligation (a verifier's, a person's).
 */
export function concernIdOfEntry(entry: FailedEntry): string | null {
  if (entry.source !== 'reviewer') return null;
  if (entry.origin !== undefined) return entry.origin.id;
  const toHold = normaliseToHold(entry.toHold);
  return concernKeyOfEntry(entry, toHold === '' ? undefined : toHold);
}

// ── the normalised `toHold` ──────────────────────────────────────────────────

// Typography that never changes what a `toHold` asks for: curly quotes, primes, dashes, ellipses.
const TYPOGRAPHY = new Map<string, string>([
  ['\u2018', "'"],
  ['\u2019', "'"],
  ['\u201A', "'"],
  ['\u201B', "'"],
  ['\u2032', "'"],
  ['\u201C', '"'],
  ['\u201D', '"'],
  ['\u201E', '"'],
  ['\u201F', '"'],
  ['\u2033', '"'],
  ['\u2013', '-'],
  ['\u2014', '-'],
  ['\u2212', '-'],
  ['\u2026', '...'],
]);
// Inline emphasis and code markers, dropped wherever they stand.
const EMPHASIS = new Set(['*', '~', '`']);
// Sentence punctuation (and spaces) at the very end: "x holds." and "x holds" ask for the same.
const TRAILING = new Set([' ', '.', ';', ':', ',', '!']);
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
const MAX_PASSES = 16;

/**
 * A `toHold` normalised for the concern id (8.1): insensitive to whitespace, letter case and
 * markdown (fence lines, backticks, emphasis, heading / quote / list markers, links and images by
 * their text, HTML tags; `snake_case` keeps its underscores), to typographic quotes and dashes, and
 * to trailing sentence punctuation. Stable: normalising a normalised text returns it unchanged.
 * `''` for none. Linear scans, no backtracking pattern.
 */
export function normaliseToHold(toHold: string | null | undefined): string {
  if (toHold === null || toHold === undefined) return '';
  // One pass can uncover what the next would strip (`*- x*` loses its emphasis and becomes a
  // list item), so the passes run to their fixpoint: every pass but the first only removes.
  let text = toHold;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const next = normalisePass(text);
    if (next === text) break;
    text = next;
  }
  return text;
}

function normalisePass(input: string): string {
  const lines = splitLines(input.normalize('NFKC')).flatMap((line) =>
    fenceOpening(line) === null ? [withoutLineMarkers(line)] : [],
  );
  const plain = withoutInlineMarkup(typographic(lines.join(' ')));
  return withoutTrailing(collapseWhitespace(plain.toLowerCase()));
}

function typographic(text: string): string {
  return Array.from(text, (char) => TYPOGRAPHY.get(char) ?? char).join('');
}

// The line without its leading heading, quote and list markers (any number of them).
function withoutLineMarkers(line: string): string {
  let rest = line.trimStart();
  for (;;) {
    const after = afterMarker(rest);
    if (after === null) return rest;
    rest = after.trimStart();
  }
}

// The text after one leading marker — `#`…`######` and a space, `>`, `-`/`*`/`+` and a space, a
// number and `.`/`)` and a space — or null when it starts with none.
function afterMarker(text: string): string | null {
  if (text.startsWith('>')) return text.slice(1);
  const hashes = runLength(text, 0, (char) => char === '#');
  if (hashes >= 1 && hashes <= 6 && isSpace(text.charAt(hashes))) return text.slice(hashes);
  if ('-*+'.includes(text.charAt(0)) && text.length > 1 && isSpace(text.charAt(1))) {
    return text.slice(1);
  }
  const digits = runLength(text, 0, (char) => char >= '0' && char <= '9');
  const close = text.charAt(digits);
  if (digits > 0 && (close === '.' || close === ')') && isSpace(text.charAt(digits + 1))) {
    return text.slice(digits + 1);
  }
  return null;
}

// The text with its inline markup gone: links and images by their text, HTML tags, emphasis and
// code markers, and underscore runs at a word's edge (never inside `snake_case`).
function withoutInlineMarkup(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const markup = markupAt(text, index);
    out += markup.keep;
    index = markup.end;
  }
  return out;
}

// What stands at `index` and what of it stays: a link's or image's text, a space for an HTML tag,
// an underscore run inside a word as it is, nothing for an emphasis or code marker, else the
// character itself.
function markupAt(text: string, index: number): { keep: string; end: number } {
  const char = text.charAt(index);
  const link = linkAt(text, char === '!' && text.charAt(index + 1) === '[' ? index + 1 : index);
  if (link !== null) return { keep: link.text, end: link.end };
  const tagEnd = char === '<' ? htmlTagEnd(text, index) : null;
  if (tagEnd !== null) return { keep: ' ', end: tagEnd };
  if (char === '_') {
    const end = index + runLength(text, index, (next) => next === '_');
    const inside = isWordChar(text.charAt(index - 1)) && isWordChar(text.charAt(end));
    return { keep: inside ? text.slice(index, end) : '', end };
  }
  return { keep: EMPHASIS.has(char) ? '' : char, end: index + 1 };
}

// `[text](target)` starting at `start`: its text and the index after it; null for anything else.
function linkAt(text: string, start: number): { text: string; end: number } | null {
  if (text.charAt(start) !== '[') return null;
  const close = text.indexOf(']', start + 1);
  if (close === -1 || text.charAt(close + 1) !== '(') return null;
  const end = text.indexOf(')', close + 2);
  if (end === -1) return null;
  return { text: text.slice(start + 1, close), end: end + 1 };
}

// The index after an HTML tag (`<b>`, `</em>`, `<br/>`) starting at `start`; null for any other `<`.
function htmlTagEnd(text: string, start: number): number | null {
  const first = text.charAt(start + 1) === '/' ? text.charAt(start + 2) : text.charAt(start + 1);
  if (!/^[A-Za-z]$/.test(first)) return null;
  const end = text.indexOf('>', start);
  if (end === -1) return null;
  return text.slice(start + 1, end).includes('<') ? null : end + 1;
}

function withoutTrailing(text: string): string {
  let end = text.length;
  while (end > 0 && TRAILING.has(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

function runLength(text: string, start: number, matches: (char: string) => boolean): number {
  let length = 0;
  while (start + length < text.length && matches(text.charAt(start + length))) length += 1;
  return length;
}

function isSpace(char: string): boolean {
  return char === ' ' || char === '\t';
}

function isWordChar(char: string): boolean {
  return char !== '' && LETTER_OR_DIGIT.test(char);
}
