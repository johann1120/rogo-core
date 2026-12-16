// `POST /api/change-requests/:id/restart` — Restart is Redo from the first step
// (_plans/one-redo-always-available.md). A change request stranded on an older workflow version
// (started, but no state record) goes back to a draft with its intake kept and starts again from
// the beginning on this version's workflow. Any other started, non-completed one — running,
// parked, failed or cancelled — is `redoFrom` its first step: its open run terminated, its next
// generation's run started from that step, its intake kept. Either way it starts on its target
// branch as origin has it now (_plans/conversation-windows-and-detail-level.md 6.1, 6.3): the
// worktree at the target's new head, the brief on it, the base recorded, nothing pushed — the head
// origin has kept as the push lease of the run's first commit.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requirementsPathRel } from '../../src/change-requests/core/deliverables/layout.js';
import { resetStrandedChangeRequest } from '../../src/change-requests/core/pipeline/restart-stranded.js';
import type { FakeRestartCloser } from '../../src/change-requests/core/ports/__fakes__/FakeRestartCloser.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { getRestartCloser } from '../../src/change-requests/core/ports/RestartCloser.port.js';
import { getRunHistory } from '../../src/change-requests/core/ports/RunHistory.port.js';
import {
  fakeCrEvidenceRows,
  seedFakeCrEvidence,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getGitService, pushLeaseRef } from '../../src/shared/core/ports/GitService.port.js';
import { setProjectedControlFixture } from '../_helpers/cr-state-controls.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

async function startedCr(harness: TestHarness, title: string): Promise<string> {
  const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title,
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const started = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
  expect(started.status).toBe(202);
  return id;
}

// What a CR started on an older version looks like here: no state record, the base its branch
// was cut from recorded (as every start since stage 4, 7b records it), and a step it ran.
function strand(harness: TestHarness, id: string): void {
  harness.store.crProjections.delete(id);
  const cr = harness.store.changeRequests.get(id);
  const base = cr && harness.store.worktrees.get(worktreeKey(cr.repositoryId, id))?.originBase;
  const intake = [...harness.store.activityRecords.values()].find((r) => r.changeRequestId === id);
  if (cr === undefined || base === undefined || intake === undefined) {
    throw new Error('expected a started CR with its worktree and intake record');
  }
  harness.store.changeRequests.set(id, { ...cr, baseSha: base });
  harness.store.activityRecords.set('old-step', {
    ...intake,
    id: 'old-step',
    activityType: 'solution_architect',
  });
}

// The change request's row, its branch and its worktree as the fake git keeps it.
function onBranch(harness: TestHarness, id: string) {
  const cr = harness.store.changeRequests.get(id);
  const branch = cr?.featureBranchName ?? null;
  if (cr === undefined || branch === null) throw new Error('expected a started CR with a branch');
  const worktree = () => harness.store.worktrees.get(worktreeKey(cr.repositoryId, id));
  return { cr, branch, worktree, git: getGitService() as FakeGitService };
}

// Its run closed failed, its state terminal `failed`, its row completed. The run it failed in.
function fail(harness: TestHarness, id: string): string {
  setProjectedControlFixture(harness.store, id, { status: 'failed' });
  const cr = harness.store.changeRequests.get(id);
  const run = harness.store.workflowRuns?.get(`cr-${id}`);
  if (cr === undefined || run === undefined) throw new Error('expected a started CR and run');
  harness.store.changeRequests.set(id, { ...cr, completedAt: new Date(0) });
  run.status = 'failed';
  return run.runId;
}

