// What a reader is shown of a cited place (_plans/one-citation-reader-and-shared-helpers.md, 3.4):
// the excerpt cut from what `lookup` found, within one bound. Moved from the obligation judge's
// excerpt (`obligation-judge-excerpt.ts`, deleted in 4.8); the place is no longer re-parsed from
// the locator here — `lookup` resolved it, so the excerpt cuts exactly what the gate checked.
//
//   a section            its lines, heading to the line before the next heading of its level
//   a line or a range    in a TypeScript or JavaScript file, the innermost declaration holding it
//                        (`ts-declarations.ts`); elsewhere, or outside every declaration, the
//                        lines around it (±`EXCERPT_LINE_WINDOW`)
//   a test, a symbol     the declaration holding the match, from its head; a match no declaration
//   or a name            holds reads as a cited line
//   no place             the file's head, `EXCERPT_HEAD_LINES` lines
//   a directory          its first `DIRECTORY_ENTRIES_SHOWN` entries, then how many more
//   a claim              the claim itself (`claimExcerpt`): id, kind, producer, where it renders,
//                        its statement, subject and the places it says show it
//
// Lines are `splitLines`' — CRLF reads like LF, and a trailing newline adds no line — so a line
// number means the same here as at the gate. A declaration over the bound is not cut at its end: a
// window of it, centred on the cited line, under a header naming the declaration and the lines
// shown. Anything else over the bound is `truncate`d: its head, then `…`, within the bound.

import { andMore, lineWindow, splitLines, truncate } from '@rogo/api-schemas/primitives';

import { claimExcerpt } from './claims.js';
import { declarationExcerpt, enclosingDeclaration, scriptOf } from './ts-declarations.js';
import type { Found } from './types.js';

/** The lines either side of a cited line, where no declaration holds it. */
export const EXCERPT_LINE_WINDOW = 12;
/** A file cited whole: its head, this many lines. */
export const EXCERPT_HEAD_LINES = 60;
/** A directory cited: this many of its entries. */
export const DIRECTORY_ENTRIES_SHOWN = 60;

/**
 * The excerpt of what `lookup` found, within `max` characters: the place's lines (the table in
 * this file's header), a file's head where no place is named, a directory's entries. Null when
 * the found holds nothing to cut from — a file found without its content (`need: 'path'` or
 * `'place'` over a listing), a directory whose entries are not known, a place whose first line
 * the content does not have (`lookup` never gives one).
 */
export function excerptOf(found: Found, max: number): string | null {
  if (found.kind === 'claim')
    return found.claim === undefined ? null : claimExcerpt(found.claim, max);
  if (found.kind === 'directory') {
    return found.entries === undefined ? null : directoryExcerpt(found.entries, found.total, max);
  }
  if (found.content === undefined) return null;
  const content = found.content;
  const lines = splitLines(content);
  const place = found.place;
  if (place === undefined)
    return truncate(lineWindow(lines, 1, EXCERPT_HEAD_LINES).join('\n'), max);
  const first = place.how === 'section' ? place.section.startLine : place.line;
  if (first < 1 || first > lines.length) return null;
  switch (place.how) {
    case 'section': {
      const { startLine, endLine } = place.section;
      return truncate(lineWindow(lines, startLine, endLine).join('\n'), max);
    }
    case 'line': {
      return lineExcerpt(found.path, content, lines, place.line, place.lineEnd, max);
    }
    case 'test':
    case 'symbol':
    case 'name': {
      return place.declaration === undefined
        ? lineExcerpt(found.path, content, lines, place.line, place.line, max)
        : declarationExcerpt(lines, place.declaration, place.line, max);
    }
  }
}

/**
 * One answer's excerpt over everything it cites: one found's excerpt as `excerptOf` cuts it;
 * several, each under a `── path (i of n) ──` line, sharing the bound evenly after the heads and
 * the blank lines between parts. Null when `founds` is empty or any part is null — an answer is
 * not judged on part of what it cites.
 */
export function joinedExcerptOf(founds: readonly Found[], max: number): string | null {
  const [only] = founds;
  if (only === undefined) return null;
  if (founds.length === 1) return excerptOf(only, max);
  const heads = founds.map(
    (found, index) => `── ${found.path} (${String(index + 1)} of ${String(founds.length)}) ──`,
  );
  // The bound less every head and the blank line between parts, shared evenly.
  const overhead = heads.reduce((sum, head) => sum + head.length + 1, 0) + 2 * (heads.length - 1);
  const share = Math.floor((max - overhead) / founds.length);
  const parts: string[] = [];
  for (const [index, found] of founds.entries()) {
    const excerpt = excerptOf(found, share);
    if (excerpt === null) return null;
    parts.push(`${heads.at(index) ?? ''}\n${excerpt}`);
  }
  return parts.join('\n\n');
}

// The innermost declaration holding lines `line` to `lineEnd`, in a TypeScript or JavaScript file;
// otherwise the lines around them.
function lineExcerpt(
  path: string,
  content: string,
  lines: readonly string[],
  line: number,
  lineEnd: number,
  max: number,
): string {
  const declaration = enclosingDeclaration(scriptOf(path, content), line);
  if (declaration !== null && declaration.endLine >= lineEnd) {
    return declarationExcerpt(lines, declaration, line, max);
  }
  const around = lineWindow(lines, line - EXCERPT_LINE_WINDOW, lineEnd + EXCERPT_LINE_WINDOW);
  return truncate(around.join('\n'), max);
}

// A directory's first entries, one a line, then how many of all it has are not shown.
function directoryExcerpt(
  entries: readonly string[],
  total: number | undefined,
  max: number,
): string {
  const shown = entries.slice(0, DIRECTORY_ENTRIES_SHOWN);
  const unshown = Math.max(0, (total ?? entries.length) - shown.length);
  // `andMore` over the unshown count alone: its `… and N more` line, or nothing.
  const more = andMore(
    Array.from({ length: unshown }, () => ''),
    0,
  );
  return truncate([...shown, ...more].join('\n'), max);
}
