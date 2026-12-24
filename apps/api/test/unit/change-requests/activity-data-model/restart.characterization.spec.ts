// Suite: unit (vitest project `default`, no Docker; the in-memory port fakes behind the routes).
// CHARACTERIZATION for _plans/activity-data-model.md, step 0.2, INVERTED by Phase 6 ("A restart
// keeps every earlier run"): it pinned what a restart deleted; it now pins that a restart closes
// the earlier runs and keeps them. The close itself, on Postgres, is pinned by the api e2e spec
// test/e2e/change-requests/restart-deletes.characterization.e2e.spec.ts.
//
// Now:
//   - Restart (redo from the first step) and the stranded restart both call `closeEarlierRuns`
//     (core/pipeline/redo/close-earlier-runs.ts): the earlier runs' open conversations are closed
//     first, the closer closes what was made before the restart's moment, the intake's documents
//     carried only when the restart carried them (`keepPaths`; a stranded restart carries none),
//     and every earlier run conversation's workspace is released;
//   - the stranded restart then resets the row to a draft (`resetStrandedToDraft`), which closes
//     too: every record is kept, the phases superseded, the pending tickets cancelled.
//
// Held elsewhere and part of this characterization: redo-from.spec.ts ("closes every earlier run
// once it started over…", "a redo from a later step closes no run"),
// test/integration/restart-stranded.int.spec.ts, restart-closer.prisma.e2e.spec.ts.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getConversations } from '../../../../src/agent-execution/core/ports/Conversations.port.js';
import { registerConversationWorkspaces } from '../../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { requirementsPathRel } from '../../../../src/change-requests/core/deliverables/layout.js';
import { currentRunRecordsOf } from '../../../../src/change-requests/core/domain/run-history-scope.js';
import { closeEarlierRuns } from '../../../../src/change-requests/core/pipeline/redo/close-earlier-runs.js';
import type { FakeRestartCloser } from '../../../../src/change-requests/core/ports/__fakes__/FakeRestartCloser.js';
import { getChangeRequestService } from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrStore } from '../../../../src/change-requests/core/ports/CrStore.port.js';
import { getPhaseService } from '../../../../src/change-requests/core/ports/PhaseService.port.js';
import { getRestartCloser } from '../../../../src/change-requests/core/ports/RestartCloser.port.js';
import { worktreeKey } from '../../../../src/shared/core/ports/__fakes__/store.js';
import { setProjectedControlFixture } from '../../../_helpers/cr-state-controls.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../../integration/_setup.js';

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

// A run's facts on it: a design record, a phase and a pending ticket on that record.
async function aRunOn(harness: TestHarness, id: string): Promise<void> {
  const intake = [...harness.store.activityRecords.values()].find((r) => r.changeRequestId === id);
  const cr = harness.store.changeRequests.get(id);
  if (intake === undefined || cr === undefined) throw new Error('expected a started CR');
  harness.store.activityRecords.set('old-design', {
    ...intake,
    id: 'old-design',
    activityType: 'solution_architect',
  });
  await getPhaseService().create({ changeRequestId: id, phaseNumber: 1, phaseName: 'One' });
  harness.store.interactiveTickets.set('old-ticket', {
    id: 'old-ticket',
    changeRequestId: id,
    phaseId: null,
    activityType: 'solution_architect',
    activityRecordId: 'old-design',
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    repositoryId: cr.repositoryId,
    worktreePath: '/fake/wt',
    branch: cr.featureBranchName ?? 'feature/x',
    stepKey: 'default-cr-1--solution_architect/cycle-1',
    promptSeed: null,
    priorComments: [],
    assigneeUserId: null,
    correlationId: 'corr-old',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  });
}

// A CR started on an older workflow version: no state record, its base recorded.
function strand(harness: TestHarness, id: string): void {
  harness.store.crProjections.delete(id);
  const cr = harness.store.changeRequests.get(id);
  const base = cr && harness.store.worktrees.get(worktreeKey(cr.repositoryId, id))?.originBase;
  if (cr === undefined || base === undefined) throw new Error('expected a started CR');
  harness.store.changeRequests.set(id, { ...cr, baseSha: base });
}

