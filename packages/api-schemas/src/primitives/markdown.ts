// Markdown helpers shared by the api, the web and the editor bridge
// (_plans/one-citation-reader-and-shared-helpers.md, Phase 2): one reading of what a heading, a
// section and a frontmatter block are, so the gate and the judge cannot disagree on
// `docs/x.md#Install`. ATX headings only (`## Title`); setext headings (a title underlined with
// `===`/`---`) are not read. Scanned character by character, never by a whole-line regex, so no
// input backtracks. Zod-free (eslint.config.js).

import { splitLines } from './lines.js';
import { sectionSlug } from './text.js';

const BOM = '﻿';
const FRONTMATTER_FENCE = '---';

export interface Heading {
  /** 1 to 6: the number of `#`. */
  readonly level: number;
  /** The heading's text, trimmed, its closing `#` run stripped; inline markup is kept as written. */
  readonly text: string;
  /** The 1-based line it is on, counted over the whole input (frontmatter included). */
  readonly line: number;
}

export interface HeadingOptions {
  /** The levels to return (or, for `sectionRange`, to match); every level when absent. */
  readonly levels?: readonly number[];
}

export interface Frontmatter {
  /** The block between the two `---` lines, or null when the input has none. */
  readonly frontmatter: string | null;
  /** Everything after the closing `---` line; the whole input when there is no frontmatter. */
  readonly body: string;
  /** The 1-based line the body starts on: 1 without frontmatter. */
  readonly bodyLine: number;
}

export interface SectionRange {
  readonly heading: Heading;
  /** The heading's own line, 1-based. */
  readonly start: number;
  /** The section's last line, 1-based and inclusive. */
  readonly end: number;
}

/** A fenced code block's opening line, as `fenceOpening` reads it. */
export interface Fence {
  /** The fence character. */
  readonly char: '`' | '~';
  /** How many of it open the block: 3 or more. */
  readonly length: number;
  /** The info string after the run, trimmed (`ts`, `mermaid`, `ts title=x`); `''` for none. */
  readonly info: string;
}

// How many spaces open `line`, when at most 3 (more makes an indented code line, which is neither a
// heading nor a fence); null past 3. A tab is not indentation here.
function indentOf(line: string): number | null {
  let spaces = 0;
  while (line.charAt(spaces) === ' ') spaces += 1;
  return spaces <= 3 ? spaces : null;
}

// How many `char` run from `index`.
function runOf(line: string, index: number, char: string): number {
  let length = 0;
  while (line.charAt(index + length) === char) length += 1;
  return length;
}

const isBlank = (char: string): boolean => char === ' ' || char === '\t';

/**
 * The fence `line` opens a fenced code block with, or null when it opens none — the one fence rule
 * `headings` skips code by, for any reader that walks a document's lines itself.
 *
 * - Up to 3 spaces, then a run of 3 or more backticks or tildes; 4 spaces make an indented code
 *   line, never a fence. A tab is not indentation here.
 * - A backtick fence's info string holds no backtick (otherwise the line is inline code).
 * - `info` is the rest of the line after the run, trimmed.
 *
 * The line is one of `splitLines`' (no line break). A block it opens ends at the first later line
 * `closesFence` accepts, or at the end of the text.
 */
export function fenceOpening(line: string): Fence | null {
  const indent = indentOf(line);
  if (indent === null) return null;
  const char = line.charAt(indent);
  if (char !== '`' && char !== '~') return null;
  const length = runOf(line, indent, char);
  if (length < 3) return null;
  if (char === '`' && line.includes('`', indent + length)) return null;
  return { char, length, info: line.slice(indent + length).trim() };
}

/**
 * Whether `line` closes the block `fence` opened: up to 3 spaces, a run of the fence's own
 * character at least as long as the opening's, then nothing but spaces or tabs. A backtick fence
 * is never closed by tildes, nor a tilde fence by backticks; a shorter run closes nothing.
 */
export function closesFence(line: string, fence: Fence): boolean {
  const indent = indentOf(line);
  if (indent === null) return false;
  const length = runOf(line, indent, fence.char);
  return length >= fence.length && line.slice(indent + length).trim() === '';
}

// The text after an ATX heading's `#` run, its closing sequence stripped: a run of `#` at the end
// preceded by a space or tab, or making up the whole text (`## ##` is an empty heading).
function headingText(rest: string): string {
  const text = rest.trim();
  let end = text.length;
  while (end > 0 && text.charAt(end - 1) === '#') end -= 1;
  if (end === 0) return '';
  if (end < text.length && isBlank(text.charAt(end - 1))) return text.slice(0, end).trim();
  return text;
}

// An ATX heading: up to 3 spaces, 1 to 6 `#`, then a space, a tab or the end of the line.
function atxHeading(line: string): { level: number; text: string } | null {
  const indent = indentOf(line);
  if (indent === null) return null;
  const level = runOf(line, indent, '#');
  if (level === 0 || level > 6) return null;
  const after = indent + level;
  if (after < line.length && !isBlank(line.charAt(after))) return null;
  return { level, text: headingText(line.slice(after)) };
}

