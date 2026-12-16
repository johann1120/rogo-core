// A change request's resources from git, read once per head.
import { describe, expect, it, vi } from 'vitest';
import { GitConflictResources } from '../../../src/dispatch/infrastructure/git/GitConflictResources.js';
import { dcr } from '../../_helpers/dispatch.js';

function withHead(head: string | null, base: string | null = 'base-1') {
  const cr = dcr(18, { started: true });
  cr.overlapIdentity = {
    changeRequestId: cr.ref.id,
    designVersion: 'design-1',
    baseSha: base,
    headSha: head,
  };
  return cr;
}

describe('GitConflictResources', () => {
  it('reads the committed changes once per head, and again when the head moves', async () => {
    const treeEvidence = vi.fn(() =>
      Promise.resolve({
        diff: '',
        changes: [
          {
            path: 'src/version.ts',
            before: 'export const WORKFLOW_VERSION = 7;',
            after: 'export const WORKFLOW_VERSION = 8;',
          },
        ],
      }),
    );
    const reader = new GitConflictResources({
      treeEvidence,
      readFilesAtSha: () => Promise.resolve([]),
    });
    const first = await reader.of(withHead('head-1'));
    await reader.of(withHead('head-1'));
    expect(treeEvidence).toHaveBeenCalledTimes(1);
    expect(first?.resources.facts.some((fact) => fact.kind === 'workflow_version')).toBe(true);
    await reader.of(withHead('head-2'));
    expect(treeEvidence).toHaveBeenCalledTimes(2);
  });

  it('no code yet: nothing read from the diff; no base: nothing to read', async () => {
    const treeEvidence = vi.fn();
    const reader = new GitConflictResources({
      treeEvidence,
      readFilesAtSha: () => Promise.resolve([]),
    });
    expect((await reader.of(withHead('base-1')))?.resources.facts).toEqual([]);
    expect(await reader.of(withHead(null, null))).toBeNull();
    expect(treeEvidence).not.toHaveBeenCalled();
  });

  it('keeps each changed path’s base-side hunk lines', async () => {
    const reader = new GitConflictResources({
      treeEvidence: () =>
        Promise.resolve({
          diff: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,2 +10,3 @@\n x\n',
          changes: [{ path: 'src/a.ts', before: 'x', after: 'y' }],
        }),
      readFilesAtSha: () => Promise.resolve([]),
    });
    expect((await reader.of(withHead('head-1')))?.changedLines).toEqual({ 'src/a.ts': [[10, 11]] });
  });

  it('a failed read rejects', async () => {
    const reader = new GitConflictResources({
      treeEvidence: () => Promise.reject(new Error('git failed')),
      readFilesAtSha: () => Promise.resolve([]),
    });
    await expect(reader.of(withHead('head-1'))).rejects.toThrow('git failed');
  });
});
