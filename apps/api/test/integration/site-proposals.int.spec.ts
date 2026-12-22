import { randomUUID } from 'node:crypto';
import {
  type SiteWorkProposal,
  siteErrorSchema,
  siteEventsReplySchema,
  siteWorkProposalReplySchema,
  siteWorkProposalsReplySchema,
} from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { getWorkByPolicy } from '../../src/product/core/policy/work-by-policy.js';
import type { TicketBoardConnection } from '../../src/product/core/ports/TicketBoardConnections.port.js';
import type { ProposeOperation } from '../../src/product/core/tickets/triage-record.js';
import { fileProposedWork } from '../../src/product/core/work/file-proposed-work.js';
import type { SystemActor } from '../../src/shared/core/domain/actor.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import {
  getWorkItemProposals,
  registerWorkItemProposals,
} from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { FakeWorkItemProposalStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemProposalStore.js';
import { WorkItemProposalsService } from '../../src/work-tracking/core/work-items/proposals.js';
import { type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

const { customerId, productId, projectId } = TEST_IDS;
const base = `/site/v1/products/${productId}`;
const DESCRIPTION = 'The draft disappears when a second tab opens';
const RATIONALE = 'Ticket 77 reported it';
const BOARD = 'board-tickets';

type Headers = Record<string, string>;

interface World {
  f: SiteFixture;
  owner: { id: string; headers: Headers };
  requester: { id: string; headers: Headers };
  viewer: { id: string; headers: Headers };
  otherProjectId: string;
  fileWork: ReturnType<typeof vi.fn<typeof fileProposedWork>>;
  system: SystemActor;
}

async function world(): Promise<World> {
  const f = await siteFixture();
  const otherProjectId = randomUUID();
  const project = f.h.store.projects.get(projectId);
  if (project === undefined) throw new Error('missing project fixture');
  f.h.store.projects.set(otherProjectId, {
    ...project,
    id: otherProjectId,
    productId: f.otherProductId,
    name: 'Elsewhere',
  });
  const fileWork = vi.fn(fileProposedWork);
  registerWorkItemProposals(
    new WorkItemProposalsService({
      store: new FakeWorkItemProposalStore(),
      linkOf: (id) => `http://web.test/work-item-proposals/${id}`,
      fileWork,
    }),
  );
  const owner = await f.person('owner@example.com', 'product_owner');
  const requester = await f.person('req@example.com', 'requester');
  const viewer = await f.person('view@example.com', 'viewer');
  const system: SystemActor = {
    kind: 'system',
    systemId: randomUUID(),
    name: 'Ticket boards',
    customerId,
  };
  return { f, owner, requester, viewer, otherProjectId, fileWork, system };
}

async function propose(w: World, fileInProjectId: string, title = 'Keep the draft') {
  const { proposal } = await getWorkItemProposals().propose(
    w.system,
    {
      kind: 'bug',
      draft: { title, description: DESCRIPTION, expected: 'Keep it.', steps: 'Open two tabs.' },
      rationale: RATIONALE,
      key: `monday:${randomUUID()}`,
      fileInProjectId,
    },
    EVERYONE,
  );
  return proposal.id;
}

async function fromTicket(w: World, proposalId: string, ticketId: string): Promise<void> {
  const { tickets } = w.f.h;
  const connectionId = randomUUID();
  tickets.connections.put({
    id: connectionId,
    customerId,
    ticketsBoardId: BOARD,
  } as TicketBoardConnection);
  const key = `dev-${ticketId}`;
  await tickets.links.change(connectionId, key, () => ({
    connectionId,
    key,
    createdAt: new Date(),
    attemptedAt: null,
    parentItemId: null,
    groupId: 'group-new',
    moduleItemId: 'module-1',
    ticketId,
    devItemId: 'dev-item-1',
    proposalId,
    decision: null,
    workItemId: null,
    mirroredStatus: null,
    linkPosted: false,
    needsOperator: false,
    open: true,
  }));
  const operation: ProposeOperation = {
    id: 'op-1',
    status: 'done',
    kind: 'propose',
    devItem: { createdBy: key },
    projectId,
    workKind: 'bug',
    title: 'Keep the draft',
    description: DESCRIPTION,
    expected: null,
    steps: null,
    rationale: RATIONALE,
    proposalId,
    ticketName: 'Checkout loses my draft',
    moduleName: 'Checkout',
    summary: 'A second tab drops the checkout draft.',
  };
  await tickets.triage.change(connectionId, ticketId, () => ({
    state: 'triaged',
    outcome: 'triaged',
    round: 1,
    plannedAt: new Date(),
    operations: [operation],
    questionRounds: [],
    lastReplyAt: null,
    devItems: [{ id: 'dev-item-1', projectLabel: 'Shop', created: true }],
  }));
}

async function listed(w: World, headers = w.owner.headers): Promise<SiteWorkProposal[]> {
  const reply = await request(w.f.app).get(`${base}/work-proposals`).set(headers).expect(200);
  return siteWorkProposalsReplySchema.parse(reply.body).data.proposals;
}

function act(
  w: World,
  id: string,
  name: 'accept' | 'decline' | 'file',
  body: Record<string, unknown> = {},
  headers = w.owner.headers,
) {
  return request(w.f.app)
    .post(`${base}/work-proposals/${id}/${name}`)
    .set(headers)
    .send({ opId: randomUUID(), ...body });
}

async function acted(w: World, id: string, name: 'accept' | 'decline' | 'file', body = {}) {
  const reply = await act(w, id, name, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return siteWorkProposalReplySchema.parse(reply.body).data;
}

function refusal(reply: request.Response) {
  expect(reply.status, JSON.stringify(reply.body)).toBe(400);
  return siteErrorSchema.parse(reply.body).error;
}

async function cursor(w: World, headers: Headers): Promise<string> {
  const reply = await request(w.f.app).get(`${base}/events?wait=0`).set(headers).expect(200);
  return siteEventsReplySchema.parse(reply.body).data.cursor;
}

async function eventsAfter(w: World, headers: Headers, after: string) {
  const reply = await request(w.f.app)
    .get(`${base}/events?wait=0&after=${after}`)
    .set(headers)
    .expect(200);
  return siteEventsReplySchema.parse(reply.body).data.events;
}

async function setPolicy(w: World, accept: 'auto' | 'manual', start: 'auto' | 'manual') {
  const current = await request(w.f.app).get(`${base}/work-policy`).set(w.owner.headers);
  const version = (current.body as { data: { version: number } }).data.version;
  await request(w.f.app)
    .put(`${base}/work-policy`)
    .set(w.owner.headers)
    .send({ opId: randomUUID(), version, accept, start, release: 'manual' })
    .expect(200);
}

describe('work proposals on the site', () => {
  it('lists the product’s proposals for its owner, pending first, with the ticket’s structured facts and never its description', async () => {
    const w = await world();
    const decided = await propose(w, projectId, 'Older one');
    await acted(w, decided, 'decline');
    const pending = await propose(w, w.f.siblingProjectId, 'From the ticket');
    await fromTicket(w, pending, 'ticket-77');
    await propose(w, w.otherProjectId, 'Elsewhere');

    const reply = await request(w.f.app).get(`${base}/work-proposals`).set(w.owner.headers);
    expect(JSON.stringify(reply.body)).not.toContain(DESCRIPTION);
    expect(JSON.stringify(reply.body)).not.toContain(RATIONALE);
    const proposals = await listed(w);
    expect(proposals.map((proposal) => [proposal.title, proposal.status])).toEqual([
      ['From the ticket', 'pending'],
      ['Older one', 'declined'],
    ]);
    expect(proposals[0]).toMatchObject({
      kind: 'bug',
      projectId: w.f.siblingProjectId,
      summary: 'A second tab drops the checkout draft.',
      ticket: {
        id: 'ticket-77',
        name: 'Checkout loses my draft',
        url: `https://monday.com/boards/${BOARD}/pulses/ticket-77`,
        module: 'Checkout',
      },
      byPolicy: false,
      workItem: null,
      filingFailed: false,
      accept: { offered: true },
      decline: { offered: true },
      retry: { offered: false },
    });
    expect(proposals[1]).toMatchObject({
      ticket: null,
      summary: null,
      accept: { offered: false },
      decline: { offered: false },
    });
  });

  it('accepts a proposal as the owner: the work item is filed in its project, its intake starts, and only people who control work hear of it', async () => {
    const w = await world();
    const id = await propose(w, projectId);
    const ownerFrom = await cursor(w, w.owner.headers);
    const requesterFrom = await cursor(w, w.requester.headers);
    const accepted = await acted(w, id, 'accept');
    expect(accepted).toMatchObject({
      status: 'accepted',
      projectId,
      byPolicy: false,
      workItem: { id: expect.any(String), number: expect.any(String) },
      accept: { offered: false },
    });
    const workItemId = accepted.workItem?.id ?? '';
    expect(await getIntakeActions().latestFor(customerId, workItemId)).not.toBeNull();
    expect(w.fileWork.mock.calls[0]?.[0]).toMatchObject({ projectId, by: expect.any(String) });
    expect(await eventsAfter(w, w.owner.headers, ownerFrom)).toContainEqual({
      type: 'work_proposal.changed',
      id,
    });
    expect(
      (await eventsAfter(w, w.requester.headers, requesterFrom)).filter((event) =>
        event.type.startsWith('work_proposal'),
      ),
    ).toEqual([]);
  });

  it('accepts into another project of the product, and refuses a project of another product', async () => {
    const w = await world();
    const id = await propose(w, projectId);
    expect(refusal(await act(w, id, 'accept', { projectId: w.otherProjectId }))).toMatchObject({
      reason: 'not_offered',
    });
    const accepted = await acted(w, id, 'accept', { projectId: w.f.siblingProjectId });
    expect(accepted).toMatchObject({ status: 'accepted', projectId: w.f.siblingProjectId });
  });

  it('declines a proposal with a reason, then refuses any act on it', async () => {
    const w = await world();
    const id = await propose(w, projectId);
    const declined = await acted(w, id, 'decline', { reason: 'Not now' });
    expect(declined).toMatchObject({ status: 'declined', accept: { offered: false } });
    expect(refusal(await act(w, id, 'accept'))).toMatchObject({ reason: 'not_offered' });
    expect(refusal(await act(w, id, 'decline'))).toMatchObject({ reason: 'not_offered' });
    expect(refusal(await act(w, id, 'file'))).toMatchObject({ reason: 'not_offered' });
  });

  it('answers the same operation again with the proposal as it stands, and refuses its id reused for another body', async () => {
    const w = await world();
    const id = await propose(w, projectId);
    const opId = randomUUID();
    const first = await request(w.f.app)
      .post(`${base}/work-proposals/${id}/accept`)
      .set(w.owner.headers)
      .send({ opId })
      .expect(200);
    const again = await request(w.f.app)
      .post(`${base}/work-proposals/${id}/accept`)
      .set(w.owner.headers)
      .send({ opId })
      .expect(200);
    expect(siteWorkProposalReplySchema.parse(again.body).data).toEqual(
      siteWorkProposalReplySchema.parse(first.body).data,
    );
    expect(w.fileWork).toHaveBeenCalledTimes(1);
    const reused = await request(w.f.app)
      .post(`${base}/work-proposals/${id}/decline`)
      .set(w.owner.headers)
      .send({ opId });
    expect(refusal(reused)).toMatchObject({ reason: 'operation_reused' });
  });

  it('offers filing again when the filing failed, and files it then', async () => {
    const w = await world();
    const id = await propose(w, projectId);
    w.fileWork.mockRejectedValueOnce(new Error('the store was down'));
    const failed = await acted(w, id, 'accept');
    expect(failed).toMatchObject({
      status: 'accepted',
      workItem: null,
      filingFailed: true,
      retry: { offered: true },
    });
    const filed = await acted(w, id, 'file');
    expect(filed).toMatchObject({
      workItem: { id: expect.any(String) },
      filingFailed: false,
      retry: { offered: false },
    });
  });

  it('keeps a proposal of another product out of the list and out of reach', async () => {
    const w = await world();
    const id = await propose(w, w.otherProjectId);
    expect(await listed(w)).toEqual([]);
    expect((await act(w, id, 'accept')).status).toBe(404);
    expect((await act(w, randomUUID(), 'decline')).status).toBe(404);
  });

  it.each([
    'requester',
    'viewer',
  ] as const)('refuses the list and every act to a %s', async (role) => {
    const w = await world();
    const id = await propose(w, projectId);
    const { headers } = role === 'requester' ? w.requester : w.viewer;
    await request(w.f.app).get(`${base}/work-proposals`).set(headers).expect(403);
    for (const name of ['accept', 'decline', 'file'] as const)
      expect((await act(w, id, name, {}, headers)).status).toBe(403);
    expect((await getWorkItemProposals().get(customerId, id, EVERYONE)).proposal.status).toBe(
      'pending',
    );
  });

  describe('accept: auto', () => {
    it('accepts a new proposal as the owner who turned it on, and the filed work waits for Start while start is manual', async () => {
      const w = await world();
      await setPolicy(w, 'auto', 'manual');
      const id = await propose(w, projectId);
      expect(await getWorkByPolicy().proposalCreated(customerId, id)).toBe('done');
      const [shown] = await listed(w);
      expect(shown).toMatchObject({ id, status: 'accepted', byPolicy: true });
      const workItemId = shown?.workItem?.id ?? '';
      expect(await getIntakeActions().latestFor(customerId, workItemId)).not.toBeNull();
      expect(await getWorkByPolicy().start(customerId, workItemId)).toBe('manual');
    });

    it('hands the filed work to start: auto', async () => {
      const w = await world();
      await setPolicy(w, 'auto', 'auto');
      const id = await propose(w, projectId);
      await getWorkByPolicy().proposalCreated(customerId, id);
      await w.f.h.intake.launcher.settled();
      const [shown] = await listed(w);
      const workItemId = shown?.workItem?.id ?? '';
      expect(await getWorkByPolicy().start(customerId, workItemId)).toBe('done');
      expect(await getWorkItemChangeRequests().ofWorkItem(workItemId, EVERYONE)).toHaveLength(1);
    });

    it('leaves a proposal made before accept turned auto, and one of another product, to a person', async () => {
      const w = await world();
      const before = await propose(w, projectId);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await setPolicy(w, 'auto', 'manual');
      const elsewhere = await propose(w, w.otherProjectId);
      expect(await getWorkByPolicy().proposalCreated(customerId, before)).toBe('before_policy');
      expect(await getWorkByPolicy().proposalCreated(customerId, elsewhere)).toBe('manual');
      await getWorkByPolicy().sweep();
      for (const id of [before, elsewhere])
        expect((await getWorkItemProposals().get(customerId, id, EVERYONE)).proposal.status).toBe(
          'pending',
        );
    });

    it('waits for a person when the owner who turned it on no longer controls work', async () => {
      const w = await world();
      await setPolicy(w, 'auto', 'manual');
      for (const grant of await w.f.people.grantsFor(w.owner.id)) await w.f.people.remove(grant.id);
      const id = await propose(w, projectId);
      expect(await getWorkByPolicy().proposalCreated(customerId, id)).toBe('setter_without_access');
      expect((await getWorkItemProposals().get(customerId, id, EVERYONE)).proposal.status).toBe(
        'pending',
      );
    });
  });
});