/**
 * The ATX headings of `md`, in order, each with its level, text and 1-based line.
 *
 * - A heading is up to 3 spaces, 1 to 6 `#`, then a space, a tab or the end of the line. `#5` is
 *   not a heading; `#` alone is an empty level-1 heading.
 * - Its text is trimmed, and a closing `#` run is stripped when a space or tab precedes it
 *   (`## Install ##` is `Install`; `## C#` stays `C#`).
 * - Nothing inside a fenced code block is a heading (`fenceOpening`, `closesFence`). A fence
 *   opens with up to 3 spaces and 3 or more backticks or tildes, and closes only on the same
 *   character with at least the opening's length (up to 3 spaces before it, nothing but spaces or
 *   tabs after). An unclosed fence runs to the end.
 * - A leading frontmatter block (`splitFrontmatter`'s) is skipped; line numbers still count it.
 * - Lines are `splitLines`', so CRLF reads like LF; a leading byte-order mark is ignored.
 * - `levels` keeps only the headings of those levels (fences are tracked either way).
 */
export function headings(md: string, options: HeadingOptions = {}): Heading[] {
  const lines = splitLines(md.startsWith(BOM) ? md.slice(BOM.length) : md);
  const skipped = splitFrontmatter(md).bodyLine - 1;
  const found: Heading[] = [];
  let fence: Fence | null = null;
  for (const [index, line] of lines.slice(skipped).entries()) {
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    fence = fenceOpening(line);
    if (fence !== null) continue;
    const heading = atxHeading(line);
    if (heading === null) continue;
    if (options.levels === undefined || options.levels.includes(heading.level)) {
      found.push({ ...heading, line: skipped + index + 1 });
    }
  }
  return found;
}

/**
 * The lines of the section `heading` opens: from the heading's own line to the line before the next
 * heading of the same or a higher level (fewer `#`), or to the last line. Null when no heading
 * matches.
 *
 * - A string `heading` matches the first heading whose `sectionSlug` equals its own, among the
 *   `levels` given (every level when absent). A string with an empty `sectionSlug` matches nothing.
 * - A `Heading` (one `headings(md)` returned) names that heading itself, found by its line.
 * - The section's end is found among every heading, whatever `levels` says: `## A` ends at the next
 *   `#` or `##`, and its `###` subsections are inside it.
 * - Lines are `splitLines`', so a trailing newline adds no line; `lineWindow(md, start, end)` reads
 *   the section's text.
 */
export function sectionRange(
  md: string,
  heading: string | Heading,
  options: HeadingOptions = {},
): SectionRange | null {
  const all = headings(md);
  const target = typeof heading === 'string' ? matching(all, heading, options) : at(all, heading);
  if (target === undefined) return null;
  const next = all.find((other) => other.line > target.line && other.level <= target.level);
  const end = next === undefined ? splitLines(md).length : next.line - 1;
  return { heading: target, start: target.line, end };
}

function matching(
  all: readonly Heading[],
  wanted: string,
  options: HeadingOptions,
): Heading | undefined {
  const key = sectionSlug(wanted);
  if (key === '') return undefined;
  return all.find(
    (candidate) =>
      (options.levels === undefined || options.levels.includes(candidate.level)) &&
      sectionSlug(candidate.text) === key,
  );
}

function at(all: readonly Heading[], heading: Heading): Heading | undefined {
  return all.find((candidate) => candidate.line === heading.line);
}

// `text`'s lines with the offsets they start at and the offset after their line break.
function* linesWithOffsets(text: string): Generator<{ text: string; start: number; next: number }> {
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const stop = newline === -1 ? text.length : newline;
    const line = text.slice(start, stop);
    yield {
      text: line.endsWith('\r') ? line.slice(0, -1) : line,
      start,
      next: newline === -1 ? text.length : newline + 1,
    };
    start = newline === -1 ? text.length : newline + 1;
  }
}

// `text` less the line break that ends it (`\n` or `\r\n`), when one does.
function withoutFinalBreak(text: string): string {
  if (text.endsWith('\r\n')) return text.slice(0, -2);
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

/**
 * A leading `---` frontmatter block split from the body.
 *
 * - The block opens on the first line that is not blank (after a leading byte-order mark), when that
 *   line is `---`, and closes on the next line that is `---`. Spaces or tabs around either `---`
 *   are allowed. A `---` further down the body is a thematic break, never the opening.
 * - No opening line, or no closing one: `{ frontmatter: null, body: md, bodyLine: 1 }`.
 * - `frontmatter` is the text between the two lines (`''` when they touch), without the line
 *   break before the closing `---`; `body` is everything after the closing line's line break.
 *   Both are slices of `md`, line endings kept as they were.
 * - `bodyLine` is the 1-based line the body starts on, counted like `splitLines`.
 */
export function splitFrontmatter(md: string): Frontmatter {
  const none: Frontmatter = { frontmatter: null, body: md, bodyLine: 1 };
  let lineNumber = 0;
  let opening: { next: number } | null = null;
  for (const line of linesWithOffsets(md)) {
    lineNumber += 1;
    const text = lineNumber === 1 && line.text.startsWith(BOM) ? line.text.slice(1) : line.text;
    if (opening === null) {
      if (text.trim() === '') continue;
      if (text.trim() !== FRONTMATTER_FENCE) return none;
      opening = line;
      continue;
    }
    if (text.trim() === FRONTMATTER_FENCE) {
      return {
        frontmatter: withoutFinalBreak(md.slice(opening.next, line.start)),
        body: md.slice(line.next),
        bodyLine: lineNumber + 1,
      };
    }
  }
  return none;
}
