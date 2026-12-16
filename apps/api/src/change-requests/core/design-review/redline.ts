// Word-level redline between two revisions of the design document set
// (web-review-surface §1a, req §19).
//
// The reviewer's question on revision N is "what moved since N-1", and the
// only honest answer is a diff of the PROSE THEY READ. Markdown source lines
// re-wrap and table pipes re-pad without a single word changing, so a line
// diff of the source reports edits nobody made. This diffs the rendered
// document map the design record already carries (`renderedDocuments`,
// stamped by solution-design's `toOutput`) — section by section, word by word.
//
// Section identity is the `## ` heading text. The renderers keep headings
// fixed and print "None." rather than dropping a section, so a heading that
// moved really is a different section: a rename reads as a removal plus an
// addition, which is exactly when a comment anchored to it should be re-read
// rather than silently carried forward.
//
// Code fences, mermaid diagrams and tables are NOT word-diffed — spans
// through a diagram or a pipe table are noise. They carry their full text
// plus a block-level changed flag and the previous text, and the surface
// renders the whole block behind a "changed" banner.
//
// Headings and fences are read by the shared markdown rules
// (`@rogo/api-schemas/primitives`: `headings`, `fenceOpening`, `closesFence`),
// so a ``` or a ~~~ fence, indented up to 3 spaces, is code here as it is to
// the gate and the judge (D14). Only the section LEVEL is the redline's own
// (`SECTION_LEVELS`, D13).
//
// Pure: no ports, no I/O, no clock. The same two revisions always redline to
// the same bytes, which is what lets the surface poll without flicker.

import { closesFence, type Fence, fenceOpening, headings } from '@rogo/api-schemas/primitives';
import { parseLocator } from '../../../shared/core/domain/citation/index.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { slugify } from '../../../shared/core/domain/slug.js';

export type RedlineOp = 'equal' | 'insert' | 'delete';

export interface RedlineSpan {
  op: RedlineOp;
  text: string;
}

export interface ProseRedlineBlock {
  kind: 'prose';
  spans: RedlineSpan[];
}

export interface CodeRedlineBlock {
  kind: 'code';
  lang: string;
  text: string;
  prevText: string | null;
  changed: boolean;
}

export interface MermaidRedlineBlock {
  kind: 'mermaid';
  text: string;
  prevText: string | null;
  changed: boolean;
}

export interface TableRedlineBlock {
  kind: 'table';
  text: string;
  changed: boolean;
}

export type RedlineBlock =
  | ProseRedlineBlock
  | CodeRedlineBlock
  | MermaidRedlineBlock
  | TableRedlineBlock;

// `changed` is the collapse switch the surface reads; `status` says WHY, so a
// reviewer can be told "this section is gone" rather than "this section is
// different".
export type SectionStatus = 'unchanged' | 'modified' | 'added' | 'removed';

export interface RedlineSection {
  // `docSlug#headingSlug` — stable across revisions, and the anchor space
  // `reviewCommentSchema.sectionId` refers to.
  id: string;
  doc: string;
  title: string;
  blocks: RedlineBlock[];
  contentHash: string;
  changed: boolean;
  status: SectionStatus;
}

// `previous` null means revision 1: there is nothing to diff against, every
// span is `equal`, and the surface's redline renderer doubles as the plain
// document renderer. One renderer, not two to keep in sync.
export function redlineDocuments(
  current: Readonly<Record<string, string>>,
  previous: Readonly<Record<string, string>> | null,
): RedlineSection[] {
  const currentDocs = new Map(Object.entries(current));
  const previousDocs = previous === null ? null : new Map(Object.entries(previous));
  const goneDocs =
    previousDocs === null ? [] : [...previousDocs.keys()].filter((doc) => !currentDocs.has(doc));
  return [...currentDocs.keys(), ...goneDocs].flatMap((doc) =>
    redlineDoc(
      doc,
      currentDocs.get(doc) ?? '',
      previousDocs === null ? null : (previousDocs.get(doc) ?? ''),
    ),
  );
}

// ── document to sections ───────────────────────────────────────────────────

interface ParsedSection {
  title: string;
  body: string;
}

