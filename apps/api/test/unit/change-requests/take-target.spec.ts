import { describe, expect, it } from 'vitest';
import {
  liveActivityTypes,
  takesTargetFirst,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { earlyUpdate } from '../../../src/change-requests/core/pipeline/early-update.js';
import { takeTarget } from '../../../src/change-requests/core/pipeline/take-target.js';
import { earlyUpdateRig } from '../../_helpers/early-update.js';

const crId = 'early-update';
const byName = (a: string, b: string): number => a.localeCompare(b);

// A branch cut at `base` with no code of its own; `new-base` landed on the target since.
function behindRig() {
  const rig = earlyUpdateRig(crId);
  rig.state.head = 'base';
  rig.git.changedFiles.mockResolvedValue([]);
  rig.git.mergeBase.mockImplementation((_repo: string, a: string, b: string) =>
    Promise.resolve(a === 'base' || b === 'base' ? 'base' : a),
  );
  return rig;
}

describe('which activities take the target in first', () => {
  it('is exactly the doers ahead of the build, never a reviewer', () => {
    const flagged = liveActivityTypes()
      .filter((def) => takesTargetFirst(def.type))
      .map((def) => def.type);
    expect(flagged.toSorted(byName)).toEqual(
      ['design_triage', 'detailed_design', 'release_planner', 'solution_architect'].toSorted(
        byName,
      ),
    );
    for (const def of liveActivityTypes())
      if (def.role === 'reviewer') expect(takesTargetFirst(def.type)).toBe(false);
  });
});

describe('taking the latest target in before a doer', () => {
  it('fast-forwards a branch with no code of its own and records head and base, pushing nothing', async () => {
    const rig = behindRig();
    expect(
      await takeTarget({ changeRequestId: crId, activityType: 'solution_architect' }, rig.deps),
    ).toEqual({ kind: 'updated', targetSha: 'new-base', headSha: 'new-base' });
    expect(rig.git.fastForwardWorktree).toHaveBeenCalledWith('repo', crId, 'new-base');
    expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
    expect(rig.git.pushBranch).not.toHaveBeenCalled();
    expect(rig.cr.baseSha).toBe('new-base');
    expect((await rig.store.read(crId))?.view.branchHead).toMatchObject({
      headSha: 'new-base',
      baseSha: 'new-base',
    });
  });

  it('does nothing for an activity that does not declare it, a reviewer included', async () => {
    const rig = behindRig();
    for (const activityType of ['design_review_l2', 'plan_review_l1', 'developer'])
      expect(await takeTarget({ changeRequestId: crId, activityType }, rig.deps)).toEqual({
        kind: 'not_asked',
      });
    expect(rig.git.ensureBareClone).not.toHaveBeenCalled();
    expect(rig.git.fastForwardWorktree).not.toHaveBeenCalled();
  });

  it('is current when the branch already holds the target', async () => {
    const rig = behindRig();
    rig.state.target = 'base';
    expect(
      await takeTarget({ changeRequestId: crId, activityType: 'release_planner' }, rig.deps),
    ).toEqual({ kind: 'current', targetSha: 'base' });
    expect(rig.git.fastForwardWorktree).not.toHaveBeenCalled();
    expect(rig.recordBaseSha).not.toHaveBeenCalled();
  });

  it('takes a newer target with a merge commit when the tip is a merge of an older one', async () => {
    const rig = behindRig();
    rig.state.head = 'merged-old';
    rig.git.mergeBase.mockResolvedValue('base');
    expect(
      await takeTarget({ changeRequestId: crId, activityType: 'detailed_design' }, rig.deps),
    ).toMatchObject({ kind: 'updated', headSha: 'merged-new-base' });
    expect(rig.git.fastForwardWorktree).not.toHaveBeenCalled();
    expect(rig.git.mergeIntoWorktree).toHaveBeenCalledWith(
      'repo',
      crId,
      'new-base',
      expect.stringContaining('before detailed_design'),
    );
  });

  // prod nexus CR-10: the design approval had committed its decisions (`_rogo/decisions/dm-10-*.md`)
  // on the branch, and the old check refused them as "code of its own".
  it('merges the target into a branch that carries commits of its own', async () => {
    const rig = behindRig();
    rig.state.head = 'decisions';
    rig.git.mergeBase.mockResolvedValue('base');
    expect(
      await takeTarget({ changeRequestId: crId, activityType: 'detailed_design' }, rig.deps),
    ).toMatchObject({ kind: 'updated', targetSha: 'new-base' });
    expect(rig.git.changedFiles).not.toHaveBeenCalled();
    expect(rig.git.mergeIntoWorktree).toHaveBeenCalledWith(
      'repo',
      crId,
      'new-base',
      expect.stringContaining('before detailed_design'),
    );
    expect(rig.cr.baseSha).toBe('new-base');
  });

  it('blocks only on a merge that conflicts, moving nothing', async () => {
    const rig = behindRig();
    rig.state.head = 'own';
    rig.git.mergeBase.mockResolvedValue('base');
    rig.git.mergeIntoWorktree.mockResolvedValue({ merged: false, conflicts: ['src/payment.ts'] });
    const taken = await takeTarget(
      { changeRequestId: crId, activityType: 'solution_architect' },
      rig.deps,
    );
    expect(taken).toMatchObject({ kind: 'blocked' });
    expect(taken.kind === 'blocked' && taken.reason).toContain('src/payment.ts');
    expect(rig.recordBaseSha).not.toHaveBeenCalled();
  });

  it('refuses when origin has no target branch', async () => {
    const rig = behindRig();
    rig.git.headSha.mockResolvedValue(null);
    expect(
      await takeTarget({ changeRequestId: crId, activityType: 'design_triage' }, rig.deps),
    ).toEqual({
      kind: 'blocked',
      reason: 'Could not take in the latest main: origin has no main.',
    });
  });

  it('throws when git fails, for the activity retry to try again', async () => {
    const rig = behindRig();
    rig.git.ensureBareClone.mockRejectedValue(new Error('fetch failed'));
    await expect(
      takeTarget({ changeRequestId: crId, activityType: 'solution_architect' }, rig.deps),
    ).rejects.toThrow('fetch failed');
    expect(rig.git.fastForwardWorktree).not.toHaveBeenCalled();
  });
});

describe('the first phase boundary', () => {
  it('fast-forwards a branch with no code of its own whatever landed, and pushes it', async () => {
    const rig = behindRig();
    rig.state.shared = false;
    expect(await earlyUpdate({ changeRequestId: crId, phaseId: 'phase-1' }, rig.deps)).toEqual({
      kind: 'updated',
      targetSha: 'new-base',
      headSha: 'new-base',
    });
    expect(rig.git.fastForwardWorktree).toHaveBeenCalledWith('repo', crId, 'new-base');
    expect(rig.git.pushBranch).toHaveBeenCalledTimes(1);
    expect(rig.cr.baseSha).toBe('new-base');
  });
});
