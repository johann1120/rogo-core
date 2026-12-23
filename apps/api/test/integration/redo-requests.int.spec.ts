import {
  installProjectedInputUpdates,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
// Redo a finished step — the api's side (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a "A redo request"): the preview, its token and the run it would replace, PREVIEW_CHANGED with
// the new preview, the request written and the next run started at its step (the one redo,
// `CrRecovery.redoFrom`, _plans/one-redo-always-available.md), and the preview refusing exactly
// what the redo refuses (plan 3.2).

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { getBaseConflicts } from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { currentRunId, finishStepsBefore } from '../_helpers/redo.js';
import type { TestRedoRequests } from '../_helpers/store-records.js';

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

  setProjectedControlFixture(harness.store, id, { status: 'plan_review' });
  finishStepsBefore(harness.store, id);
  return id;
}

// The checkpoint ended `outcome`, as the workflow's terminal step leaves it.
function endedAs(
  harness: TestHarness,
  id: string,
  outcome: 'completed' | 'failed' | 'cancelled',
): void {
  const projection = harness.store.crProjections.get(id);
  if (projection === undefined) throw new Error('no checkpoint');
  projection.state.lifecycle = {
    kind: 'terminal',
    outcome,
    at: new Date(0).toISOString(),
    evidenceRefs: [],
    retiredParkRef: null,
  };
  projection.state.park = null;
}

function requests(): TestRedoRequests {
  return getRedoRequests() as TestRedoRequests;
}

