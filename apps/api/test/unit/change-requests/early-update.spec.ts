import { describe, expect, it } from 'vitest';
import { earlyUpdate } from '../../../src/change-requests/core/pipeline/early-update.js';
import { earlyUpdateRig } from '../../_helpers/early-update.js';

const input = { changeRequestId: 'early-update', phaseId: 'phase-2' };

describe('updating a building branch at a phase boundary', () => {
  it('merges a new target touching its files, pushes, and records a matching durable head and base', async () => {
    const rig = earlyUpdateRig();
    expect(await earlyUpdate(input, rig.deps)).toEqual({
      kind: 'updated',
      targetSha: 'new-base',
      headSha: 'merged-new-base',
    });
    expect(rig.git.mergeIntoWorktree).toHaveBeenCalledWith(
      'repo',
      input.changeRequestId,
      'new-base',
      expect.stringContaining('phase-2'),
    );
    expect(rig.git.pushBranch).toHaveBeenCalledTimes(1);
    expect(rig.cr.baseSha).toBe('new-base');
    expect((await rig.store.read(input.changeRequestId))?.view.branchHead).toMatchObject({
      headSha: 'merged-new-base',
      baseSha: 'new-base',
      generation: 0,
    });
    expect(await earlyUpdate(input, rig.deps)).toEqual({ kind: 'current', targetSha: 'new-base' });
    expect(rig.git.mergeIntoWorktree).toHaveBeenCalledTimes(1);
  });

  // prod nexus CR-10: a branch carrying its approved decisions (`_rogo/decisions/dm-10-*.md`) was
  // judged by its files; nothing about the files decides now, only whether git can merge.
  it('takes in landed work whatever files the branch and the target touch', async () => {
    const rig = earlyUpdateRig();
    rig.state.shared = false;
    rig.git.changedFiles.mockResolvedValue([
      { path: '_rogo/decisions/dm-10-a.md', op: 'M', additions: 1, deletions: 0 },
    ]);
    expect(await earlyUpdate(input, rig.deps)).toEqual({
      kind: 'updated',
      targetSha: 'new-base',
      headSha: 'merged-new-base',
    });
    expect(rig.git.changedFiles).not.toHaveBeenCalled();
    expect(rig.git.diffTrees).not.toHaveBeenCalled();
    expect(rig.cr.baseSha).toBe('new-base');
  });

  it('is current when no new base has landed', async () => {
    const rig = earlyUpdateRig();
    rig.state.target = 'base';
    expect(await earlyUpdate(input, rig.deps)).toEqual({ kind: 'current', targetSha: 'base' });
    expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
    expect(rig.git.pushBranch).not.toHaveBeenCalled();
  });

  it.each([
    '_rogo/standards/source.md',
    'apps/api/_rogo/policy.yaml',
    '_rogo/decisions/authored.md',
  ])('updates for a shared authored governance dependency at %s', async (path) => {
    const rig = earlyUpdateRig();
    rig.git.changedFiles.mockResolvedValue([{ path, op: 'M', additions: 1, deletions: 1 }]);
    rig.git.diffTrees.mockResolvedValue([{ path, status: 'modified' }]);
    expect((await earlyUpdate(input, rig.deps)).kind).toBe('updated');
    expect(rig.git.mergeIntoWorktree).toHaveBeenCalledTimes(1);
  });

  it('stores a canonical conflict without inventing a failed attempt, preserving branch code', async () => {
    const rig = earlyUpdateRig();
    rig.state.conflicted = true;
    const blocked = await earlyUpdate(input, rig.deps);
    expect(blocked).toMatchObject({
      kind: 'blocked',
      baseCheckFailure: 'conflict',
      reason: 'Merge conflict with main in src/payment.ts',
    });
    const saved = await rig.conflicts.current(input.changeRequestId);
    expect(saved).toMatchObject({
      source: 'check',
      targetSha: 'new-base',
      oursSha: 'ours',
      recordIds: [],
      proposalState: 'queued',
    });
    expect(rig.state.head).toBe('ours');
    expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
    const repeated = await earlyUpdate(input, rig.deps);
    expect(repeated).toMatchObject({ baseConflictId: saved?.id });
    expect(rig.conflicts.rows.size).toBe(1);
  });

  it('resends a dropped push after its merge without writing a second merge', async () => {
    const rig = earlyUpdateRig();
    rig.git.pushBranch.mockRejectedValueOnce(new Error('connection dropped'));
    expect(await earlyUpdate(input, rig.deps)).toMatchObject({
      kind: 'blocked',
      baseCheckFailure: 'unchecked',
    });
    expect(rig.cr.baseSha).toBe('base');
    expect((await rig.store.read(input.changeRequestId))?.view.branchHead).toMatchObject({
      headSha: 'merged-new-base',
      baseSha: 'new-base',
    });
    expect(await earlyUpdate(input, rig.deps)).toMatchObject({
      kind: 'updated',
      headSha: 'merged-new-base',
    });
    expect(rig.git.mergeIntoWorktree).toHaveBeenCalledTimes(1);
    expect(rig.git.pushBranch).toHaveBeenCalledTimes(2);
  });

  it('an unreadable target parks with evidence and never clears an existing conflict', async () => {
    const rig = earlyUpdateRig();
    rig.state.conflicted = true;
    await earlyUpdate(input, rig.deps);
    const before = await rig.conflicts.current(input.changeRequestId);
    rig.git.ensureBareClone.mockRejectedValueOnce(new Error('fetch refused'));
    expect(await earlyUpdate(input, rig.deps)).toMatchObject({
      kind: 'blocked',
      baseCheckFailure: 'unchecked',
      reason: expect.stringContaining('fetch refused'),
    });
    expect((await rig.conflicts.current(input.changeRequestId))?.id).toBe(before?.id);
    expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
  });
});
