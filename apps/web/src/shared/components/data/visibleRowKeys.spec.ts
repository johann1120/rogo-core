// The list's pure parts, which a page also uses to drive j/k from its own
// shortcuts: the rows the cursor moves over, and one step along them. The grid
// templates left as columns drop by priority are proven on the list itself
// (GroupedList.spec).

import { describe, expect, it } from 'vitest';

import { stepRowKey, visibleRowKeys } from './GroupedList';

const section = (collapsed: boolean, ...rows: { key: string; footer?: boolean }[]) => ({
  collapsed,
  rows: rows.map((row) => ({ level: 0, row: null, ...row })),
});

describe('visibleRowKeys', () => {
  it('lists the rows of open sections in order, leaving out footers', () => {
    expect(
      visibleRowKeys([
        section(false, { key: 'I-3' }, { key: 'E-7' }, { key: 'add:I-3', footer: true }),
        section(false, { key: 'RQ-1' }),
      ]),
    ).toEqual(['I-3', 'E-7', 'RQ-1']);
  });

  it('skips a folded section and an empty one', () => {
    expect(
      visibleRowKeys([
        section(true, { key: 'I-3' }),
        section(false),
        section(false, { key: 'B-17' }, { key: 'B-18' }),
      ]),
    ).toEqual(['B-17', 'B-18']);
  });

  it('is empty with nothing to show', () => {
    expect(visibleRowKeys([])).toEqual([]);
    expect(visibleRowKeys([section(true, { key: 'I-3' })])).toEqual([]);
  });
});

describe('stepRowKey', () => {
  const keys = ['a', 'b', 'c'];

  it('moves one row either way, held at the ends', () => {
    expect(stepRowKey(keys, 'a', 1)).toBe('b');
    expect(stepRowKey(keys, 'b', -1)).toBe('a');
    expect(stepRowKey(keys, 'c', 1)).toBe('c');
    expect(stepRowKey(keys, 'a', -1)).toBe('a');
  });

  it('starts from the top going down, and the bottom going up, when there is no cursor', () => {
    expect(stepRowKey(keys, null, 1)).toBe('a');
    expect(stepRowKey(keys, undefined, -1)).toBe('c');
    // A cursor on a row that is no longer visible counts as none.
    expect(stepRowKey(keys, 'gone', 1)).toBe('a');
  });

  it('has nowhere to go in an empty list', () => {
    expect(stepRowKey([], null, 1)).toBeUndefined();
  });
});
