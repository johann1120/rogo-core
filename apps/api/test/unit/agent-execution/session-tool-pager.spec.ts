// The one result budget (model-step-tools 1.2): pages of whole items under the serialized limit,
// an item too large for a page served in pieces with a stable continuation id, escaping and
// Unicode measured as the host measures them, and every page making progress to the end.

import { describe, expect, it } from 'vitest';
import {
  DIFF_SPLIT,
  diffPieces,
  type ItemPage,
  pagedResult,
  pageItems,
  parseCursor,
  responseLimitOf,
  TEXT_SPLIT,
  textPieces,
} from '../../../src/agent-execution/core/ports/session-tool-pager.js';
import { sessionToolResultSize } from '../../../src/agent-execution/core/ports/session-tool-response.js';

// Smaller than any harness's, larger than one fine piece (`MAX_PIECE_CHARS`) of plain text.
const CHARS = 5000;
const LIMIT = responseLimitOf(CHARS);

const asIs = <T>(page: ItemPage<T>) => page;

// Every page from the start until `next` is null, each checked to fit and to progress.
function allPages<T>(items: readonly T[], split?: typeof TEXT_SPLIT): ItemPage<T>[] {
  const pages: ItemPage<T>[] = [];
  let cursor: string | null = null;
  do {
    const page: ItemPage<T> = pageItems(items, {
      cursor,
      limit: LIMIT,
      render: asIs,
      ...(split !== undefined && { split: split as never }),
    });
    expect(sessionToolResultSize(page).characters).toBeLessThanOrEqual(CHARS);
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.next).not.toBe(cursor);
    pages.push(page);
    cursor = page.next;
  } while (cursor !== null);
  return pages;
}

describe('pages of whole items', () => {
  it('fills a page with whole items and says where the next starts, until the last', () => {
    const items = Array.from({ length: 200 }, (_, n) => `item ${String(n)} ${'x'.repeat(60)}`);
    const pages = allPages(items);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flatMap((page) => page.items)).toEqual(items);
    expect(pages.every((page) => page.piece === undefined)).toBe(true);
    expect(pages.at(-1)?.next).toBeNull();
  });

  it('answers an empty list with one empty last page', () => {
    expect(pageItems([], { limit: LIMIT, render: asIs })).toEqual({
      items: [],
      total: 0,
      next: null,
    });
  });

  it('counts JSON escaping: quotes, backslashes and newlines take more than their length', () => {
    const escaped = Array.from({ length: 150 }, () => '"\\\n'.repeat(20));
    const pages = allPages(escaped);
    expect(pages.flatMap((page) => page.items)).toEqual(escaped);
  });
});

describe('an item too large for a page by itself', () => {
  const big = Array.from({ length: 600 }, (_, n) => `line ${String(n)}: ${'y'.repeat(40)}\n`).join(
    '',
  );

  it('is served in pieces, each page fitting, the pieces rejoining to the item', () => {
    const pages = allPages(['small', big, 'after'], TEXT_SPLIT);
    expect(pages[0]?.items).toEqual(['small']);
    const pieced = pages.filter((page) => page.piece !== undefined);
    expect(pieced.length).toBeGreaterThan(1);
    expect(pieced.map((page) => page.items.join('')).join('')).toBe(big);
    expect(pages.at(-1)?.items).toEqual(['after']);
  });

  it('continues by `<item>.<piece>`, an id fixed by the item, not by the limit', () => {
    const first = pageItems([big], { limit: LIMIT, render: asIs, split: TEXT_SPLIT });
    expect(first.next).toMatch(/^0\.\d+$/u);
    const piece = parseCursor(first.next).piece;
    // The fine pieces are the item's lines: the cursor names the first line not yet served.
    expect(textPieces(big).slice(0, piece).join('')).toBe(first.items[0]);
    const wider = pageItems([big], {
      limit: responseLimitOf(9000),
      render: asIs,
      split: TEXT_SPLIT,
    });
    expect(textPieces(big).slice(0, parseCursor(wider.next).piece).join('')).toBe(wider.items[0]);
  });

  it('keeps a code point past U+FFFF whole, and reads back exactly', () => {
    const astral = '𝌆'.repeat(6001);
    const pages = allPages([astral], TEXT_SPLIT);
    const joined = pages.map((page) => page.items.join('')).join('');
    expect(joined).toBe(astral);
    for (const page of pages) expect(page.items[0]?.codePointAt(0)).toBe(119_558);
  });

  it('is refused, not cut silently, when the tool says no way to cut it', () => {
    expect(() => pageItems([big], { limit: LIMIT, render: asIs })).toThrow(/too large/u);
  });
});

describe('cursors', () => {
  it('refuses a malformed cursor and one past the end', () => {
    expect(() => pageItems(['a'], { cursor: 'x', limit: LIMIT, render: asIs })).toThrow(
      /not a page cursor/u,
    );
    expect(() => pageItems(['a'], { cursor: '5', limit: LIMIT, render: asIs })).toThrow(
      /past the end/u,
    );
  });
});

describe('how text and diffs are cut', () => {
  it('cuts text at line ends and long lines further; joined, it is the text', () => {
    const text = `a\n${'b'.repeat(5000)}\nc`;
    const pieces = textPieces(text, 2000);
    expect(pieces.join('')).toBe(text);
    expect(pieces.every((piece) => piece.length <= 2000)).toBe(true);
  });

  it('cuts a diff at its files and hunks', () => {
    const diff = [
      'diff --git a/x b/x\n',
      '--- a/x\n',
      '+++ b/x\n',
      '@@ -1 +1 @@\n',
      '-a\n',
      '+b\n',
      '@@ -9 +9 @@\n',
      '-c\n',
      'diff --git a/y b/y\n',
      '@@ -1 +1 @@\n',
      '+d\n',
    ].join('');
    const pieces = diffPieces(diff);
    expect(pieces.join('')).toBe(diff);
    expect(pieces.filter((piece) => piece.startsWith('@@'))).toHaveLength(3);
    expect(DIFF_SPLIT.join(DIFF_SPLIT.pieces(diff))).toBe(diff);
  });
});

describe('a whole result too large for one turn', () => {
  it('is itself when it fits', () => {
    expect(pagedResult({ a: 1 }, LIMIT)).toEqual({ a: 1 });
  });

  it('is paged as its JSON text, the pages joined parsing to the result', () => {
    const result = { rows: Array.from({ length: 400 }, (_, n) => ({ n, text: 'z'.repeat(50) })) };
    const texts: string[] = [];
    let cursor: string | null = null;
    do {
      const page = pagedResult(result, LIMIT, cursor) as { text: string; next: string | null };
      expect(sessionToolResultSize(page).characters).toBeLessThanOrEqual(CHARS);
      texts.push(page.text);
      cursor = page.next;
    } while (cursor !== null);
    expect(JSON.parse(texts.join(''))).toEqual(result);
  });
});
