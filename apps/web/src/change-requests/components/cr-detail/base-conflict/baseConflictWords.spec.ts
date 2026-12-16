// The merge-conflict panel's words (_plans/merge-conflict-with-main.md 3.3): the title names
// the target and the step, the brief's line counts the commits and files with the commits and
// files folded under it ("and K more" when cut), Claude's state in each of its four, the
// decided count — and the tool's (4.4): why Merge and resume waits, what the merge did, each
// conflict's state, a decision and a whole file's conflict in words.

import { describe, expect, it } from 'vitest';

import { conflictSummary } from './__fixtures__/conflict';
import {
  decidedOf,
  decidedWords,
  fileWhyWords,
  itemStateWords,
  mergeBlockedWords,
  mergeConflictBrief,
  mergeConflictTitle,
  mergedWords,
  outcomeWords,
  proposalWords,
  toolTitle,
  whereWords,
} from './baseConflictWords';

describe('baseConflictWords', () => {
  it('names the target branch, and the step when it is known', () => {
    expect(mergeConflictTitle(conflictSummary(), 'Final review (merge gate)')).toBe(
      '⚠ Merge conflict with develop at Final review (merge gate)',
    );
    expect(mergeConflictTitle(conflictSummary({ targetBranch: 'main' }), null)).toBe(
      '⚠ Merge conflict with main',
    );
  });

  it('the line counts commits and files; the commits, then the files, fold under it', () => {
    expect(mergeConflictBrief(conflictSummary())).toEqual([
      '2 commits on develop not yet in this change request conflict with it in 2 files.',
      '02814bb fix(web): the picker the other way',
      'cdd7de3 feat(api,web): failures visible',
      'apps/web/src/components/TenantSwitcher.tsx: 2 conflicts',
      'apps/web/src/shared/components/ui/combobox.tsx: 1 conflict',
    ]);
  });

  it('one commit, one file — and a cut list says how many more', () => {
    const one = conflictSummary({
      commits: [{ sha: 'a'.repeat(40), subject: 'chore: bump' }],
      commitsTotal: 1,
      files: [{ path: 'logo.png', conflicts: 1 }],
    });
    expect(mergeConflictBrief(one)[0]).toBe(
      '1 commit on develop not yet in this change request conflicts with it in 1 file.',
    );
    const cut = conflictSummary({
      commits: [{ sha: 'a'.repeat(40), subject: 'chore: bump' }],
      commitsTotal: 74,
    });
    expect(mergeConflictBrief(cut)).toEqual([
      '74 commits on develop not yet in this change request conflict with it in 2 files.',
      'aaaaaaa chore: bump',
      'and 73 more',
      'apps/web/src/components/TenantSwitcher.tsx: 2 conflicts',
      'apps/web/src/shared/components/ui/combobox.tsx: 1 conflict',
    ]);
  });

  it('says where Claude’s proposal stands', () => {
    expect(proposalWords(conflictSummary())).toBe(
      'Claude is about to propose a fix for every conflict.',
    );
    expect(proposalWords(conflictSummary({ proposalState: 'running' }))).toBe(
      'Claude is proposing a fix for every conflict…',
    );
    expect(proposalWords(conflictSummary({ proposalState: 'proposed', proposed: 3 }))).toBe(
      'Claude proposed a fix for 3 of 3 conflicts.',
    );
    expect(
      proposalWords(
        conflictSummary({ proposalState: 'failed', proposalError: 'no agent is assigned' }),
      ),
    ).toBe('Claude could not propose a fix: no agent is assigned');
    expect(proposalWords(conflictSummary({ proposalState: 'failed' }))).toBe(
      'Claude could not propose a fix.',
    );
  });

  it('counts what a person decided', () => {
    expect(decidedWords(conflictSummary({ decided: 1 }))).toBe('Decided: 1 of 3.');
  });

  it('the tool’s header: its title and decided k of n', () => {
    expect(toolTitle(conflictSummary())).toBe('Merge conflict with develop');
    expect(decidedOf(conflictSummary({ decided: 2 }))).toBe('Decided 2 of 3');
  });

  it('Merge and resume waits for every conflict, then for the park', () => {
    expect(mergeBlockedWords({ ...conflictSummary({ decided: 1 }), parked: true })).toBe(
      'Decide every conflict first: 2 conflicts left.',
    );
    expect(mergeBlockedWords({ ...conflictSummary({ decided: 2 }), parked: true })).toBe(
      'Decide every conflict first: 1 conflict left.',
    );
    expect(mergeBlockedWords({ ...conflictSummary({ decided: 3 }), parked: false })).toContain(
      'not parked on this merge conflict',
    );
    expect(mergeBlockedWords({ ...conflictSummary({ decided: 3 }), parked: true })).toBeNull();
  });

  it('what the merge did, resumed or not', () => {
    const sha = '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b';
    expect(mergedWords({ mergeSha: sha, resumed: true, resumeError: null })).toBe(
      'Merged as 9a8b7c6; the step runs again on the merged branch.',
    );
    expect(mergedWords({ mergeSha: sha, resumed: false, resumeError: 'temporal is away' })).toBe(
      'Merged as 9a8b7c6, but the step could not be resumed (temporal is away). Resume it from the change request.',
    );
  });

  it('each conflict’s state, as the list says it', () => {
    const summary = conflictSummary();
    expect(itemStateWords({ proposal: null, decision: null }, summary)).toBe('Claude is proposing');
    expect(
      itemStateWords({ proposal: null, decision: null }, { ...summary, proposalState: 'failed' }),
    ).toBe('Claude could not propose');
    expect(itemStateWords({ proposal: { choice: 'merged' }, decision: null }, summary)).toBe(
      'Claude proposed a merged fix',
    );
    expect(
      itemStateWords({ proposal: { choice: 'left' }, decision: { outcome: 'left' } }, summary),
    ).toBe('Decided: develop’s side');
    expect(outcomeWords('approved', 'develop')).toBe('Claude’s fix approved');
    expect(outcomeWords('right', 'develop')).toBe('this change request’s side');
  });

  it('a whole file’s conflict says what each side did; a text conflict where it sits', () => {
    expect(fileWhyWords('deleted_left', 'develop')).toBe(
      'develop deleted this file; this change request changed it.',
    );
    expect(fileWhyWords('deleted_right', 'develop')).toBe(
      'This change request deleted this file; develop changed it.',
    );
    expect(fileWhyWords(null, 'develop')).toContain('one side is kept whole');
    expect(whereWords({ key: 'c2', path: 'src/a.ts', startLine: 40 })).toBe(
      'c2 · src/a.ts, from line 40',
    );
    expect(whereWords({ key: 'c3', path: 'logo.png', startLine: null })).toBe('c3 · logo.png');
  });
});
