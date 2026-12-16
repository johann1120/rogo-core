// One result budget per tool server (model-step-tools 1.2): the pager every Rogo tool that can
// answer more than a turn holds pages through, bounded by the server's `SessionToolResponseLimit`.
//
//   - The limit is the run's harness's (`HarnessCapabilities.toolResultChars`, ~53k on Claude Code),
//     carried to a tool through the run facts; a caller with no harness (the HTTP agent interface)
//     takes `DEFAULT_TOOL_RESULT_CHARS`, the same bound.
//   - A page holds WHOLE items and says where the next starts (`next`). Fit is measured on the
//     serialized MCP envelope, escaping included, as the host measures it
//     (`sessionToolResultSize`), so a page the pager serves is never one the host refuses.
//   - An item too large for a page by itself is served in pieces: the caller says how it cuts
//     (`split.pieces`, by line or by hunk — `textPieces`, `diffPieces`) and how pieces rejoin
//     (`split.join`). Its continuation id is `<item>.<piece>`, the index of the first fine piece
//     not yet served — fixed by the item alone, never by the limit, so it is stable across calls.
//   - Every page makes progress, or the pager refuses: a cursor past the end, a malformed cursor,
//     and a single fine piece over the limit are errors the caller reads, never an empty loop.
//
// The host still refuses anything over the limit (`boundedSessionToolResult`): the pager is what
// keeps a tool's answer under it.

import { sessionToolResultSize } from './session-tool-response.js';
import { type SessionToolResponseLimit, ToolCallRefusedError } from './session-tools.js';

// What a tool result may be when nothing narrower is known: under Claude Code's ~53k refusal.
export const DEFAULT_TOOL_RESULT_CHARS = 50_000;

// The finest a text piece is cut, so one long line never makes a piece no page can hold.
export const MAX_PIECE_CHARS = 2000;

export function responseLimitOf(chars: number | null | undefined): SessionToolResponseLimit {
  return { serializedResultChars: chars ?? DEFAULT_TOOL_RESULT_CHARS };
}

// Whether `value`, as the host serializes it, fits the limit.
export function fitsResponseLimit(limit: SessionToolResponseLimit): (value: unknown) => boolean {
  return (value) => sessionToolResultSize(value).characters <= limit.serializedResultChars;
}

export interface PageCursor {
  readonly item: number;
  readonly piece: number;
}

/** `3` → item 3 from its start; `3.17` → item 3 from its fine piece 17. */
export function parseCursor(cursor: string | null | undefined): PageCursor {
  if (cursor === undefined || cursor === null || cursor === '') return { item: 0, piece: 0 };
  const [item, piece, ...rest] = cursor.split('.');
  if (!isIndex(item) || (piece !== undefined && !isIndex(piece)) || rest.length > 0)
    throw new ToolCallRefusedError(
      `"${cursor}" is not a page cursor: pass the \`next\` an earlier page returned, as it is.`,
    );
  return { item: Number(item), piece: piece === undefined ? 0 : Number(piece) };
}

// One to nine digits.
function isIndex(part: string | undefined): part is string {
  return part !== undefined && /^\d{1,9}$/u.test(part);
}

// The longest `next` a page of `total` items can carry — a cursor `parseCursor` reads — so the fit
// measured with it holds once the real one is put in.
function widestCursor(total: number): string {
  return `${String(total)}.${'9'.repeat(9)}`;
}

export function cursorOf(cursor: PageCursor): string {
  return cursor.piece === 0
    ? String(cursor.item)
    : `${String(cursor.item)}.${String(cursor.piece)}`;
}

export interface ItemPage<T> {
  // The items of this page, whole; or the pieces of one item, rejoined into one (`piece` set).
  readonly items: T[];
  readonly total: number;
  // Where the next page starts; null on the last.
  readonly next: string | null;
  // When this page is part of one item too large for a page: which item, and its fine pieces
  // served, as `[from, to)` of `of`.
  readonly piece?: {
    readonly item: number;
    readonly from: number;
    readonly to: number;
    readonly of: number;
  };
}

export interface ItemSplit<T> {
  // The item cut fine, in order; rejoining every piece gives the item back.
  pieces(item: T): readonly T[];
  // Consecutive pieces of one item as one.
  join(pieces: readonly T[]): T;
}

export interface PageOptions<T, R> {
  readonly cursor?: string | null;
  readonly limit: SessionToolResponseLimit;
  // Whether a page fits, when more than the limit decides (a server that also meters a budget).
  // Absent: the limit alone.
  readonly fits?: (value: unknown) => boolean;
  // The result a page is served as: the tool's own envelope around it.
  readonly render: (page: ItemPage<T>) => R;
  // How an item too large for a page by itself is cut. Absent: such an item is refused.
  readonly split?: ItemSplit<T>;
}

