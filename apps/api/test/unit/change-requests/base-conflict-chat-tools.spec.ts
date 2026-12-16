// The `merge_conflict` chat target's read tools (_plans/merge-conflict-with-main.md 2.5), on the
// harness's fakes: a conflict with its sides and Claude's proposal, a file on a side, a commit's
// change, the CR's documents — and nothing at all for a merge conflict of another customer. What
// its chat mounts read-only (chats-read-code 2.1): the CR's repository at the CR branch, the
// target branch the fallback, and nothing for another customer's.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  mergeConflictChatTools,
  mergeConflictRepositoriesOf,
} from '../../../src/change-requests/core/pipeline/base-conflict/index.js';
import { getBaseConflicts } from '../../../src/change-requests/core/ports/BaseConflicts.port.js';
import { storedMergeConflict } from '../../_helpers/base-conflicts.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

function tools(formId: string, customerId: string = TEST_IDS.customerId) {
  const list = mergeConflictChatTools({
    ref: { customerId, formId },
    customerId,
    state: () => ({}),
    descriptor: () => null,
  });
  const byName = new Map(list.map((t) => [t.name, t]));
  return {
    names: list.map((t) => t.name),
    call: (name: string, input: Record<string, unknown> = {}) =>
      byName.get(name)?.handler(input, {} as never),
  };
}

function mounts(formId: string, customerId: string = TEST_IDS.customerId) {
  return mergeConflictRepositoriesOf({
    ref: { customerId, formId },
    customerId,
    state: {},
    descriptor: null,
  });
}

describe('the merge_conflict chat tools (merge-conflict-with-main 2.5)', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('reads one conflict with both sides, its base and Claude’s proposal', async () => {
    const { id } = await storedMergeConflict(h);
    const [item] = (await getBaseConflicts().get(id))?.items ?? [];
    const holder = await getBaseConflicts().claimProposal('api-1', 60_000);
    await getBaseConflicts().storeProposals(
      id,
      'api-1',
      [
        {
          itemId: item?.id ?? '',
          proposal: { choice: 'left', text: null, why: ['Take develop’s.'] },
        },
      ],
      'agent-1',
    );
    expect(holder?.id).toBe(id);
    const t = tools(id);

    expect(t.names).toEqual(['conflict', 'file', 'commit_diff', 'cr_documents']);
    expect(await t.call('conflict', { id: 'c1' })).toMatchObject({
      id: 'c1',
      path: 'src/picker.ts',
      kind: 'text',
      left: 'export const picker = 2;\n',
      base: 'export const picker = 1;\n',
      right: 'export const picker = 3;\n',
      proposal: { choice: 'left', text: null, why: ['Take develop’s.'] },
      decision: null,
    });
    expect(await t.call('conflict', { id: 'c9' })).toEqual({
      error: 'No conflict c9; this merge conflict has c1, c2.',
    });
  });

  it('reads a whole file on this change request’s side, and refuses a commit it does not list', async () => {
    const { id, head } = await storedMergeConflict(h);
    const t = tools(id);

    expect(await t.call('file', { side: 'right', path: 'src/picker.ts' })).toEqual({
      side: 'right',
      sha: head,
      path: 'src/picker.ts',
      text: 'export const picker = 3;\n',
      truncated: false,
    });
    expect(await t.call('commit_diff', { sha: 'abcdef1', path: 'src/picker.ts' })).toEqual({
      error: "Commit abcdef1 is not one of the target's commits this merge conflict lists.",
    });
  });

  it('reads the change request’s documents', async () => {
    const { id } = await storedMergeConflict(h);
    expect(await tools(id).call('cr_documents')).toMatchObject({
      title: 'Rename the picker',
      requirements: { text: expect.stringContaining('# Rename the picker'), truncated: false },
      design: { text: null },
      plan: { text: null },
    });
  });

  it('a merge conflict of another customer reads nothing, whichever tool asks', async () => {
    const { id } = await storedMergeConflict(h);
    const other = tools(id, '00000000-0000-4000-8000-0000000000ff');
    const none = { error: 'There is no such merge conflict for this customer.' };
    expect(await other.call('conflict', { id: 'c1' })).toEqual(none);
    expect(await other.call('file', { side: 'right', path: 'src/picker.ts' })).toEqual(none);
    expect(await other.call('commit_diff', { sha: 'abcdef1', path: 'x' })).toEqual(none);
    expect(await other.call('cr_documents')).toEqual(none);
    expect(await tools('00000000-0000-4000-8000-00000000dead').call('cr_documents')).toEqual(none);
  });

  describe('what its chat mounts (chats-read-code 2.1)', () => {
    it('the change request’s repository at its branch, the target branch the fallback', async () => {
      const { id, crId } = await storedMergeConflict(h);
      const cr = h.store.changeRequests.get(crId);
      expect(cr?.featureBranchName).toEqual(expect.any(String));
      expect(await mounts(id)).toEqual([
        {
          repositoryId: TEST_IDS.repositoryId,
          branch: cr?.featureBranchName,
          fallbackBranch: cr?.targetBranch,
        },
      ]);
    });

    it('a change request with no branch yet mounts its target branch', async () => {
      const { id, crId } = await storedMergeConflict(h);
      const cr = h.store.changeRequests.get(crId);
      if (cr === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, { ...cr, featureBranchName: null });
      expect(await mounts(id)).toEqual([
        { repositoryId: TEST_IDS.repositoryId, fallbackBranch: cr.targetBranch },
      ]);
    });

    it('another customer’s merge conflict, or none, mounts nothing', async () => {
      const { id } = await storedMergeConflict(h);
      expect(await mounts(id, '00000000-0000-4000-8000-0000000000ff')).toEqual([]);
      expect(await mounts('00000000-0000-4000-8000-00000000dead')).toEqual([]);
    });
  });
});
