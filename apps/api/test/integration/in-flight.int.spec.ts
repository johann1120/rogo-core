import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
// The Dashboard's routes over the fakes
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6c and chunk 5):
// `GET /api/in-flight` places a customer's change requests in each state and
// never shows another customer's; `/count` counts what waits for you and
// what is stuck; and the areas question — "what open work touches this
// area?" — is exact on a repository whose code map is the `sample-repo`
// fixture's (a parent, `sample-app`, and its child, `arithmetic`), asked of
// the parent and of the child.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import type { WorkflowEventType } from '../../src/change-requests/core/domain/workflow.js';
import type { ChangeRequest, Repository } from '../../src/shared/core/domain/types.js';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, productId, projectId } = TEST_IDS;
const SAMPLE_REPO = '00000000-0000-4000-8000-0000000005a1';

// The `sample-repo` fixture's areas (apps/api/scripts/make-fixture-repo.sh),
// in the code map's form: the app at the root, doing sums under `src/`.
const SAMPLE_CODE_MAP = {
  '_rogo/policy.yaml': 'functionalArea: sample-app\nname: Sample App\npurpose: The app.\n',
  'src/_rogo/policy.yaml':
    'functionalArea: arithmetic\nname: Doing sums\npurpose: Adding up.\nparent: sample-app\n',
};

