import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CANNED_FIX_LINE,
  cannedFix,
} from '../../src/change-requests/core/activities/code-review/null-fix.js';
import { isReviewRevision } from '../../src/change-requests/core/structured-contract/review-revision.js';
import { CODE_REVIEW, DeveloperFlowWorld } from '../_helpers/developer-flow-world.js';

let world: DeveloperFlowWorld;

beforeEach(async () => {
  world = await DeveloperFlowWorld.open();
  world.cannedReviewer('fix');
});

afterEach(() => {
  world.close();
});

describe('the canned `fix` scenario of the code review', () => {
  it('edits a file and submits a revision in the first review, and approves in the next', async () => {
    const v0 = await world.developed();
    const first = await world.execute(world.review(1, v0));
    expect(first.result.status, first.result.errorMessage).toBe('success');
    expect(isReviewRevision(first.result.outputData)).toBe(true);
    expect(await world.fileNow('src/change.ts')).toContain(CANNED_FIX_LINE);

    const published = await world.execute(world.publish(1, first.activityRecordId));
    expect(published.result.status, published.result.errorMessage).toBe('success');
    const second = await world.execute(world.review(2, published.activityRecordId, CODE_REVIEW));
    expect(second.result.status, second.result.errorMessage).toBe('success');
    expect(second.result.outputData).toMatchObject({ decision: 'approved' });
    expect(world.calls).toHaveLength(0);
  });

  it('approves a review on the handoff, where the reviewer cannot write', async () => {
    const v0 = await world.developed();
    const { flowTurn, ...handoff } = world.review(1, v0);
    expect(flowTurn?.role).toBe('review');
    const ran = await world.execute(handoff);
    expect(ran.result.status, ran.result.errorMessage).toBe('success');
    expect(ran.result.outputData).toMatchObject({ decision: 'approved' });
    expect(await world.fileNow('src/change.ts')).toBeNull();
  });

  it('adds its line to what the file holds, and falls back to the README when nothing was delivered', async () => {
    await world.write('README.md', '# The library\n');
    const revision = await cannedFix({
      worktreePath: world.worktree,
      changeRequestId: world.crId,
      crNumber: 1,
      activityRecordId: 'review',
      priorOutputs: {},
    });
    expect(revision).toEqual({ summary: ['Fixed README.md during the review.'] });
    expect(await world.fileNow('README.md')).toBe(`# The library\n${CANNED_FIX_LINE}\n`);
  });
});