describe('characterization (activity-data-model 0.2, inverted by Phase 6): a restart closes the earlier runs and keeps them', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  // INVERTED BY activity-data-model Phase 6
  it('closeEarlierRuns: closes the open run conversations, closes the rest with the intake documents carried, releases every earlier run conversation’s workspace', async () => {
    const id = await startedCr(harness, 'Close, intake carried');
    const cr = await getChangeRequestService().findById(id);
    if (cr === null) throw new Error('expected the CR');
    const closer = getRestartCloser() as FakeRestartCloser;
    closer.open.set(id, ['run-open']);
    closer.conversationIds = ['run-open', 'run-closed-earlier'];
    const closed = vi.spyOn(getConversations(), 'close').mockResolvedValue();
    const released: string[] = [];
    registerConversationWorkspaces({
      mount: () => Promise.reject(new Error('no mount in this spec')),
      release: (conversationId: string) => {
        released.push(conversationId);
        return Promise.resolve();
      },
      sweep: () => Promise.resolve(0),
    });
    const before = new Date();

    await closeEarlierRuns(cr, before, { keepIntakeDocuments: true });

    expect(closed).toHaveBeenCalledWith('run-open', null);
    expect(closer.closes).toHaveLength(1);
    expect(closer.closes[0]).toMatchObject({ changeRequestId: id, before });
    expect(closer.closes[0]?.keepPaths).toContain(requirementsPathRel(cr.crNumber, cr.slug));
    expect(released).toEqual(['run-open', 'run-closed-earlier']);
  });

  // INVERTED BY activity-data-model Phase 6
  it('closeEarlierRuns for a stranded restart carries no document', async () => {
    const id = await startedCr(harness, 'Close, nothing carried');
    const cr = await getChangeRequestService().findById(id);
    if (cr === null) throw new Error('expected the CR');
    const before = new Date();

    await closeEarlierRuns(cr, before, { keepIntakeDocuments: false });

    expect((getRestartCloser() as FakeRestartCloser).closes).toEqual([
      { changeRequestId: id, before, keepPaths: [] },
    ]);
  });

  // INVERTED BY activity-data-model Phase 6
  it('a stranded restart keeps the run’s records, phases and tickets: the phases superseded, the pending ticket cancelled', async () => {
    const id = await startedCr(harness, 'Stranded with a run');
    await aRunOn(harness, id);
    const ranIn = (await getCrStore().read(id))?.view.currentRunId ?? null;
    const design = harness.store.activityRecords.get('old-design');
    if (ranIn === null || design === undefined) throw new Error('expected a run and its design');
    harness.store.activityRecords.set('old-design', { ...design, runId: ranIn });
    strand(harness, id);
    expect(await getPhaseService().findByCrId(id)).toHaveLength(1);

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    const records = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === id,
    );
    expect(records.map((r) => r.activityType)).toContain('solution_architect');
    expect(harness.store.activityRecords.has('old-design')).toBe(true);
    const view = (await getCrStore().read(id))?.view;
    expect(view?.currentRunId).not.toBe(ranIn);
    expect(view?.runs?.find((run) => run.id === ranIn)?.endedAt).toEqual(expect.any(String));
    expect((await currentRunRecordsOf(id)).map((r) => r.activityType)).toEqual(['request_intake']);
    const phases = [...harness.store.implementationPhases.values()].filter(
      (p) => p.changeRequestId === id,
    );
    expect(phases).toHaveLength(1);
    expect(phases.every((p) => harness.store.supersededPhases.has(p.id))).toBe(true);
    expect(await getPhaseService().findByCrId(id)).toEqual([]);
    expect(harness.store.interactiveTickets.get('old-ticket')?.status).toBe('cancelled');
    expect((getRestartCloser() as FakeRestartCloser).closes).toEqual([
      { changeRequestId: id, before: expect.any(Date), keepPaths: [] },
    ]);
  });

  // INVERTED BY activity-data-model Phase 6
  it('Restart of a running one closes everything before its redo request, carrying the intake documents', async () => {
    const id = await startedCr(harness, 'Running, restarted');
    setProjectedControlFixture(harness.store, id, { status: 'design' });
    const cr = harness.store.changeRequests.get(id);
    if (cr === undefined) throw new Error('expected the CR');

    const res = await request(harness.app).post(`/api/change-requests/${id}/restart`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    const closes = (getRestartCloser() as FakeRestartCloser).closes;
    expect(closes).toHaveLength(1);
    expect(closes[0]?.changeRequestId).toBe(id);
    expect(closes[0]?.keepPaths).toContain(requirementsPathRel(cr.crNumber, cr.slug));
  });
});