function redlineDoc(doc: string, currentMd: string, previousMd: string | null): RedlineSection[] {
  const baseline = previousMd === null;
  const currentSections = parseSections(currentMd);
  const previousSections = parseSections(previousMd ?? '');
  const previousByTitle = new Map(previousSections.map((s) => [s.title, s] as const));
  const currentTitles = new Set(currentSections.map((s) => s.title));

  const present = currentSections.map((section) =>
    buildSection(
      doc,
      section,
      baseline ? null : (previousByTitle.get(section.title) ?? null),
      baseline,
    ),
  );
  // Sections the revision dropped keep a place in the review, appended after
  // the surviving ones: a removal the reviewer never sees is a removal nobody
  // approved.
  const removed = baseline
    ? []
    : previousSections
        .filter((section) => !currentTitles.has(section.title))
        .map((section) => removedSection(doc, section));
  return [...present, ...removed];
}

function buildSection(
  doc: string,
  current: ParsedSection,
  previous: ParsedSection | null,
  baseline: boolean,
): RedlineSection {
  const status = sectionStatus(current, previous, baseline);
  const pairs =
    previous === null
      ? splitBlocks(current.body).map((block) => ({ prev: null, cur: block }))
      : pairBlocks(splitBlocks(previous.body), splitBlocks(current.body));
  return {
    id: sectionId(doc, current.title),
    doc,
    title: current.title,
    blocks: pairs.map((pair) => toBlock(pair, baseline)),
    contentHash: hashSection(current.title, current.body),
    changed: status !== 'unchanged',
    status,
  };
}

function sectionStatus(
  current: ParsedSection,
  previous: ParsedSection | null,
  baseline: boolean,
): SectionStatus {
  if (baseline) return 'unchanged';
  if (previous === null) return 'added';
  return previous.body === current.body ? 'unchanged' : 'modified';
}

function removedSection(doc: string, previous: ParsedSection): RedlineSection {
  return {
    id: sectionId(doc, previous.title),
    doc,
    title: previous.title,
    blocks: splitBlocks(previous.body).map((block) => toBlock({ prev: block, cur: null }, false)),
    contentHash: hashSection(previous.title, previous.body),
    changed: true,
    status: 'removed',
  };
}

const MARKDOWN_SUFFIX = '.md';

// `slugify`, not the citation reader's `sectionSlug`: these ids are stored
// (`design-review/normalise.ts`, a review comment's `sectionId`), so their
// bytes never change.
function sectionId(doc: string, title: string): string {
  const name = doc.endsWith(MARKDOWN_SUFFIX) ? doc.slice(0, -MARKDOWN_SUFFIX.length) : doc;
  return `${slugify(name)}#${slugify(title)}`;
}

// A comment anchor as a reviewer may spell it, brought to the id `sectionId`
// built — THROUGH `sectionId`, so the rule that names a section and the rule
// that reads an anchor cannot drift (pipeline-efficiency #1a). Every anchor
// refused on CR-3 named a heading that exists: `design.md#components` for
// `design#components`.
//
// The anchor is read by the citation reader (`parseLocator`), as every other
// locator is:
//
// - `<doc>#<heading>` in any spelling the id is built from: the file name with
//   its `.md`, or its path (`design/design.md`) — the set is keyed by file
//   name, so the directory names nothing extra — and the heading as its title
//   (`risks.md#Risk register`).
// - A bare heading (`Approach`, `threat-model-stride`), a spaced one
//   (`Risk register`) or a path-less `#Approach` names a section only when
//   exactly one document renders that heading. Two documents with it and the
//   anchor is a guess, so it is left alone.
// - Anything else — an empty anchor, a `design.md#` with no heading, a file
//   path or a line — names no section.
//
// Anything that does not land on a known id comes back exactly as sent, so the
// refusal quotes the reviewer's own spelling.
export function normaliseAnchor(anchor: string, knownIds: readonly string[]): string {
  if (knownIds.includes(anchor)) return anchor;
  const locator = parseLocator(anchor);
  const doc = locator.section === undefined ? '' : (locator.path ?? locator.outside ?? '');
  const heading = locator.section ?? (locator.path === null ? locator.name : bareName(locator));
  if (heading === undefined) return anchor;
  if (doc !== '') {
    const file = doc.replaceAll('\\', '/');
    const id = sectionId(file.slice(file.lastIndexOf('/') + 1), heading);
    return knownIds.includes(id) ? id : anchor;
  }
  // A known id's document part is already a slug, and `sectionId` leaves a
  // slug as it is — so asking it for this heading in that document is the
  // same question it answered when it built the id.
  const matches = knownIds.filter((id) => sectionId(id.slice(0, id.indexOf('#')), heading) === id);
  return matches.length === 1 ? (matches[0] ?? anchor) : anchor;
}

