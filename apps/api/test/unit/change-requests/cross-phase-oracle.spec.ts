// G6 — cross-phase consistency oracle (deterministic checks).

import { describe, expect, it } from 'vitest';

import {
  changedFilesFromDiff,
  checkArtifactsExist,
  checkPlannedFilesTouched,
} from '../../../src/change-requests/core/domain/cross-phase-oracle.js';

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 111..222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  'diff --git a/src/b.ts b/src/b.ts',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
].join('\n');

const existsDesignOnly = (p: string): boolean => p === 'design.md';

describe('cross-phase oracle (G6)', () => {
  it('parses changed files from a unified diff', () => {
    expect(changedFilesFromDiff(DIFF).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'src/a.ts',
      'src/b.ts',
    ]);
  });

  it('flags planned files that never appear in the diff', () => {
    const breaches = checkPlannedFilesTouched(
      ['src/a.ts', 'src/missing.ts'],
      ['src/a.ts', 'src/b.ts'],
    );
    expect(breaches).toEqual([{ code: 'planned_file_untouched', detail: 'src/missing.ts' }]);
  });

  it('does not flag when every planned file was touched', () => {
    expect(checkPlannedFilesTouched(['src/a.ts'], ['src/a.ts', 'src/b.ts'])).toEqual([]);
    expect(checkPlannedFilesTouched([], ['src/a.ts'])).toEqual([]);
  });

  it('flags claimed artifacts that do not exist', () => {
    expect(checkArtifactsExist(['design.md', 'plan.md'], existsDesignOnly)).toEqual([
      { code: 'missing_artifact', detail: 'plan.md' },
    ]);
  });
});
