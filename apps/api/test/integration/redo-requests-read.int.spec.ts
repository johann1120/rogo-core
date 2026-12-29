import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
} from '../_helpers/cr-state-controls.js';
// The change request's redo requests, as its page's activity history reads them
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "Screens"): newest first, who asked,
// the instructions, the preview the person confirmed, and what prepareRedo stamped — the reset,
// the update from main and a conflict's files.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { currentRunId, finishStepsBefore } from '../_helpers/redo.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

async function startedCr(harness: TestHarness): Promise<string> {
  const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'redo me',
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const started = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
  expect(started.status).toBe(202);
  const cr = harness.store.changeRequests.get(id);
  if (cr) harness.store.changeRequests.set(id, { ...cr, status: 'plan_review' });
  installStoredCrFixture(harness.store, id);
  finishStepsBefore(harness.store, id);
  harness.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
    status: 'plan_review',
    definitionHash: harness.store.crDefinitions.get(id)?.hash,
  });
  return id;
}

describe('GET /api/change-requests/:id/redo/requests (stage 4, 9a)', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
  });
  afterEach(async () => {
    await closeEditors();
    resetAllPorts();
  });

  it('lists the redo requests newest first, with the preview confirmed and what was prepared', async () => {
    const id = await startedCr(harness);
    // Each redo starts the next run at its step: the planner first, then the design before it.
    const preview = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'release_planner' })
      .set(auth);
    const first = await request(harness.app)
      .post(`/api/change-requests/${id}/redo`)
      .set(auth)
      .send({
        activityType: 'release_planner',
        instructions: 'Name the failure modes.',
        updateBase: true,
        previewToken: preview.body.data.previewToken,
        expectedRunId: preview.body.data.runId,
      });
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const second = await request(harness.app)
      .post(`/api/change-requests/${id}/redo`)
      .set(auth)
      .send({ activityType: 'solution_architect', expectedRunId: currentRunId(harness.store, id) });
    expect(second.status, JSON.stringify(second.body)).toBe(202);
    const rows = await getRedoRequests().list(id);
    const newest = rows.find((r) => r.number === 2);
    if (newest === undefined) throw new Error('no second request');
    // What prepareRedo stamped as the redo started its run (its head kept), with an update from
    // main that conflicted written over it.
    await getRedoRequests().stamp(newest.id, {
      resetTo: 'bbb2222',
      conflict: ['src/payments/money.ts'],
      outcome: 'update_conflicted',
    });

    const res = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/requests`)
      .set(auth);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.map((r: { number: number }) => r.number)).toEqual([2, 1]);
    expect(res.body.data[0]).toMatchObject({
      number: 2,
      label: 'Solution Architect',
      phaseId: null,
      instructions: null,
      updateBase: false,
      requestedBy: { kind: 'person', name: 'tester' },
      requestedAt: expect.any(String),
      headBefore: expect.any(String),
      resetTo: 'bbb2222',
      baseAfter: null,
      conflict: ['src/payments/money.ts'],
      appliedAt: expect.any(String),
      outcome: 'update_conflicted',
    });
    expect(res.body.data[1]).toMatchObject({
      number: 1,
      label: 'Planner',
      instructions: 'Name the failure modes.',
      updateBase: true,
      outcome: 'applied',
      replaces: { target: { scope: 'cr', label: 'Planner' } },
    });
    const editor = await editorOf(harness, 'tester');
    expect(await editor.ok('redo_history', { changeRequestId: id })).toMatchObject({
      requests: [
        { number: 2, outcome: 'update_conflicted', requestedBy: { kind: 'person', name: 'you' } },
        { number: 1, instructions: 'Name the failure modes.' },
      ],
    });
  });

  it('answers an empty list for a change request never redone, and 404 for none', async () => {
    const id = await startedCr(harness);
    const none = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/requests`)
      .set(auth);
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual([]);

    const missing = await request(harness.app)
      .get('/api/change-requests/00000000-0000-4000-8000-000000000999/redo/requests')
      .set(auth);
    expect(missing.status).toBe(404);
  });
});
