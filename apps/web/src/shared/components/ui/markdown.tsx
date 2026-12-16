// The one definition of rendered markdown. Small on purpose: it covers what
// the toolbar in `MarkdownEditor` can produce (headings, emphasis, code,
// links, lists, quotes, rules) and renders everything else as plain text.
//
// It builds React elements — never `dangerouslySetInnerHTML` — so pasted text
// can't inject markup, and only http(s) links become anchors.

import { parseWireframeFence, WIREFRAME_FENCE } from '@rogo/api-schemas';
import {
  closesFence,
  fenceOpening,
  type Heading,
  headings,
  splitLines,
} from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';
import { Wireframe } from '@/change-requests/components/high-level-design/Wireframe';
import { cn } from '@/shared/lib/utils';
import { AttachmentImage } from '@/work-tracking/components/attachments/AttachmentImage';

// One scanner over the inline span: `code`, **strong**, _em_, an attached
// image ![name](attachment:<id>), [label](href).
// Order matters — code wins over emphasis, strong over em, an attached image
// over the link it would otherwise end in. Only `attachment:` images are
// images: any other `![…](…)` stays the "!" and the link it always was.
// The link arms are length-bounded: unbounded `[^\]]+ … \]\(` backtracks
// quadratically over a long line that never closes the bracket.
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
// eslint-disable-next-line security/detect-non-literal-regexp -- built from the constant arms above
const INLINE = new RegExp(
  [
    '`[^`]+`',
    String.raw`\*\*[^*]+\*\*`,
    // Emphasis opens and closes outside a word (`snake_case` is not emphasis) and never crosses a
    // code span, so a `_` in prose cannot pair with one inside backticks.
    '(?<!\\w)_[^_`\\n]+_(?!\\w)',
    String.raw`!\[[^\]\n]{0,200}\]\(attachment:${UUID}\)`,
    String.raw`\[[^\]]{1,200}\]\([^)\s]{1,500}\)`,
  ].join('|'),
  'g',
);

function safeHref(href: string): string | null {
  return /^https?:\/\//i.test(href) ? href : null;
}

function renderLink(token: string, key: string): ReactNode {
  const close = token.indexOf('](');
  const label = token.slice(1, close);
  const href = safeHref(token.slice(close + 2, -1));
  if (href === null) return <span key={key}>{label}</span>;
  return (
    <a
      key={key}
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-info underline underline-offset-4"
    >
      {label}
    </a>
  );
}

// eslint-disable-next-line sonarjs/function-return-type -- one node per token shape is the point
function renderToken(token: string, key: string): ReactNode {
  if (token.startsWith('`')) {
    return (
      <code key={key} className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]">
        {token.slice(1, -1)}
      </code>
    );
  }
  if (token.startsWith('**')) {
    return (
      <strong key={key} className="font-semibold">
        {renderInline(token.slice(2, -2), key)}
      </strong>
    );
  }
  if (token.startsWith('![')) {
    const close = token.indexOf('](');
    return (
      <AttachmentImage
        key={key}
        alt={token.slice(2, close)}
        id={token.slice(close + 2 + 'attachment:'.length, -1).toLowerCase()}
        className="my-1 block"
      />
    );
  }
  if (token.startsWith('[')) return renderLink(token, key);
  return <em key={key}>{renderInline(token.slice(1, -1), key)}</em>;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;

  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    if (match.index > last) out.push(text.slice(last, match.index));
    out.push(renderToken(token, `${keyPrefix}-${String(index)}`));
    index += 1;
    last = match.index + token.length;
  }

  if (last < text.length) out.push(text.slice(last));
  return out;
}