// A bare path (`Approach`, `threat-model-stride`: no `/`, no extension) read
// as the heading it names; undefined for a file path.
function bareName(locator: { path: string; bare?: true }): string | undefined {
  return locator.bare === true ? locator.path : undefined;
}

function hashSection(title: string, body: string): string {
  return sha256(`## ${title}\n\n${body}`);
}

// The heading levels that open a section here (D13). A flat `## ` sequence is
// the renderers' contract, so anything deeper (`### `) belongs to the section
// it sits under — a level policy of the redline's own, not the citation
// reader's levels 2–6.
const SECTION_LEVELS: readonly number[] = [2];

/**
 * What a design contract stores of a rendered document for the redline (`renderedDocuments`): its
 * `## ` section sequence, from the first section heading (`headings` at `SECTION_LEVELS`) to the
 * end, the title block before it dropped; '' when it has no section. The bytes are the document's
 * own, line endings included.
 */
export function sectionSequence(markdown: string): string {
  const first = headings(markdown, { levels: SECTION_LEVELS }).at(0);
  if (first === undefined) return '';
  // Split on `\n` and joined back: the slice keeps its bytes; `splitLines` counts the same lines.
  return markdown
    .split('\n')
    .slice(first.line - 1)
    .join('\n');
}

// Each `## ` heading (`headings`: up to 3 spaces before it, its closing `#`
// run stripped, CRLF read like LF, frontmatter skipped) opens a section that
// runs to the next one; text before the first belongs to none. A `## ` inside
// a fenced code block — ``` or ~~~ — is a code sample, not a heading (D14).
// The body keeps its lines as written, trimmed at both ends.
function parseSections(markdown: string): ParsedSection[] {
  const lines = markdown.split('\n');
  const found = headings(markdown, { levels: SECTION_LEVELS });
  return found.map((heading, index) => {
    const next = found.at(index + 1)?.line ?? lines.length + 1;
    return {
      title: heading.text,
      body: lines
        .slice(heading.line, next - 1)
        .join('\n')
        .trim(),
    };
  });
}

// ── section body to blocks ─────────────────────────────────────────────────

type RawKind = 'prose' | 'code' | 'mermaid' | 'table';

interface RawBlock {
  kind: RawKind;
  lang: string;
  text: string;
}

function splitBlocks(body: string): RawBlock[] {
  const blocks: RawBlock[] = [];
  const lines = body === '' ? [] : body.split('\n');
  let index = 0;
  while (index < lines.length) {
    const line = lines.at(index) ?? '';
    const fence = fenceOpening(line);
    if (fence !== null) {
      index = takeFence(lines, index, fence, blocks);
    } else if (line.startsWith('|')) {
      index = takeTable(lines, index, blocks);
    } else {
      index = takeProse(lines, index, blocks);
    }
  }
  return blocks;
}

// A fenced block (`fenceOpening`): its lines up to the line that closes it
// (`closesFence` — the same character, at least as long). Its info string is
// its language; `mermaid` is a diagram.
function takeFence(
  lines: readonly string[],
  start: number,
  fence: Fence,
  into: RawBlock[],
): number {
  const lang = fence.info;
  const body: string[] = [];
  let index = start + 1;
  while (index < lines.length && !closesFence(lines.at(index) ?? '', fence)) {
    body.push(lines.at(index) ?? '');
    index += 1;
  }
  into.push({ kind: lang === 'mermaid' ? 'mermaid' : 'code', lang, text: body.join('\n') });
  // Step past the closing fence when there is one; an unterminated fence ends
  // at the end of the section rather than looping.
  return index < lines.length ? index + 1 : index;
}

function takeTable(lines: readonly string[], start: number, into: RawBlock[]): number {
  const rows: string[] = [];
  let index = start;
  while (index < lines.length && (lines.at(index) ?? '').startsWith('|')) {
    rows.push(lines.at(index) ?? '');
    index += 1;
  }
  into.push({ kind: 'table', lang: '', text: rows.join('\n') });
  return index;
}

