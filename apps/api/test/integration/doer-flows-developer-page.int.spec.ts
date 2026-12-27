import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import {
  CODE_REVIEW,
  type CodeReviewScript,
  callTool,
  DEVELOPER,
  DeveloperFlowWorld,
  FIXED_FILE,
  PHASE,
  SUBMIT_CODE_REVIEW,
} from '../_helpers/developer-flow-world.js';
import { OPUS, SOL } from '../_helpers/doer-flow-executor.js';
import { TEST_IDS } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const FIRST = 'export const first = true;';
const SECOND = 'export const second = true;';
const CHECK = '00000000-0000-4000-8000-00000000c4ec';

let world: DeveloperFlowWorld;

beforeEach(async () => {
  world = await DeveloperFlowWorld.open();
});

afterEach(() => {
  world.close();
});

const writes =
  (content: string): CodeReviewScript =>
  async (run) => {
    await world.edit(content);
    await callTool(run, SUBMIT_CODE_REVIEW, { revision: { summary: [content] } });
    return {};
  };

const approves: CodeReviewScript = async (run) => {
  await callTool(run, SUBMIT_CODE_REVIEW, { approval: { summary: ['The work is sound.'] } });
  return {};
};

async function fixed(turn: number, deliveryId: string, content: string, author?: string) {
  world.scripts.push(writes(content));
  const review = await world.execute(world.review(turn, deliveryId, author));
  expect(review.result.status, review.result.errorMessage).toBe('success');
  const published = await world.execute(world.publish(turn, review.activityRecordId, author));
  expect(published.result.status, published.result.errorMessage).toBe('success');
  return { review: review.activityRecordId, published: published.activityRecordId };
}

function reads(query: Record<string, string>, file = '', changeRequestId = world.crId) {
  return request(world.harness.app)
    .get(`/api/change-requests/${changeRequestId}/changes${file}`)
    .query(query)
    .set(auth);
}

