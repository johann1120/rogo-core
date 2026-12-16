// The text primitives' contracts (_plans/one-citation-reader-and-shared-helpers.md, 2.2), over the
// plan's edge set: empty, `max <= 0`, exactly `max`, CRLF, a trailing newline and non-ASCII
// (BMP letters and an astral emoji, whose surrogate pair a cut never splits).

import { describe, expect, it } from 'vitest';
import {
  andMore,
  collapseWhitespace,
  countOf,
  escapeRegex,
  firstLine,
  listOf,
  oneLine,
  quoted,
  sectionSlug,
  slug,
  tail,
  truncate,
} from './text.js';

// 'ab' + U+1F600 (two code units) + 'cd': six code units.
const EMOJI = 'ab\u{1F600}cd';

describe('truncate', () => {
  it.each([
    ['', 5, ''],
    ['abc', 0, ''],
    ['abc', -1, ''],
    ['', 0, ''],
    ['abc', Number.NaN, ''],
    ['abcde', 5, 'abcde'],
    ['abcdef', 5, 'abcd…'],
    ['abc', 1, '…'],
    ['abcdef', 5.9, 'abcd…'],
    ['abc', Number.POSITIVE_INFINITY, 'abc'],
    ['a\r\nbcdef', 4, 'a\r\n…'],
    ['abc\n', 4, 'abc\n'],
    ['abcd\n', 4, 'abc…'],
    ['Риски проекта', 6, 'Риски…'],
    ['Риски', 5, 'Риски'],
    [EMOJI, 6, EMOJI],
    [EMOJI, 5, 'ab\u{1F600}…'],
    [EMOJI, 4, 'ab…'],
  ])('truncate(%j, %d) is %j', (text, max, expected) => {
    expect(truncate(text, max)).toBe(expected);
  });

  it('keeps the result within max: the … counts inside it', () => {
    const text = 'x'.repeat(50);
    for (let max = 0; max <= 60; max += 1) {
      expect(truncate(text, max).length).toBe(Math.min(max, text.length));
    }
  });

  describe('{ noting: true }', () => {
    it.each([
      ['', 5, ''],
      ['abc', 0, ''],
      ['abc', -3, ''],
      ['abcdefghijklmnop', 16, 'abcdefghijklmnop'],
      // 100 units, 30 allowed: `… [81 more]` is 11, leaving 19.
      ['a'.repeat(100), 30, `${'a'.repeat(19)}… [81 more]`],
      // 105 units, 20 allowed: a 3-digit count would leave 8, but at 9 shown the count is 96 —
      // two digits — so 9 fit.
      ['b'.repeat(105), 20, `${'b'.repeat(9)}… [96 more]`],
      // The marker alone just fits: nothing of the head is shown.
      ['abcdefghijklmnop', 11, '… [16 more]'],
      // Too small for the marker: the plain … form.
      ['abcdefghijklmnop', 10, 'abcdefghi…'],
      // 20 units, 15 allowed: `… [16 more]` is 11, leaving 4.
      ['Риски проекта и план', 15, 'Риск… [16 more]'],
    ])('truncate(%j, %d, { noting }) is %j', (text, max, expected) => {
      expect(truncate(text, max, { noting: true })).toBe(expected);
    });

    it('counts the marker inside max and the count is what was left out', () => {
      const text = 'z'.repeat(1234);
      for (let max = 14; max < text.length; max += 7) {
        const cut = truncate(text, max, { noting: true });
        expect(cut.length).toBeLessThanOrEqual(max);
        const match = /^(z*)… \[(\d+) more\]$/.exec(cut);
        expect(Number(match?.[2]) + (match?.[1]?.length ?? Number.NaN)).toBe(text.length);
      }
    });

    it('never splits a surrogate pair, and counts the unit it kept back', () => {
      // 'ab' + emoji + 'c'.repeat(20): the emoji sits on units 2-3.
      const text = `ab\u{1F600}${'c'.repeat(20)}`;
      // 14 allowed less `… [NN more]` (11) leaves 3, but the third unit is the emoji's first
      // half: 2 are shown and 22 counted.
      expect(truncate(text, 14, { noting: true })).toBe('ab… [22 more]');
    });
  });
});

describe('collapseWhitespace', () => {
  it.each([
    ['', ''],
    [' ', ''],
    ['  a \t b\r\n c  ', 'a b c'],
    ['line\n', 'line'],
    ['\u00A0x\u2028y\u3000z', 'x y z'],
    ['Риски  проекта', 'Риски проекта'],
  ])('collapseWhitespace(%j) is %j', (text, expected) => {
    expect(collapseWhitespace(text)).toBe(expected);
  });
});