// The word an opening fence's info string starts with, if any: ```wireframe.
const FENCE_LANG = /^\w+/;
// Fixed-width separators (`[ \t]`, not `\s+`) keep every pattern unambiguous —
// `\s+(.*)` backtracks quadratically on a long line.
// Indent captured (group 1, spaces only — two per nesting level) so a list
// can build a tree instead of one flat run of items.
const BULLET = /^( *)[-*+][ \t](.*)$/;
const ORDERED = /^( *)\d+\.[ \t](.*)$/;
const QUOTE = /^>[ \t]?(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
// Only the entry test (`.test()`, never `.exec()`) — the actual cell split
// happens in `tableCells()` via plain string methods, so this stays a simple
// "starts with a pipe" check rather than the overlapping-quantifier shape
// (`(.*)X?Y*$`) a full capture would need, which is what trips slow-regex.
const TABLE_ROW = /^[ \t]*\|/;
const TABLE_SEPARATOR_CELL = /^:?-+:?$/;

export interface ListItem {
  readonly ordered: boolean;
  readonly text: string;
  readonly children: readonly ListItem[];
}

type Block =
  | { readonly kind: 'code'; readonly lang: string | null; readonly text: string }
  | { readonly kind: 'rule' }
  | { readonly kind: 'heading'; readonly level: number; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly ListItem[] }
  | {
      readonly kind: 'table';
      readonly header: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly kind: 'quote'; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string };

interface Taken {
  readonly block: Block;
  readonly next: number;
}

// The document's headings by their 0-based line: `headings()` decides what a heading is (and
// that nothing in a fenced block is one), so the rendered `<h…>`s are the ones every other
// reader of the same markdown finds.
type HeadingsAt = ReadonlyMap<number, Heading>;

type Taker = (lines: readonly string[], start: number, headingsAt: HeadingsAt) => Taken | null;

// `noUncheckedIndexedAccess` is on — a read past the end reads as "no more
// lines" instead of needing a bang at every call site.
function lineAt(lines: readonly string[], n: number): string | null {
  // eslint-disable-next-line security/detect-object-injection -- n is our own cursor into a local array
  return lines[n] ?? null;
}

function captureAt(lines: readonly string[], n: number, re: RegExp): string | null {
  const line = lineAt(lines, n);
  return line === null ? null : (re.exec(line)?.[1] ?? null);
}

// A fenced code block, by the shared fence rule: ``` or ~~~ (up to 3 spaces before), closed only
// by a run of the same character at least as long; an unclosed one runs to the end.
function takeFence(lines: readonly string[], start: number): Taken | null {
  const line = lineAt(lines, start);
  const fence = line === null ? null : fenceOpening(line);
  if (fence === null) return null;
  const text: string[] = [];
  let n = start + 1;
  while (n < lines.length) {
    const next = lineAt(lines, n);
    if (next === null || closesFence(next, fence)) break;
    text.push(next);
    n += 1;
  }
  const lang = FENCE_LANG.exec(fence.info)?.[0] ?? null;
  return { block: { kind: 'code', lang, text: text.join('\n') }, next: n + 1 };
}

function takeHeading(
  _lines: readonly string[],
  start: number,
  headingsAt: HeadingsAt,
): Taken | null {
  const heading = headingsAt.get(start);
  if (heading === undefined) return null;
  return { block: { kind: 'heading', level: heading.level, text: heading.text }, next: start + 1 };
}

interface FlatListLine {
  readonly indent: number;
  readonly ordered: boolean;
  readonly text: string;
}

function matchListLine(line: string): FlatListLine | null {
  const bullet = BULLET.exec(line);
  if (bullet !== null)
    return { indent: (bullet[1] ?? '').length, ordered: false, text: bullet[2] ?? '' };
  const ordered = ORDERED.exec(line);
  if (ordered !== null) {
    return { indent: (ordered[1] ?? '').length, ordered: true, text: ordered[2] ?? '' };
  }
  return null;
}

// Mirrors `lineAt` above — a read past the end reads as "no more items"
// instead of needing a non-null assertion at every call site.
function itemAt(items: readonly FlatListLine[], n: number): FlatListLine | null {
  // eslint-disable-next-line security/detect-object-injection -- n is our own cursor into a local array
  return items[n] ?? null;
}

// Groups a flat, indent-tagged run into a tree: two spaces of extra indent
// nests under the previous item at the shallower level, any number of levels
// deep. A dedent back to (or past) the level a prior sibling sat at closes
// the nested group and resumes siblings there.
function buildListTree(flat: readonly FlatListLine[]): ListItem[] {
  const first = itemAt(flat, 0);
  if (first === null) return [];
  const baseIndent = first.indent;
  const items: ListItem[] = [];
  let i = 0;
  for (let current = itemAt(flat, i); current !== null; current = itemAt(flat, i)) {
    const children: FlatListLine[] = [];
    i += 1;
    for (
      let next = itemAt(flat, i);
      next !== null && next.indent > baseIndent;
      next = itemAt(flat, i)
    ) {
      children.push(next);
      i += 1;
    }
    items.push({
      ordered: current.ordered,
      text: current.text.trimStart(),
      children: buildListTree(children),
    });
  }
  return items;
}

function takeList(lines: readonly string[], start: number): Taken | null {
  const line = lineAt(lines, start);
  if (line === null) return null;
  const first = matchListLine(line);
  if (first === null) return null;

  const flat: FlatListLine[] = [first];
  let n = start + 1;
  while (n < lines.length) {
    const next = lineAt(lines, n);
    const item = next === null ? null : matchListLine(next);
    if (item === null) break;
    flat.push(item);
    n += 1;
  }
  return { block: { kind: 'list', items: buildListTree(flat) }, next: n };
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isSeparatorRow(line: string): boolean {
  if (!TABLE_ROW.test(line)) return false;
  const cells = tableCells(line);
  return cells.length > 0 && cells.every((cell) => TABLE_SEPARATOR_CELL.test(cell));
}

// GFM table: a header row, a `|---|---|`-shaped separator (both required —
// otherwise this is just a paragraph that happens to contain a pipe), then
// zero or more data rows.
function takeTable(lines: readonly string[], start: number): Taken | null {
  const header = lineAt(lines, start);
  if (header === null || !TABLE_ROW.test(header)) return null;
  const separator = lineAt(lines, start + 1);
  if (separator === null || !isSeparatorRow(separator)) return null;

  const rows: string[][] = [];
  let n = start + 2;
  while (n < lines.length) {
    const line = lineAt(lines, n);
    if (line === null || !TABLE_ROW.test(line)) break;
    rows.push(tableCells(line));
    n += 1;
  }
  return { block: { kind: 'table', header: tableCells(header), rows }, next: n };
}

function takeQuote(lines: readonly string[], start: number): Taken | null {
  const first = captureAt(lines, start, QUOTE);
  if (first === null) return null;
  const text: string[] = [first];
  let n = start + 1;
  while (n < lines.length) {
    const quoted = captureAt(lines, n, QUOTE);
    if (quoted === null) break;
    text.push(quoted);
    n += 1;
  }
  return { block: { kind: 'quote', text: text.join('\n') }, next: n };
}

const TAKERS: readonly Taker[] = [takeFence, takeTable, takeHeading, takeList, takeQuote];

function parseBlocks(source: string): Block[] {
  const lines = splitLines(source);
  const headingsAt: HeadingsAt = new Map(headings(source).map((h) => [h.line - 1, h]));
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let cursor = 0;

  const flush = () => {
    if (paragraph.length === 0) return;
    blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
    paragraph = [];
  };

  while (cursor < lines.length) {
    const line = lineAt(lines, cursor);
    if (line === null) break;

    if (line.trim() === '') {
      flush();
      cursor += 1;
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: 'rule' });
      cursor += 1;
      continue;
    }

    const taken = TAKERS.reduce<Taken | null>(
      (found, take) => found ?? take(lines, cursor, headingsAt),
      null,
    );
    if (taken === null) {
      paragraph.push(line);
      cursor += 1;
      continue;
    }
    flush();
    blocks.push(taken.block);
    cursor = taken.next;
  }

  flush();
  return blocks;
}

