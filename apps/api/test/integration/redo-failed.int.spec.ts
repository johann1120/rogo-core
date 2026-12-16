// A redo of a change request that ended failed (_plans/redo-failed-cr.md): no run to signal, so
// `POST /redo` restarts it from that CR step in its next generation's run (`redoFrom`,
// _plans/one-redo-always-available.md) — the redo request filed with what it was asked with, the
// steps before it kept, nothing signalled. Its refusals are the redo's.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { setProjectedControlFixture } from '../_helpers/cr-state-controls.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

async function failedCr(harness: TestHarness): Promise<{ id: string; failedIn: string }> {
  const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'Failed at plan review',
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const started = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
  expect(started.status).toBe(202);
  setProjectedControlFixture(harness.store, id, { status: 'failed' });
  const cr = harness.store.changeRequests.get(id);
  const run = harness.store.workflowRuns?.get(`cr-${id}`);
  if (cr === undefined || run === undefined) throw new Error('expected a started CR and run');
  harness.store.changeRequests.set(id, { ...cr, completedAt: new Date(0) });
  run.status = 'failed';
  return { id, failedIn: run.runId };
}

describe('redo of a failed change request', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('previews the redo as it would on a running one', async () => {
    const { id } = await failedCr(harness);
    const res = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.target).toMatchObject({ scope: 'cr', stepIndex: 2, phaseId: null });
  });

  it('restarts it from that step in generation 1: the request filed, nothing signalled', async () => {
    const { id, failedIn } = await failedCr(harness);
    const preview = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);

    const res = await request(harness.app).post(`/api/change-requests/${id}/redo`).set(auth).send({
      activityType: 'solution_architect',
      instructions: '  Name the failure modes.  ',
      previewToken: preview.body.data.previewToken,
      expectedRunId: preview.body.data.runId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data).toEqual({
      workflowId: `cr-${id}`,
      activityType: 'solution_architect',
      stepIndex: 2,
      requestNumber: 1,
    });

    expect(harness.store.sentUpdates).toEqual([]);
    expect(harness.store.sentSignals).toEqual([]);
    expect(harness.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
      status: 'running',
      generation: 1,
      restartOf: failedIn,
    });
    const projection = harness.store.crProjections.get(id);
    expect(projection).toMatchObject({ generation: 1, seq: 1 }); // the seed amended to the new run
    expect(projection?.state.lifecycle).toEqual({ kind: 'active' });
    expect(projection?.state.position.crStepKey).toBe('cr/default-cr-2');
    expect(harness.store.changeRequests.get(id)?.completedAt).toBeNull();

    const [row] = await getRedoRequests().list(id);
    expect(row).toMatchObject({
      number: 1,
      stepIndex: 2,
      phaseId: null,
      label: 'Solution Architect',
      instructions: 'Name the failure modes.',
      updateBase: false,
      requestedBy: 'tester',
    });
    expect(harness.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
      expect.objectContaining({ kind: 'redo', runId: failedIn, result: 'done' }),
    ]);
    expect(harness.audit.ofType('cr.redo_requested').map((e) => e.payload)).toEqual([
      expect.objectContaining({ redoNumber: 1, stepIndex: 2, label: 'Solution Architect' }),
    ]);
  });

  it('409 NO_SUCH_STEP for a step of a phase it does not have, and nothing moves', async () => {
    const { id, failedIn } = await failedCr(harness);
    const res = await request(harness.app)
      .post(`/api/change-requests/${id}/redo`)
      .set(auth)
      .send({ activityType: 'developer', phaseId: 'some-phase', expectedRunId: failedIn });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('NO_SUCH_STEP');
    expect(harness.store.workflowRuns?.get(`cr-${id}`)?.status).toBe('failed');
  });

  it('409 once its worktree is gone, and nothing moves', async () => {
    const { id, failedIn } = await failedCr(harness);
    harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, id));
    const res = await request(harness.app)
      .post(`/api/change-requests/${id}/redo`)
      .set(auth)
      .send({ activityType: 'solution_architect', expectedRunId: failedIn });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('worktree is gone');
    expect(harness.store.crProjections.get(id)?.state.lifecycle.kind).toBe('terminal');
    expect(harness.store.workflowRuns?.get(`cr-${id}`)?.status).toBe('failed');
    expect(await getRedoRequests().list(id)).toEqual([]);
  });
});