describe('oneLine', () => {
  it.each([
    ['', 5, ''],
    ['abc', 0, ''],
    ['a\n  b', undefined, 'a b'],
    ['a\r\nb c', 3, 'a …'],
    ['a  b', 3, 'a b'],
    ['trailing\n', 8, 'trailing'],
    ['Риски\r\n  проекта', 7, 'Риски …'],
  ])('oneLine(%j, %s) is %j', (text, max, expected) => {
    expect(max === undefined ? oneLine(text) : oneLine(text, max)).toBe(expected);
  });
});

describe('firstLine', () => {
  it.each([
    ['', undefined, ''],
    ['  \n\t', undefined, ''],
    ['\n  \nfirst\nsecond', undefined, 'first'],
    ['  x  \r\ny', undefined, 'x'],
    ['abc\n', 3, 'abc'],
    ['abcdef\nx', 4, 'abc…'],
    ['abc', 0, ''],
    ['Риски\n', undefined, 'Риски'],
  ])('firstLine(%j, %s) is %j', (text, max, expected) => {
    expect(max === undefined ? firstLine(text) : firstLine(text, max)).toBe(expected);
  });
});

describe('tail', () => {
  it.each([
    ['', 3, ''],
    ['abc', 0, ''],
    ['abc', -2, ''],
    ['abc', 3, 'abc'],
    ['abcdef', 4, '…def'],
    ['abc', 1, '…'],
    ['abcdef', 4.5, '…def'],
    ['line1\r\nline2\n', 7, '…line2\n'],
    ['проект Риски', 6, '…Риски'],
    [EMOJI, 5, '…\u{1F600}cd'],
    // The cut falls inside the emoji: one unit fewer, never half a character.
    [EMOJI, 4, '…cd'],
  ])('tail(%j, %d) is %j', (text, max, expected) => {
    expect(tail(text, max)).toBe(expected);
  });
});

describe('quoted', () => {
  it.each([
    ['', undefined, '""'],
    ['a\n b', undefined, '"a b"'],
    ['abcdef', 4, '"abc…"'],
    ['abc', 3, '"abc"'],
    ['abc', 0, '""'],
    ['say "hi"', undefined, '"say "hi""'],
    ['Риски\r\n', undefined, '"Риски"'],
  ])('quoted(%j, %s) is %j', (text, max, expected) => {
    expect(max === undefined ? quoted(text) : quoted(text, max)).toBe(expected);
  });
});

describe('listOf', () => {
  it.each([
    [[], ''],
    [['a'], 'a'],
    [['a', 'b'], 'a and b'],
    [['a', 'b', 'c'], 'a, b and c'],
    [['a', 'b', 'c', 'd'], 'a, b, c and d'],
    [[''], ''],
    [['Риски', 'план'], 'Риски and план'],
  ])('listOf(%j) is %j', (items, expected) => {
    expect(listOf(items)).toBe(expected);
  });

  it('takes another conjunction', () => {
    expect(listOf(['a', 'b', 'c'], 'or')).toBe('a, b or c');
  });

  it.each([
    [[], ''],
    [['a'], 'a'],
    [['a', 'b'], 'a and b'],
    [['a', 'b', 'c'], 'a, b, and c'],
    [['a', 'b', 'c', 'd'], 'a, b, c, and d'],
  ])('with a serial comma from three items, listOf(%j) is %j', (items, expected) => {
    expect(listOf(items, 'and', { serialComma: true })).toBe(expected);
  });

  it.each([
    [[], ''],
    [['a'], 'a'],
    [['a', 'b'], 'a, and b'],
    [['a', 'b', 'c'], 'a, b, and c'],
  ])('with a serial comma always, listOf(%j) is %j', (items, expected) => {
    expect(listOf(items, 'and', { serialComma: 'always' })).toBe(expected);
  });

  it('puts no serial comma when told not to', () => {
    expect(listOf(['a', 'b', 'c'], 'or', { serialComma: false })).toBe('a, b or c');
  });
});

describe('countOf', () => {
  it.each([
    [1, 'file', undefined, '1 file'],
    [0, 'file', undefined, '0 files'],
    [3, 'file', undefined, '3 files'],
    [-1, 'file', undefined, '-1 files'],
    [1, 'entry', 'entries', '1 entry'],
    [2, 'entry', 'entries', '2 entries'],
    [2, 'child', 'children', '2 children'],
  ])('countOf(%d, %j, %s) is %j', (count, one, many, expected) => {
    expect(many === undefined ? countOf(count, one) : countOf(count, one, many)).toBe(expected);
  });
});

