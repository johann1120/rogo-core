import { describe, expect, it } from 'vitest';
import { gitDiffHunkRanges, gitDiffSections } from './git-diff.js';

describe('gitDiffSections', () => {
  it('keeps file sections whole, including a quoted path and a diff-like added line', () => {
    const a = 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-diff --git old\n+diff --git new\n';
    const b = 'diff --git "a/a b.ts" "b/a b.ts"\nBinary files differ\n';
    const parts = gitDiffSections(a + b, ['a.ts', 'a b.ts']);
    expect(parts).toEqual([
      { path: 'a.ts', content: a },
      { path: 'a b.ts', content: b },
    ]);
    expect(parts.map((part) => part.content).join('')).toBe(a + b);
  });
  it('retains unrecognized diffs and preambles without guessing a path', () => {
    expect(gitDiffSections('plain diff', [])).toEqual([{ path: null, content: 'plain diff' }]);
    const diff = 'preamble\ndiff --git a/a b/a\n+x\n';
    expect(gitDiffSections(diff, [])).toEqual([
      { path: null, content: 'preamble\n' },
      { path: null, content: 'diff --git a/a b/a\n+x\n' },
    ]);
  });
});

describe('gitDiffHunkRanges', () => {
  it('reads each hunk’s base-side lines; an insertion touches the line it follows; a new file none', () => {
    const section = [
      'diff --git a/x.ts b/x.ts',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -12,3 +12,4 @@ function a() {',
      ' a',
      '@@ -40,0 +42,2 @@',
      '+b',
      '@@ -7 +9 @@',
      '-c',
    ].join('\n');
    expect(gitDiffHunkRanges(section)).toEqual([
      [12, 14],
      [40, 40],
      [7, 7],
    ]);
    expect(gitDiffHunkRanges('@@ -0,0 +1,3 @@\n+a')).toEqual([]);
  });
});