// One block per paragraph: a blank line ends it. Paragraph granularity is what
// lets the alignment below anchor on the paragraphs that did not move.
function takeProse(lines: readonly string[], start: number, into: RawBlock[]): number {
  const paragraph: string[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines.at(index) ?? '';
    if (fenceOpening(line) !== null || line.startsWith('|')) break;
    index += 1;
    if (line.trim() === '') {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(line);
  }
  if (paragraph.length > 0) into.push({ kind: 'prose', lang: '', text: paragraph.join('\n') });
  return index;
}

// ── block alignment ────────────────────────────────────────────────────────

interface BlockPair {
  prev: RawBlock | null;
  cur: RawBlock | null;
}

function blockKey(block: RawBlock): string {
  return `${block.kind} ${block.lang} ${block.text}`;
}

// Blocks that survived untouched anchor the alignment (an exact-match LCS);
// what falls between two anchors is one edited run, zipped positionally so an
// edited paragraph pairs with the paragraph it replaced instead of reading as
// a wholesale delete plus a wholesale insert.
function pairBlocks(previous: readonly RawBlock[], current: readonly RawBlock[]): BlockPair[] {
  const ops = diffSequence(
    previous.map((block) => blockKey(block)),
    current.map((block) => blockKey(block)),
  );
  const pairs: BlockPair[] = [];
  let deleted: RawBlock[] = [];
  let inserted: RawBlock[] = [];
  const flushGap = (): void => {
    pairs.push(...zipGap(deleted, inserted));
    deleted = [];
    inserted = [];
  };
  for (const op of ops) {
    const prev = previous.at(op.aIndex) ?? null;
    const cur = current.at(op.bIndex) ?? null;
    if (op.op === 'delete') {
      if (prev !== null) deleted.push(prev);
    } else if (op.op === 'insert') {
      if (cur !== null) inserted.push(cur);
    } else {
      flushGap();
      pairs.push({ prev, cur });
    }
  }
  flushGap();
  return pairs;
}

function zipGap(deleted: readonly RawBlock[], inserted: readonly RawBlock[]): BlockPair[] {
  const length = Math.max(deleted.length, inserted.length);
  return Array.from({ length }, (_, i) => ({
    prev: deleted.at(i) ?? null,
    cur: inserted.at(i) ?? null,
  })).flatMap((pair) =>
    // A code block that replaced a paragraph is not an edit of it.
    pair.prev !== null && pair.cur !== null && pair.prev.kind !== pair.cur.kind
      ? [
          { prev: pair.prev, cur: null },
          { prev: null, cur: pair.cur },
        ]
      : [pair],
  );
}

function toBlock(pair: BlockPair, baseline: boolean): RedlineBlock {
  const kind = pair.cur?.kind ?? pair.prev?.kind ?? 'prose';
  const text = pair.cur?.text ?? '';
  const prevText = baseline ? null : (pair.prev?.text ?? null);
  const changed = !baseline && (pair.prev?.text ?? null) !== (pair.cur?.text ?? null);
  switch (kind) {
    case 'prose': {
      return { kind: 'prose', spans: proseSpans(pair.prev?.text ?? '', text, baseline) };
    }
    case 'table': {
      return { kind: 'table', text, changed };
    }
    case 'mermaid': {
      return { kind: 'mermaid', text, prevText, changed };
    }
    default: {
      const lang = pair.cur?.lang ?? pair.prev?.lang ?? '';
      return { kind: 'code', lang, text, prevText, changed };
    }
  }
}

function proseSpans(previous: string, current: string, baseline: boolean): RedlineSpan[] {
  if (!baseline) return wordSpans(previous, current);
  return current === '' ? [] : [{ op: 'equal', text: current }];
}

// ── word diff ──────────────────────────────────────────────────────────────

// Whitespace runs are tokens too, so rejoining the spans reproduces the text
// byte for byte — the surface renders spans, not a re-wrapped approximation.
function tokenize(text: string): string[] {
  return text === '' ? [] : text.split(/(\s+)/u).filter((token) => token !== '');
}

function wordSpans(previous: string, current: string): RedlineSpan[] {
  const a = tokenize(previous);
  const b = tokenize(current);
  return spansFrom(a, b, diffSequence(a, b));
}

function spansFrom(
  a: readonly string[],
  b: readonly string[],
  ops: readonly SequenceOp[],
): RedlineSpan[] {
  const runs: { op: RedlineOp; parts: string[] }[] = [];
  for (const op of ops) {
    const text = (op.op === 'insert' ? b.at(op.bIndex) : a.at(op.aIndex)) ?? '';
    const last = runs.at(-1);
    if (last?.op === op.op) last.parts.push(text);
    else runs.push({ op: op.op, parts: [text] });
  }
  return runs
    .map((run) => ({ op: run.op, text: run.parts.join('') }))
    .filter((span) => span.text !== '');
}

// ── generic sequence diff (tokens and blocks share it) ─────────────────────

interface SequenceOp {
  op: RedlineOp;
  aIndex: number;
  bIndex: number;
}

// The LCS table is quadratic, so a pathological pair (a section rewritten
// wholesale) would allocate without bound. Past the cap the answer degrades
// to "all of it changed" — true, just less precise — instead of stalling the
// request.
const MAX_DIFF_CELLS = 250_000;

function diffSequence(a: readonly string[], b: readonly string[]): SequenceOp[] {
  let head = 0;
  while (head < a.length && head < b.length && a.at(head) === b.at(head)) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a.at(a.length - 1 - tail) === b.at(b.length - 1 - tail)
  ) {
    tail += 1;
  }
  const headOps = Array.from({ length: head }, (_, i): SequenceOp => equalOp(i, i));
  const tailOps = Array.from(
    { length: tail },
    (_, i): SequenceOp => equalOp(a.length - tail + i, b.length - tail + i),
  );
  return [...headOps, ...middleOps(a, b, head, tail), ...tailOps];
}