describe('andMore', () => {
  it.each([
    [[], 3, []],
    [[], 0, []],
    [['a', 'b'], 2, ['a', 'b']],
    [['a', 'b'], 5, ['a', 'b']],
    [['a', 'b', 'c'], 2, ['a', 'b', '… and 1 more']],
    [['a', 'b', 'c', 'd', 'e'], 1, ['a', '… and 4 more']],
    [['a', 'b'], 0, ['… and 2 more']],
    [['a'], -1, ['… and 1 more']],
    [['a', 'b', 'c'], Number.NaN, ['… and 3 more']],
  ])('andMore(%j, %d) is %j', (items, max, expected) => {
    expect(andMore(items, max)).toEqual(expected);
  });

  it('returns a copy, not the list it was given', () => {
    const items = ['a', 'b'];
    expect(andMore(items, 5)).not.toBe(items);
  });

  it('joins or bullets as the site needs', () => {
    expect(andMore(['a', 'b', 'c'], 2).join(', ')).toBe('a, b, … and 1 more');
    expect(
      andMore(['a', 'b', 'c'], 1)
        .map((line) => `- ${line}`)
        .join('\n'),
    ).toBe('- a\n- … and 2 more');
  });
});

describe('escapeRegex', () => {
  const SYNTAX = ['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\'];
  const specials = SYNTAX.join('');

  it('escapes every character a pattern reads as syntax', () => {
    expect(escapeRegex(specials)).toBe(SYNTAX.map((char) => `\\${char}`).join(''));
    expect(escapeRegex('a.b')).toBe(String.raw`a\.b`);
  });

  it.each([
    '',
    specials,
    'a.b',
    'src/a-b.ts',
    String.raw`C:\x`,
    'Риски (план)',
    '[^x]+$',
  ])('a pattern of %j matches it literally, and nothing else', (text) => {
    // eslint-disable-next-line security/detect-non-literal-regexp -- the escaped pattern is the case under test
    const pattern = new RegExp(`^${escapeRegex(text)}$`, 'u');
    expect(pattern.test(text)).toBe(true);
    expect(pattern.test(`${text}x`)).toBe(false);
  });

  it('leaves - and / alone', () => {
    expect(escapeRegex('a-b/c')).toBe('a-b/c');
  });

  it('does not let a dot match any character', () => {
    // eslint-disable-next-line security/detect-non-literal-regexp -- the escaped pattern is the case under test
    expect(new RegExp(escapeRegex('a.b')).test('axb')).toBe(false);
  });
});

describe('slug', () => {
  it.each([
    ['Hello World', 'unnamed', 'hello-world'],
    ['', 'unnamed', 'unnamed'],
    ['', '', ''],
    ['   ', 'answer', 'answer'],
    ['Риски', 'unnamed', 'unnamed'],
    ['Риски', '', ''],
    ['Риски plan', 'trace', 'plan'],
    ['--a--b--', 'unnamed', 'a-b'],
    ['  ..x ', 'unnamed', 'x'],
    [String.raw`src/a\b`, 'unnamed', 'src-a-b'],
    ['line\r\nnext\n', 'unnamed', 'line-next'],
    ['ALL CAPS 123', 'unnamed', 'all-caps-123'],
  ])('slug(%j, { fallback: %j }) is %j', (text, fallback, expected) => {
    expect(slug(text, { fallback })).toBe(expected);
  });
});

describe('sectionSlug', () => {
  it.each([
    ['Риски', 'риски'],
    ['Install it', 'install-it'],
    ['  Install   it  ', 'install-it'],
    ['', ''],
    ['!!!', ''],
    ['API v2.0', 'api-v2-0'],
    ['Ünïcödé', 'ünïcödé'],
    [String.raw`Trailing / slash \ `, 'trailing-slash'],
    ['line\r\n', 'line'],
    ['..x', 'x'],
    ['P1.S5', 'p1-s5'],
  ])('sectionSlug(%j) is %j', (text, expected) => {
    expect(sectionSlug(text)).toBe(expected);
  });

  it('reads composed and decomposed letters alike', () => {
    expect(sectionSlug('cafe\u0301 au lait')).toBe(sectionSlug('café au lait'));
    expect(sectionSlug('café au lait')).toBe('café-au-lait');
  });

  it('keeps combining marks inside a word', () => {
    expect(sectionSlug('हिन्दी पाठ')).toBe('हिन्दी-पाठ');
  });

  it('never falls back the way slug does', () => {
    expect(sectionSlug('Риски')).not.toBe(sectionSlug('План'));
    expect(slug('Риски', { fallback: 'unnamed' })).toBe(slug('План', { fallback: 'unnamed' }));
  });
});
