import { installProjectedScenario as installStoredCrFixture } from '../_helpers/cr-state-controls.js';
// Every step the CR page offers "Redo from here" on (_plans/one-redo-always-available.md, Phase
// 4): `GET …/redo/steps` lists the frozen pipeline's steps in run order — the CR steps, each
// phase's steps after the phases step — each with the activity the preview and the redo take,
// its state key and `redoFrom`'s refusal now; and the run a redo would replace. Through the
// routes, over the harness's fakes.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';

import { currentRunId, makeRedoable } from '../_helpers/redo.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

interface Step {
  stepKey: string;
  activityType: string;
  phaseId: string | null;
  stepIndex: number;
  label: string;
  refusal: { code: string; says: string } | null;
}

async function createdCr(harness: TestHarness): Promise<string> {
  const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'redo me',
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  return created.body.data.id as string;
}

// A started change request on `status`, with a run, a worktree head and the steps before the one
// it is on finished; `phases` implementation phases recorded.
async function startedCr(
  harness: TestHarness,
  status: string,
  phases: { id: string; number: number; status: string }[] = [],
): Promise<string> {
  const id = await createdCr(harness);
  const started = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
  expect(started.status).toBe(202);
  const cr = harness.store.changeRequests.get(id);
  if (cr) harness.store.changeRequests.set(id, { ...cr, status });
  for (const phase of phases) {
    harness.store.implementationPhases.set(phase.id, {
      id: phase.id,
      changeRequestId: id,
      phaseNumber: phase.number,
      phaseName: `P${String(phase.number)}`,
      status: phase.status as 'pending',
      description: null,
      commitSha: null,
    });
  }
  installStoredCrFixture(harness.store, id);
  await makeRedoable(harness.store, id);
  return id;
}

// What a change request started on an older workflow version looks like here
// (`restart-stranded.int.spec.ts`): no state record, the base its branch was cut from recorded.
function strand(harness: TestHarness, id: string): void {
  harness.store.crProjections.delete(id);
  const cr = harness.store.changeRequests.get(id);
  const base = cr && harness.store.worktrees.get(worktreeKey(cr.repositoryId, id))?.originBase;
  if (cr === undefined || base === undefined) throw new Error('expected a started CR');
  harness.store.changeRequests.set(id, { ...cr, baseSha: base });
  harness.store.shaTrees.set(base, new Map());
}

async function stepsOf(harness: TestHarness, id: string) {
  const res = await request(harness.app).get(`/api/change-requests/${id}/redo/steps`).set(auth);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as {
    runId: string | null;
    restart: { refusal: { code: string; says: string } | null };
    steps: Step[];
  };
}