describe('what the page is served of a review that fixes the code', () => {
  it('each record says its turn: the developer and the check none, the fixing review, the publish and the approval', async () => {
    const v0 = await world.developed();
    const { activityRecords } = world.harness.store;
    const developed = activityRecords.get(v0);
    if (developed === undefined) throw new Error('no developer record');
    activityRecords.set(CHECK, {
      ...developed,
      id: CHECK,
      activityType: 'local_verification',
      inputData: { cycle: 1 },
      outputData: { decision: 'approved' },
    });
    const fix = await fixed(1, v0, FIRST);
    world.scripts.push(approves);
    const approval = await world.execute(world.review(2, fix.published, CODE_REVIEW));

    const snapshot = await getCrSnapshotService().getSnapshot(world.crId, null);
    const records = [
      ...(snapshot?.phases.flatMap((phase) => phase.activityRecords) ?? []),
      ...(snapshot?.earlierRecords ?? []),
    ];
    const recordOf = (id: string) => {
      const found = records.find((record) => record.id === id);
      if (found === undefined) throw new Error(`no record ${id}`);
      return found;
    };
    const seat = {
      flow: 'doer-review-and-do',
      producer: DEVELOPER,
      reviewer: CODE_REVIEW,
      evidence: null,
    };
    expect(recordOf(v0).reviewTurn).toBeUndefined();
    expect(recordOf(v0).agentId).toBe(OPUS);
    expect(recordOf(CHECK).activityType).toBe('local_verification');
    expect(recordOf(CHECK).reviewTurn).toBeUndefined();
    expect(recordOf(fix.review).reviewTurn).toEqual({
      ...seat,
      turn: 1,
      role: 'review',
      outcome: 'revised',
      revisionOf: null,
    });
    expect(recordOf(fix.published).reviewTurn).toEqual({
      ...seat,
      turn: 1,
      role: 'publish',
      outcome: null,
      revisionOf: fix.review,
    });
    expect(recordOf(fix.published).agentId).toBe(SOL);
    expect(recordOf(approval.activityRecordId).reviewTurn).toEqual({
      ...seat,
      turn: 2,
      role: 'review',
      outcome: 'approved',
      revisionOf: null,
    });
    expect(recordOf(approval.activityRecordId).agentId).toBe(OPUS);
  });

  it('two fixes of the same file are each read by their review, also once the worktree is gone', async () => {
    const v0 = await world.developed();
    const one = await fixed(1, v0, FIRST);
    const two = await fixed(2, one.published, SECOND, CODE_REVIEW);
    const phase = await reads({ phaseId: PHASE });
    world.harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, world.crId));

    const first = await reads({ phaseId: PHASE, reviewRecordId: one.review });
    expect(first.status).toBe(200);
    expect(first.body.data.files).toEqual([
      { path: FIXED_FILE, op: 'A', additions: 1, deletions: 0, pipeline: false },
    ]);
    const second = await reads({ phaseId: PHASE, reviewRecordId: two.review });
    expect(second.body.data.files).toEqual([
      { path: FIXED_FILE, op: 'M', additions: 1, deletions: 1, pipeline: false },
    ]);
    expect(second.body.data.from).toBe(first.body.data.to);

    const diff = await reads(
      { phaseId: PHASE, path: FIXED_FILE, reviewRecordId: two.review },
      '/file',
    );
    expect(diff.status).toBe(200);
    expect(diff.body.data.diff).toContain(`-${FIRST}`);
    expect(diff.body.data.diff).toContain(`+${SECOND}`);
    expect(phase.body.data.to).toBeNull();
    expect(phase.body.data.files.filter((file: { pipeline: boolean }) => !file.pipeline)).toEqual([
      { path: FIXED_FILE, op: 'A', additions: 1, deletions: 0, pipeline: false },
    ]);
  });

  it('a repeated publish keeps the one entry', async () => {
    const v0 = await world.developed();
    const one = await fixed(1, v0, FIRST);
    const again = await world.execute(world.publish(1, one.review));
    expect(again.activityRecordId).toBe(one.published);
    const stored = (await getCrStore().read(world.crId))?.view.evidence ?? [];
    expect(stored.filter((entry) => entry.kind === 'review_fix_changes')).toHaveLength(1);
  });

  it('a publish that crashed before its files were stored stores them when it is run again', async () => {
    const v0 = await world.developed();
    const one = await fixed(1, v0, FIRST);
    const document = world.harness.store.crDocuments.get(world.crId);
    if (document === undefined) throw new Error('no document');
    document.view.evidence = (document.view.evidence ?? []).filter(
      (entry) => entry.kind !== 'review_fix_changes',
    );
    expect((await reads({ phaseId: PHASE, reviewRecordId: one.review })).status).toBe(404);
    await world.execute(world.publish(1, one.review));
    expect((await reads({ phaseId: PHASE, reviewRecordId: one.review })).status).toBe(200);
  });

  it('refuses a review that published no fix, and one of another phase or change request', async () => {
    const v0 = await world.developed();
    const one = await fixed(1, v0, FIRST);
    world.scripts.push(approves);
    const approval = await world.execute(world.review(2, one.published, CODE_REVIEW));
    const other = await getPhaseService().create({
      changeRequestId: world.crId,
      phaseNumber: 2,
      phaseName: 'P2',
      description: '',
    });
    for (const query of [
      { phaseId: PHASE, reviewRecordId: approval.activityRecordId },
      { phaseId: PHASE, reviewRecordId: v0 },
      { phaseId: other.id, reviewRecordId: one.review },
      { phaseId: PHASE, reviewRecordId: '00000000-0000-4000-8000-00000000dead' },
    ]) {
      expect((await reads(query)).status).toBe(404);
      expect((await reads({ ...query, path: FIXED_FILE }, '/file')).status).toBe(404);
    }
    expect((await reads({ reviewRecordId: one.review })).status).toBe(400);

    const stranger = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Another change request',
      requirements: '# r',
    });
    const strangerPhase = await getPhaseService().create({
      changeRequestId: stranger.id,
      phaseNumber: 1,
      phaseName: 'P1',
      description: '',
    });
    for (const phaseId of [PHASE, strangerPhase.id])
      expect((await reads({ phaseId, reviewRecordId: one.review }, '', stranger.id)).status).toBe(
        404,
      );
  });
});
