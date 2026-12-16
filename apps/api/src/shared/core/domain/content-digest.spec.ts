import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { sha256, shortDigest } from './content-digest.js';

// The copies' own expression, which `shortDigest` must match byte for byte.
function copy(text: string, n: number): string {
  return createHash('sha256').update(text).digest('hex').slice(0, n);
}

describe('shortDigest', () => {
  it('is the first hexChars of the sha256 hex digest', () => {
    // sha256('abc') = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    expect(shortDigest('abc', 8)).toBe('ba7816bf');
    expect(shortDigest('abc', 16)).toBe('ba7816bf8f01cfea');
    expect(shortDigest('abc', 64)).toBe(sha256('abc'));
  });

  it('matches the copies at every length they use, a string hashed as UTF-8', () => {
    for (const text of ['', 'abc', 'é — 中文 🚀', '{"a":1,"b":[2,3]}']) {
      for (const n of [8, 12, 16, 24, 32]) {
        expect(shortDigest(text, n)).toBe(copy(text, n));
      }
    }
  });

  it('hashes bytes as sha256 does', () => {
    const bytes = new TextEncoder().encode('abc');
    expect(shortDigest(bytes, 8)).toBe('ba7816bf');
  });

  it('refuses a length that is not a whole number from 1 to 64', () => {
    for (const n of [0, -1, 65, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => shortDigest('abc', n)).toThrow(RangeError);
    }
    expect(shortDigest('abc', 1)).toBe('b');
  });
});
