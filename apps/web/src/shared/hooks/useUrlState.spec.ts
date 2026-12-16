// The URL-as-state helpers behind `useUrlState`: an update sets, joins or
// removes keys and keeps the rest; a value reads back as a list.

import { describe, expect, it } from 'vitest';

import { applyUrlUpdate, valuesOf } from './useUrlState';

describe('applyUrlUpdate', () => {
  it('sets, joins lists, removes null and empty, and keeps what it does not name', () => {
    const next = applyUrlUpdate(new URLSearchParams('item=B-17&q=login&status=todo'), {
      status: ['todo', 'in_progress'],
      q: null,
      kind: [],
      fold: 'bugs',
    });
    expect(next.toString()).toBe('item=B-17&status=todo%2Cin_progress&fold=bugs');
  });
});

describe('valuesOf', () => {
  it('reads comma-joined and repeated values, dropping blanks', () => {
    expect(
      valuesOf(new URLSearchParams('status=todo,in_progress&status=done&status='), 'status'),
    ).toEqual(['todo', 'in_progress', 'done']);
    expect(valuesOf(new URLSearchParams(''), 'status')).toEqual([]);
  });
});
