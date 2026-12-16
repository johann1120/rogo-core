// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { changedText, TrackedText } from './TrackedText';

afterEach(cleanup);
it.each([
  ['A cat sleeps', 'A dog sleeps', 'cat', 'dog'],
  ['hello', 'hello world', '', ' world'],
  ['hello world', 'hello', ' world', ''],
  ['same', 'same', '', ''],
])('preserves exact text around changes %s → %s', (before, after, removed, added) => {
  const parts = changedText(before, after);
  expect(parts.removed).toBe(removed);
  expect(parts.added).toBe(added);
  expect(parts.prefix + parts.removed + parts.suffix).toBe(before);
  expect(parts.prefix + parts.added + parts.suffix).toBe(after);
});
it('renders multiline edits with semantic changes and escapes markup', () => {
  render(<TrackedText before={'old\n<script>alert(1)</script>'} after={'new\n<b>safe</b>'} />);
  expect(screen.getByTitle('Removed text').tagName).toBe('DEL');
  expect(screen.getByTitle('Added text').tagName).toBe('INS');
  expect(document.querySelector('script')).toBeNull();
  expect(screen.getByLabelText('Changes').textContent).toContain('<b>safe</b>');
});
