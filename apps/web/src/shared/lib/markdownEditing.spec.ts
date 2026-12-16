import { describe, expect, it } from 'vitest';

import {
  continueList,
  insertLink,
  toggleOrdered,
  togglePrefix,
  toggleWrap,
} from './markdownEditing';

describe('toggleWrap', () => {
  it('wraps the selection and keeps it selected', () => {
    const next = toggleWrap({ value: 'make it bold now', start: 8, end: 12 }, '**');
    expect(next.value).toBe('make it **bold** now');
    expect(next.value.slice(next.start, next.end)).toBe('bold');
  });

  it('unwraps when the markers are inside the selection', () => {
    const next = toggleWrap({ value: 'a **b** c', start: 2, end: 7 }, '**');
    expect(next.value).toBe('a b c');
  });

  it('unwraps when the markers sit just outside the selection', () => {
    const next = toggleWrap({ value: 'a **b** c', start: 4, end: 5 }, '**');
    expect(next.value).toBe('a b c');
    expect(next.value.slice(next.start, next.end)).toBe('b');
  });

  it('leaves the caret between the markers on an empty selection', () => {
    const next = toggleWrap({ value: 'ab', start: 1, end: 1 }, '`');
    expect(next.value).toBe('a``b');
    expect(next.start).toBe(2);
  });
});

describe('togglePrefix', () => {
  it('prefixes every line the selection touches', () => {
    const next = togglePrefix({ value: 'one\ntwo\nthree', start: 1, end: 9 }, '- ');
    expect(next.value).toBe('- one\n- two\n- three');
  });

  it('removes the prefix when all lines already carry it', () => {
    const next = togglePrefix({ value: '- one\n- two', start: 0, end: 11 }, '- ');
    expect(next.value).toBe('one\ntwo');
  });
});

describe('toggleOrdered', () => {
  it('numbers the lines', () => {
    const next = toggleOrdered({ value: 'a\nb', start: 0, end: 3 });
    expect(next.value).toBe('1. a\n2. b');
  });

  it('unnumbers them again', () => {
    const next = toggleOrdered({ value: '1. a\n2. b', start: 0, end: 9 });
    expect(next.value).toBe('a\nb');
  });
});

describe('insertLink', () => {
  it('selects the url placeholder', () => {
    const next = insertLink({ value: 'see docs here', start: 4, end: 8 });
    expect(next.value).toBe('see [docs](url) here');
    expect(next.value.slice(next.start, next.end)).toBe('url');
  });
});

describe('continueList', () => {
  it('carries a bullet to the next line', () => {
    const next = continueList({ value: '- one', start: 5, end: 5 });
    expect(next?.value).toBe('- one\n- ');
    expect(next?.start).toBe(8);
  });

  it('increments a numbered item', () => {
    const next = continueList({ value: '1. one', start: 6, end: 6 });
    expect(next?.value).toBe('1. one\n2. ');
  });

  it('ends the list on an empty item', () => {
    const next = continueList({ value: '- one\n- ', start: 8, end: 8 });
    expect(next?.value).toBe('- one\n');
  });

  it('does nothing outside a list', () => {
    expect(continueList({ value: 'plain', start: 5, end: 5 })).toBeNull();
  });
});
