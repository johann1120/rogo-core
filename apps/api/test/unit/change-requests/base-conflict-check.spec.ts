// Does the target branch merge into the change request (_plans/merge-conflict-with-main.md 1.5):
// every branch of `classifyBase`, `unknown` included — a fetch that failed or did not finish,
// and a target origin does not have.

import { describe, expect, it } from 'vitest';

import { BASE_CONFLICT_REASON } from '../../../src/change-requests/core/domain/base-conflict.js';
import type { BaseRead } from '../../../src/change-requests/core/pipeline/base-conflict/base.js';
import {
  classifyBase,
  uncheckedReason,
} from '../../../src/change-requests/core/pipeline/base-conflict/check.js';

const COMMITS = [
  { sha: 'c2', subject: 'fix(web): the picker the other way' },
  { sha: 'c1', subject: 'chore: bump' },
];

function read(over: Partial<BaseRead> = {}, base: Partial<BaseRead['base']> = {}): BaseRead {
  return {
    base: {
      branch: 'develop',
      sha: 't-1',
      ahead: 2,
      clean: false,
      conflicts: ['src/picker.ts'],
      ...base,
    },
    commits: COMMITS,
    refresh: 'fetched',
    refreshError: null,
    ...over,
  };
}

describe('classifyBase', () => {
  it.each([
    {
      name: 'no head: nothing to check',
      head: null,
      read: read({ refresh: 'failed', refreshError: 'offline' }),
      want: { result: 'clear', why: 'no_head' },
    },
    {
      name: 'nothing ahead',
      head: 'h-1',
      read: read({}, { ahead: 0, clean: true, conflicts: [] }),
      want: { result: 'clear', why: 'nothing_ahead' },
    },
    {
      name: 'ahead and merges cleanly',
      head: 'h-1',
      read: read({}, { clean: true, conflicts: [] }),
      want: { result: 'clear', why: 'merges' },
    },
    {
      name: 'ahead and conflicts: the commits, their total and the files',
      head: 'h-1',
      read: read({}, { ahead: 57 }),
      want: {
        result: 'conflict',
        targetBranch: 'develop',
        targetSha: 't-1',
        oursSha: 'h-1',
        commits: COMMITS,
        commitsTotal: 57,
        files: ['src/picker.ts'],
      },
    },
    {
      name: 'a read made without a fetch still answers',
      head: 'h-1',
      read: read({ refresh: 'skipped' }),
      want: { result: 'conflict', targetSha: 't-1' },
    },
    {
      name: 'the fetch failed: unknown, whatever the stale clone says',
      head: 'h-1',
      read: read(
        { refresh: 'failed', refreshError: 'Could not resolve host' },
        { ahead: 0, clean: true },
      ),
      want: {
        result: 'unknown',
        reason:
          'Could not check whether develop merges into this change request: the fetch of origin failed (Could not resolve host)',
      },
    },
    {
      name: 'the fetch did not finish in time: unknown',
      head: 'h-1',
      read: read({ refresh: 'timed_out' }),
      want: {
        result: 'unknown',
        reason:
          'Could not check whether develop merges into this change request: the fetch of origin did not finish within 30 s',
      },
    },
    {
      name: 'origin has no such branch: unknown',
      head: 'h-1',
      read: read({}, { sha: null, ahead: 0, clean: null, conflicts: [] }),
      want: {
        result: 'unknown',
        reason:
          'Could not check whether develop merges into this change request: origin has no develop',
      },
    },
  ] as const)('$name', ({ head, read: r, want }) => {
    expect(classifyBase({ head, read: r, fetchMs: 30_000 })).toMatchObject(want);
  });

  it('the unknown reason is never read as a merge conflict', () => {
    expect(uncheckedReason('develop', 'x')).not.toContain(BASE_CONFLICT_REASON);
  });
});
