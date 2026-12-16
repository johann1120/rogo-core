// The line primitives' contracts (_plans/one-citation-reader-and-shared-helpers.md, 2.2): what a
// line is (CRLF, a trailing newline, the empty text) and the 1-based, clamped window.

import { describe, expect, it } from 'vitest';
import { lineWindow, splitLines } from './lines.js';

describe('splitLines', () => {
  it.each([
    ['', []],
    ['a', ['a']],
    ['a\n', ['a']],
    ['a\n\n', ['a', '']],
    ['\n', ['']],
    ['\n\n', ['', '']],
    ['a\nb', ['a', 'b']],
    ['a\r\nb\r\n', ['a', 'b']],
    ['a\n\r\n', ['a', '']],
    // A lone \r is not a line break.
    ['a\rb', ['a\rb']],
    ['a\r', ['a\r']],
    ['Риски\nплан\n', ['Риски', 'план']],
    ['  indented\n\ttab', ['  indented', '\ttab']],
  ])('splitLines(%j) is %j', (text, expected) => {
    expect(splitLines(text)).toEqual(expected);
  });

  it(String.raw`agrees with the D4 row: "a\nb\n" has two lines, so line 3 is past the end`, () => {
    expect(splitLines('a\nb\n')).toHaveLength(2);
    expect(lineWindow('a\nb\n', 3)).toEqual([]);
  });
});

describe('lineWindow', () => {
  const text = 'a\nb\nc\n';

  it.each([
    [2, 3, ['b', 'c']],
    [1, 1, ['a']],
    [0, 1, ['a']],
    [-5, 2, ['a', 'b']],
    [2, 99, ['b', 'c']],
    [1, Number.POSITIVE_INFINITY, ['a', 'b', 'c']],
    [3, 3, ['c']],
    [4, 4, []],
    [3, 2, []],
    [Number.NaN, 2, []],
    [1, Number.NaN, []],
    [1.5, 2.5, ['b']],
  ])('lineWindow(text, %d, %d) is %j', (start, end, expected) => {
    expect(lineWindow(text, start, end)).toEqual(expected);
  });

  it('reads one line when end is left out', () => {
    expect(lineWindow(text, 2)).toEqual(['b']);
    expect(lineWindow(text, 9)).toEqual([]);
  });

  it('has nothing in an empty text', () => {
    expect(lineWindow('', 1, 1)).toEqual([]);
    expect(lineWindow('', 0, 5)).toEqual([]);
  });

  it('takes the lines themselves', () => {
    expect(lineWindow(['x', 'y', 'z'], 2, 3)).toEqual(['y', 'z']);
    expect(lineWindow([], 1, 2)).toEqual([]);
  });

  it('reads CRLF like LF', () => {
    expect(lineWindow('a\r\nb\r\nc', 2, 3)).toEqual(['b', 'c']);
  });

  it('keeps non-ASCII lines whole', () => {
    expect(lineWindow('Риски\nплан', 2)).toEqual(['план']);
  });
});
