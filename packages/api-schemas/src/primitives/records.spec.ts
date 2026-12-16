// `isRecord`'s contract (_plans/one-citation-reader-and-shared-helpers.md, 2.2): any non-null
// object that is not an array.

import { describe, expect, it } from 'vitest';
import { isRecord, jsonEqual } from './records.js';

class Thing {
  readonly name = 'thing';
}

describe('isRecord', () => {
  it.each([
    ['a plain object', {}],
    ['an object with keys', { a: 1 }],
    ['a null-prototype object', Object.create(null) as unknown],
    ['a class instance', new Thing()],
    ['a date', new Date(0)],
    ['a map', new Map()],
    ['an error', new Error('x')],
  ])('is true for %s', (_label, value) => {
    expect(isRecord(value)).toBe(true);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an array', []],
    ['an array with items', [1, 2]],
    ['a string', 'x'],
    ['an empty string', ''],
    ['a number', 1],
    ['a boolean', true],
    ['a function', () => 1],
    ['a symbol', Symbol('s')],
  ])('is false for %s', (_label, value) => {
    expect(isRecord(value)).toBe(false);
  });
});

describe('jsonEqual', () => {
  it.each([
    ['the same primitive', 1, 1],
    ['NaN and NaN', Number.NaN, Number.NaN],
    ['null and null', null, null],
    ['records in another key order', { a: 1, b: [1, { c: 'x' }] }, { b: [1, { c: 'x' }], a: 1 }],
    ['nested arrays', [[1], [2, 3]], [[1], [2, 3]]],
    ['empty record and empty null-prototype record', {}, Object.create(null) as unknown],
  ])('is true for %s', (_label, a, b) => {
    expect(jsonEqual(a, b)).toBe(true);
  });

  it.each([
    ['different primitives', 1, '1'],
    ['an array and a record', [], {}],
    ['arrays in another order', [1, 2], [2, 1]],
    ['a missing key', { a: 1 }, { a: 1, b: 2 }],
    ['a key holding undefined and no key', { a: undefined }, {}],
    ['null and a record', null, {}],
    ['a date and a record', new Date(0), {}],
  ])('is false for %s', (_label, a, b) => {
    expect(jsonEqual(a, b)).toBe(false);
  });
});