describe('POST /api/change-requests/:id/restart', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('terminates the old run, keeps the intake and the old run’s record, and starts it again', async () => {
    const id = await startedCr(harness, 'Stranded on v8');
    strand(harness, id);

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status).toBe(202);
    expect(res.body.workflowId).toBe(`cr-${id}`);

    expect(harness.store.terminatedWorkflows?.map((t) => t.workflowId)).toEqual([`cr-${id}`]);
    expect(harness.store.workflowRuns?.get(`cr-${id}`)?.status).toBe('running');
    expect(harness.store.crProjections.has(id)).toBe(true);
    const records = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === id,
    );
    // activity-data-model Phase 6: the earlier run's record is kept, never deleted.
    expect(records.map((r) => r.activityType)).toEqual(['request_intake', 'solution_architect']);
    expect(harness.store.changeRequests.get(id)?.startedBy).not.toBeNull();
  });

  // activity-data-model Phase 6: the earlier run's evidence is kept, keyed by generation, so the
  // next start continues past the generations it used — never 0 again.
  it('starts its next run past every generation the kept evidence used', async () => {
    const id = await startedCr(harness, 'Stranded, evidence kept');
    strand(harness, id);
    seedFakeCrEvidence(harness.store, id, {
      id: 'kept',
      generation: 2,
      key: 'park',
      kind: 'contract',
      payload: {},
      createdAt: new Date().toISOString(),
    });

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(harness.store.startedWorkflows.get(`cr-${id}`)?.input.generation).toBe(3);
    expect(fakeCrEvidenceRows(harness.store).has('kept')).toBe(true);
  });

  it('starts at generation 1 when no kept fact names one', async () => {
    const id = await startedCr(harness, 'Stranded, nothing kept');
    strand(harness, id);
    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(harness.store.startedWorkflows.get(`cr-${id}`)?.input.generation).toBe(1);
  });

  it('starts on its target branch’s new head: the commit it gained in it, the brief written on it (never committed), the base recorded, nothing pushed', async () => {
    const id = await startedCr(harness, 'Stranded, its base moved');
    strand(harness, id);
    const { cr, branch, worktree, git } = onBranch(harness, id);
    // Origin has the old run's last push of its branch, and the target gained a commit since.
    const pushed = git.landOnOrigin(cr.repositoryId, branch, 'the old run’s last push');
    const tip = git.landOnOrigin(cr.repositoryId, cr.targetBranch, 'landed after it was cut', {
      'LANDED.md': 'landed\n',
    });

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    expect(harness.store.changeRequests.get(id)?.baseSha).toBe(tip);
    expect(worktree()?.originBase).toBe(tip);
    expect(worktree()?.files.get('LANDED.md')).toBe('landed\n');
    // The start kept its branch and wrote the brief on the new head from the store — no commit
    // of its own (_plans/cr-lands-as-one-commit.md D5): the head is the target's.
    const brief = requirementsPathRel(cr.crNumber, cr.slug);
    expect(worktree()?.files.get(brief)).toBe(
      harness.store.producedDocuments.get(`${id}:${brief}`)?.content,
    );
    expect(worktree()?.files.get(brief)).toBeDefined();
    expect(worktree()?.committedPaths.has(brief)).toBe(false);
    expect(worktree()?.headSha).toBe(tip);
    // Nothing pushed: origin's head is the lease the run's first push is forced over.
    expect(git.pushCalls.filter((p) => p.branch === branch)).toEqual([]);
    expect(git.refs.get(pushLeaseRef(branch))).toBe(pushed);
  });

  it('a running one restarted after its target branch moved: on the new head, its intake carried, nothing pushed', async () => {
    const id = await startedCr(harness, 'Runs, its base moved');
    setProjectedControlFixture(harness.store, id, { status: 'design' });
    const { cr, branch, worktree, git } = onBranch(harness, id);
    const brief = requirementsPathRel(cr.crNumber, cr.slug);
    // The brief the start wrote: in the worktree, never committed.
    const started = worktree()?.files.get(brief);
    expect(started).toBeDefined();
    expect(worktree()?.committedContent.get(brief)).toBeUndefined();
    const tip = git.landOnOrigin(cr.repositoryId, cr.targetBranch, 'landed after it was cut', {
      'LANDED.md': 'landed\n',
    });

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    expect(worktree()?.originBase).toBe(tip);
    expect(worktree()?.files.get('LANDED.md')).toBe('landed\n');
    // Carried onto the new head from the store, still uncommitted.
    expect(worktree()?.files.get(brief)).toBe(started);
    expect(worktree()?.committedContent.get(brief)).toBeUndefined();
    expect(harness.store.changeRequests.get(id)?.baseSha).toBe(tip);
    expect(await getRedoRequests().list(id)).toEqual([
      expect.objectContaining({ resetTo: tip, baseAfter: tip, outcome: 'applied' }),
    ]);
    expect(git.pushCalls.filter((p) => p.branch === branch)).toEqual([]);
  });

  // activity-data-model Phase 6: the restart closes the earlier run and keeps it; its start writes
  // the intake's documents again, so none are carried here.
  it('closes every earlier run before it starts again, carrying no document', async () => {
    const id = await startedCr(harness, 'Stranded, closed');
    strand(harness, id);
    const closer = getRestartCloser() as FakeRestartCloser;
    const asked = Date.now();

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status).toBe(202);
    expect(closer.closes).toEqual([
      { changeRequestId: id, before: expect.any(Date), keepPaths: [] },
    ]);
    expect(closer.closes[0]?.before.getTime()).toBeGreaterThanOrEqual(asked);
  });

  it('deletes one instead: its old run terminated, since no worker would act on a cancel', async () => {
    const id = await startedCr(harness, 'Stranded, deleted');
    strand(harness, id);

    const res = await request(harness.app).delete(`/api/change-requests/${id}`).set(auth);
    expect(res.status).toBe(204);

    expect(harness.store.terminatedWorkflows?.map((t) => t.workflowId)).toEqual([`cr-${id}`]);
    expect(harness.store.cancelledWorkflows.has(`cr-${id}`)).toBe(false);
    expect(harness.store.changeRequests.has(id)).toBe(false);
  });

  // A running or parked one: its run terminated, generation 1 from its first step.
  // (The fake engine runs no workflow: the state a started run would have written is set here.)
  it.each([
    ['running', 'design'],
    ['parked', 'blocked'],
  ] as const)('a %s one: its run terminated, generation 1 started from its first step', async (_kind, status) => {
    const id = await startedCr(harness, 'Runs here');
    setProjectedControlFixture(harness.store, id, { status });
    const runId = harness.store.workflowRuns?.get(`cr-${id}`)?.runId;

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.workflowId).toBe(`cr-${id}`);
    expect(harness.store.terminatedWorkflows?.map((t) => [t.workflowId, t.runId])).toEqual([
      [`cr-${id}`, runId],
    ]);
    expect(harness.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
      status: 'running',
      generation: 1,
      restartOf: runId,
    });
    const projection = harness.store.crProjections.get(id);
    expect(projection).toMatchObject({ generation: 1 });
    expect(projection?.state.lifecycle).toEqual({ kind: 'active' });
    expect(projection?.state.park).toBeNull();
    expect(harness.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
      expect.objectContaining({ kind: 'redo', runId, result: 'done' }),
    ]);
  });

  it('a body naming another run than the current one: 409 RESTART_REFUSED, nothing terminated', async () => {
    const id = await startedCr(harness, 'Moved on');
    setProjectedControlFixture(harness.store, id, { status: 'design' });
    const res = await request(harness.app)
      .post(`/api/change-requests/${id}/restart`)
      .set(auth)
      .send({ expectedRunId: 'a-run-it-is-not-on' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'RESTART_REFUSED',
      message: expect.stringContaining('a-run-it-is-not-on'),
    });
    expect(harness.store.terminatedWorkflows ?? []).toEqual([]);
    expect(harness.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
      expect.objectContaining({ kind: 'redo', result: 'refused', refusal: 'STALE' }),
    ]);
  });

  it('a cancelled one: generation 1 from its first step, its kept worktree reused', async () => {
    const id = await startedCr(harness, 'Cancelled');
    setProjectedControlFixture(harness.store, id, { status: 'cancelled' });
    const run = harness.store.workflowRuns?.get(`cr-${id}`);
    if (run === undefined) throw new Error('expected a started run');
    run.status = 'cancelled';

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(harness.store.terminatedWorkflows ?? []).toEqual([]);
    expect(harness.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
      status: 'running',
      generation: 1,
      restartOf: run.runId,
    });
    expect(harness.store.crProjections.get(id)?.state.lifecycle).toEqual({ kind: 'active' });
  });

  describe('a change request that ended failed', () => {
    it('starts again from its first step in generation 1, nothing terminated, intake kept', async () => {
      const id = await startedCr(harness, 'Failed at plan review');
      const failedIn = fail(harness, id);

      const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body.workflowId).toBe(`cr-${id}`);

      expect(harness.store.terminatedWorkflows ?? []).toEqual([]);
      expect(harness.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
        status: 'running',
        generation: 1,
        restartOf: failedIn,
      });
      expect(harness.store.startedWorkflows.get(`cr-${id}`)?.input).toMatchObject({
        changeRequestId: id,
        generation: 1,
        restartOf: failedIn,
      });
      const projection = harness.store.crProjections.get(id);
      expect(projection).toMatchObject({ generation: 1, seq: 1 }); // the seed amended to the new run
      expect(projection?.state.lifecycle).toEqual({ kind: 'active' });
      const cr = harness.store.changeRequests.get(id);
      expect(cr?.status).not.toBe('failed');
      expect(cr?.completedAt).toBeNull();
      expect(
        [...harness.store.activityRecords.values()].some(
          (r) => r.changeRequestId === id && r.activityType === 'request_intake',
        ),
      ).toBe(true);
      expect(harness.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
        expect.objectContaining({
          kind: 'redo',
          cause: 'redo',
          runId: failedIn,
          result: 'done',
        }),
      ]);

      // Asked again on the run it failed in (the page still showing it): that run was already
      // restarted, so the answer is that restart, and nothing starts again.
      const again = await request(harness.app)
        .post(`/api/change-requests/${id}/restart`)
        .set(auth)
        .send({ expectedRunId: failedIn });
      expect(again.status, JSON.stringify(again.body)).toBe(202);
      expect(harness.store.terminatedWorkflows ?? []).toEqual([]);
      expect(harness.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({ generation: 1 });
      expect(harness.audit.ofType('cr.recovery_requested').map((e) => e.payload.result)).toEqual([
        'done',
        'reused',
      ]);
    });

    it('409 RESTART_REFUSED once its worktree is gone, and nothing moves', async () => {
      const id = await startedCr(harness, 'Failed long ago');
      fail(harness, id);
      harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, id));

      const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({
        code: 'RESTART_REFUSED',
        message: expect.stringContaining('worktree is gone'),
      });
      expect(harness.store.crProjections.get(id)?.state.lifecycle.kind).toBe('terminal');
      expect(harness.store.workflowRuns?.get(`cr-${id}`)?.status).toBe('failed');
      expect(harness.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
        expect.objectContaining({
          kind: 'redo',
          result: 'refused',
          refusal: 'NO_WORKTREE',
        }),
      ]);
    });

    it('409 RESTART_REFUSED for one that completed', async () => {
      const id = await startedCr(harness, 'Done');
      setProjectedControlFixture(harness.store, id, { status: 'completed' });
      const run = harness.store.workflowRuns?.get(`cr-${id}`);
      if (run !== undefined) run.status = 'completed';

      const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain('It is completed');
      expect(harness.store.workflowRuns?.get(`cr-${id}`)?.status).toBe('completed');
      expect(harness.store.crProjections.get(id)?.state.lifecycle.kind).toBe('terminal');
    });
  });
});

