import { installProjectedScenario } from '../_helpers/cr-state-controls.js';
// One functional area across repositories over HTTP (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 10, "Tests"), against the fakes: `/api/capabilities` lists, makes, changes and deletes a
// customer's capabilities, with the suggestions and every refusal; the Functional areas view
// counts each capability's open work; the question asked of a capability answers every member in
// every repository; and — the plan's "Done when" — two repositories with `payments` and
// `payments-ui` made one capability: a work item targeting one and a change request changing the
// other show as one in the answer and as an overlap.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, productId, projectId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };

// The shop (the seeded repository): Payments with Refunds under it, and a Ledger.
const SHOP_MAP = new Map([
  ['payments/_rogo/policy.yaml', 'functionalArea: payments\nname: Payments\npurpose: Money in.\n'],
  [
    'payments/refunds/_rogo/policy.yaml',
    'functionalArea: refunds\nname: Refunds\npurpose: Money back.\nparent: payments\n',
  ],
  ['ledger/_rogo/policy.yaml', 'functionalArea: ledger\nname: Ledger\npurpose: The books.\n'],
]);
// The web: Payments UI with Checkout under it, and a Ledger of its own.
const WEB_MAP = new Map([
  [
    'payments-ui/_rogo/policy.yaml',
    'functionalArea: payments-ui\nname: Payments UI\npurpose: Paying on screen.\n',
  ],
  [
    'payments-ui/checkout/_rogo/policy.yaml',
    'functionalArea: checkout\nname: Checkout\npurpose: The pay button.\nparent: payments-ui\n',
  ],
  ['ledger/_rogo/policy.yaml', 'functionalArea: ledger\nname: Ledger\npurpose: Its books.\n'],
]);

const WEB_PROJECT = '00000000-0000-4000-8000-0000000000c1';
const WEB = '00000000-0000-4000-8000-0000000000c2';

function base() {
  const now = new Date('2026-09-01');
  return { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
}

// The customer's second repository, with its own code map.
function seedWeb(h: TestHarness): void {
  h.store.projects.set(WEB_PROJECT, { ...base(), id: WEB_PROJECT, productId, name: 'Web' });
  h.store.repositories.set(WEB, {
    ...base(),
    id: WEB,
    projectId: WEB_PROJECT,
    name: 'web',
    repoUrl: 'https://example.com/web.git',
    defaultBranch: 'develop',
    clonePath: null,
  });
  h.store.branchFiles.set(`${WEB}:develop`, new Map(WEB_MAP));
}

// Another customer with a repository of its own.
function seedOtherCustomer(h: TestHarness): { customer: string; repository: string } {
  const customer = randomUUID();
  const product = randomUUID();
  const project = randomUUID();
  const repository = randomUUID();
  h.store.customers.set(customer, { ...base(), id: customer, clientId, name: 'Another' });
  h.store.products.set(product, { ...base(), id: product, customerId: customer, name: 'P' });
  h.store.projects.set(project, { ...base(), id: project, productId: product, name: 'Q' });
  h.store.repositories.set(repository, {
    ...base(),
    id: repository,
    projectId: project,
    name: 'theirs',
    repoUrl: 'https://example.com/theirs.git',
    defaultBranch: 'main',
    clonePath: null,
  });
  return { customer, repository };
}

// A committed phase of the change request that changed these files.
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
  installProjectedScenario(h.store, changeRequestId);
}

const PAYMENTS = [
  { repositoryId, functionalAreaId: 'payments' },
  { repositoryId: WEB, functionalAreaId: 'payments-ui' },
];

