import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installProjectedInputUpdates, projectedInputsOf } from '../_helpers/cr-state-controls.js';
// The merge conflict tool's routes (_plans/merge-conflict-with-main.md 4.1–4.3), on the harness's
// fakes: a change request parked on a merge conflict as the real seam leaves it
// (`parkedMergeConflict`) — read whole, each conflict decided (and a decision replaced), Claude
// asked again, merged: the merge written from the decisions, pushed, the base recorded, the merge
// conflict resolved and on the record, then Resume. Every refusal: a stale merge conflict, a
// decision the conflict does not take, a merge with conflicts undecided, one the CR is not parked
// on, conflicts that changed — a branch that moved by a commit leaving the same conflicts is
// merged on its head as it is. A repeat after a crash after the commit goes on from the push. A
// redo's merge conflict completes its redo.

import { randomUUID } from 'node:crypto';

import type { BaseConflictView } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getBaseConflicts } from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { type ParkedMergeConflict, parkedMergeConflict } from '../_helpers/base-conflicts.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'ada' };
const WHY = ['Keeps both changes.'];

function git(): FakeGitService {
  return getGitService() as FakeGitService;
}

async function read(h: TestHarness, crId: string): Promise<BaseConflictView> {
  const res = await request(h.app).get(`/api/change-requests/${crId}/base-conflict`).set(auth);
  expect(res.status).toBe(200);
  return res.body.data as BaseConflictView;
}

function decide(
  h: TestHarness,
  parked: ParkedMergeConflict,
  itemId: string,
  body: Record<string, unknown>,
) {
  return request(h.app)
    .post(`/api/change-requests/${parked.crId}/base-conflict/items/${itemId}/decision`)
    .set(auth)
    .send({ baseConflictId: parked.id, ...body });
}

function merge(h: TestHarness, parked: ParkedMergeConflict, baseConflictId = parked.id) {
  return request(h.app)
    .post(`/api/change-requests/${parked.crId}/base-conflict/merge`)
    .set(auth)
    .send({ baseConflictId });
}

// Claude's proposals stored, as the proposer stores them: a merged text for the picker, `right`
// for the binary file.
async function proposed(parked: ParkedMergeConflict): Promise<void> {
  const conflicts = getBaseConflicts();
  const claimed = await conflicts.claimProposal('api-1', 60_000);
  if (claimed?.id !== parked.id) throw new Error('not claimed');
  const [picker, logo] = claimed.items;
  if (picker === undefined || logo === undefined) throw new Error('no items');
  await conflicts.storeProposals(
    parked.id,
    'api-1',
    [
      {
        itemId: picker.id,
        proposal: { choice: 'merged', text: 'export const picker = 4;\n', why: WHY },
      },
      { itemId: logo.id, proposal: { choice: 'right', text: null, why: WHY } },
    ],
    'agent-1',
  );
}

// Every conflict decided: the picker edited, the binary file taken from develop.
async function decideAll(h: TestHarness, parked: ParkedMergeConflict): Promise<void> {
  const [picker, logo] = (await read(h, parked.crId)).items;
  if (picker === undefined || logo === undefined) throw new Error('no items');
  expect(
    (await decide(h, parked, picker.id, { outcome: 'edited', text: 'export const picker = 5;' }))
      .status,
  ).toBe(200);
  expect((await decide(h, parked, logo.id, { outcome: 'left' })).status).toBe(200);
}

