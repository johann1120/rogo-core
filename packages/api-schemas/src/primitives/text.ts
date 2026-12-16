// Text helpers shared by the api, the web and the editor bridge
// (_plans/one-citation-reader-and-shared-helpers.md, Phase 2). Each states one contract; a site that
// needs another keeps its own copy and says why (Phase 5).
//
// Lengths are UTF-16 code units (`String#length`), as everywhere in this codebase. A cut never splits
// a surrogate pair: when it would, one unit fewer is kept, so the result is one unit shorter than the
// budget rather than ending (or starting) on half a character.
//
// Zod-free on purpose: this subpath is bundle-safe for Temporal workflow code (eslint.config.js).

import { splitLines } from './lines.js';

// The marker of `truncate(…, { noting: true })` around its count: `… [` and ` more]`.
const NOTE_OPEN = '… [';
const NOTE_CLOSE = ' more]';

// `max` as a whole count: floored, and NaN read as 0.
function budget(max: number): number {
  const whole = Math.floor(max);
  return Number.isNaN(whole) ? 0 : whole;
}

// The largest code point a single UTF-16 unit holds; above it, a character is a surrogate pair.
const BMP_MAX = 65_535; // U+FFFF

// The first `count` code units of `text`, one fewer when the cut would split a surrogate pair.
function headOf(text: string, count: number): string {
  if (count <= 0) return '';
  if (count >= text.length) return text;
  const straddles = (text.codePointAt(count - 1) ?? 0) > BMP_MAX;
  return text.slice(0, straddles ? count - 1 : count);
}

// The last `count` code units of `text`, one fewer when the cut would split a surrogate pair.
function endOf(text: string, count: number): string {
  if (count <= 0) return '';
  if (count >= text.length) return text;
  const from = text.length - count;
  const straddles = (text.codePointAt(from - 1) ?? 0) > BMP_MAX;
  return text.slice(straddles ? from + 1 : from);
}

// The size-marker cut: as much of the head as fits beside `… [N more]` (N the code units left out)
// within `max`, or null when not even the marker alone fits. The marker's length only grows with
// the count, so starting from the longest count (all of `text`) always fits, and the loop takes
// the units a shorter count frees.
function notedCut(text: string, max: number): string | null {
  const markerLength = (left: number): number =>
    NOTE_OPEN.length + String(left).length + NOTE_CLOSE.length;
  let kept = max - markerLength(text.length);
  if (kept < 0) return null;
  while (kept + 1 + markerLength(text.length - kept - 1) <= max) kept += 1;
  const shown = headOf(text, kept);
  return `${shown}${NOTE_OPEN}${String(text.length - shown.length)}${NOTE_CLOSE}`;
}

export interface TruncateOptions {
  /** Say how much was cut: `… [N more]` in place of the bare `…`. */
  readonly noting?: boolean;
}

/**
 * `text` cut to at most `max` code units.
 *
 * - `text.length <= max`: `text`, unchanged.
 * - Longer: its head, then `…`. The `…` counts inside `max`, so the result is exactly `max` units
 *   (one fewer when the cut would split a surrogate pair).
 * - `max <= 0` (or NaN): `''`. A fractional `max` is floored; `Infinity` never cuts.
 * - `{ noting: true }`: the head, then `… [N more]`, N the code units left out. The whole marker
 *   counts inside `max`. When `max` is too small for the marker alone, the plain `…` form.
 *
 * Not `@rogo/audit-events`' `capText`, which gives `'…'` for `max <= 0`; that package keeps its own.
 */
export function truncate(text: string, max: number, options: TruncateOptions = {}): string {
  const cap = budget(max);
  if (cap <= 0) return '';
  if (text.length <= cap) return text;
  if (options.noting === true) {
    const noted = notedCut(text, cap);
    if (noted !== null) return noted;
  }
  return `${headOf(text, cap - 1)}…`;
}

/**
 * Every run of whitespace (`\s`: spaces, tabs, line breaks, Unicode spaces) made one space, and the
 * ends trimmed. `''` stays `''`.
 */
