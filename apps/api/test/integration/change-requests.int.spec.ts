import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileOf } from '../../src/change-requests/core/deliverables/cr-documents.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { getFakeWorktreeFile } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import type {
  IGitService,
  WorktreeLocalWork,
} from '../../src/shared/core/ports/GitService.port.js';
import { getGitService, registerGitService } from '../../src/shared/core/ports/GitService.port.js';

import { createCrWithBranch } from '../_helpers/change-requests.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

describe('/api/change-requests', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // Stage 2 chunk 4f: New request is the one way in. A CR is made from a
  // work item's intake; the harnesses make theirs at /api/dev/change-requests.
  it('has no create route: POST /api/change-requests makes nothing', async () => {
    const res = await request(harness.app).post('/api/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Tune the engine',
      requirements: 'Make the engine faster.',
    });
    expect(res.status).toBe(404);
    expect(harness.store.changeRequests.size).toBe(0);
  });

  it('create with areas stores them as metadata.requestedAreas', async () => {
    const res = await request(harness.app)
      .post('/api/dev/change-requests')
      .set(auth)
      .send({
        repositoryId: TEST_IDS.repositoryId,
        title: 'Tune the engine',
        requirements: 'Make the engine faster.',
        areas: ['engine'],
      });
    expect(res.status).toBe(201);
    expect(res.body.data.metadata).toMatchObject({ requestedAreas: ['engine'] });
    const stored = harness.store.changeRequests.get(res.body.data.id as string);
    expect(stored?.metadata).toMatchObject({ requestedAreas: ['engine'] });
  });

  // Stage 2 chunk 4c: a draft has no branch. Its brief is kept on the row and
  // its branch is cut from the base's head when it starts.
  it('creates a draft with its brief on the row and no branch', async () => {
    const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Add health probe',
      requirements: '# Add /health\n\nReturn 200 with version + uptime.\n',
    });

    expect(res.status).toBe(201);
    const cr = res.body.data as {
      id: string;
      crNumber: number;
      slug: string;
      targetBranch: string;
      featureBranchName: string | null;
      worktreePath: string | null;
      createdBy: string | null;
    };
    expect(cr.crNumber).toBe(1);
    expect(cr.slug).toBe('add-health-probe');
    expect(cr.targetBranch).toBe('develop');
    expect(cr.featureBranchName).toBeNull();
    expect(cr.worktreePath).toBeNull();
    expect(cr.createdBy).toBe('tester');
    expect(harness.store.changeRequests.get(cr.id)?.requirements).toBe(
      '# Add /health\n\nReturn 200 with version + uptime.\n',
    );
    expect(harness.store.worktrees.size).toBe(0);
  });

  it("cuts the branch and writes requirements.md at start, and nothing of Rogo's own", async () => {
    const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Add health probe',
      requirements: '# Add /health\n\nReturn 200 with version + uptime.\n',
      start: true,
    });
    expect(res.status).toBe(201);
    const cr = harness.store.changeRequests.get(res.body.data.id as string);
    if (cr === undefined) throw new Error('cr row missing');
    expect(cr.featureBranchName).toBe(`feature/cr-${String(cr.crNumber)}-add-health-probe`);
    expect(cr.worktreePath).toMatch(/\/fake\/repos\/.+\/worktrees\/cr-/);

    const file = getFakeWorktreeFile(
      harness.store,
      TEST_IDS.repositoryId,
      cr.id,
      `_rogo/change-requests/CR-1-add-health-probe/requirements.md`,
    );
    expect(file).toBe('# Add /health\n\nReturn 200 with version + uptime.\n');
    // Phase 13 — a CR worktree carries the request and nothing of Rogo's own:
    // the legacy `/rogo-verdict` command is provisioned only into a DEV
    // worktree now, and every step carries its own delivery contract.
    expect(
      getFakeWorktreeFile(
        harness.store,
        TEST_IDS.repositoryId,
        cr.id,
        '.claude/commands/rogo-verdict.md',
      ),
    ).toBeUndefined();
  });

  it('allocates crNumber sequentially per repository', async () => {
    const post = async (title: string): Promise<number> => {
      const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
        repositoryId: TEST_IDS.repositoryId,
        title,
        requirements: 'r',
      });
      expect(res.status).toBe(201);
      return res.body.data.crNumber as number;
    };
    expect(await post('First')).toBe(1);
    expect(await post('Second')).toBe(2);
  });

  it('GET /api/change-requests lists existing CRs', async () => {
    await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Listable',
      requirements: 'r',
    });
    const res = await request(harness.app).get('/api/change-requests').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].title).toBe('Listable');
  });

  it('a CR without a state projection is named under unreadable and answers 409 alone, never a 500', async () => {
    const kept = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Kept', requirements: 'r' },
      'tester',
    );
    const stranded = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Stranded', requirements: 'r' },
      'tester',
    );
    harness.store.crProjections.delete(stranded.id);
    const list = await request(harness.app).get('/api/change-requests').set(auth);
    expect(list.status).toBe(200);
    expect(list.body.data.map((row: { id: string }) => row.id)).toEqual([kept.id]);
    expect(list.body.unreadable).toEqual([
      expect.objectContaining({ id: stranded.id, title: 'Stranded', reason: expect.any(String) }),
    ]);
    const detail = await request(harness.app).get(`/api/change-requests/${stranded.id}`).set(auth);
    expect(detail.status).toBe(409);
    expect(detail.body.error).toMatchObject({ code: 'NO_STATE_PROJECTION', retriable: false });
  });

  it('list and detail use the checkpoint when compatibility status/phase rows disagree', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Projected list', requirements: 'r' },
      'tester',
    );
    const stored = harness.store.changeRequests.get(cr.id);
    const projection = harness.store.crProjections.get(cr.id);
    if (stored === undefined || projection === undefined) throw new Error('Missing declared CR');
    stored.status = 'completed';
    const list = await request(harness.app).get('/api/change-requests').set(auth);
    const detail = await request(harness.app).get(`/api/change-requests/${cr.id}`).set(auth);
    for (const row of [
      list.body.data.find((candidate: { id: string }) => candidate.id === cr.id),
      detail.body.data,
    ]) {
      expect(row).toMatchObject({
        status: 'draft',
        phasesTotal: 0,
        phasesCompleted: 0,
        projection: { generation: 0, seq: projection.seq, updatedAt: projection.updatedAt },
      });
    }
  });

  // Phase 2 (plan-progress) — the list's "phases N/M" column. Only the live
  // generation counts: a superseded phase from an earlier redo attempt must
  // not inflate the total.
  it('GET /api/change-requests reports phasesTotal/phasesCompleted over the live generation only', async () => {
    const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Has phases',
      requirements: 'r',
    });
    const id = created.body.data.id as string;

    harness.store.implementationPhases.set('phase-1', {
      id: 'phase-1',
      changeRequestId: id,
      phaseNumber: 1,
      phaseName: 'P1',
      status: 'completed',
      description: null,
      commitSha: 'abc1234',
    });
    harness.store.implementationPhases.set('phase-2', {
      id: 'phase-2',
      changeRequestId: id,
      phaseNumber: 2,
      phaseName: 'P2',
      status: 'in_progress',
      description: null,
      commitSha: null,
    });
    // A superseded phase from an earlier redo — must not count.
    harness.store.implementationPhases.set('phase-1-stale', {
      id: 'phase-1-stale',
      changeRequestId: id,
      phaseNumber: 1,
      phaseName: 'P1 (old)',
      status: 'completed',
      description: null,
      commitSha: 'deadbee',
    });
    harness.store.supersededPhases.add('phase-1-stale');
    installStoredCrFixture(harness.store, id);

    const res = await request(harness.app).get('/api/change-requests').set(auth);
    expect(res.status).toBe(200);
    const row = res.body.data.find((r: { id: string }) => r.id === id) as {
      phasesTotal: number;
      phasesCompleted: number;
    };
    expect(row.phasesTotal).toBe(2);
    expect(row.phasesCompleted).toBe(1);
  });

  it('GET /api/change-requests/:id returns 404 for an unknown id', async () => {
    const res = await request(harness.app)
      .get('/api/change-requests/00000000-0000-4000-8000-0000000000ff')
      .set(auth);
    expect(res.status).toBe(404);
  });

  it('rejects POST with a missing required field (requirements)', async () => {
    const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'no body',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('DELETE removes the worktree from the fake and clears the row', async () => {
    const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Drop me',
      requirements: 'bye',
      start: true,
    });
    const id = created.body.data.id as string;
    expect(harness.store.worktrees.size).toBe(1);

    const res = await request(harness.app).delete(`/api/change-requests/${id}`).set(auth);
    expect(res.status).toBe(204);
    expect(harness.store.worktrees.size).toBe(0);
    expect(harness.store.changeRequests.size).toBe(0);
  });

  it('leaves the draft unstarted when git throws cutting its branch at start', async () => {
    // Nothing touches git until start (chunk 4c). Swap the wired fake for one
    // that throws on createWorktree: the draft must stay a draft with no
    // branch, and no worktree may survive.
    const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'rollback me',
      requirements: 'r',
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    class ThrowingGit implements IGitService {
      treeEvidence(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      pathChurn(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      ensureBareClone(): Promise<void> {
        return Promise.resolve();
      }
      remoteHead(): Promise<null> {
        return Promise.resolve(null);
      }
      createWorktree(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      removeWorktree(): Promise<void> {
        return Promise.resolve();
      }
      worktreeExists(): Promise<boolean> {
        return Promise.resolve(false);
      }
      createDevWorktree(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      refreshDevWorktree(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      removeDevWorktree(): Promise<void> {
        return Promise.resolve();
      }
      listDevWorktrees(): Promise<string[]> {
        return Promise.resolve([]);
      }
      devWorktreeUnpushed(): Promise<number | null> {
        return Promise.resolve(null);
      }
      resolveDevWorktreePath(): Promise<string> {
        return Promise.resolve('/nowhere');
      }
      worktreeLockOwner(): Promise<string | null> {
        return Promise.resolve(null);
      }
      worktreeLocalWork(): Promise<WorktreeLocalWork> {
        return Promise.resolve({ state: 'missing' });
      }
      writeFile(): Promise<void> {
        return Promise.resolve();
      }
      resolveWorktreePath(repoId: string, crId: string): Promise<string> {
        return Promise.resolve(`/fake/repos/${repoId}/worktrees/cr-${crId}`);
      }
      commitAll(): Promise<{ committed: boolean; sha: string | null }> {
        return Promise.resolve({ committed: false, sha: null });
      }
      headSha(): Promise<string | null> {
        return Promise.resolve(null);
      }
      commitInfo(): Promise<null> {
        return Promise.resolve(null);
      }
      commitParent(): Promise<null> {
        return Promise.resolve(null);
      }
      commitParents(): Promise<null> {
        return Promise.resolve(null);
      }
      changedFiles(): Promise<never[]> {
        return Promise.resolve([]);
      }
      fileDiff(): Promise<{ diff: string; truncated: boolean }> {
        return Promise.resolve({ diff: '', truncated: false });
      }
      readCommittedFile(): Promise<string | null> {
        return Promise.resolve(null);
      }
      listWorktreeFiles(): Promise<string[]> {
        return Promise.resolve([]);
      }
      listCommittedFiles(): Promise<string[]> {
        return Promise.resolve([]);
      }
      lastCommits(): Promise<Map<string, never>> {
        return Promise.resolve(new Map<string, never>());
      }
      syncFromOrigin(): Promise<{ updated: boolean; sha: string | null }> {
        return Promise.resolve({ updated: false, sha: null });
      }
      pushBranch(): Promise<void> {
        return Promise.resolve();
      }
      squashMerge(): Promise<{ sha: string }> {
        return Promise.resolve({ sha: '0'.repeat(40) });
      }
      deleteRemoteBranch(): Promise<void> {
        return Promise.resolve();
      }
      commitsAhead(): Promise<number> {
        return Promise.resolve(0);
      }
      listFilesAtBranch(): Promise<string[]> {
        return Promise.resolve([]);
      }
      readFileAtBranch(): Promise<string | null> {
        return Promise.resolve(null);
      }
      diff(): Promise<string> {
        return Promise.resolve('');
      }
      readFile(): Promise<string | null> {
        return Promise.resolve(null);
      }
      mergeBase(): Promise<string | null> {
        return Promise.resolve(null);
      }
      createBundle(): Promise<void> {
        return Promise.resolve();
      }
      fetchBundle(): Promise<string> {
        return Promise.resolve('0'.repeat(40));
      }
      resetWorktree(): Promise<void> {
        return Promise.resolve();
      }
      worktreeHead(): Promise<string | null> {
        return Promise.resolve(null);
      }
      snapshotWorktree(): Promise<{ head: string; tree: string; index: string }> {
        return Promise.reject(new Error('not used'));
      }
      restoreWorktree(): Promise<void> {
        return Promise.reject(new Error('not used'));
      }
      snapshotWorkingTree(): Promise<string> {
        return Promise.reject(new Error('not used'));
      }
      snapshotDeliveredTree(): Promise<string> {
        return Promise.reject(new Error('not used'));
      }
      diffTrees(): Promise<never[]> {
        return Promise.reject(new Error('not used'));
      }
      diffTreeBlobs(): Promise<never[]> {
        return Promise.reject(new Error('not used'));
      }
      originMerges(): Promise<never[]> {
        return Promise.reject(new Error('not used'));
      }
      openLookOnlyCopy(): Promise<never> {
        return Promise.reject(new Error('not used'));
      }
      lookOnlyCopyChanges(): Promise<never> {
        return Promise.reject(new Error('not used'));
      }
      removeLookOnlyCopy(): Promise<void> {
        return Promise.reject(new Error('not used'));
      }
      openBaseCheckout(): Promise<never> {
        return Promise.reject(new Error('not used'));
      }
      removeBaseCheckout(): Promise<void> {
        return Promise.reject(new Error('not used'));
      }
      mergeInLookOnlyCopy(): Promise<never> {
        return Promise.reject(new Error('not used'));
      }
      logRange(): Promise<{ count: number; commits: never[] }> {
        return Promise.resolve({ count: 0, commits: [] });
      }
      mergeCheck(): Promise<{ clean: true }> {
        return Promise.resolve({ clean: true });
      }
      mergeConflicts(): Promise<{ clean: true }> {
        return Promise.resolve({ clean: true });
      }
      commitMergeResolution(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      mergeIntoWorktree(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      fastForwardWorktree(): Promise<never> {
        return Promise.reject(new Error('boom'));
      }
      keepRef(): Promise<string> {
        return Promise.resolve('0'.repeat(40));
      }
      moveInWorktree(): Promise<void> {
        return Promise.resolve();
      }
      listFilesAtSha(): Promise<string[]> {
        return Promise.resolve([]);
      }
      readFilesAtSha() {
        return Promise.resolve([]);
      }
      readFileAtSha(): Promise<string | null> {
        return Promise.resolve(null);
      }
      searchAtSha() {
        return Promise.resolve([]);
      }
    }
    registerGitService(new ThrowingGit());

    const res = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(res.status).toBeGreaterThanOrEqual(500);
    const row = harness.store.changeRequests.get(id);
    expect(row?.status).toBe('draft');
    expect(row?.featureBranchName).toBeNull();
    expect(harness.store.startedWorkflows.size).toBe(0);
  });
});

// ── One-surface UX (ux-one-surface Phase A): PATCH /:id ─────────────────────
describe('PATCH /api/change-requests/:id', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function createCr(): Promise<{ id: string; crNumber: number; slug: string }> {
    const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Add health probe',
      requirements: 'original text\n',
    });
    expect(res.status).toBe(201);
    return res.body.data as { id: string; crNumber: number; slug: string };
  }

  it('updates title + the brief on the row of a draft with no branch', async () => {
    const cr = await createCr();
    const res = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({ title: 'Add readiness probe', requirements: 'revised text\n' });

    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('Add readiness probe');
    // The slug (and thus paths) never re-derive from a title edit.
    expect(res.body.data.slug).toBe('add-health-probe');
    expect(harness.store.changeRequests.get(cr.id)?.requirements).toBe('revised text\n');
    expect(harness.store.worktrees.size).toBe(0);
  });

  it('rewrites requirements.md of a draft that has its branch', async () => {
    const cr = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Add health probe',
      requirements: 'original text\n',
    });
    const res = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({ requirements: 'revised text\n' });

    expect(res.status).toBe(200);
    const file = getFakeWorktreeFile(
      harness.store,
      TEST_IDS.repositoryId,
      cr.id,
      `_rogo/change-requests/CR-${String(cr.crNumber)}-add-health-probe/requirements.md`,
    );
    expect(file).toBe('revised text\n');
    const second = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({ requirements: 'second revision\n' });
    expect(second.status).toBe(200);
    expect(
      [...harness.store.producedDocumentRevisions.values()]
        .filter((row) => row.changeRequestId === cr.id && row.path.endsWith('/requirements.md'))
        .map((row) => row.content),
    ).toEqual(['revised text\n', 'second revision\n']);
  });

  it('is 409 CR_NOT_EDITABLE once started', async () => {
    const cr = await createCr();
    const row = harness.store.changeRequests.get(cr.id);
    if (row === undefined) throw new Error('cr row missing');
    harness.store.changeRequests.set(cr.id, { ...row, status: 'design' });

    const res = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({ requirements: 'too late\n' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CR_NOT_EDITABLE');
  });

  it('retains a newly accepted requirements reversion after its worktree is removed', async () => {
    const cr = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Requirements revisions',
      requirements: 'original',
    });
    const path = `_rogo/change-requests/CR-${String(cr.crNumber)}-${cr.slug}/requirements.md`;
    const revisions: number[] = [];
    for (const requirements of ['A', 'B', 'A']) {
      const res = await request(harness.app)
        .patch(`/api/change-requests/${cr.id}`)
        .set(auth)
        .send({ requirements });
      expect(res.status).toBe(200);
      revisions.push(res.body.data.revision as number);
    }
    expect(revisions).toEqual([1, 2, 3]);
    const documents = getProducedDocumentRepository();
    const history = await documents.history(cr.id, path);
    expect(history.map((row) => row.content)).toEqual(['A', 'B', 'A']);
    expect(new Set(history.map((row) => row.writeIntentId)).size).toBe(3);
    await getGitService().removeWorktree(cr.repositoryId, cr.id, cr.featureBranchName);
    expect(await fileOf(cr.id, { path })).toEqual({ content: 'A' });
  });

  it('rejects an empty patch', async () => {
    const cr = await createCr();
    const res = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({});
    expect(res.status).toBe(400);
  });

  // review-levels: the operator's per-CR assurance pin rides the same edit
  // surface as the text, under the same editability rule.
  it('pins and clears the assurance level while in draft', async () => {
    const cr = await createCr();
    const pinned = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({ assuranceLevelPin: 2 });
    expect(pinned.status).toBe(200);
    expect(harness.store.changeRequests.get(cr.id)?.assuranceLevelPin).toBe(2);

    const cleared = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({ assuranceLevelPin: null });
    expect(cleared.status).toBe(200);
    expect(harness.store.changeRequests.get(cr.id)?.assuranceLevelPin).toBeNull();
  });

  it('rejects an assurance level outside 1–3', async () => {
    const cr = await createCr();
    const res = await request(harness.app)
      .patch(`/api/change-requests/${cr.id}`)
      .set(auth)
      .send({ assuranceLevelPin: 4 });
    expect(res.status).toBe(400);
  });
});

