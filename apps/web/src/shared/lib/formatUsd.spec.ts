import { describe, expect, it } from 'vitest';

import { formatUsd } from './formatUsd';

describe('formatUsd', () => {
  it.each<[number, string]>([
    [0, '$0.00'],
    [0.004, '$0.00'],
    [0.4, '$0.40'],
    [1.25, '$1.25'],
    [99.994, '$99.99'],
    [100, '$100'],
    [1234.5, '$1235'],
  ])('words %d as %j', (usd, text) => {
    expect(formatUsd(usd)).toBe(text);
  });
});