export function collapseWhitespace(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

/**
 * `text` on one line: `collapseWhitespace`, then `truncate` to `max` (the `…` inside `max`).
 * Without `max`, never cut.
 */
export function oneLine(text: string, max = Number.POSITIVE_INFINITY): string {
  return truncate(collapseWhitespace(text), max);
}

/**
 * The first line of `text` that holds anything but whitespace, trimmed, then `truncate`d to `max`
 * (without `max`, never cut). Lines are `splitLines`'. `''` when there is no such line.
 */
export function firstLine(text: string, max = Number.POSITIVE_INFINITY): string {
  const line = splitLines(text).find((candidate) => candidate.trim() !== '');
  return truncate(line?.trim() ?? '', max);
}

/**
 * The end of `text`, at most `max` code units: `text` unchanged when it fits; otherwise `…`, then
 * its last `max - 1` units. The leading `…` counts inside `max` (one unit fewer when the cut would
 * split a surrogate pair). `max <= 0` (or NaN) gives `''`; a fractional `max` is floored.
 */
export function tail(text: string, max: number): string {
  const cap = budget(max);
  if (cap <= 0) return '';
  if (text.length <= cap) return text;
  return `…${endOf(text, cap - 1)}`;
}

/**
 * `text` as a quotation: `"`, `oneLine(text, max)`, `"`. `max` bounds the text inside the quotes;
 * the two quote marks come on top. A `"` inside is not escaped. `''` gives `""`.
 */
export function quoted(text: string, max = Number.POSITIVE_INFINITY): string {
  return `"${oneLine(text, max)}"`;
}

export interface ListOfOptions {
  /**
   * A comma before the conjunction too, for items that are clauses holding their own `and` or
   * commas. `true`: from three items (`'a, b, and c'`; two stay `'a and b'`). `'always'`: from two
   * as well (`'a, and b'`). Absent or `false`: never.
   */
  readonly serialComma?: boolean | 'always';
}

/**
 * Items as prose: `''`, `'a'`, `'a and b'`, `'a, b and c'` — commas between all but the last two,
 * no comma before the conjunction unless `serialComma` asks for one. `conjunction` replaces `and`
 * (`'or'`). Items are used as they are, with no quoting.
 */
export function listOf(
  items: readonly string[],
  conjunction = 'and',
  options: ListOfOptions = {},
): string {
  if (items.length <= 1) return items.join('');
  const { serialComma = false } = options;
  const comma = serialComma === 'always' || (serialComma && items.length >= 3) ? ',' : '';
  return `${items.slice(0, -1).join(', ')}${comma} ${conjunction} ${items.at(-1) ?? ''}`;
}

/**
 * A count with its noun: `'1 file'`, `'0 files'`, `'3 files'`. The singular is used for exactly 1,
 * the plural for every other number; the plural defaults to the singular plus `s`, and an
 * irregular one is passed (`countOf(2, 'entry', 'entries')`). The number is `String(count)`.
 */
export function countOf(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * The first `max` of `items`, then one more entry, `… and N more`, when N > 0 were left out; the
 * marker does not count against `max`. `items.length <= max`: a copy of `items`. `max <= 0` (or
 * NaN): only the marker for a non-empty list. Join or bullet the result as the site needs. Named
 * apart from `@rogo/audit-events`' `capList`, which returns `{ items, total }`.
 */
export function andMore(items: readonly string[], max: number): string[] {
  const shown = items.slice(0, Math.max(0, budget(max)));
  const left = items.length - shown.length;
  return left > 0 ? [...shown, `… and ${String(left)} more`] : shown;
}

/**
 * `text` with every character a regular expression reads as syntax (`. * + ? ^ $ { } ( ) | [ ] \`)
 * backslash-escaped, so `new RegExp(escapeRegex(text))` matches `text` literally. `-` and `/` are
 * left alone: neither is syntax outside a character class or a literal.
 */
export function escapeRegex(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

export interface SlugOptions {
  /** What a text with no ASCII letter or digit slugs to; each caller names its own. */
  readonly fallback: string;
}

/**
 * A filesystem-safe ASCII slug: lowercased, trimmed, every run of characters outside `[a-z0-9]`
 * made one `-`, and a `-` at either end dropped. A text left with nothing gives `fallback`. Byte
 * for byte the operation of `apps/api/src/shared/core/domain/slug.ts` `slugify`, whose stored
 * clone paths depend on it (`slugify(x) === slug(x, { fallback: 'unnamed' })`). Non-ASCII letters
 * are separators here (`Риски` slugs to the fallback); section matching uses `sectionSlug`.
 */
export function slug(text: string, options: SlugOptions): string {
  const slugged = text
    .toLowerCase()
    .trim()
    .replaceAll(/[^a-z0-9]+/g, '-')
    // Runs are already one '-', so at most one edge dash each: single-char anchors, no backtracking.
    .replaceAll(/^-|-$/g, '');
  return slugged === '' ? options.fallback : slugged;
}

/**
 * The key a section heading is matched by: NFC-normalised, lowercased, every run of characters
 * that are not a letter, a combining mark or a number (`\p{L}`, `\p{M}`, `\p{N}`) made one `-`,
 * and a `-` at either end dropped. Unicode-aware, so `Риски` gives `риски`, and `Install it` and
 * `install-it` agree. `''` when the text has no letter or number: a caller never matches on `''`.
 * For section matching only; `slug` is the stored-path slug and is not changed by this.
 */
export function sectionSlug(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replaceAll(/^-|-$/g, '');
}