// ── The list by customer (_plans/customer-product-picker.md) ────────────────
// A second client → customer → product → project → repository beside the
// harness's own, and CRs in both customers' repositories, made in turn.
describe('GET /api/change-requests — two customers', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  const OTHER = {
    clientId: '00000000-0000-4000-8000-0000000b0001',
    customerId: '00000000-0000-4000-8000-0000000b0002',
    productId: '00000000-0000-4000-8000-0000000b0003',
    projectId: '00000000-0000-4000-8000-0000000b0004',
    repositoryId: '00000000-0000-4000-8000-0000000b0005',
  } as const;

  function addOtherTree(): void {
    const now = new Date('2026-10-06T00:00:00.000Z');
    const row = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
    const { store } = harness;
    store.clients.set(OTHER.clientId, { ...row, id: OTHER.clientId, name: 'Other Client' });
    store.customers.set(OTHER.customerId, {
      ...row,
      id: OTHER.customerId,
      clientId: OTHER.clientId,
      name: 'Other Customer',
    });
    store.products.set(OTHER.productId, {
      ...row,
      id: OTHER.productId,
      customerId: OTHER.customerId,
      name: 'Other Product',
    });
    store.projects.set(OTHER.projectId, {
      ...row,
      id: OTHER.projectId,
      productId: OTHER.productId,
      name: 'Other Project',
    });
    store.repositories.set(OTHER.repositoryId, {
      ...row,
      id: OTHER.repositoryId,
      projectId: OTHER.projectId,
      name: 'Other Repository',
      repoUrl: 'https://example.com/other.git',
      defaultBranch: 'develop',
      clonePath: null,
    });
  }

  // Five CRs, the two customers' in turn: test, other, test, other, test.
  async function createInTurn(): Promise<void> {
    addOtherTree();
    const repositories = [TEST_IDS.repositoryId, OTHER.repositoryId];
    for (let n = 1; n <= 5; n++) {
      const repositoryId = repositories[(n - 1) % 2] as string;
      const res = await request(harness.app)
        .post('/api/dev/change-requests')
        .set(auth)
        .send({ repositoryId, title: `Change ${String(n)}`, requirements: 'r' });
      expect(res.status).toBe(201);
    }
  }

  // Every page from the first: each row's title and whose repository it is,
  // and whether the cursor names the page's last row.
  async function pages(query: string): Promise<unknown[]> {
    const out: unknown[] = [];
    let cursor: string | null = null;
    do {
      const after: string = cursor === null ? '' : `&cursor=${cursor}`;
      const res = await request(harness.app)
        .get(`/api/change-requests?limit=2${query}${after}`)
        .set(auth);
      expect(res.status).toBe(200);
      const body = res.body as {
        data: { id: string; title: string; repositoryId: string }[];
        nextCursor: string | null;
      };
      const lastId = body.data.at(-1)?.id ?? null;
      out.push({
        rows: body.data.map(
          (cr) => `${cr.title} (${cr.repositoryId === OTHER.repositoryId ? 'other' : 'test'})`,
        ),
        nextCursor:
          body.nextCursor !== null && body.nextCursor === lastId ? 'last row' : body.nextCursor,
      });
      cursor = body.nextCursor;
    } while (cursor !== null);
    return out;
  }

  it('lists every CR with no customer, paged in id order (baseline)', async () => {
    await createInTurn();
    expect(await pages('')).toMatchSnapshot();
  });

  it('lists only the CRs of the customer it names, paged', async () => {
    await createInTurn();
    expect(await pages(`&customerId=${TEST_IDS.customerId}`)).toEqual([
      { rows: ['Change 1 (test)', 'Change 3 (test)'], nextCursor: 'last row' },
      { rows: ['Change 5 (test)'], nextCursor: null },
    ]);
    expect(await pages(`&customerId=${OTHER.customerId}`)).toEqual([
      { rows: ['Change 2 (other)', 'Change 4 (other)'], nextCursor: null },
    ]);
  });

  it('keeps the CRs of a deactivated repository, and lists none for a customer with none', async () => {
    await createInTurn();
    const repository = harness.store.repositories.get(OTHER.repositoryId);
    if (repository === undefined) throw new Error('no other repository');
    harness.store.repositories.set(OTHER.repositoryId, { ...repository, isActive: false });
    expect(await pages(`&customerId=${OTHER.customerId}`)).toEqual([
      { rows: ['Change 2 (other)', 'Change 4 (other)'], nextCursor: null },
    ]);
    expect(await pages('&customerId=00000000-0000-4000-8000-0000000b0999')).toEqual([
      { rows: [], nextCursor: null },
    ]);
  });

  // Phase 4: a second product of the test customer, with a repository of its own.
  const SECOND = {
    productId: '00000000-0000-4000-8000-0000000c0003',
    projectId: '00000000-0000-4000-8000-0000000c0004',
    repositoryId: '00000000-0000-4000-8000-0000000c0005',
  } as const;

  async function addSecondProduct(): Promise<void> {
    const now = new Date('2026-10-06T00:00:00.000Z');
    const row = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
    const { store } = harness;
    store.products.set(SECOND.productId, {
      ...row,
      id: SECOND.productId,
      customerId: TEST_IDS.customerId,
      name: 'Second Product',
    });
    store.projects.set(SECOND.projectId, {
      ...row,
      id: SECOND.projectId,
      productId: SECOND.productId,
      name: 'Second Project',
    });
    store.repositories.set(SECOND.repositoryId, {
      ...row,
      id: SECOND.repositoryId,
      projectId: SECOND.projectId,
      name: 'Second Repository',
      repoUrl: 'https://example.com/second.git',
      defaultBranch: 'develop',
      clonePath: null,
    });
    const res = await request(harness.app)
      .post('/api/dev/change-requests')
      .set(auth)
      .send({ repositoryId: SECOND.repositoryId, title: 'Change 6', requirements: 'r' });
    expect(res.status).toBe(201);
  }

  it('lists only the CRs of the product it names, of the customer it names', async () => {
    await createInTurn();
    await addSecondProduct();
    const customer = `&customerId=${TEST_IDS.customerId}`;
    expect(await pages(`${customer}&productId=${TEST_IDS.productId}`)).toEqual([
      { rows: ['Change 1 (test)', 'Change 3 (test)'], nextCursor: 'last row' },
      { rows: ['Change 5 (test)'], nextCursor: null },
    ]);
    expect(await pages(`${customer}&productId=${SECOND.productId}`)).toEqual([
      { rows: ['Change 6 (test)'], nextCursor: null },
    ]);
    // The customer with all its products.
    expect(await pages(customer)).toEqual([
      { rows: ['Change 1 (test)', 'Change 3 (test)'], nextCursor: 'last row' },
      { rows: ['Change 5 (test)', 'Change 6 (test)'], nextCursor: null },
    ]);
  });

  it('lists none for a product that is not the customer’s, and refuses a product alone', async () => {
    await createInTurn();
    expect(await pages(`&customerId=${TEST_IDS.customerId}&productId=${OTHER.productId}`)).toEqual([
      { rows: [], nextCursor: null },
    ]);
    const res = await request(harness.app)
      .get(`/api/change-requests?productId=${TEST_IDS.productId}`)
      .set(auth);
    expect(res.status).toBe(400);
  });

  it('rejects a customerId that is not a uuid', async () => {
    const res = await request(harness.app).get('/api/change-requests?customerId=nope').set(auth);
    expect(res.status).toBe(400);
  });
});
