// The tool-result primitives' contracts (_plans/cr-assist-tool-limits.md, 1.1 and 1.3).

import { describe, expect, it } from 'vitest';
import {
  pageText,
  TEXT_PAGE_CHARS,
  TOOL_RESULT_INLINE_CHARS,
  toolResultText,
} from './tool-results.js';

describe('toolResultText', () => {
  it('a result under the inline cap: compact, one line', () => {
    const value = { status: 'ok', ids: ['a', 'b'], nested: { n: 1 } };
    expect(toolResultText(value)).toBe(JSON.stringify(value));
  });

  it('exactly at the cap: still compact', () => {
    const pad = 'x'.repeat(TOOL_RESULT_INLINE_CHARS - JSON.stringify({ s: '' }).length);
    const value = { s: pad };
    expect(JSON.stringify(value)).toHaveLength(TOOL_RESULT_INLINE_CHARS);
    expect(toolResultText(value)).toBe(JSON.stringify(value));
  });

  it('over the cap: one field per line, the same value parsed back', () => {
    const value = {
      lines: Array.from({ length: 3000 }, (_, i) => ({ seq: i, line: `line ${String(i)}` })),
    };
    const text = toolResultText(value);
    expect(JSON.stringify(value).length).toBeGreaterThan(TOOL_RESULT_INLINE_CHARS);
    expect(text).toBe(JSON.stringify(value, null, 1));
    expect(text.split('\n').length).toBeGreaterThan(3000);
    expect(JSON.parse(text)).toEqual(value);
  });

  it('a string is a JSON string either way', () => {
    expect(toolResultText('plain')).toBe('"plain"');
  });
});

describe('pageText', () => {
  it('a short string: one page, nextOffset null', () => {
    expect(pageText('abc')).toEqual({ text: 'abc', offset: 0, nextOffset: null, total: 3 });
  });

  it('pages of `size`, the last one null', () => {
    expect(pageText('abcdefg', 0, 3)).toEqual({ text: 'abc', offset: 0, nextOffset: 3, total: 7 });
    expect(pageText('abcdefg', 3, 3)).toEqual({ text: 'def', offset: 3, nextOffset: 6, total: 7 });
    expect(pageText('abcdefg', 6, 3)).toEqual({ text: 'g', offset: 6, nextOffset: null, total: 7 });
  });

  it('an offset past the end, negative or fractional is clamped', () => {
    expect(pageText('abc', 10, 2)).toEqual({ text: '', offset: 3, nextOffset: null, total: 3 });
    expect(pageText('abc', -4, 2)).toEqual({ text: 'ab', offset: 0, nextOffset: 2, total: 3 });
    expect(pageText('abc', 1.7, 2)).toEqual({ text: 'bc', offset: 1, nextOffset: null, total: 3 });
  });

  it('never ends a page inside a surrogate pair', () => {
    // 'ab' + U+1F600 (two code units) + 'cd'
    const text = 'ab\u{1F600}cd';
    expect(pageText(text, 0, 3)).toEqual({ text: 'ab', offset: 0, nextOffset: 2, total: 6 });
    expect(pageText(text, 2, 3)).toEqual({
      text: '\u{1F600}c',
      offset: 2,
      nextOffset: 5,
      total: 6,
    });
  });

  it('a string over 100k characters is rebuilt exactly from its pages', () => {
    const text = Array.from({ length: 30_000 }, (_, i) => `${String(i)}\u{1F600}é\n`).join('');
    expect(text.length).toBeGreaterThan(100_000);
    const pages: string[] = [];
    let next: number | null = 0;
    while (next !== null) {
      const page = pageText(text, next);
      expect(page.text.length).toBeLessThanOrEqual(TEXT_PAGE_CHARS);
      expect(page.total).toBe(text.length);
      pages.push(page.text);
      next = page.nextOffset;
    }
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.join('')).toBe(text);
  });
});
