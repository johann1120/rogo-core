// The one item parser of the obligation ledger (design-review-convergence Phase 7, 7.1): the
// top-level list items of a `## ` section of an authored `_rogo/` document. The extractors, the
// document lint and `documents:lint --fix` all read items through it, so what the lint refuses,
// what `--fix` numbers and what a step owes are the same items.
//
// Defined syntax:
//   - A section runs from its `## <heading>` to the next `# ` / `## ` heading. `### ` and deeper
//     sub-headings stay inside it, and so do the items under them.
//   - A top-level item starts at column 0 with `N.` / `N)` (numbered) or `-` / `*` (bulleted),
//     then whitespace, then its text.
//   - An item may open with tags right after its marker, separated by whitespace —
//     `1. [must] **Label.** text`, `1. [must] [in-code] text` — stripped from the text and
//     reported on the item, in order. What a tag means is the extractor's and the lint's.
//   - An indented line continues the item, and so does an unindented line straight after it (a
//     Markdown lazy continuation); a blank line followed by an unindented line ends it.
//   - An indented list item is NOT an item of its own: it folds into its parent's text.
//   - A fenced code block (``` or ~~~) never becomes an item and its content is excluded from the
//     item it sits in. Headings inside a fence are not headings.
//   - Headings and fences are the shared markdown rule's (`@rogo/api-schemas/primitives`:
//     `headings`, `fenceOpening` / `closesFence`), lines `splitLines`'. One difference, on purpose:
//     a fence may sit at any indent here, since one under a list item is indented with the item.
// Pure and synchronous; it never throws — a malformed list yields what it can, the lint refuses it.

import {
  closesFence,
  type Fence,
  fenceOpening,
  headings,
  sectionSlug,
  splitLines,
} from '@rogo/api-schemas/primitives';

export type ItemMarker = 'numbered' | 'bulleted';

export interface ListItem {
  // The author's number for a numbered item; null for a bulleted one.
  n: number | null;
  marker: ItemMarker;
  // The tags right after the marker (`['must']` in `1. [must] …`), as written, in order;
  // [] when none.
  tags: string[];
  // The item's text, tag stripped: continuation lines joined with a space, a folded nested
  // item on a line of its own (`\n  - sub`), fenced content left out.
  text: string;
  // Line index (into the lines handed to `listItemsIn`) of the marker line.
  line: number;
  // Every line index belonging to the item, marker line first (fenced lines included, so
  // `--fix` can shift them with the rest).
  lines: number[];
}

// [start, end) line indexes of a section's content — the line after its heading up to the next
// `# ` / `## ` heading outside a fence (or the end).
export interface SectionRange {
  start: number;
  end: number;
}

