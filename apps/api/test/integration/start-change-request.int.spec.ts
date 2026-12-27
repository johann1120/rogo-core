import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { DISPATCH_STOP_AFTER } from '../../src/platform/core/domain/settings/dispatcher.js';
import { getSettings } from '../../src/platform/core/ports/Settings.port.js';
// `POST /api/change-requests/:id/start` — `startChangeRequest`, the one way a
// CR starts (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk
// 4c). A CR is made with its intake result (`/dev/change-requests`, the way
// intake makes one) and has no branch until it starts: start cuts it, writes
// the brief and the intake documents, freezes the definition — which begins
// at design — and starts the workflow.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { requirementsPathRel } from '../../src/change-requests/core/deliverables/index.js';
import { CARRIED_HEADING } from '../../src/change-requests/core/pipeline/carried-section.js';
import { startChangeRequest } from '../../src/change-requests/core/pipeline/start-change-request.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import { getRunHistory } from '../../src/change-requests/core/ports/RunHistory.port.js';
import { getScopeContextResolver } from '../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import { frozenValue } from '../../src/platform/core/domain/settings/frozen.js';
import { MAX_DOES_ENTRIES } from '../../src/platform/core/domain/settings/planning.js';
import { DETAILED_DESIGN_REVIEW_EVIDENCE } from '../../src/platform/core/domain/settings/review-and-ship.js';
import { ReadinessGuardedWorkflowEngine } from '../../src/platform/core/health/ReadinessGuardedWorkflowEngine.js';
import { invalidateSystemStatus } from '../../src/platform/core/health/report.js';
import {
  registerReadinessCheck,
  resetReadinessChecks,
} from '../../src/platform/core/ports/ReadinessCheck.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { SystemDownError } from '../../src/shared/core/domain/errors.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import {
  getWorkflowEngine,
  registerWorkflowEngine,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import type { Carried } from '../../src/work-tracking/core/domain/carried.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { materializeCrFixture } from '../_helpers/projected-cr-fixture.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const byText = (a: string, b: string): number => a.localeCompare(b);

const auth = { 'x-test-user': 'tester' };

async function createCr(harness: TestHarness, title: string): Promise<string> {
  const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title,
    requirements: 'r',
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

function recordedInput(harness: TestHarness, id: string) {
  const recorded = harness.store.startedWorkflows.get(`cr-${id}`);
  // Narrow: /start records a CR workflow input (not a request-intake one).
  if (recorded === undefined || !('definition' in recorded.input)) {
    throw new Error('expected a CrWorkflowInput to be recorded');
  }
  return recorded.input;
}

// What a start carries from one completed change request, with a note.
const carriedWith = (note: string): Carried => [
  {
    from: { kind: 'change_request', id: 'c9', displayNumber: 'CR-9', title: 'Record the start' },
    note,
    changeRequests: [
      {
        displayNumber: 'CR-9',
        repositoryName: 'Test Repository',
        title: 'Record the start',
        prUrl: 'https://github.com/o/r/pull/9',
        mergeSha: null,
        changed: [{ functionalAreaId: 'work-items', files: 2 }],
        sameRepository: true,
        documentsPath: '_rogo/change-requests/CR-9-record-the-start',
        brief: 'Record who started it.',
      },
    ],
  },
];

describe('POST /api/change-requests/:id/start', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  it('202 happy path — workflowId + correlationId, workflow started as cr-<id>', async () => {
    const id = await createCr(harness, 'Start me');
    const res = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(res.status).toBe(202);
    expect(res.body.workflowId).toBe(`cr-${id}`);
    expect(res.body.correlationId).toMatch(/^[0-9a-f-]+$/);

    // Nothing is stored on the row: the id is `workflowIdFor(id)`, and the
    // engine's record under exactly that id is the proof the start happened.
    expect(harness.store.startedWorkflows.size).toBe(1);
    const input = recordedInput(harness, id);
    expect(input.changeRequestId).toBe(id);
    // Phase 9b — resolved definitions are snapshotted into the input at start.
    expect(input.definition.id).toBe(TEST_IDS.crWorkflowDefId);
    expect(input.phaseDefinition.id).toBe(TEST_IDS.phaseWorkflowDefId);
  });

  it('starts at design: the definition it freezes has no intake step', async () => {
    const id = await createCr(harness, 'Arrives assessed');
    await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);

    const input = recordedInput(harness, id);
    expect(input.definition.steps[0]?.stepIndex).toBe(1);
    expect(input.definition.steps.some((step) => step.stepIndex === 0)).toBe(false);
  });

  it("cuts the draft's branch at start and writes the brief and the intake documents, committing none", async () => {
    const id = await createCr(harness, 'Cut at start');
    const draft = harness.store.changeRequests.get(id);
    expect(draft?.featureBranchName).toBeNull();
    expect(draft?.requirements).toBe('r');

    const res = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(res.status).toBe(202);

    const cr = harness.store.changeRequests.get(id);
    if (cr?.worktreePath == null) throw new Error('the CR has no worktree after start');
    const tree = harness.store.worktrees.get(worktreeKey(cr.repositoryId, cr.id));
    const files = tree?.files ?? new Map<string, string>();
    // Written into the worktree from the store, and none of it committed
    // (_plans/cr-lands-as-one-commit.md D5): the branch has no start commit.
    expect(files.get(requirementsPathRel(cr.crNumber, cr.slug))).toBe('r');
    expect(
      harness.store.producedDocuments.get(`${id}:${requirementsPathRel(cr.crNumber, cr.slug)}`)
        ?.content,
    ).toBe('r');
    expect([...(tree?.committedPaths ?? [])].filter((p) => p.startsWith('_rogo/'))).toEqual([]);
    expect(tree?.commits ?? []).toEqual([]);
    // The documents, through the artifact persister (which keeps every
    // produced document in the store, as the real one does).
    const assessment = [...harness.store.producedDocuments.keys()]
      .filter((key) => key.startsWith(`${id}:`))
      .map((key) => key.slice(id.length + 1))
      .filter((path) => path.includes('/assessment/'));
    expect(assessment.map((path) => path.split('/').at(-1) ?? '').toSorted(byText)).toEqual(
      [
        'areas.md',
        'constraints.md',
        'decisions.md',
        'facts.md',
        'open-questions.md',
        'requirements.md',
        'scope.md',
      ].toSorted(byText),
    );
    // The record names them and the branch head they were delivered on (no
    // commit of their own), as an intake inside the CR left it.
    const record = [...harness.store.activityRecords.values()].find(
      (r) => r.changeRequestId === id && r.activityType === 'request_intake',
    );
    expect(record?.outputData?.['documents']).toHaveLength(7);
    expect(record?.deliveredSha).toBe(tree?.headSha);
    expect(record?.status).toBe('success');
  });

  it('409 NO_INTAKE_RESULT for a draft made without an intake result', async () => {
    // Only the service makes one now: the create route is gone (chunk 4f).
    const draft = await getChangeRequestService().create(
      { repositoryId: TEST_IDS.repositoryId, title: 'No intake', requirements: 'r' },
      'tester',
    );

    const start = await request(harness.app)
      .post(`/api/change-requests/${draft.id}/start`)
      .set(auth);
    expect(start.status).toBe(409);
    expect(start.body.error.code).toBe('NO_INTAKE_RESULT');
    expect(harness.store.startedWorkflows.size).toBe(0);
  });

  // Intake runs outside the CR (chunk 4h): a draft with a branch and no
  // intake result has nothing inside it that could produce one.
  it('409 NO_INTAKE_RESULT for a draft with its branch and no intake result', async () => {
    const cr = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Branch, no intake',
      requirements: 'r',
    });

    const res = await request(harness.app).post(`/api/change-requests/${cr.id}/start`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_INTAKE_RESULT');
    expect(harness.store.startedWorkflows.size).toBe(0);
  });

  it('409 when the canonical state is active despite legacy draft status', async () => {
    const id = await createCr(harness, 'Already running');
    harness.store.crProjections.set(
      id,
      materializeCrFixture({ crId: id, status: 'design' }).projection,
    );

    const res = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CR_NOT_STARTABLE');
  });

  it('starts a canonical draft despite stale terminal compatibility status', async () => {
    const id = await createCr(harness, 'Canonical draft');
    const cr = harness.store.changeRequests.get(id);
    if (cr === undefined) throw new Error('missing fixture');
    harness.store.changeRequests.set(id, { ...cr, status: 'completed' });
    const res = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(res.status).toBe(202);
    expect(harness.store.startedWorkflows.size).toBe(1);
  });

  it('refuses a missing checkpoint before claiming or cutting a branch', async () => {
    const id = await createCr(harness, 'Missing checkpoint');
    harness.store.crProjections.delete(id);
    await expect(startChangeRequest(id, { by: person('tester') })).rejects.toThrow(
      'no durable state projection',
    );
    expect(harness.store.changeRequests.get(id)?.startedBy).toBeNull();
    expect(harness.store.changeRequests.get(id)?.featureBranchName).toBeNull();
    expect(harness.store.startedWorkflows.size).toBe(0);
  });

  it('refuses mismatched checkpoint identity before claiming', async () => {
    const id = await createCr(harness, 'Wrong checkpoint');
    const projection = harness.store.crProjections.get(id);
    if (projection === undefined) throw new Error('missing fixture');
    // The progress's identity is its state's own (one-cr-store 8.6): a state naming another CR.
    harness.store.crProjections.set(id, {
      ...projection,
      state: { ...projection.state, crId: '00000000-0000-4000-8000-00000000beef' },
    });
    await expect(startChangeRequest(id, { by: person('tester') })).rejects.toThrow('identity');
    expect(harness.store.changeRequests.get(id)?.startedBy).toBeNull();
    expect(harness.store.startedWorkflows.size).toBe(0);
  });

  it('409 ALREADY_STARTED on a second start: the claim refuses it (stage 4, 7a)', async () => {
    const id = await createCr(harness, 'Dupe');
    const first = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(first.status).toBe(202);
    expect(harness.store.changeRequests.get(id)?.startedBy).toBe(auth['x-test-user']);

    // Still a draft by status (the workflow moves it), but claimed.
    const cr = harness.store.changeRequests.get(id);
    if (cr) harness.store.changeRequests.set(id, { ...cr, status: 'draft' });

    const second = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ALREADY_STARTED');
  });

  it("reads Temporal's already-started as ALREADY_STARTED, and keeps the claim", async () => {
    const id = await createCr(harness, 'Dupe engine');
    const first = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(first.status).toBe(202);

    // The claim cleared by hand, so the engine's duplicate detection is what trips.
    const cr = harness.store.changeRequests.get(id);
    if (cr) harness.store.changeRequests.set(id, { ...cr, status: 'draft', startedBy: null });

    const second = await request(harness.app)
      .post(`/api/change-requests/${id}/start`)
      .set({ 'x-test-user': 'someone-else' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ALREADY_STARTED');
    // The workflow was asked for: the claim stays.
    expect(harness.store.changeRequests.get(id)?.startedBy).toBe('someone-else');
  });

  // ── claimed once (stage 4, 7a, "Start is claimed once") ──

  // The CR's worktree, and its brief as written there, as the store holds it and as committed
  // (never: _plans/cr-lands-as-one-commit.md D5).
  function branchOf(id: string) {
    const cr = harness.store.changeRequests.get(id);
    if (cr === undefined) throw new Error(`no CR ${id}`);
    const tree = harness.store.worktrees.get(worktreeKey(cr.repositoryId, cr.id));
    const path = requirementsPathRel(cr.crNumber, cr.slug);
    return {
      cr,
      tree,
      written: tree?.files.get(path),
      stored: harness.store.producedDocuments.get(`${id}:${path}`)?.content,
      revisions: [...harness.store.producedDocumentRevisions.values()].filter(
        (row) => row.changeRequestId === id && row.path === path,
      ).length,
      committed: tree?.committedContent.get(path),
    };
  }

  it('two starts at once: one 202, one 409 ALREADY_STARTED, one branch cut, and the winner keeps its worktree', async () => {
    const id = await createCr(harness, 'Raced');
    const cut = vi.spyOn(getChangeRequestService(), 'cutBranch');
    const [a, b] = await Promise.all([
      request(harness.app).post(`/api/change-requests/${id}/start`).set({ 'x-test-user': 'alice' }),
      request(harness.app).post(`/api/change-requests/${id}/start`).set({ 'x-test-user': 'bob' }),
    ]);
    expect([a.status, b.status].toSorted((x, y) => x - y)).toEqual([202, 409]);
    const [winner, loser] = a.status === 202 ? ['alice', b] : ['bob', a];
    expect(loser.body.error.code).toBe('ALREADY_STARTED');
    expect(cut).toHaveBeenCalledTimes(1);
    expect(harness.store.startedWorkflows.size).toBe(1);
    const { cr, tree, written, stored, committed } = branchOf(id);
    // Who started it is recorded.
    expect(cr.startedBy).toBe(winner);
    expect(cr.featureBranchName).not.toBeNull();
    expect(tree).toBeDefined();
    expect(written).toBe('r');
    expect(stored).toBe('r');
    expect(committed).toBeUndefined();
  });

  it('gives the claim back when it fails before the workflow, so a retry starts it', async () => {
    const id = await createCr(harness, 'Fails early');
    vi.spyOn(getScopeContextResolver(), 'resolve').mockRejectedValueOnce(
      new Error('the scope is away'),
    );
    const failed = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(failed.status).toBe(500);
    // The branch was cut, nothing started, and nobody holds it.
    expect(branchOf(id).cr).toMatchObject({ status: 'draft', startedBy: null });
    expect(branchOf(id).cr.featureBranchName).not.toBeNull();
    expect(harness.store.startedWorkflows.size).toBe(0);

    const retried = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(retried.status, JSON.stringify(retried.body)).toBe(202);
    expect(branchOf(id).cr.startedBy).toBe('tester');
    expect(harness.store.startedWorkflows.size).toBe(1);
  });

  it('a retry preserves its selected repository source in the store and workflow input', async () => {
    const id = await createCr(harness, 'Retried repository stop');
    await getSettings().set(
      DISPATCH_STOP_AFTER.key,
      { level: 'repository', id: TEST_IDS.repositoryId },
      'detailed_design',
      'operator',
    );
    vi.spyOn(getScopeContextResolver(), 'resolve').mockRejectedValueOnce(
      new Error('scope temporarily unavailable'),
    );
    const failed = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(failed.status).toBe(500);
    const selected = await getCrStore().read(id);
    const source = selected?.view.control?.stop.source;
    expect(source).toMatchObject({
      kind: 'repository_policy',
      repositoryId: TEST_IDS.repositoryId,
      setting: 'dispatcher.stopAfter',
    });
    const retried = await request(harness.app)
      .post(`/api/change-requests/${id}/start`)
      .set({ 'x-test-user': 'second-starter' });
    expect(retried.status, JSON.stringify(retried.body)).toBe(202);
    const stored = await getCrStore().read(id);
    expect(stored?.view.control?.stop.source).toEqual(source);
    expect(recordedInput(harness, id).stopSource).toEqual(source);
  });

  it('a manual claim retry changes its starter but preserves the original stop actor and timestamp', async () => {
    const id = await createCr(harness, 'Retried manual stop');
    const service = getChangeRequestService();
    const firstSource = {
      kind: 'person' as const,
      by: 'first-owner',
      selectedAt: '2026-11-12T10:00:00.000Z',
    };
    expect(await service.claimStart(id, 'first-starter', 'detailed_design', firstSource)).toBe(
      true,
    );
    const first = await getCrStore().read(id);
    await service.releaseStart(id, 'first-starter');
    expect(
      await service.claimStart(id, 'second-starter', 'detailed_design', {
        kind: 'person',
        by: 'second-owner',
        selectedAt: '2026-11-12T11:00:00.000Z',
      }),
    ).toBe(true);
    const retried = await getCrStore().read(id);
    expect(retried?.view.control?.stop.source).toEqual(firstSource);
    expect(retried?.version).toBe(first?.version);
    expect(harness.store.changeRequests.get(id)?.startedBy).toBe('second-starter');
  });

  it('a legacy selection receipt without source is retained as unknown on retry', async () => {
    const id = await createCr(harness, 'Legacy stop retry');
    const stored = await getCrStore().read(id);
    if (stored === null) throw new Error('missing fixture document');
    const legacy = await getCrStore().apply(
      id,
      {
        generation: stored.generation,
        version: stored.version,
        opId: `stop-set:${id}:g${String(stored.generation)}:detailed_design`,
      },
      { kind: 'stopSet', after: 'detailed_design' },
    );
    expect(
      await getChangeRequestService().claimStart(id, 'new-starter', 'detailed_design', {
        kind: 'person',
        by: 'new-owner',
        selectedAt: '2026-11-12T11:00:00.000Z',
      }),
    ).toBe(true);
    const retried = await getCrStore().read(id);
    expect(retried?.version).toBe(legacy.version);
    expect(retried?.view.control?.stop.source).toEqual({ kind: 'unknown' });
  });

  it('a changed stop selection gets a new receipt, even when a later retry returns to an earlier boundary', async () => {
    const id = await createCr(harness, 'Changed stop selection');
    const service = getChangeRequestService();
    for (const [after, selectedAt] of [
      ['detailed_design', '2026-11-12T10:00:00.000Z'],
      ['release_planner', '2026-11-12T11:00:00.000Z'],
      ['detailed_design', '2026-11-12T12:00:00.000Z'],
    ] as const) {
      expect(
        await service.claimStart(id, 'starter', after, { kind: 'person', by: 'owner', selectedAt }),
      ).toBe(true);
      const stored = await getCrStore().read(id);
      expect(stored?.view.control?.stop).toMatchObject({
        after,
        source: { kind: 'person', selectedAt },
      });
      await service.releaseStart(id, 'starter');
    }
  });

  it('gives the claim back when recording the definition fails', async () => {
    const id = await createCr(harness, 'Definition fails');
    vi.spyOn(getChangeRequestService(), 'recordDefinition').mockRejectedValueOnce(
      new Error('the database is away'),
    );
    expect(
      (await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth)).status,
    ).toBe(500);
    expect(branchOf(id).cr.startedBy).toBeNull();
    expect(
      (await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth)).status,
    ).toBe(202);
  });

  // Phase 5 (functional-area-hierarchy 1.13): "after the workflow was asked for" means Temporal
  // was asked — a refusal of the readiness guard in front of it gives the claim back (below).
  it('keeps the claim when it fails after the workflow was asked for', async () => {
    const id = await createCr(harness, 'Fails late');
    vi.spyOn(getCrChangeNotifier(), 'bump').mockRejectedValueOnce(new Error('redis is away'));
    const failed = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(failed.status).toBe(500);
    // It runs, though its status still reads draft: the claim stays.
    expect(harness.store.startedWorkflows.size).toBe(1);
    expect(branchOf(id).cr.startedBy).toBe('tester');
    const again = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_STARTED');
  });

  // Phase 5 (functional-area-hierarchy 1.13): the claim stranded here — the guard refused after
  // the start counted the workflow as asked for — and a claimed draft is started work that holds
  // every overlapping start. Now nothing started gives the claim back.
  it('gives the claim back when the system is down: the readiness guard refused before Temporal was asked', async () => {
    const id = await createCr(harness, 'System down');
    registerReadinessCheck({
      id: 'assignments.global',
      title: 'Every activity has a global assignment',
      blocking: true,
      run: () => Promise.resolve({ passed: false, detail: 'developer has no global assignment' }),
    });
    invalidateSystemStatus();
    registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));

    const down = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(down.status).toBe(503);
    expect(down.body.error.code).toBe('SYSTEM_DOWN');
    expect(branchOf(id).cr).toMatchObject({ status: 'draft', startedBy: null });
    expect(harness.store.startedWorkflows.size).toBe(0);

    // The check passes again: a retry takes the claim and starts it.
    resetReadinessChecks();
    invalidateSystemStatus();
    const retried = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(retried.status, JSON.stringify(retried.body)).toBe(202);
    expect(branchOf(id).cr.startedBy).toBe('tester');
  });

  it('writes what it carries into requirements.md and keeps it on the row', async () => {
    const id = await createCr(harness, 'Carries');
    const carried = carriedWith('Read what CR-9 changed');
    await startChangeRequest(id, { by: person('auth0|starter'), carried });
    const { cr, written, stored, committed } = branchOf(id);
    expect(cr.startedBy).toBe('auth0|starter');
    expect(cr.carried).toEqual(carried);
    expect(written).toBe(stored);
    expect(committed).toBeUndefined();
    expect(written?.startsWith('r\n\n')).toBe(true);
    expect(written).toContain(CARRIED_HEADING);
    expect(written).toContain('- From CR-9: Read what CR-9 changed');
    expect(written).toContain('Its PR: https://github.com/o/r/pull/9');
  });

  it('writes it again on a retry after the branch was cut, never a commit, and the same carried reads the same', async () => {
    const id = await createCr(harness, 'Retried');
    vi.spyOn(getScopeContextResolver(), 'resolve').mockRejectedValueOnce(
      new Error('the scope is away'),
    );
    await expect(
      startChangeRequest(id, { by: person('auth0|p'), carried: carriedWith('First note') }),
    ).rejects.toThrow('the scope is away');
    const first = branchOf(id);
    expect(first.cr.featureBranchName).not.toBeNull();
    expect(first.written).toContain('- From CR-9: First note');
    expect(first.stored).toBe(first.written);

    // The note was edited before the retry: the branch holds the new one.
    const edited = carriedWith('Edited note');
    await startChangeRequest(id, { by: person('auth0|p'), carried: edited });
    const second = branchOf(id);
    expect(second.cr.carried).toEqual(edited);
    expect(second.written).toContain('- From CR-9: Edited note');
    expect(second.written).not.toContain('First note');
    expect(second.stored).toBe(second.written);
    expect(second.revisions).toBe(first.revisions + 1);
    expect(second.committed).toBeUndefined();
    expect(second.tree?.commits ?? []).toEqual([]);

    // The same carried again renders the same file: a start always writes it (its worktree may be
    // freshly cut), and the store's newest says what it said.
    const again = await createCr(harness, 'Same twice');
    vi.spyOn(getScopeContextResolver(), 'resolve').mockRejectedValueOnce(new Error('away'));
    const same = carriedWith('Same note');
    await expect(
      startChangeRequest(again, { by: person('auth0|p'), carried: same }),
    ).rejects.toThrow('away');
    const before = branchOf(again).stored;
    await startChangeRequest(again, { by: person('auth0|p'), carried: same });
    expect(branchOf(again).stored).toBe(before);
    expect(branchOf(again).written).toBe(before);
    expect(branchOf(again).written).toContain('- From CR-9: Same note');
    expect(branchOf(again).committed).toBeUndefined();
  });

  // ── its settings, frozen at start (_plans/settings-registry/settings-registry.md, 3.1) ──

  const repository = { level: 'repository', id: TEST_IDS.repositoryId } as const;
  const customer = { level: 'customer', id: TEST_IDS.customerId } as const;

  it('freezes its settings at its repository on the row and in the input; a later override changes neither', async () => {
    harness.settings.linkRepository(TEST_IDS.repositoryId, TEST_IDS.customerId);
    await harness.settings.override(MAX_DOES_ENTRIES, 5, customer);
    const id = await createCr(harness, 'Frozen settings');
    const res = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    const kept = await harness.frozenSettings.read(id);
    expect(kept?.[MAX_DOES_ENTRIES.key]).toBe(5);
    expect(frozenValue(kept, MAX_DOES_ENTRIES)).toBe(5);
    // The input carries what the row keeps, every change-request policy setting of the one read.
    const input = recordedInput(harness, id);
    expect(input.settings).toEqual(kept);
    expect(input.settings).toEqual(await harness.settings.snapshot(repository));

    // An override made after the start reaches the reader, never the change request.
    await harness.settings.override(MAX_DOES_ENTRIES, 7, repository);
    expect(await harness.settings.get(MAX_DOES_ENTRIES, repository)).toBe(7);
    expect(frozenValue(await harness.frozenSettings.read(id), MAX_DOES_ENTRIES)).toBe(5);
    expect(recordedInput(harness, id).settings?.[MAX_DOES_ENTRIES.key]).toBe(5);
  });

  function detailedDesignFlow(id: string) {
    const gates = recordedInput(harness, id).definition.steps.flatMap((step) =>
      step.kind === 'gate_cycle' ? [step.config] : [],
    );
    expect(gates.filter((gate) => gate.doerFlow).map((gate) => gate.levelId)).toEqual([
      'detailed_design',
    ]);
    return gates.find((gate) => gate.levelId === 'detailed_design')?.doerFlow;
  }

  it('starts detailed design on review and fix with the evidence switch it froze; a later change reaches only new starts', async () => {
    await harness.settings.override(DETAILED_DESIGN_REVIEW_EVIDENCE, true, repository);
    const first = await createCr(harness, 'Evidence on');
    expect(
      (await request(harness.app).post(`/api/change-requests/${first}/start`).set(auth)).status,
    ).toBe(202);
    expect(detailedDesignFlow(first)).toEqual({ name: 'doer-review-and-do', evidence: true });

    await harness.settings.override(DETAILED_DESIGN_REVIEW_EVIDENCE, false, repository);
    expect(detailedDesignFlow(first)).toEqual({ name: 'doer-review-and-do', evidence: true });
    expect(
      frozenValue(await harness.frozenSettings.read(first), DETAILED_DESIGN_REVIEW_EVIDENCE),
    ).toBe(true);

    const second = await createCr(harness, 'Evidence off');
    expect(
      (await request(harness.app).post(`/api/change-requests/${second}/start`).set(auth)).status,
    ).toBe(202);
    expect(detailedDesignFlow(second)).toEqual({ name: 'doer-review-and-do' });
  });

  it('refuses a start whose reviewer is a person, starting nothing, and starts once an agent reviews', async () => {
    const hosted = '00000000-0000-4000-8000-000000000030';
    const row = [...harness.store.activityAgents.values()].find(
      (assignment) => assignment.activityType === 'detailed_design_review_l2',
    );
    if (row === undefined) throw new Error('the harness seeds every activity');
    harness.store.activityAgents.set(row.id, { ...row, agentId: hosted });
    const id = await createCr(harness, 'A person reviews');
    const refused = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('ASSIGNMENT_REFUSED');
    expect(branchOf(id).cr.startedBy).toBeNull();
    expect(JSON.stringify(refused.body)).toContain('Review and fix needs an agent as its reviewer');
    expect(harness.store.startedWorkflows.size).toBe(0);

    harness.store.activityAgents.set(row.id, row);
    const started = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(detailedDesignFlow(id)).toEqual({ name: 'doer-review-and-do' });
  });

  it('a start retried after its settings were kept keeps the first values', async () => {
    await harness.settings.override(MAX_DOES_ENTRIES, 6, repository);
    const id = await createCr(harness, 'Frozen, retried');
    // Refused in front of Temporal after the values were kept: nothing started, the claim goes back.
    registerReadinessCheck({
      id: 'assignments.global',
      title: 'Every activity has a global assignment',
      blocking: true,
      run: () => Promise.resolve({ passed: false, detail: 'developer has no global assignment' }),
    });
    invalidateSystemStatus();
    registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));
    const down = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(down.status).toBe(503);
    expect(frozenValue(await harness.frozenSettings.read(id), MAX_DOES_ENTRIES)).toBe(6);

    await harness.settings.override(MAX_DOES_ENTRIES, 3, repository);
    resetReadinessChecks();
    invalidateSystemStatus();
    const retried = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(retried.status, JSON.stringify(retried.body)).toBe(202);
    expect(frozenValue(await harness.frozenSettings.read(id), MAX_DOES_ENTRIES)).toBe(6);
    expect(recordedInput(harness, id).settings?.[MAX_DOES_ENTRIES.key]).toBe(6);
  });

  it('a failure before its settings were kept keeps nothing: the retry takes them then', async () => {
    await harness.settings.override(MAX_DOES_ENTRIES, 6, repository);
    const id = await createCr(harness, 'Fails before the freeze');
    vi.spyOn(getScopeContextResolver(), 'resolve').mockRejectedValueOnce(
      new Error('the scope is away'),
    );
    await expect(startChangeRequest(id, { by: person('auth0|p') })).rejects.toThrow('away');
    expect(await harness.frozenSettings.read(id)).toBeNull();

    await harness.settings.override(MAX_DOES_ENTRIES, 3, repository);
    await startChangeRequest(id, { by: person('auth0|p') });
    expect(frozenValue(await harness.frozenSettings.read(id), MAX_DOES_ENTRIES)).toBe(3);
  });

  it('404 on unknown CR id', async () => {
    const res = await request(harness.app)
      .post('/api/change-requests/00000000-0000-4000-8000-0000000000ff/start')
      .set(auth);
    expect(res.status).toBe(404);
  });
});