const HEADING_CLASS = [
  'text-xl font-semibold',
  'text-lg font-semibold',
  'text-base font-semibold',
  'text-sm font-semibold',
  'text-sm font-semibold',
  'text-sm font-semibold',
] as const;

// Renders one nesting level; each item recurses into its own children, one
// level of indent per `<li>` rather than a flat list with dashes doing the
// nesting's job visually.
function renderListItems(items: readonly ListItem[], id: string): ReactNode {
  const ordered = items[0]?.ordered ?? false;
  const List = ordered ? 'ol' : 'ul';
  return (
    <List
      key={id}
      className={cn('flex flex-col gap-1 pl-5 leading-6', ordered ? 'list-decimal' : 'list-disc')}
    >
      {items.map((item, n) => {
        // Index-derived keys: the list comes from immutable source text in
        // document order — never reordered or spliced.
        const itemId = `${id}-${String(n)}`;
        return (
          <li key={itemId}>
            {renderInline(item.text, itemId)}
            {item.children.length > 0 && renderListItems(item.children, `${itemId}-c`)}
          </li>
        );
      })}
    </List>
  );
}

function renderBlock(block: Block, id: string, isFirst: boolean): ReactNode {
  switch (block.kind) {
    case 'code': {
      // A ```wireframe fence that fits the high-level design's wireframe is drawn as one; one
      // that does not stays its source, so nothing written is lost.
      const wireframe = block.lang === WIREFRAME_FENCE ? parseWireframeFence(block.text) : null;
      if (wireframe?.ok === true) {
        return (
          <div key={id} data-slot="markdown-wireframe">
            <Wireframe view={wireframe.view} />
          </div>
        );
      }
      return (
        <pre
          key={id}
          className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-5"
        >
          {block.text}
        </pre>
      );
    }
    case 'rule': {
      return <hr key={id} className="border-border" />;
    }
    case 'heading': {
      const Tag = `h${String(Math.min(block.level + 1, 6))}` as 'h2';
      return (
        <Tag key={id} className={cn(HEADING_CLASS.at(block.level - 1), !isFirst && 'mt-2')}>
          {renderInline(block.text, id)}
        </Tag>
      );
    }
    case 'list': {
      return (
        <div key={id} className="max-w-[72ch]">
          {renderListItems(block.items, id)}
        </div>
      );
    }
    case 'table': {
      return (
        <div key={id} className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b">
                {block.header.map((cell, c) => (
                  <th
                    key={`${id}-h-${String(c)}`}
                    className="px-2 py-1 font-medium text-muted-foreground"
                  >
                    {renderInline(cell, `${id}-h-${String(c)}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr
                  key={`${id}-r-${String(r)}`}
                  className="border-b border-border/50 last:border-b-0"
                >
                  {row.map((cell, c) => (
                    <td key={`${id}-r-${String(r)}-${String(c)}`} className="px-2 py-1 align-top">
                      {renderInline(cell, `${id}-r-${String(r)}-${String(c)}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case 'quote': {
      return (
        <blockquote
          key={id}
          className="whitespace-pre-wrap border-l-2 border-border pl-3 text-muted-foreground"
        >
          {renderInline(block.text, id)}
        </blockquote>
      );
    }
    default: {
      return (
        <p key={id} className="max-w-[72ch] whitespace-pre-wrap leading-6">
          {renderInline(block.text, id)}
        </p>
      );
    }
  }
}

export function Markdown({
  source,
  className,
}: {
  readonly source: string;
  readonly className?: string;
}) {
  return (
    <div data-slot="markdown" className={cn('flex flex-col gap-3 text-sm', className)}>
      {parseBlocks(source).map((block, n) =>
        renderBlock(block, `${block.kind}-${String(n)}`, n === 0),
      )}
    </div>
  );
}