const NUMBERED = /^(\d{1,3})[.)][ \t]+(\S.*)$/;
const BULLETED = /^[-*][ \t]+(\S.*)$/;
// `[must]` — a word opening the text, not a link (`[x](…)`), a reference (`[x][y]`) or a
// footnote definition (`[x]:`).
const TAG = /^\[([A-Za-z][\w-]{0,31})\](?![([:])[ \t]*/;

// The heading `line` is (the shared ATX rule: up to 3 spaces, 1–6 `#`, then a space, a tab or the
// end), or undefined.
function headingOf(line: string): { level: number; text: string } | undefined {
  return headings(line)[0];
}

type FenceState = 'none' | 'open' | 'inside';

// Calls `visit(index, state)` per line: 'open' for a fence's opening line, 'inside' for its
// content and closing lines, 'none' outside every fence.
function walkFences(
  lines: readonly string[],
  range: SectionRange,
  visit: (index: number, state: FenceState) => void,
): void {
  let fence: Fence | null = null;
  for (let index = range.start; index < range.end; index += 1) {
    const line = (lines.at(index) ?? '').trimStart();
    if (fence === null) {
      fence = fenceOpening(line);
      visit(index, fence === null ? 'none' : 'open');
    } else {
      if (closesFence(line, fence)) fence = null;
      visit(index, 'inside');
    }
  }
}

// A `#` or `##` heading: what ends a section.
function isSectionBreak(line: string): boolean {
  const heading = headingOf(line);
  return heading !== undefined && heading.level <= 2;
}

/** The content range of the `## <heading>` section (by `sectionSlug`), or null when absent. */
export function findSection(lines: readonly string[], heading: string): SectionRange | null {
  const wanted = sectionSlug(heading);
  let start = -1;
  let end = lines.length;
  walkFences(lines, { start: 0, end: lines.length }, (index, state) => {
    if (state !== 'none' || end !== lines.length) return;
    const line = lines.at(index) ?? '';
    if (start === -1) {
      const opening = headingOf(line);
      if (opening?.level === 2 && wanted !== '' && sectionSlug(opening.text) === wanted) {
        start = index + 1;
      }
    } else if (isSectionBreak(line)) {
      end = index;
    }
  });
  return start === -1 ? null : { start, end };
}

/** A section's text, trimmed — every line up to the next `# ` / `## ` heading. '' when absent. */
export function sectionText(body: string, heading: string): string {
  const lines = splitLines(body);
  const range = findSection(lines, heading);
  if (range === null) return '';
  return lines.slice(range.start, range.end).join('\n').trim();
}

interface Marker {
  n: number | null;
  marker: ItemMarker;
  rest: string;
}

function markerOf(line: string): Marker | null {
  const numbered = NUMBERED.exec(line);
  if (numbered !== null) {
    return { n: Number(numbered[1]), marker: 'numbered', rest: numbered[2] ?? '' };
  }
  const bulleted = BULLETED.exec(line);
  if (bulleted !== null) return { n: null, marker: 'bulleted', rest: bulleted[1] ?? '' };
  return null;
}

function isIndentedListItem(line: string): boolean {
  if (line === line.trimStart()) return false;
  return markerOf(line.trimStart()) !== null;
}

interface Building {
  item: Omit<ListItem, 'text'>;
  parts: string[];
  // The previous content line was blank — an unindented line now ends the item.
  afterBlank: boolean;
}

function startItem(marker: Marker, index: number): Building {
  const tags: string[] = [];
  let rest = marker.rest;
  for (let tag = TAG.exec(rest); tag !== null; tag = TAG.exec(rest)) {
    tags.push(tag[1] ?? '');
    rest = rest.slice(tag[0].length);
  }
  return {
    item: { n: marker.n, marker: marker.marker, tags, line: index, lines: [index] },
    parts: [rest.trim()],
    afterBlank: false,
  };
}

// Walks a section line by line, one item open at a time.
class ItemCollector {
  readonly items: ListItem[] = [];
  private current: Building | null = null;
  // Whether the fence being walked belongs to the current item (indented under it).
  private fenceOwned = false;

  close(): void {
    if (this.current !== null) {
      this.items.push({ ...this.current.item, text: this.current.parts.join('').trim() });
    }
    this.current = null;
  }

  // An indented fence belongs to the item it sits in, its content excluded from the text; one
  // at column 0 ends the item.
  fence(index: number, line: string, state: 'open' | 'inside'): void {
    const current = this.current;
    if (state === 'open') this.fenceOwned = current !== null && line !== line.trimStart();
    if (current !== null && this.fenceOwned) {
      current.item.lines.push(index);
      current.afterBlank = false;
    } else if (state === 'open') {
      this.close();
    }
  }

  line(index: number, line: string): void {
    const marker = markerOf(line);
    if (headingOf(line) !== undefined || marker !== null) {
      this.close();
      if (marker !== null) this.current = startItem(marker, index);
      return;
    }
    const current = this.current;
    if (current === null) return;
    if (line.trim() === '') {
      current.afterBlank = true;
      current.item.lines.push(index);
      return;
    }
    if (line === line.trimStart() && current.afterBlank) {
      this.close();
      return;
    }
    current.item.lines.push(index);
    current.afterBlank = false;
    current.parts.push(isIndentedListItem(line) ? `\n  ${line.trim()}` : ` ${line.trim()}`);
  }
}

/** Every top-level list item of the given range (default: all lines), in authored order. */
export function listItemsIn(lines: readonly string[], range?: SectionRange): ListItem[] {
  const collector = new ItemCollector();
  walkFences(lines, range ?? { start: 0, end: lines.length }, (index, state) => {
    const line = lines.at(index) ?? '';
    if (state === 'none') collector.line(index, line);
    else collector.fence(index, line, state);
  });
  collector.close();
  // Trailing blank lines are the gap before whatever follows, not the item's.
  return collector.items.map((item) => ({ ...item, lines: trimTrailingBlank(item.lines, lines) }));
}

function trimTrailingBlank(indexes: number[], lines: readonly string[]): number[] {
  let end = indexes.length;
  while (end > 1 && (lines.at(indexes.at(end - 1) ?? 0) ?? '').trim() === '') end -= 1;
  return indexes.slice(0, end);
}

/** The top-level items of a document body's `## <heading>` section; [] when it has none. */
export function sectionItems(body: string, heading: string): ListItem[] {
  const lines = splitLines(body);
  const range = findSection(lines, heading);
  return range === null ? [] : listItemsIn(lines, range);
}