async function runsOf(id: string) {
  return (await getRunHistory().runs(id)).map((run) => ({
    number: run.number,
    reason: run.reason,
    redoRequestId: run.redoRequestId,
    startedBy: run.startedBy,
    endedAt: run.endedAt,
    source: run.source,
  }));
}

const RUN_ONE = {
  number: 1,
  reason: 'start',
  redoRequestId: null,
  startedBy: 'tester',
  endedAt: null,
  source: 'workflow',
};

// The run a start opens (_plans/activity-data-model.md 3.1): run 1 on a first start, its number in
// the workflow's input; idempotent by its cause, so a start that fails before or after Temporal was
// asked leaves exactly one run.
describe('start opens the run', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  it('a first start opens run 1, makes it current and passes run 1 to the workflow', async () => {
    const id = await createCr(harness, 'Run one');
    expect(await getRunHistory().currentRun(id)).toBeNull();
    const res = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(res.status).toBe(202);

    expect(await runsOf(id)).toEqual([RUN_ONE]);
    expect((await getRunHistory().currentRun(id))?.number).toBe(1);
    expect(recordedInput(harness, id).run).toBe(1);
  });

  it('a crash before the Temporal start: the retry runs in the same run', async () => {
    const id = await createCr(harness, 'Down before Temporal');
    vi.spyOn(getWorkflowEngine(), 'startCrWorkflow').mockRejectedValueOnce(
      new SystemDownError(['assignments.global']),
    );
    const down = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(down.status).toBe(503);
    expect(harness.store.startedWorkflows.size).toBe(0);
    // The run was opened before Temporal was asked, and is left open for the retry.
    expect(await runsOf(id)).toEqual([RUN_ONE]);

    const retried = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(retried.status, JSON.stringify(retried.body)).toBe(202);
    expect(await runsOf(id)).toEqual([RUN_ONE]);
    expect(recordedInput(harness, id).run).toBe(1);
  });

  it('a crash after the Temporal start: a start again meets the running workflow, one run', async () => {
    const id = await createCr(harness, 'Down after Temporal');
    vi.spyOn(getCrChangeNotifier(), 'bump').mockRejectedValueOnce(new Error('redis is away'));
    const failed = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(failed.status).toBe(500);
    expect(harness.store.startedWorkflows.size).toBe(1);

    // The claim cleared by hand, so the start gets as far as Temporal, which already runs it.
    const cr = harness.store.changeRequests.get(id);
    if (cr) harness.store.changeRequests.set(id, { ...cr, status: 'draft', startedBy: null });
    const again = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_STARTED');
    expect(await runsOf(id)).toEqual([RUN_ONE]);
    expect(recordedInput(harness, id).run).toBe(1);
  });
});