function equalOp(aIndex: number, bIndex: number): SequenceOp {
  return { op: 'equal', aIndex, bIndex };
}

function middleOps(
  a: readonly string[],
  b: readonly string[],
  head: number,
  tail: number,
): SequenceOp[] {
  const n = a.length - tail - head;
  const m = b.length - tail - head;
  if (n <= 0 && m <= 0) return [];
  if (n <= 0) return insertRun(head, head, m);
  if (m <= 0) return deleteRun(head, head, n);
  if (n * m > MAX_DIFF_CELLS) return [...deleteRun(head, head, n), ...insertRun(head, head, m)];
  return lcsOps(a, b, head, n, m);
}

function deleteRun(aStart: number, bIndex: number, length: number): SequenceOp[] {
  return Array.from({ length }, (_, i) => ({ op: 'delete' as const, aIndex: aStart + i, bIndex }));
}

function insertRun(aIndex: number, bStart: number, length: number): SequenceOp[] {
  return Array.from({ length }, (_, i) => ({ op: 'insert' as const, aIndex, bIndex: bStart + i }));
}

// Flat DP table over the trimmed middle; `at` is always a computed numeric
// offset, never a caller-supplied key.
function cell(table: Uint32Array, at: number): number {
  // eslint-disable-next-line security/detect-object-injection -- numeric offset into a typed array
  return table[at] ?? 0;
}

function setCell(table: Uint32Array, at: number, value: number): void {
  // eslint-disable-next-line security/detect-object-injection -- numeric offset into a typed array
  table[at] = value;
}

function lcsOps(
  a: readonly string[],
  b: readonly string[],
  offset: number,
  n: number,
  m: number,
): SequenceOp[] {
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const same = a.at(offset + i) === b.at(offset + j);
      const value = same
        ? cell(table, (i + 1) * width + j + 1) + 1
        : Math.max(cell(table, (i + 1) * width + j), cell(table, i * width + j + 1));
      setCell(table, i * width + j, value);
    }
  }
  return backtrack({ a, b, offset, n, m, width, table });
}

interface BacktrackInput {
  a: readonly string[];
  b: readonly string[];
  offset: number;
  n: number;
  m: number;
  width: number;
  table: Uint32Array;
}

function backtrack(input: BacktrackInput): SequenceOp[] {
  const { a, b, offset, n, m, width, table } = input;
  const ops: SequenceOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const op = chooseOp(a.at(offset + i) === b.at(offset + j), table, width, i, j);
    ops.push({ op, aIndex: offset + i, bIndex: offset + j });
    if (op !== 'insert') i += 1;
    if (op !== 'delete') j += 1;
  }
  return [
    ...ops,
    ...deleteRun(offset + i, offset + j, n - i),
    ...insertRun(offset + i, offset + j, m - j),
  ];
}

// Ties break toward `delete` so a replacement reads old-then-new, the order a
// reviewer reads a redline in.
function chooseOp(
  same: boolean,
  table: Uint32Array,
  width: number,
  i: number,
  j: number,
): RedlineOp {
  if (same) return 'equal';
  return cell(table, (i + 1) * width + j) >= cell(table, i * width + j + 1) ? 'delete' : 'insert';
}