async function runsOf(id: string) {
  return (await getRunHistory().runs(id)).map((run) => ({
    number: run.number,
    reason: run.reason,
    redoRequestId: run.redoRequestId,
    ended: run.endReason,
  }));
}

// Run history (_plans/activity-data-model.md 3.1): a stranded reset only ends the current run; the
// draft's next start opens exactly one new one. A restart from the first step opens the next run
// by its redo request, once however often it is asked.
describe('restart and the run history', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a stranded reset ends the current run and opens none; it is a draft with no current run', async () => {
    const id = await startedCr(harness, 'Stranded, reset only');
    strand(harness, id);
    await resetStrandedChangeRequest(id, 'tester');

    expect(await runsOf(id)).toEqual([
      { number: 1, reason: 'start', redoRequestId: null, ended: 'stranded_reset' },
    ]);
    expect(await getRunHistory().currentRun(id)).toBeNull();
    expect(harness.store.changeRequests.get(id)?.startedBy).toBeNull();
  });

  it('a stranded reset followed by a start gives exactly one new run, passed to the workflow', async () => {
    const id = await startedCr(harness, 'Stranded, restarted');
    strand(harness, id);

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    expect(await runsOf(id)).toEqual([
      { number: 1, reason: 'start', redoRequestId: null, ended: 'stranded_reset' },
      { number: 2, reason: 'restart', redoRequestId: null, ended: null },
    ]);
    expect((await getRunHistory().currentRun(id))?.number).toBe(2);
    expect(harness.store.startedWorkflows.get(`cr-${id}`)?.input).toMatchObject({ run: 2 });
  });

  it('a restart from the first step opens run 2 for its redo request, once however often asked', async () => {
    const id = await startedCr(harness, 'Failed, restarted twice');
    const failedIn = fail(harness, id);

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const [redo] = await getRedoRequests().list(id);
    expect(await runsOf(id)).toEqual([
      { number: 1, reason: 'start', redoRequestId: null, ended: 'restarted' },
      { number: 2, reason: 'restart', redoRequestId: redo?.id, ended: null },
    ]);
    expect(harness.store.startedWorkflows.get(`cr-${id}`)?.input).toMatchObject({
      run: 2,
      generation: 1,
    });

    const again = await request(harness.app)
      .post(`/api/change-requests/${id}/restart`)
      .set(auth)
      .send({ expectedRunId: failedIn });
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    expect((await runsOf(id)).map((run) => run.number)).toEqual([1, 2]);
  });
});