describe('/api/capabilities — one functional area across repositories (stage 4, 10)', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = buildTestApp();
    h.store.branchFiles.set(`${repositoryId}:develop`, new Map(SHOP_MAP));
    seedWeb(h);
    for (const id of [repositoryId, WEB]) {
      expect(await getFunctionalAreaStore().get(id)).not.toBeNull();
    }
  });

  afterEach(() => {
    resetAllPorts();
  });

  const page = async (customer: string = customerId) => {
    const res = await request(h.app).get('/api/capabilities').query({ customerId: customer });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as {
      capabilities: {
        id: string;
        name: string;
        purpose: string | null;
        members: Record<string, unknown>[];
        createdBy: string | null;
      }[];
      suggestions: { functionalAreaId: string; members: Record<string, unknown>[] }[];
    };
  };

  const create = (body: Record<string, unknown>) =>
    request(h.app)
      .post('/api/capabilities')
      .set(auth)
      .send({ customerId, ...body });

  const payments = async (): Promise<string> => {
    const res = await create({ name: 'Payments', purpose: 'Taking money', members: PAYMENTS });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const made = (res.body.data.capabilities as { id: string; name: string }[]).find(
      (c) => c.name === 'Payments',
    );
    if (made === undefined) throw new Error('not made');
    return made.id;
  };

  describe('the page', () => {
    it('suggests an id both repositories have, then lists what is made with its members named', async () => {
      const before = await page();
      expect(before.capabilities).toEqual([]);
      expect(before.suggestions).toEqual([
        {
          functionalAreaId: 'ledger',
          name: 'Ledger',
          members: [
            { repositoryId, functionalAreaId: 'ledger', repositoryName: 'Test Repository' },
            { repositoryId: WEB, functionalAreaId: 'ledger', repositoryName: 'web' },
          ],
        },
      ]);

      const res = await create({ name: 'Payments', purpose: 'Taking money', members: PAYMENTS });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      // The answer is the page as it now is.
      expect(res.body.data.capabilities).toEqual([
        {
          id: expect.any(String),
          customerId,
          name: 'Payments',
          purpose: 'Taking money',
          members: [
            {
              repositoryId,
              functionalAreaId: 'payments',
              repositoryName: 'Test Repository',
              functionalAreaName: 'Payments',
            },
            {
              repositoryId: WEB,
              functionalAreaId: 'payments-ui',
              repositoryName: 'web',
              functionalAreaName: 'Payments UI',
            },
          ],
          createdBy: 'auth0|ops',
          updatedAt: expect.any(String),
        },
      ]);
      expect((await page()).suggestions.map((s) => s.functionalAreaId)).toEqual(['ledger']);
      // Another customer's page shows none of it.
      expect(await page(randomUUID())).toEqual({ capabilities: [], suggestions: [] });
    });

    it('changes one whole, and deletes it', async () => {
      const id = await payments();
      const changed = await request(h.app)
        .put(`/api/capabilities/${id}`)
        .send({
          customerId,
          name: 'Money',
          purpose: null,
          members: [...PAYMENTS, { repositoryId: WEB, functionalAreaId: 'ledger' }],
        });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      expect(changed.body.data.capabilities).toMatchObject([
        { id, name: 'Money', purpose: null, members: [{}, {}, { functionalAreaId: 'ledger' }] },
      ]);
      // Its ledger in one repository only is no longer suggested.
      expect(changed.body.data.suggestions).toEqual([]);

      const other = await request(h.app).delete(`/api/capabilities/${id}`).query({
        customerId: randomUUID(),
      });
      expect(other.status).toBe(404);
      expect(other.body.error.code).toBe('NOT_FOUND');
      const deleted = await request(h.app).delete(`/api/capabilities/${id}`).query({ customerId });
      expect(deleted.status).toBe(204);
      expect((await page()).capabilities).toEqual([]);
    });

    it('refuses a name taken, a functional area on another’s branch, and another customer’s repository', async () => {
      const id = await payments();

      const taken = await create({
        name: 'Payments',
        members: [{ repositoryId, functionalAreaId: 'ledger' }],
      });
      expect(taken.status).toBe(409);
      expect(taken.body.error.code).toBe('NAME_TAKEN');

      // The same functional area, or one under a member, in another capability.
      for (const [repository, functionalAreaId] of [
        [repositoryId, 'payments'],
        [repositoryId, 'refunds'],
        [WEB, 'checkout'],
      ] as const) {
        const twice = await create({
          name: `Also ${functionalAreaId}`,
          members: [{ repositoryId: repository, functionalAreaId }],
        });
        expect(twice.status).toBe(409);
        expect(twice.body.error.code).toBe('IN_ANOTHER_CAPABILITY');
        expect(twice.body.error.details.members).toEqual([
          { repositoryId: repository, functionalAreaId },
        ]);
      }
      // The reverse: a child in one capability refuses its parent in another.
      const narrowed = await request(h.app)
        .put(`/api/capabilities/${id}`)
        .send({ customerId, name: 'Payments', members: [PAYMENTS[1]] });
      expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);
      const refunds = await create({
        name: 'Refunds',
        members: [{ repositoryId, functionalAreaId: 'refunds' }],
      });
      expect(refunds.status, JSON.stringify(refunds.body)).toBe(201);
      const parent = await request(h.app)
        .put(`/api/capabilities/${id}`)
        .send({ customerId, name: 'Payments', members: PAYMENTS });
      expect(parent.status).toBe(409);
      expect(parent.body.error.code).toBe('IN_ANOTHER_CAPABILITY');
      expect(parent.body.error.details.members).toEqual([PAYMENTS[0]]);

      const theirs = seedOtherCustomer(h);
      const outside = await create({
        name: 'Elsewhere',
        members: [{ repositoryId: theirs.repository, functionalAreaId: 'payments' }],
      });
      expect(outside.status).toBe(409);
      expect(outside.body.error.code).toBe('OUTSIDE_CUSTOMER');

      const unknown = await request(h.app)
        .put(`/api/capabilities/${randomUUID()}`)
        .send({ customerId, name: 'Nothing', members: PAYMENTS });
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe('NOT_FOUND');
      const notTheirs = await request(h.app)
        .put(`/api/capabilities/${id}`)
        .send({ customerId: theirs.customer, name: 'Payments', members: PAYMENTS });
      expect(notTheirs.status).toBe(404);

      expect((await create({ name: 'Empty', members: [] })).status).toBe(400);
      expect((await request(h.app).get('/api/capabilities')).status).toBe(400);
      expect((await page()).capabilities.map((c) => c.name)).toEqual(['Payments', 'Refunds']);
    });
  });

  describe('where it counts', () => {
    let workItemId: string;
    let changeRequestId: string;

    // A work item targeting payments in the shop, and a change request of the web that changed
    // files under payments-ui (its checkout) without declaring it.
    beforeEach(async () => {
      const item = await request(h.app)
        .post('/api/work-items')
        .send({
          clientId,
          customerId,
          kind: 'request',
          title: 'Pay by card',
          description: 'Something',
          projectIds: [projectId],
          functionalAreas: [{ repositoryId, functionalAreaId: 'payments' }],
        });
      expect(item.status, JSON.stringify(item.body)).toBe(201);
      workItemId = (item.body.data as { id: string }).id;
      changeRequestId = (
        await seedChangeRequest(h, { repositoryId: WEB, status: 'implementation' })
      ).id;
      commitPhase(h, changeRequestId, [
        'payments-ui/checkout/pay.tsx',
        'payments-ui/checkout/button.tsx',
      ]);
    });

    it('the Functional areas view counts each capability’s open work across its repositories', async () => {
      const id = await payments();
      const res = await request(h.app).get('/api/in-flight/areas').query({ customerId });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.capabilities).toEqual([
        {
          id,
          name: 'Payments',
          members: PAYMENTS,
          count: 2,
          // Its row's chips: each touch with the repository and functional area it touches.
          touches: [
            {
              kind: 'work_item',
              id: workItemId,
              how: 'targets',
              repositoryId,
              functionalAreaId: 'payments',
            },
            {
              kind: 'change_request',
              id: changeRequestId,
              how: 'changed',
              files: 2,
              undeclared: true,
              repositoryId: WEB,
              functionalAreaId: 'checkout',
            },
          ],
        },
      ]);
    });

    it('the question asked of a capability answers every member, the work of both repositories in one', async () => {
      const id = await payments();
      const res = await request(h.app)
        .get('/api/in-flight/areas/capability')
        .query({ customerId, capabilityId: id });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({
        capability: { id, name: 'Payments' },
        members: [
          {
            repositoryId,
            repositoryName: 'Test Repository',
            area: { id: 'payments', name: 'Payments' },
            under: [{ id: 'refunds', name: 'Refunds' }],
            targets: [{ id: workItemId, through: ['payments'] }],
            changed: [],
            declared: [],
          },
          {
            repositoryId: WEB,
            repositoryName: 'web',
            area: { id: 'payments-ui', name: 'Payments UI' },
            under: [{ id: 'checkout', name: 'Checkout' }],
            targets: [],
            changed: [
              {
                id: changeRequestId,
                files: [{ areaId: 'checkout', files: 2, undeclared: true }],
              },
            ],
            declared: [],
          },
        ],
      });
      expect(Object.keys(res.body.data.workItems as object)).toEqual([workItemId]);
      expect(Object.keys(res.body.data.changeRequests as object)).toEqual([changeRequestId]);
    });

    it('a member no longer in its code map answers with no functional area, and nothing touching it', async () => {
      const made = await create({
        name: 'Old checkout',
        members: [{ repositoryId: WEB, functionalAreaId: 'old-checkout' }],
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const id = (made.body.data.capabilities as { id: string; name: string }[]).find(
        (c) => c.name === 'Old checkout',
      )?.id;
      const res = await request(h.app)
        .get('/api/in-flight/areas/capability')
        .query({ customerId, capabilityId: id });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.members).toEqual([
        {
          repositoryId: WEB,
          repositoryName: 'web',
          functionalAreaId: 'old-checkout',
          area: null,
          under: [],
          targets: [],
          changed: [],
          declared: [],
        },
      ]);
    });

    it('answers 404 for a capability that is not the customer’s', async () => {
      const theirs = seedOtherCustomer(h);
      const made = await request(h.app)
        .post('/api/capabilities')
        .set(auth)
        .send({
          customerId: theirs.customer,
          name: 'Theirs',
          members: [{ repositoryId: theirs.repository, functionalAreaId: 'payments' }],
        });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const theirId = (made.body.data.capabilities as { id: string }[])[0]?.id ?? '';
      for (const capabilityId of [theirId, randomUUID()]) {
        const res = await request(h.app)
          .get('/api/in-flight/areas/capability')
          .query({ customerId, capabilityId });
        expect(res.status).toBe(404);
      }
      // Theirs, asked as theirs, is answered (their repository has no code map, so its member is
      // not in one).
      const own = await request(h.app)
        .get('/api/in-flight/areas/capability')
        .query({ customerId: theirs.customer, capabilityId: theirId });
      expect(own.status, JSON.stringify(own.body)).toBe(200);
      expect(own.body.data.members).toMatchObject([
        {
          repositoryId: theirs.repository,
          functionalAreaId: 'payments',
          area: null,
          targets: [],
          changed: [],
        },
      ]);
    });

    // Overlap is repository-local (`overlapCollide`, `facts/meet.ts`): one capability across two
    // repositories never makes their work overlap; it stays context for landed work.
    it('the Dispatcher: one capability across two repositories makes no overlap', async () => {
      const overlaps = async () => {
        h.dispatch.invalidate(customerId);
        const res = await request(h.app).get('/api/dispatch').query({ customerId }).set(auth);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body.data.overlaps as unknown[];
      };
      expect(await overlaps()).toEqual([]);
      const id = await payments();
      expect(await overlaps()).toEqual([]);
      await request(h.app).delete(`/api/capabilities/${id}`).query({ customerId });
      expect(await overlaps()).toEqual([]);
    });
  });
});
