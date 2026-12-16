// The repo-path primitives' contracts (_plans/one-citation-reader-and-shared-helpers.md, 2.2):
// normalisation, the segment-aware under-a-prefix test and the parent directory, over the edge set
// (`..x`, the root `''`, a trailing `/` and `\`, non-ASCII).

import { describe, expect, it } from 'vitest';
import { dirOf, isUnder, normalizeRepoPath } from './paths.js';

describe('normalizeRepoPath', () => {
  it.each([
    ['', ''],
    ['  ', ''],
    ['.', ''],
    ['./', ''],
    ['./.', ''],
    ['src/a.ts', 'src/a.ts'],
    ['./src/a.ts', 'src/a.ts'],
    ['././src', 'src'],
    ['src/', 'src'],
    ['src///', 'src'],
    ['src//a', 'src/a'],
    ['src/./a', 'src/a'],
    [String.raw`src\a.ts`, 'src/a.ts'],
    ['src\\', 'src'],
    [String.raw`.\src\a.ts`, 'src/a.ts'],
    [' src/a.ts ', 'src/a.ts'],
    ['..x', '..x'],
    ['a/..x/b', 'a/..x/b'],
    ['x..', 'x..'],
    ['...', '...'],
    ['x:12', 'x:12'],
    ['Риски/план.md', 'Риски/план.md'],
  ])('normalizeRepoPath(%j) is %j', (path, expected) => {
    expect(normalizeRepoPath(path)).toBe(expected);
  });

  it.each([
    '/abs',
    '/',
    String.raw`\abs`,
    String.raw`\\host\share\x`,
    '//host/share',
    String.raw`C:\x`,
    'c:/x',
    'C:',
    '..',
    '../a',
    String.raw`..\a`,
    'a/..',
    'a/../b',
    './..',
  ])('normalizeRepoPath(%j) is null', (path) => {
    expect(normalizeRepoPath(path)).toBeNull();
  });

  it('is idempotent', () => {
    for (const path of ['./src//a/', 'src\\a\\', '..x/./y', '']) {
      const once = normalizeRepoPath(path);
      expect(once).not.toBeNull();
      expect(normalizeRepoPath(once ?? '')).toBe(once);
    }
  });
});

describe('isUnder', () => {
  it.each([
    ['src/a/b.ts', 'src/a', true],
    ['src/a', 'src/a', true],
    ['src/ab', 'src/a', false],
    ['src/ab/c.ts', 'src/a', false],
    ['src', 'src/a', false],
    ['anything/at/all', '', true],
    ['anything', '.', true],
    ['anything', './', true],
    ['', '', true],
    ['', 'src', false],
    ['src/a/b', 'src/a/', true],
    [String.raw`src\a\b`, 'src/a', true],
    ['src/a/b', 'src\\a\\', true],
    ['./src/a', 'src', true],
    ['..x/y', '..x', true],
    ['..x', '.', true],
    ['..xy', '..x', false],
    ['/abs/x', '', false],
    ['src/x', '/src', false],
    ['../x', '', false],
    ['x', '../', false],
    ['Риски/план.md', 'Риски', true],
  ])('isUnder(%j, %j) is %s', (path, prefix, expected) => {
    expect(isUnder(path, prefix)).toBe(expected);
  });
});

describe('dirOf', () => {
  it.each([
    ['src/a/b.ts', 'src/a'],
    ['README.md', ''],
    ['', ''],
    ['src/a/', 'src'],
    ['a/b//', 'a'],
    [String.raw`src\a\b.ts`, 'src/a'],
    ['src\\a\\', 'src'],
    ['/', ''],
    ['..x/y', '..x'],
    ['Риски/план.md', 'Риски'],
  ])('dirOf(%j) is %j', (path, expected) => {
    expect(dirOf(path)).toBe(expected);
  });
});