describe('redo requests (stage 4, 9a)', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('the preview names what the redo replaces and carries a token', async () => {
    const id = await startedCr(harness);
    const res = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      target: { scope: 'cr', stepIndex: 2, phaseId: null, label: 'Solution Architect' },
      branch: { base: { branch: expect.any(String) } },
    });
    expect(res.body.data.runsAgain[0]).toEqual({ label: 'Solution Architect', phases: [] });
    expect(res.body.data.previewToken).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.data.runId).toBe(currentRunId(harness.store, id));
  });

  it('writes the request with the preview, who asked and the instructions, then starts the next run at its step', async () => {
    const id = await startedCr(harness);
    const preview = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);
    const res = await request(harness.app).post(`/api/change-requests/${id}/redo`).set(auth).send({
      activityType: 'solution_architect',
      instructions: '  Name the failure modes.  ',
      updateBase: true,
      previewToken: preview.body.data.previewToken,
      expectedRunId: preview.body.data.runId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data).toMatchObject({ stepIndex: 2, requestNumber: 1 });
    expect(harness.store.sentSignals).toEqual([]);
    expect(harness.store.sentUpdates).toEqual([]);
    expect(harness.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
      status: 'running',
      generation: 1,
      restartOf: preview.body.data.runId,
    });
    expect(harness.store.crProjections.get(id)?.state.position.crStepKey).toBe('cr/default-cr-2');
    const [row] = await requests().list(id);
    expect(row).toMatchObject({
      number: 1,
      stepIndex: 2,
      phaseId: null,
      stepKey: 'default-cr-2--',
      label: 'Solution Architect',
      instructions: 'Name the failure modes.',
      updateBase: true,
      requestedBy: 'tester',
      outcome: 'applied',
    });
    // What it replaces is read as the redo files it, after the run was terminated: the preview the
    // person confirmed was compared before anything was done.
    expect(row?.replaces).toMatchObject({
      target: { scope: 'cr', stepIndex: 2, label: 'Solution Architect' },
    });
  });

  // A redo while a round waits on a person (formerly redo-race / redo-while-parked e2e): the old
  // run is terminated and the waiting ticket cancelled before anything is prepared, so the
  // redone gate asks again on a ticket of its own. Another change request's ticket is not touched.
  it('cancels the ticket the old run waited on, and only this change request’s', async () => {
    const id = await startedCr(harness);
    const pendingTicket = (ticketId: string, changeRequestId: string): InteractiveTicketRow => ({
      id: ticketId,
      changeRequestId,
      phaseId: null,
      activityType: 'design_review_l1',
      activityRecordId: `record-${ticketId}`,
      kind: 'human',
      status: 'pending',
      outcome: null,
      comments: null,
      crNumber: 1,
      crSlug: 'redo-me',
      repositoryId: TEST_IDS.repositoryId,
      worktreePath: '/data/rogo/worktrees/cr-1',
      branch: 'cr-redo-me',
      promptSeed: null,
      priorComments: [],
      stepKey: 'default-cr-3/cycle-1',
      assigneeUserId: null,
      correlationId: 'corr-redo',
      createdAt: new Date(),
      resolvedAt: null,
      resolvedByUserId: null,
    });
    const waiting = pendingTicket('ticket-waiting', id);
    const elsewhere = pendingTicket('ticket-elsewhere', '00000000-0000-4000-8000-00000000e1e1');
    harness.store.interactiveTickets.set(waiting.id, waiting);
    harness.store.interactiveTickets.set(elsewhere.id, elsewhere);

    const preview = await request(harness.app)
      .get(`/api/change-requests/${id}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);
    const res = await request(harness.app).post(`/api/change-requests/${id}/redo`).set(auth).send({
      activityType: 'solution_architect',
      previewToken: preview.body.data.previewToken,
      expectedRunId: preview.body.data.runId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    expect(harness.store.interactiveTickets.get(waiting.id)).toMatchObject({
      status: 'cancelled',
      comments: `superseded by redo: run ${preview.body.data.runId as string} restarted`,
    });
    expect(harness.store.interactiveTickets.get(waiting.id)?.resolvedAt).toBeInstanceOf(Date);
    expect(
      [...harness.store.interactiveTickets.values()].filter(
        (t) => t.changeRequestId === id && t.status === 'pending',
      ),
    ).toEqual([]);
    expect(harness.store.interactiveTickets.get(elsewhere.id)?.status).toBe('pending');
    // The old run was ended before the request was filed and the next run started.
    expect(harness.store.terminatedWorkflows?.length ?? 0).toBeGreaterThan(0);
    const [row] = await requests().list(id);
    expect(row?.outcome).toBe('applied');
  });

  it('the redo’s refusals hold for the preview too', async () => {
    const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'a draft',
      requirements: 'r',
    });
    const res = await request(harness.app)
      .get(`/api/change-requests/${created.body.data.id as string}/redo/preview`)
      .query({ activityType: 'solution_architect' })
      .set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CR_NOT_CONTROLLABLE');
  });

  // merge-conflict-with-main 1.8: a redo replaces the merge conflict the CR is parked on, whatever
  // found it; the redone run checks again.
  it('filing a redo supersedes the open merge conflict', async () => {
    const id = await startedCr(harness);
    const opened = await getBaseConflicts().open(
      {
        changeRequestId: id,
        source: 'check',
        redoRequestId: null,
        activityType: 'cr_reviewer',
        targetBranch: 'develop',
        targetSha: 't'.repeat(40),
        oursSha: 'o'.repeat(40),
        commits: [],
        commitsTotal: 1,
        files: ['src/picker.ts'],
      },
      [],
      'rec-1',
    );

    const res = await request(harness.app)
      .post(`/api/change-requests/${id}/redo`)
      .set(auth)
      .send({
        activityType: 'solution_architect',
        updateBase: true,
        expectedRunId: currentRunId(harness.store, id),
      });

    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(await getBaseConflicts().current(id)).toBeNull();
    expect((await getBaseConflicts().get(opened.id))?.status).toBe('superseded');
  });

  // Plan 3.2: the preview answers the redo's refusals, so it is never shown for a redo that would
  // be refused, and a step it refuses the redo refuses with the same code.
  describe('the preview and the redo agree', () => {
    interface Case {
      name: string;
      // Moves the started change request into the case.
      given?: (id: string) => void;
      activityType: string;
      phaseId?: string;
      // The refusal both answer; null: both go ahead.
      refused: string | null;
    }
    const CASES: readonly Case[] = [
      { name: 'a step before the one it is on', activityType: 'solution_architect', refused: null },
      { name: 'the step it is on (a reviewer)', activityType: 'plan_review_l1', refused: null },
      {
        name: 'a step it has not reached',
        activityType: 'local_verification',
        refused: 'PREDECESSOR_NOT_FINISHED',
      },
      {
        name: 'an activity no step runs',
        activityType: 'no_such_activity',
        refused: 'NO_SUCH_STEP',
      },
      {
        name: 'a phase it does not have',
        activityType: 'developer',
        phaseId: 'no-such-phase',
        refused: 'NO_SUCH_STEP',
      },
      {
        name: 'no frozen definition',
        given: (id) => {
          harness.store.crDefinitions.delete(id);
        },
        activityType: 'solution_architect',
        refused: 'NO_DEFINITION',
      },
      {
        name: 'its worktree gone',
        given: (id) => {
          harness.store.worktrees.delete(worktreeKey(TEST_IDS.repositoryId, id));
        },
        activityType: 'solution_architect',
        refused: 'NO_WORKTREE',
      },
      {
        name: 'completed',
        given: (id) => {
          endedAs(harness, id, 'completed');
        },
        activityType: 'solution_architect',
        refused: 'COMPLETED',
      },
      {
        name: 'failed',
        given: (id) => {
          endedAs(harness, id, 'failed');
        },
        activityType: 'solution_architect',
        refused: null,
      },
      {
        name: 'cancelled',
        given: (id) => {
          endedAs(harness, id, 'cancelled');
        },
        activityType: 'solution_architect',
        refused: null,
      },
    ];

    for (const { name, given, activityType, phaseId, refused } of CASES) {
      it(`${name}: ${refused ?? 'both go ahead'}`, async () => {
        const id = await startedCr(harness);
        given?.(id);
        const runId = currentRunId(harness.store, id);
        const step = { activityType, ...(phaseId !== undefined && { phaseId }) };
        const preview = await request(harness.app)
          .get(`/api/change-requests/${id}/redo/preview`)
          .query(step)
          .set(auth);
        const redo = await request(harness.app)
          .post(`/api/change-requests/${id}/redo`)
          .set(auth)
          .send({ ...step, expectedRunId: runId });
        if (refused === null) {
          expect(preview.status, JSON.stringify(preview.body)).toBe(200);
          expect(preview.body.data.runId).toBe(runId);
          expect(redo.status, JSON.stringify(redo.body)).toBe(202);
          return;
        }
        expect(preview.status, JSON.stringify(preview.body)).toBe(409);
        expect(redo.status, JSON.stringify(redo.body)).toBe(409);
        expect(preview.body.error.code).toBe('CR_NOT_CONTROLLABLE');
        expect(redo.body.error.code).toBe('CR_NOT_CONTROLLABLE');
        expect(preview.body.error.message).toContain(`: ${refused}: `);
        expect(redo.body.error.message).toContain(`: ${refused}: `);
        expect(harness.store.workflowRuns?.get(`cr-${id}`)?.runId).toBe(runId);
      });
    }
  });
});