describe('GET /api/change-requests/:id/redo/steps (one redo, always available — Phase 4)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('lists every CR step in order, with the run a redo would replace and each refusal', async () => {
    const id = await startedCr(harness, 'plan_review');

    const view = await stepsOf(harness, id);

    expect(view.runId).toBe(currentRunId(harness.store, id));
    // Restart is a redo from the first step: not refused.
    expect(view.restart).toEqual({ refusal: null });
    const crSteps = view.steps.filter((s) => s.phaseId === null);
    expect(crSteps.map((s) => s.stepIndex)).toEqual(
      crSteps.map((s) => s.stepIndex).toSorted((a, b) => a - b),
    );
    expect(crSteps.every((s) => /^cr\/[^/]+$/.test(s.stepKey))).toBe(true);
    // The first step and every step up to the plan review it is on can be redone from.
    const planReview = crSteps.findIndex((s) => s.activityType === 'plan_review_l1');
    expect(planReview).toBeGreaterThan(0);
    expect(crSteps.slice(0, planReview + 1).map((s) => s.refusal)).toEqual(
      crSteps.slice(0, planReview + 1).map(() => null),
    );
    // Each step's activity is what the preview takes, and lands on that very step: a gate is
    // named by an activity that resolves to it, never by its producer's own step.
    expect(new Set(crSteps.map((s) => s.activityType)).size).toBe(crSteps.length);
    for (const step of crSteps.slice(0, planReview + 1)) {
      const preview = await request(harness.app)
        .get(`/api/change-requests/${id}/redo/preview`)
        .query({ activityType: step.activityType })
        .set(auth);
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(preview.body.data.target.stepIndex).toBe(step.stepIndex);
      expect(preview.body.data.runId).toBe(view.runId);
    }
    // The phases step is the whole implementation; a step after the one it is on is refused.
    const implementation = crSteps.find((s) => s.activityType === 'implementation');
    expect(implementation?.refusal?.code).toBe('PREDECESSOR_NOT_FINISHED');
    expect(crSteps.at(-1)?.refusal?.code).toBe('PREDECESSOR_NOT_FINISHED');
  });

  it('lists each phase’s steps after the phases step, keyed by the phase', async () => {
    const id = await startedCr(harness, 'implementation', [
      { id: 'phase-a', number: 1, status: 'in_progress' },
      { id: 'phase-b', number: 2, status: 'pending' },
    ]);

    const { steps } = await stepsOf(harness, id);

    const phasesAt = steps.findIndex((s) => s.activityType === 'implementation');
    const after = steps.slice(phasesAt + 1);
    const phaseA = after.filter((s) => s.phaseId === 'phase-a');
    const phaseB = after.filter((s) => s.phaseId === 'phase-b');
    expect(phaseA.length).toBeGreaterThan(0);
    expect(phaseB).toHaveLength(phaseA.length);
    const lastOfA = phaseA.at(-1);
    const firstOfB = phaseB[0];
    if (lastOfA === undefined || firstOfB === undefined) throw new Error('no phase steps');
    expect(after.indexOf(lastOfA)).toBeLessThan(after.indexOf(firstOfB));
    expect(phaseA.every((s) => s.stepKey.startsWith('phase:phase-a/'))).toBe(true);
    expect(phaseA[0]?.label).toMatch(/^Phase 1: /);
    // The phase it is on can be redone from its first step; a later phase not reached cannot.
    expect(phaseA[0]?.refusal).toBeNull();
    expect(phaseB.at(-1)?.refusal?.code).toBe('PREDECESSOR_NOT_FINISHED');
  });

  it('no workflow run: no runId, and every step refused with that reason', async () => {
    const id = await startedCr(harness, 'plan_review');
    harness.store.workflowRuns?.delete(`cr-${id}`);

    const view = await stepsOf(harness, id);

    expect(view.runId).toBeNull();
    expect(view.steps.length).toBeGreaterThan(0);
    expect(new Set(view.steps.map((s) => s.refusal?.code))).toEqual(new Set(['STALE']));
    expect(view.restart.refusal?.code).toBe('STALE');
  });

  it('a worktree gone: every step refused NO_WORKTREE, the run still named', async () => {
    const id = await startedCr(harness, 'plan_review');
    harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, id));

    const view = await stepsOf(harness, id);

    expect(view.runId).toBe(currentRunId(harness.store, id));
    const first = view.steps[0];
    expect(first?.refusal?.code).toBe('NO_WORKTREE');
  });

  it('a draft lists no step and names no run; an unknown change request is 404', async () => {
    const id = await createdCr(harness);
    expect(await stepsOf(harness, id)).toEqual({
      runId: null,
      restart: { refusal: { code: 'NOT_STARTED', says: 'A draft: no workflow was ever started.' } },
      steps: [],
    });

    const missing = await request(harness.app)
      .get('/api/change-requests/00000000-0000-4000-8000-000000000000/redo/steps')
      .set(auth);
    expect(missing.status).toBe(404);
  });

  // Stranded on an older workflow version: started, but no state record. No step is listed — the
  // one redo needs a state record — and Restart (`restartStrandedCr`) is not refused.
  it('a stranded change request lists no step, and its Restart is not refused', async () => {
    const id = await startedCr(harness, 'plan_review');
    strand(harness, id);

    expect(await stepsOf(harness, id)).toEqual({
      runId: null,
      restart: { refusal: null },
      steps: [],
    });
    const restarted = await request(harness.app)
      .post(`/api/change-requests/${id}/restart`)
      .set(auth);
    expect(restarted.status, JSON.stringify(restarted.body)).toBe(202);
  });

  it('a stranded change request its restart would refuse says why', async () => {
    const id = await startedCr(harness, 'plan_review');
    strand(harness, id);
    harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, id));

    const view = await stepsOf(harness, id);

    expect(view.steps).toEqual([]);
    expect(view.restart.refusal?.code).toBe('RESTART_REFUSED');
    expect(view.restart.refusal?.says).toContain('its worktree is missing');
  });

  it('no recorded definition: no step listed, Restart refused NO_DEFINITION', async () => {
    const id = await startedCr(harness, 'plan_review');
    harness.store.crDefinitions.delete(id);

    expect(await stepsOf(harness, id)).toEqual({
      runId: null,
      restart: {
        refusal: {
          code: 'NO_DEFINITION',
          says: 'It has no recorded definition to run again; nothing was done.',
        },
      },
      steps: [],
    });
  });
});