/** One page of `items` under `limit`, from `cursor`. */
export function pageItems<T, R>(items: readonly T[], options: PageOptions<T, R>): R {
  const fits = options.fits ?? fitsResponseLimit(options.limit);
  const total = items.length;
  const start = parseCursor(options.cursor);
  if (start.item > total || (start.item === total && (total > 0 || start.piece > 0)))
    throw new ToolCallRefusedError(
      `The cursor ${cursorOf(start)} is past the end: there are ${String(total)} items.`,
    );
  if (total === 0) return options.render({ items: [], total, next: null });
  if (start.piece > 0) return piecePage(items, start, options, fits);
  const widest = widestCursor(total);
  const shown: T[] = [];
  for (let at = start.item; at < total; at += 1) {
    const item = items.at(at) as T;
    const tried = [...shown, item];
    if (fits(options.render({ items: tried, total, next: at + 1 < total ? widest : null }))) {
      shown.push(item);
      continue;
    }
    if (shown.length > 0) return options.render({ items: shown, total, next: String(at) });
    // The first item alone does not fit: served in pieces.
    return piecePage(items, { item: at, piece: 0 }, options, fits);
  }
  return options.render({ items: shown, total, next: null });
}

function piecePage<T, R>(
  items: readonly T[],
  start: PageCursor,
  options: PageOptions<T, R>,
  fits: (value: unknown) => boolean,
): R {
  const total = items.length;
  const item = items.at(start.item) as T;
  if (options.split === undefined)
    throw new ToolCallRefusedError(
      `Item ${String(start.item)} is too large for one result (${String(options.limit.serializedResultChars)} characters), and this tool cannot cut it: ask for less.`,
    );
  const pieces = options.split.pieces(item);
  if (start.piece >= pieces.length)
    throw new ToolCallRefusedError(
      `The cursor ${cursorOf(start)} is past item ${String(start.item)}'s ${String(pieces.length)} pieces.`,
    );
  const nextItem = start.item + 1 < total ? String(start.item + 1) : null;
  const widest = widestCursor(total);
  const page = (to: number, next: string | null): R =>
    options.render({
      items: [options.split?.join(pieces.slice(start.piece, to)) as T],
      total,
      next,
      piece: { item: start.item, from: start.piece, to, of: pieces.length },
    });
  let to = start.piece;
  while (to < pieces.length && fits(page(to + 1, to + 1 < pieces.length ? widest : nextItem)))
    to += 1;
  if (to === start.piece)
    throw new ToolCallRefusedError(
      `Piece ${String(start.piece)} of item ${String(start.item)} is larger than one result can hold.`,
    );
  return page(to, to < pieces.length ? cursorOf({ item: start.item, piece: to }) : nextItem);
}

// ── How text is cut ─────────────────────────────────────────────────────────

/**
 * `text` cut at line ends (each piece keeps its `\n`), a line longer than `max` cut further —
 * never inside a surrogate pair. Joined, the pieces are `text` exactly.
 */
export function textPieces(text: string, max = MAX_PIECE_CHARS): string[] {
  const pieces: string[] = [];
  let at = 0;
  while (at < text.length) {
    const newline = text.indexOf('\n', at);
    const lineEnd = newline === -1 ? text.length : newline + 1;
    let end = Math.min(lineEnd, at + max);
    // A code point past U+FFFF whose high half is the piece's last unit stays whole.
    if (end < lineEnd && end - at > 1 && (text.codePointAt(end - 1) ?? 0) > 65_535) end -= 1;
    pieces.push(text.slice(at, end));
    at = end;
  }
  return pieces;
}

/**
 * A unified diff cut into its file headers and hunks (`diff --git`, `@@`), each cut further by
 * `textPieces` when longer than `max`. Joined, the pieces are `diff` exactly.
 */
export function diffPieces(diff: string, max = MAX_PIECE_CHARS): string[] {
  const blocks: string[] = [];
  let current = '';
  for (const line of textPieces(diff, Number.MAX_SAFE_INTEGER)) {
    if ((line.startsWith('diff --git ') || line.startsWith('@@')) && current !== '') {
      blocks.push(current);
      current = '';
    }
    current += line;
  }
  if (current !== '') blocks.push(current);
  return blocks.flatMap((block) => (block.length > max ? textPieces(block, max) : [block]));
}

/** The split for text items: by `textPieces`, rejoined by concatenation. */
export const TEXT_SPLIT: ItemSplit<string> = {
  pieces: (text) => textPieces(text),
  join: (pieces) => pieces.join(''),
};

/** The split for a unified diff: by `diffPieces`. */
export const DIFF_SPLIT: ItemSplit<string> = {
  pieces: (diff) => diffPieces(diff),
  join: (pieces) => pieces.join(''),
};

// ── A whole result too large for one turn ───────────────────────────────────

export interface PagedText {
  readonly paged: true;
  // This page of the result's JSON text; joined across pages, the whole result.
  readonly text: string;
  readonly next: string | null;
  readonly note: string;
}

/**
 * `result` as is when it fits; otherwise its JSON text (indented one space a level, one field a
 * line) paged by line from `cursor`, with how to read on. The same input gives the same pages.
 */
export function pagedResult(
  result: unknown,
  limit: SessionToolResponseLimit,
  cursor?: string | null,
): unknown {
  if ((cursor === undefined || cursor === null) && fitsResponseLimit(limit)(result)) return result;
  const text = JSON.stringify(result, null, 1);
  return pageItems([text], {
    cursor: cursor ?? null,
    limit,
    split: TEXT_SPLIT,
    render: (page): PagedText => ({
      paged: true,
      text: page.items.join(''),
      next: page.next,
      note:
        page.next === null
          ? 'The last page of this result.'
          : 'This result is larger than one turn: call again with the same input and `page` set to `next` until it is null; the pages joined are the JSON of the whole result.',
    }),
  });
}