function seedSampleRepo(h: TestHarness): void {
  const now = new Date('2026-09-01');
  const repo: Repository = {
    id: SAMPLE_REPO,
    projectId,
    name: 'sample-repo',
    description: null,
    repoUrl: 'file:///fixtures/sample-repo.git',
    defaultBranch: 'develop',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
  h.store.repositories.set(SAMPLE_REPO, repo);
  h.store.branchFiles.set(`${SAMPLE_REPO}:develop`, new Map(Object.entries(SAMPLE_CODE_MAP)));
}

function crRow(h: TestHarness, id: string): ChangeRequest {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error(`no CR ${id}`);
  return cr;
}

function declare(h: TestHarness, id: string, areas: string[]): void {
  const cr = crRow(h, id);
  h.store.changeRequests.set(id, {
    ...cr,
    metadata: {
      ...cr.metadata,
      areas: areas.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
    },
  });
}

// A committed phase that changed these files.
function commitPhase(h: TestHarness, changeRequestId: string, paths: string[]): void {
  const phaseId = randomUUID();
  h.store.implementationPhases.set(phaseId, {
    id: phaseId,
    changeRequestId,
    phaseNumber: 1,
    phaseName: 'Phase 1',
    status: 'completed',
    description: null,
    commitSha: 'abc',
  });
  h.store.phaseChanges.set(phaseId, {
    phaseId,
    parentSha: 'p',
    sha: 'abc',
    files: paths.map((path) => ({ path, op: 'M', additions: 1, deletions: 0, pipeline: false })),
    diff: '',
    truncated: false,
    createdAt: new Date(),
  });
  installStoredCrFixture(h.store, changeRequestId);
}

function pendingTicket(cr: ChangeRequest): InteractiveTicketRow {
  return {
    id: randomUUID(),
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'design_review_l3',
    activityRecordId: 'rec-1',
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    repositoryId: cr.repositoryId,
    worktreePath: '/fake/wt',
    branch: 'feature/x',
    promptSeed: null,
    priorComments: [],
    stepKey: 'default-cr-3--design_review_l3/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}

function park(h: TestHarness, changeRequestId: string, reason: string): void {
  const at = new Date();
  const type: WorkflowEventType = 'cr.blocked';
  h.store.eventLog.push({
    id: randomUUID(),
    eventType: type,
    changeRequestId,
    correlationId: 'corr',
    occurredAt: at,
    entityType: 'change_request',
    entityId: changeRequestId,
    eventData: { reason, blockKind: 'error', stepIndex: 2, gate: null },
    createdAt: at,
  });
  installStoredCrFixture(h.store, changeRequestId);
}

// Another customer, with a repository and a change request of its own.
async function otherCustomersWork(h: TestHarness): Promise<string> {
  const now = new Date();
  const customer = randomUUID();
  const product = randomUUID();
  const project = randomUUID();
  const repo = randomUUID();
  h.store.customers.set(customer, {
    id: customer,
    clientId,
    name: 'Other Customer',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  h.store.products.set(product, {
    id: product,
    customerId: customer,
    name: 'Other Product',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  h.store.projects.set(project, {
    id: project,
    productId: product,
    name: 'Other Project',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  h.store.repositories.set(repo, {
    id: repo,
    projectId: project,
    name: 'Other Repository',
    description: null,
    repoUrl: 'https://example.com/other.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const cr = await seedChangeRequest(h, { repositoryId: repo, status: 'design' });
  return cr.id;
}

describe('GET /api/in-flight', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
    expect(productId).toBeDefined();
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('a change request without a state projection is shown as unreadable; the rest still answer', async () => {
    const moving = await seedChangeRequest(h, { title: 'Moving', status: 'design' });
    const stranded = await seedChangeRequest(h, { title: 'Stranded', status: 'blocked' });
    h.store.crProjections.delete(stranded.id);
    const res = await request(h.app).get('/api/in-flight').query({ customerId });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ids = (res.body.data.items as { id: string }[]).map((item) => item.id);
    expect(ids).toContain(moving.id);
    expect(ids).not.toContain(stranded.id);
    expect(res.body.data.unreadable).toEqual([
      expect.objectContaining({ id: stranded.id, title: 'Stranded', reason: expect.any(String) }),
    ]);
    const count = await request(h.app).get('/api/in-flight/count').query({ customerId });
    expect(count.status).toBe(200);
  });

  it('places each change request of the customer, and none of another', async () => {
    const moving = await seedChangeRequest(h, { title: 'Moving', status: 'design' });
    const yours = await seedChangeRequest(h, { title: 'Yours', status: 'blocked' });
    const ticket = pendingTicket(crRow(h, yours.id));
    h.store.interactiveTickets.set(ticket.id, ticket);
    installStoredCrFixture(h.store, yours.id);
    const stuck = await seedChangeRequest(h, { title: 'Stuck', status: 'blocked' });
    park(h, stuck.id, 'the validator returned no verdict');
    const paused = await seedChangeRequest(h, { title: 'Paused', status: 'paused' });
    const cancelled = await seedChangeRequest(h, { title: 'Gone', status: 'cancelled' });
    const theirs = await otherCustomersWork(h);

    const res = await request(h.app).get('/api/in-flight').query({ customerId });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const byId = new Map(
      (
        res.body.data.items as { id: string; state: string; attention: { kind: string } | null }[]
      ).map((item) => [item.id, item]),
    );
    expect(byId.get(moving.id)?.state).toBe('moving');
    expect(byId.get(yours.id)).toMatchObject({
      state: 'yours',
      attention: { kind: 'ticket_review' },
    });
    expect(byId.get(stuck.id)).toMatchObject({
      state: 'stuck',
      attention: { kind: 'step_failed', reason: 'the validator returned no verdict' },
    });
    expect(byId.get(paused.id)?.state).toBe('paused');
    // Closed work is not in flight; another customer's is never seen.
    expect(byId.has(cancelled.id)).toBe(false);
    expect(byId.has(theirs)).toBe(false);
    expect(res.body.data.outage).toBeNull();

    const count = await request(h.app).get('/api/in-flight/count').query({ customerId });
    expect(count.body.data).toEqual({ yours: 1, intakes: 0, stuck: 1, readyToClose: 0 });
  });

  it('refuses a customer id that is not one', async () => {
    const res = await request(h.app).get('/api/in-flight').query({ customerId: 'nope' });
    expect(res.status).toBe(400);
  });

  // _plans/customer-product-picker.md, Phase 5: a product narrows the view.
  it('narrows the view to a product of the customer, and to nothing for another’s', async () => {
    const moving = await seedChangeRequest(h, { title: 'Moving', status: 'design' });

    const mine = await request(h.app).get('/api/in-flight').query({ customerId, productId });
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.data.productId).toBe(productId);
    expect((mine.body.data.items as { id: string }[]).map((item) => item.id)).toEqual([moving.id]);

    const none = await request(h.app)
      .get('/api/in-flight')
      .query({ customerId, productId: randomUUID() });
    expect(none.body.data.items).toEqual([]);

    const bad = await request(h.app).get('/api/in-flight').query({ customerId, productId: 'x' });
    expect(bad.status).toBe(400);
  });
});

describe('GET /api/in-flight/areas — what open work touches an area', () => {
  let h: TestHarness;
  let workItemId: string;
  let declared: string;
  let changed: string;

  beforeEach(async () => {
    h = buildTestApp();
    seedSampleRepo(h);
    // A work item that targets the parent.
    const item = await request(h.app)
      .post('/api/work-items')
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Sums go wrong',
        description: 'Something',
        projectIds: [projectId],
        functionalAreas: [{ repositoryId: SAMPLE_REPO, functionalAreaId: 'sample-app' }],
      });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    workItemId = (item.body.data as { id: string }).id;
    // A change request that declared the child and committed nothing yet.
    declared = (await seedChangeRequest(h, { repositoryId: SAMPLE_REPO, status: 'design' })).id;
    declare(h, declared, ['arithmetic']);
    // One that declared nothing and committed files under the child.
    changed = (await seedChangeRequest(h, { repositoryId: SAMPLE_REPO, status: 'implementation' }))
      .id;
    commitPhase(h, changed, ['src/add.ts', 'src/format.ts', 'README.md']);
  });

  afterEach(() => {
    resetAllPorts();
  });

  const answer = (areaId?: string) =>
    request(h.app)
      .get('/api/in-flight/areas/answer')
      .query({
        customerId,
        repositoryId: SAMPLE_REPO,
        ...(areaId === undefined ? {} : { areaId }),
      });

  it('asked of the parent, answers everything under it', async () => {
    const res = await answer('sample-app');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      area: { id: 'sample-app', name: 'Sample App' },
      path: [{ id: 'sample-app', name: 'Sample App' }],
      under: [{ id: 'arithmetic', name: 'Doing sums' }],
      targets: [{ id: workItemId, through: ['sample-app'] }],
      changed: [
        {
          id: changed,
          files: [
            // README.md is the app's; src/ is doing sums. Neither declared.
            { areaId: 'sample-app', files: 1, undeclared: true },
            { areaId: 'arithmetic', files: 2, undeclared: true },
          ],
        },
      ],
      declared: [{ id: declared, through: ['arithmetic'] }],
      unclaimed: [],
    });
  });

  // Step 2.2 (_plans/functional-areas/functional-area-hierarchy.md): the question meets, so what
  // touches the parent touches the child too (it was "answers the child only" before).
  it('asked of the child, answers the child and what touches the areas above it', async () => {
    const res = await answer('arithmetic');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      path: [
        { id: 'sample-app', name: 'Sample App' },
        { id: 'arithmetic', name: 'Doing sums' },
      ],
      under: [],
      // The work item targets the parent: it meets the child.
      targets: [{ id: workItemId, through: ['sample-app'] }],
      changed: [
        {
          id: changed,
          files: [
            { areaId: 'arithmetic', files: 2, undeclared: true },
            { areaId: 'sample-app', files: 1, undeclared: true },
          ],
        },
      ],
      declared: [{ id: declared, through: ['arithmetic'] }],
    });
  });

  it('lists the map with its counts, and answers 404 for an area not in it', async () => {
    const areas = await request(h.app)
      .get('/api/in-flight/areas')
      .query({ customerId, repositoryId: SAMPLE_REPO });
    expect(areas.status).toBe(200);
    expect(
      (areas.body.data.areas as { id: string; count: number }[]).map((a) => [a.id, a.count]),
    ).toEqual([
      ['sample-app', 3],
      ['arithmetic', 2],
    ]);
    expect(areas.body.data.repositories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: SAMPLE_REPO, hasCodeMap: true, count: 3 }),
        expect.objectContaining({ id: TEST_IDS.repositoryId, hasCodeMap: false }),
      ]),
    );

    const gone = await answer('billing');
    expect(gone.status).toBe(404);
    expect(gone.body.error.details).toMatchObject({ refreshedAt: expect.any(String) });
  });

  it('adds up what a work item’s change requests changed', async () => {
    const res = await request(h.app)
      .get(`/api/in-flight/areas/work-item/${workItemId}`)
      .query({ customerId });
    expect(res.status).toBe(200);
    // No change request is linked to it yet.
    expect(res.body.data).toEqual({ workItemId, changed: [] });
    const unknown = await request(h.app)
      .get(`/api/in-flight/areas/work-item/${randomUUID()}`)
      .query({ customerId });
    expect(unknown.status).toBe(404);
  });
});
