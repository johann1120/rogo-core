// `GET /api/work-item-proposals?changeRequestId=<id>` (obligation-list-review-and-scoped-revision
// 5.7): every proposal linked to one change request — every System's, in every status, oldest
// first — under the change request's own customer, resolved from its repository. The CR page
// lists a review's follow-ups from it (`apps/web/.../review-follow-ups/api.ts`), so `customerId`
// is optional there; named, it must be the change request's. An unknown change request is a 404.
// Against the integration harness's fakes.

import { randomUUID } from 'node:crypto';

import { type WorkItemProposalWire, workItemProposalsResponseSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { REVIEW_FOLLOW_UPS_SYSTEM_ID } from '../../src/change-requests/core/review-protocol/follow-ups.js';
import type { WorkItemProposal } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const OTHER_SYSTEM = '00000000-0000-4000-8000-0000000005a1';

function proposalsOf(body: unknown): WorkItemProposalWire[] {
  return workItemProposalsResponseSchema.parse(body).data;
}

describe('GET /api/work-item-proposals?changeRequestId', () => {
  let h: TestHarness;
  let crId: string;
  let otherCrId: string;
  let minute = 0;

  // One proposal straight into the store, `minutes` after the first, in the status given.
  async function seed(
    over: Partial<WorkItemProposal> & { key: string },
    status: WorkItemProposal['status'] = 'pending',
  ): Promise<string> {
    const added = await h.proposals.add({
      id: randomUUID(),
      customerId: TEST_IDS.customerId,
      proposer: { kind: 'system', id: REVIEW_FOLLOW_UPS_SYSTEM_ID },
      proposedBy: 'design_review_l2',
      kind: 'tech_debt',
      draft: {
        title: `Review follow-up: ${over.key}`,
        description: 'Raised in review.',
        cost: 'Not assessed in review.',
      },
      rationale: 'Outside the change.',
      changeRequestId: crId,
      ...over,
    });
    if (added === null) throw new Error(`proposal ${over.key} not added`);
    minute += 1;
    const at = new Date(Date.parse('2026-10-17T10:00:00.000Z') + minute * 60_000);
    h.proposals.proposals.set(added.id, {
      ...added,
      status,
      createdAt: at,
      updatedAt: at,
      ...(status !== 'pending' && { decidedBy: 'ada@example.com', decidedAt: at }),
    });
    return added.id;
  }

  const list = (query: Record<string, string>) =>
    request(h.app).get('/api/work-item-proposals').query(query).set(PERSON);

  beforeEach(async () => {
    h = buildTestApp();
    minute = 0;
    crId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
        'tester',
      )
    ).id;
    otherCrId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Another', requirements: '# r\n' },
        'tester',
      )
    ).id;
  });

  afterEach(() => {
    resetAllPorts();
  });

  it("lists every proposal linked to the CR — every System's, every status, oldest first", async () => {
    const first = await seed({ key: `review/${crId}/default-cr-3/c2.r2` });
    const declined = await seed({ key: `review/${crId}/default-cr-3/T4` }, 'declined');
    const otherSystem = await seed(
      { key: 'models/turn-cap', proposer: { kind: 'system', id: OTHER_SYSTEM }, proposedBy: null },
      'accepted',
    );
    // Not this CR's, and not this CR's customer's.
    await seed({ key: `review/${otherCrId}/default-cr-3/c1`, changeRequestId: otherCrId });
    await seed({ key: `review/${crId}/default-cr-3/c9`, customerId: randomUUID() });
    await seed({ key: 'unlinked', changeRequestId: null });

    const res = await list({ changeRequestId: crId });

    expect(res.status).toBe(200);
    const data = proposalsOf(res.body);
    expect(data.map((p) => p.id)).toEqual([first, declined, otherSystem]);
    expect(data.map((p) => p.status)).toEqual(['pending', 'declined', 'accepted']);
    expect(data.every((p) => p.changeRequestId === crId)).toBe(true);
    expect(data.every((p) => p.customerId === TEST_IDS.customerId)).toBe(true);
    // The wire every list answers: the System, the CR's display ref and the proposal's link.
    expect(data[0]).toMatchObject({
      key: `review/${crId}/default-cr-3/c2.r2`,
      proposer: { kind: 'system', id: REVIEW_FOLLOW_UPS_SYSTEM_ID },
      proposedBy: 'design_review_l2',
      draft: { title: `Review follow-up: review/${crId}/default-cr-3/c2.r2` },
    });
    expect(data[0]?.changeRequestRef).not.toBeNull();
    expect(data[0]?.link).toEqual(expect.stringContaining(first));
  });

  it('reads no status filter: `status` given beside it changes nothing', async () => {
    await seed({ key: 'a' }, 'declined');
    await seed({ key: 'b' });
    const res = await list({ changeRequestId: crId, status: 'pending' });
    expect(proposalsOf(res.body).map((p) => p.key)).toEqual(['a', 'b']);
  });

  it("takes the CR's own customer named, and 404s on another", async () => {
    await seed({ key: 'a' });
    const own = await list({ changeRequestId: crId, customerId: TEST_IDS.customerId });
    expect(own.status).toBe(200);
    expect(proposalsOf(own.body).map((p) => p.key)).toEqual(['a']);

    const other = await list({ changeRequestId: crId, customerId: randomUUID() });
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe('NOT_FOUND');
  });

  it('a CR with none linked is an empty list', async () => {
    const res = await list({ changeRequestId: crId });
    expect(res.status).toBe(200);
    expect(proposalsOf(res.body)).toEqual([]);
  });

  it('404s on an unknown change request', async () => {
    const res = await list({ changeRequestId: randomUUID() });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('refuses a query naming neither a customer nor a change request, and a malformed id', async () => {
    const neither = await list({});
    expect(neither.status).toBe(400);
    const malformed = await list({ changeRequestId: 'cr-1' });
    expect(malformed.status).toBe(400);
  });

  it("the customer's list is as it was: `customerId` and `status`", async () => {
    await seed({ key: 'open' });
    await seed({ key: 'gone' }, 'declined');
    const res = await list({ customerId: TEST_IDS.customerId, status: 'declined' });
    expect(res.status).toBe(200);
    expect(proposalsOf(res.body).map((p) => p.key)).toEqual(['gone']);
  });

  it('refuses a System, as every people’s route does', async () => {
    await h.systems.add({
      name: 'Analyst',
      auth0ClientId: 'analyst-client',
      customerId: TEST_IDS.customerId,
      createdBy: 'ops',
    });
    const res = await request(h.app)
      .get('/api/work-item-proposals')
      .query({ changeRequestId: crId })
      .set({ 'x-test-user': 'analyst-client@clients' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
  });
});