describe('the merge conflict tool (merge-conflict-with-main 4.1–4.3)', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
  });
  afterEach(() => {
    resetAllPorts();
  });

  describe('GET /:id/base-conflict', () => {
    it('the open merge conflict whole: every conflict, parked on it, the customer', async () => {
      const parked = await parkedMergeConflict(h);

      const view = await read(h, parked.crId);

      expect(view).toMatchObject({
        id: parked.id,
        source: 'check',
        activityType: 'cr_reviewer',
        targetBranch: 'develop',
        targetSha: parked.tip,
        oursSha: parked.head,
        conflicts: 2,
        decided: 0,
        proposalState: 'queued',
        redoRequestId: null,
        parked: true,
        customerId: TEST_IDS.customerId,
      });
      expect(view.items.map((i) => [i.key, i.path, i.kind, i.why])).toEqual([
        ['c1', 'src/picker.ts', 'text', null],
        ['c2', 'logo.png', 'file', 'binary'],
      ]);
      expect(view.items[0]).toMatchObject({
        left: 'export const picker = 2;\n',
        right: 'export const picker = 3;\n',
        base: 'export const picker = 1;\n',
        contextBefore: '// the picker\n',
        contextAfter: 'export default picker;\n',
        startLine: 2,
        proposal: null,
        decision: null,
      });
    });

    it('404 when the change request has none open, or there is no such change request', async () => {
      const parked = await parkedMergeConflict(h);
      await getBaseConflicts().supersedeOpen(parked.crId);

      const none = await request(h.app)
        .get(`/api/change-requests/${parked.crId}/base-conflict`)
        .set(auth);
      expect(none.status).toBe(404);
      const unknown = await request(h.app)
        .get(`/api/change-requests/${randomUUID()}/base-conflict`)
        .set(auth);
      expect(unknown.status).toBe(404);
    });
  });

  describe('POST /:id/base-conflict/items/:itemId/decision', () => {
    it('stores a side, then replaces it with an edit; bumps the CR', async () => {
      const parked = await parkedMergeConflict(h);
      const [picker] = (await read(h, parked.crId)).items;
      if (picker === undefined) throw new Error('no item');

      const left = await decide(h, parked, picker.id, { outcome: 'left', text: 'ignored' });
      expect(left.status).toBe(200);
      expect((left.body.data as BaseConflictView).items[0]?.decision).toMatchObject({
        outcome: 'left',
        text: null,
        by: 'ada',
      });

      const edited = await decide(h, parked, picker.id, {
        outcome: 'edited',
        text: 'export const picker = 5;\n',
      });
      expect(edited.status).toBe(200);
      const view = edited.body.data as BaseConflictView;
      expect(view.items[0]?.decision).toMatchObject({
        outcome: 'edited',
        text: 'export const picker = 5;\n',
      });
      expect(view.decided).toBe(1);
      expect(
        h.store.publishedEvents.filter(
          (e) => e.type === 'cr.changed' && e.data['reason'] === 'base_conflict.decided',
        ),
      ).toHaveLength(2);
    });

    it('Approve keeps Claude’s proposal as it is — its text, or the side it chose', async () => {
      const parked = await parkedMergeConflict(h);
      await proposed(parked);
      const [picker, logo] = (await read(h, parked.crId)).items;
      if (picker === undefined || logo === undefined) throw new Error('no items');

      const approved = await decide(h, parked, picker.id, { outcome: 'approved' });

      expect(approved.status).toBe(200);
      expect((approved.body.data as BaseConflictView).items[0]?.decision).toMatchObject({
        outcome: 'approved',
        text: 'export const picker = 4;\n',
      });
      // A whole-file conflict takes a side, even the one Claude proposed.
      expect((await decide(h, parked, logo.id, { outcome: 'approved' })).status).toBe(422);
      expect((await decide(h, parked, logo.id, { outcome: 'right' })).status).toBe(200);
    });

    it('refuses what the conflict does not take: 422, nothing stored', async () => {
      const parked = await parkedMergeConflict(h);
      const [picker, logo] = (await read(h, parked.crId)).items;
      if (picker === undefined || logo === undefined) throw new Error('no items');

      const unproposed = await decide(h, parked, picker.id, { outcome: 'approved' });
      expect(unproposed.status).toBe(422);
      expect(unproposed.body.error.message).toContain('Claude has not proposed');
      const marker = await decide(h, parked, picker.id, {
        outcome: 'edited',
        text: 'a\n<<<<<<< HEAD\nb\n',
      });
      expect(marker.status).toBe(422);
      expect(marker.body.error.code).toBe('DECISION_REFUSED');
      expect((await decide(h, parked, picker.id, { outcome: 'edited' })).status).toBe(422);
      expect(
        (await decide(h, parked, logo.id, { outcome: 'edited', text: 'png' })).body.error.message,
      ).toContain('whole-file conflict');
      expect((await read(h, parked.crId)).decided).toBe(0);
    });

    it('a stale merge conflict is 409 BASE_CONFLICT_CHANGED; an unknown conflict 404', async () => {
      const parked = await parkedMergeConflict(h);
      const [picker] = (await read(h, parked.crId)).items;
      if (picker === undefined) throw new Error('no item');

      const stale = await request(h.app)
        .post(`/api/change-requests/${parked.crId}/base-conflict/items/${picker.id}/decision`)
        .set(auth)
        .send({ baseConflictId: randomUUID(), outcome: 'left' });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('BASE_CONFLICT_CHANGED');
      expect((await decide(h, parked, randomUUID(), { outcome: 'left' })).status).toBe(404);

      await getBaseConflicts().supersedeOpen(parked.crId);
      const gone = await decide(h, parked, picker.id, { outcome: 'left' });
      expect(gone.status).toBe(409);
      expect(gone.body.error.code).toBe('BASE_CONFLICT_CHANGED');
    });
  });

  describe('POST /:id/base-conflict/propose', () => {
    it('queues a failed proposal again; refuses one that did not fail', async () => {
      const parked = await parkedMergeConflict(h);
      const send = () =>
        request(h.app)
          .post(`/api/change-requests/${parked.crId}/base-conflict/propose`)
          .set(auth)
          .send({ baseConflictId: parked.id });

      const queued = await send();
      expect(queued.status).toBe(409);
      expect(queued.body.error.code).toBe('PROPOSAL_NOT_FAILED');

      await getBaseConflicts().claimProposal('api-1', 60_000);
      await getBaseConflicts().failProposal(parked.id, 'api-1', 'the model ran out of turns');
      const again = await send();
      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject({ proposalState: 'queued', proposalError: null });
    });
  });

  describe('POST /:id/base-conflict/merge', () => {
    it('writes the merge from the decisions, pushes, records the base, resolves, then resumes', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);

      const res = await merge(h, parked);

      expect(res.status).toBe(202);
      const mergeSha = res.body.data.mergeSha as string;
      expect(res.body.data).toEqual({ mergeSha, resumed: true, resumeError: null });
      // The files as the decisions leave them, at the stored target sha.
      expect(git().resolutions).toEqual([
        {
          crId: parked.crId,
          theirs: parked.tip,
          sha: mergeSha,
          paths: [
            {
              path: 'src/picker.ts',
              content: '// the picker\nexport const picker = 5;\nexport default picker;\n',
            },
            { path: 'logo.png', take: 'theirs' },
          ],
        },
      ]);
      const commit = h.store.worktrees
        .get(`${TEST_IDS.repositoryId}/${parked.crId}`)
        ?.commits.at(-1);
      expect(commit).toMatchObject({
        sha: mergeSha,
        parents: [parked.head, parked.tip],
        message: 'rogo: merge develop into CR-1 — 2 conflicts decided by ada',
      });
      expect(h.store.pushedBranches.has(`${TEST_IDS.repositoryId}:${parked.branch}`)).toBe(true);
      expect(h.store.changeRequests.get(parked.crId)?.baseSha).toBe(parked.tip);
      expect(await getBaseConflicts().get(parked.id)).toMatchObject({
        status: 'resolved',
        mergeSha,
        resolvedBy: 'ada',
      });
      expect(projectedInputsOf(h.store, 'resume')).toHaveLength(1);
      expect(projectedInputsOf(h.store, 'resume')[0]?.workflowId).toBe(`cr-${parked.crId}`);
      expect(h.audit.ofType('cr.merge_resolved')).toEqual([
        {
          type: 'cr.merge_resolved',
          subject: { changeRequestId: parked.crId },
          payload: {
            baseConflictId: parked.id,
            source: 'check',
            activityType: 'cr_reviewer',
            targetBranch: 'develop',
            targetSha: parked.tip,
            oursSha: parked.head,
            mergeSha,
            by: 'ada',
            repeated: false,
            decisions: [
              { conflict: 'c1', path: 'src/picker.ts', outcome: 'edited', by: 'ada' },
              { conflict: 'c2', path: 'logo.png', outcome: 'left', by: 'ada' },
            ],
            decisionsTotal: 2,
          },
        },
      ]);
      expect(
        h.store.publishedEvents.filter(
          (e) => e.type === 'cr.changed' && e.data['reason'] === 'base_conflict.resolved',
        ),
      ).toHaveLength(1);
      // Resolved: nothing is open for the page any more.
      expect(
        (await request(h.app).get(`/api/change-requests/${parked.crId}/base-conflict`).set(auth))
          .status,
      ).toBe(404);
    });

    it('409 UNDECIDED with the count, and writes nothing', async () => {
      const parked = await parkedMergeConflict(h);
      const [picker] = (await read(h, parked.crId)).items;
      if (picker === undefined) throw new Error('no item');
      await decide(h, parked, picker.id, { outcome: 'right' });

      const res = await merge(h, parked);

      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'UNDECIDED', details: { undecided: 1 } });
      expect(git().resolutions).toEqual([]);
      expect(projectedInputsOf(h.store, 'resume')).toEqual([]);
    });

    it('409 NO_OPEN_BASE_CONFLICT when the change request is not parked on it', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);
      // Resumed past the park: the CR runs, the merge conflict still open.
      await setCrFixtureStatus(h.store, parked.crId, 'final_review', 'resume from block');

      const res = await merge(h, parked);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('NO_OPEN_BASE_CONFLICT');
      expect(git().resolutions).toEqual([]);
    });

    it('a stale merge conflict is 409 BASE_CONFLICT_CHANGED', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);

      const res = await merge(h, parked, randomUUID());

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('BASE_CONFLICT_CHANGED');
    });

    // The closer's refusal is delivered as a commit after its check: a close-time head is never
    // the checked one.
    it('a branch that moved by a commit leaving the same conflicts: merged on its head as it is', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);
      await git().writeFile(parked.worktreePath, 'steps/failed.md', 'the refused step’s record\n');
      const { sha: moved } = await git().commitAll(parked.worktreePath, 'rogo: cr_closer result');

      const res = await merge(h, parked);

      expect(res.status).toBe(202);
      const commit = h.store.worktrees
        .get(`${TEST_IDS.repositoryId}/${parked.crId}`)
        ?.commits.at(-1);
      expect(commit?.parents).toEqual([moved, parked.tip]);
      expect(h.audit.ofType('cr.merge_resolved')[0]?.payload).toMatchObject({ oursSha: moved });
    });

    it('refuses a branch that moved in a way that changes the conflicts', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);
      await git().writeFile(parked.worktreePath, 'src/picker.ts', 'export const picker = 7;\n');
      await git().commitAll(parked.worktreePath, 'a person’s fix');
      const [picker, logo] = git().conflicted;
      if (picker === undefined || logo === undefined) throw new Error('no conflicts');
      git().conflicted = [
        { ...picker, marked: picker.marked?.replace('picker = 3;', 'picker = 7;') ?? null },
        logo,
      ];

      const res = await merge(h, parked);

      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'BASE_CONFLICT_CHANGED' });
      expect(res.body.error.message).toContain('The branch moved');
      expect(git().resolutions).toEqual([]);
      expect((await getBaseConflicts().get(parked.id))?.status).toBe('open');
    });

    it('refuses when the merge no longer leaves the conflicts that were decided', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);
      git().conflicted = git().conflicted.slice(0, 1);

      const res = await merge(h, parked);

      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain('no longer leaves the conflicts');
      expect(git().resolutions).toEqual([]);
    });

    it('a repeat after a crash after the commit goes on from the push, writing nothing twice', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);
      // An earlier attempt wrote the merge, then died before it pushed.
      const earlier = await git().commitMergeResolution(
        TEST_IDS.repositoryId,
        parked.crId,
        parked.tip,
        [
          { path: 'src/picker.ts', content: 'export const picker = 5;\n' },
          { path: 'logo.png', take: 'theirs' },
        ],
        'rogo: merge develop into CR-1 — 2 conflicts decided by ada',
      );
      if (!earlier.merged) throw new Error('not merged');

      const res = await merge(h, parked);

      expect(res.status).toBe(202);
      expect(res.body.data.mergeSha).toBe(earlier.sha);
      expect(git().resolutions).toHaveLength(1);
      expect(h.store.pushedBranches.has(`${TEST_IDS.repositoryId}:${parked.branch}`)).toBe(true);
      expect(await getBaseConflicts().get(parked.id)).toMatchObject({
        status: 'resolved',
        mergeSha: earlier.sha,
      });
      expect(h.audit.ofType('cr.merge_resolved')[0]?.payload).toMatchObject({ repeated: true });
    });

    it('a Resume refused leaves the merge standing and says so', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);
      h.store.updateShouldFail = new Error('temporal is away');

      const res = await merge(h, parked);

      expect(res.status).toBe(202);
      expect(res.body.data).toMatchObject({ resumed: false, resumeError: 'temporal is away' });
      expect((await getBaseConflicts().get(parked.id))?.status).toBe('resolved');
    });

    it('a workflow that cannot replay is refused before anything is written', async () => {
      const parked = await parkedMergeConflict(h);
      await decideAll(h, parked);
      h.store.stuckWorkflows = new Map([
        [`cr-${parked.crId}`, { attempt: 3, reason: 'nondeterminism' }],
      ]);

      const res = await merge(h, parked);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CR_NOT_CONTROLLABLE');
      expect(git().resolutions).toEqual([]);
    });
  });

  describe('a redo’s merge conflict (Open decision A, 4.3)', () => {
    it('merged, it completes its redo: the base stamped, the phases superseded, applied', async () => {
      const parked = await parkedMergeConflict(h, { redo: {} });
      if (parked.redoId === null) throw new Error('no redo');
      const view = await read(h, parked.crId);
      expect(view).toMatchObject({ source: 'redo', redoRequestId: parked.redoId, parked: true });
      await decideAll(h, parked);

      expect((await merge(h, parked)).status).toBe(202);

      const redo = await getRedoRequests().findById(parked.redoId);
      expect(redo).toMatchObject({ outcome: 'applied', baseAfter: parked.tip });
      expect(redo?.appliedAt).toBeInstanceOf(Date);
      // A redo of the design supersedes the phases, as its update would have.
      expect(redo?.phasesSupersededAt).toBeInstanceOf(Date);
      // Its conflict is kept on the record.
      expect(redo?.conflict).toEqual(['src/picker.ts', 'logo.png']);
    });

    it('its phases are left alone when the workflow already ran the phases step again', async () => {
      const phaseId = randomUUID();
      const parked = await parkedMergeConflict(h, { redo: { inPhase: phaseId } });
      if (parked.redoId === null) throw new Error('no redo');
      expect((await read(h, parked.crId)).parked).toBe(true);
      await decideAll(h, parked);

      expect((await merge(h, parked)).status).toBe(202);

      const redo = await getRedoRequests().findById(parked.redoId);
      expect(redo).toMatchObject({ outcome: 'applied', baseAfter: parked.tip });
      expect(redo?.phasesSupersededAt).toBeNull();
    });
  });
});
