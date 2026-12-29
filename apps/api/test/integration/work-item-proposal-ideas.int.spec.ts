import { randomUUID } from 'node:crypto';
import { productIdeaSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureIdea } from '../../src/product/core/capture/capture.js';
import { getIdeaService } from '../../src/product/core/ideas/IdeaService.js';
import { registerWorkItemProposals } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { FakeWorkItemProposalStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemProposalStore.js';
import {
  type WorkItemProposalsDeps,
  WorkItemProposalsService,
} from '../../src/work-tracking/core/work-items/proposals.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

let h: TestHarness;
let store: FakeWorkItemProposalStore;
let capture: ReturnType<typeof vi.fn<NonNullable<WorkItemProposalsDeps['captureIdea']>>>;
const by = { 'x-test-user': 'ada@example.com' };
function wire() {
  registerWorkItemProposals(
    new WorkItemProposalsService({
      store,
      linkOf: (id) => `http://web.test/work-item-proposals/${id}`,
      captureIdea: capture,
      capturedIdea: (customerId, opId) => {
        const receipt = h.product.memory.state.receipts.get(`${customerId}:${opId}`);
        const description = h.product.memory.state.receipts.get(
          `${customerId}:${opId}:description`,
        );
        const parsed = productIdeaSchema.safeParse(receipt?.answer);
        return Promise.resolve(
          description !== undefined && parsed.success
            ? { id: parsed.data.id, title: parsed.data.title }
            : null,
        );
      },
    }),
  );
}
async function proposal(
  kind: 'system' | 'person' = 'system',
  changeRequestId: string | null = null,
) {
  const id = randomUUID();
  await store.add({
    id,
    customerId: TEST_IDS.customerId,
    proposer: kind === 'system' ? { kind, id: randomUUID() } : { kind, sub: 'author' },
    proposedBy: 'reviewer',
    key: `review/${id}`,
    kind: 'bug',
    draft: {
      title: 'Keep the checkout draft',
      description: 'The draft disappears.',
      expected: 'Keep it.',
      steps: 'Open two tabs.',
    },
    rationale: 'Two reviewers reported this.',
    changeRequestId,
  });
  return id;
}
beforeEach(() => {
  h = buildTestApp();
  store = new FakeWorkItemProposalStore();
  capture = vi.fn((input) => captureIdea({ ...input, fileIds: [] }, EVERYONE));
  wire();
});
afterEach(resetAllPorts);
it('accepts a System draft as a captured Product idea, retaining every field and rationale, and survives a fresh service', async () => {
  const id = await proposal();
  const before = (await h.workItems.listSources(TEST_IDS.customerId, EVERYONE)).length;
  const accepted = await request(h.app)
    .post(`/api/work-item-proposals/${id}/accept`)
    .set(by)
    .send({ customerId: TEST_IDS.customerId, projectId: TEST_IDS.projectId });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect(accepted.body.data).toMatchObject({
    workItem: null,
    filingError: null,
    idea: { id: expect.any(String), title: 'Keep the checkout draft' },
  });
  expect(capture.mock.calls[0]?.[0]).toMatchObject({
    opId: id,
    by: 'ada@example.com',
    projectId: TEST_IDS.projectId,
  });
  const description = [...h.product.memory.state.descriptions.values()][0];
  expect(description?.body).toContain('The draft disappears.');
  expect(description?.body).toContain('Keep it.');
  expect(description?.body).toContain('Open two tabs.');
  expect(description?.body).toContain('Two reviewers reported this.');
  expect((await h.workItems.listSources(TEST_IDS.customerId, EVERYONE)).length).toBe(before);
  wire();
  const read = await request(h.app)
    .get(`/api/work-item-proposals/${id}?customerId=${TEST_IDS.customerId}`)
    .set(by);
  expect(read.body.data.idea).toEqual(accepted.body.data.idea);
  const open = await request(h.app)
    .get(`/api/work-item-proposals?customerId=${TEST_IDS.customerId}&status=open`)
    .set(by);
  expect(open.body.data).toEqual([]);
});
it('retries a lost capture reply with the original operation and acceptor after service restart, creating one idea', async () => {
  const id = await proposal();
  capture.mockImplementationOnce(async (input) => {
    await captureIdea({ ...input, fileIds: [] }, EVERYONE);
    throw new Error('Reply lost');
  });
  const accepted = await request(h.app)
    .post(`/api/work-item-proposals/${id}/accept`)
    .set(by)
    .send({ customerId: TEST_IDS.customerId, projectId: TEST_IDS.projectId });
  expect(accepted.body.data.filingError).toBe('Reply lost');
  wire();
  const retry = await request(h.app)
    .post(`/api/work-item-proposals/${id}/file`)
    .set('x-test-user', 'grace@example.com')
    .send({ customerId: TEST_IDS.customerId });
  expect(retry.status, JSON.stringify(retry.body)).toBe(200);
  expect(retry.body.data.idea).toMatchObject({ title: 'Keep the checkout draft' });
  expect(h.product.memory.state.ideas.size).toBe(1);
  expect([...h.product.memory.state.revisions.values()]).toHaveLength(1);
  expect(capture.mock.calls[0]?.[0]).toEqual(capture.mock.calls[1]?.[0]);
});
it('keeps a proposal pending when its chosen project is another customer’s and never invokes capture', async () => {
  const id = await proposal();
  const result = await request(h.app)
    .post(`/api/work-item-proposals/${id}/accept`)
    .set(by)
    .send({ customerId: TEST_IDS.customerId, projectId: randomUUID() });
  expect(result.status).toBe(422);
  expect((await store.get(id))?.status).toBe('pending');
  expect(capture).not.toHaveBeenCalled();
});
it('resumes a partial capture through concurrent File it retries without losing the document', async () => {
  const id = await proposal();
  capture.mockImplementationOnce(async (input) => {
    const { body, fileIds, ...write } = input;
    await getIdeaService().create({ ...write, context: { body, fileIds } }, EVERYONE);
    throw new Error('Description step interrupted');
  });
  await request(h.app)
    .post(`/api/work-item-proposals/${id}/accept`)
    .set(by)
    .send({ customerId: TEST_IDS.customerId, projectId: TEST_IDS.projectId });
  expect(h.product.memory.state.ideas.size).toBe(1);
  expect(h.product.memory.state.descriptions.size).toBe(0);
  const pending = await request(h.app)
    .get(`/api/work-item-proposals?customerId=${TEST_IDS.customerId}&status=open`)
    .set(by);
  expect(pending.body.data).toHaveLength(1);
  wire();
  const retries = await Promise.all([
    request(h.app)
      .post(`/api/work-item-proposals/${id}/file`)
      .set(by)
      .send({ customerId: TEST_IDS.customerId }),
    request(h.app)
      .post(`/api/work-item-proposals/${id}/file`)
      .set(by)
      .send({ customerId: TEST_IDS.customerId }),
  ]);
  for (const reply of retries) {
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body.data.filingError).toBeNull();
  }
  expect(h.product.memory.state.ideas.size).toBe(1);
  expect(h.product.memory.state.descriptions.size).toBe(1);
  expect(h.product.memory.state.revisions.size).toBe(1);
});
it('uses the originating change request project when the person accepts without choosing another', async () => {
  const cr = await seedChangeRequest(h, { repositoryId: TEST_IDS.repositoryId });
  const id = await proposal('system', cr.id);
  const accepted = await request(h.app)
    .post(`/api/work-item-proposals/${id}/accept`)
    .set(by)
    .send({ customerId: TEST_IDS.customerId });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect(accepted.body.data.idea).toBeDefined();
  expect(capture.mock.calls[0]?.[0].projectId).toBe(TEST_IDS.projectId);
});
