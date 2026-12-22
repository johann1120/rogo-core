import { randomUUID } from 'node:crypto';
import { siteRequestReplySchema } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import type { SessionEventBody } from '../../src/agent-execution/core/ports/session-tools.js';
import type { SystemActor } from '../../src/shared/core/domain/actor.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { getWorkItemProposals } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { customerId, productId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const place = `/site/v1/products/${productId}`;
const keyOf = (id: string) => `assist:${id}`;

type Headers = Record<string, string>;
interface Person {
  id: string;
  headers: Headers;
}

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function setup(): Promise<SiteFixture> {
  const f = await siteFixture();
  fixture = f;
  await request(f.h.app)
    .put('/api/activity-assignments')
    .set(OPERATOR)
    .send({
      activityType: 'assist',
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: HOSTED_AGENT,
    })
    .expect(200);
  return f;
}

async function current(f: SiteFixture, headers: Headers): Promise<string> {
  const reply = await request(f.app).get(`${place}/conversation`).set(headers).expect(200);
  return (reply.body as { data: { id: string } }).data.id;
}

async function made(f: SiteFixture, who: Person): Promise<string> {
  const reply = await request(f.app)
    .post(`${place}/requests`)
    .set(who.headers)
    .send({
      opId: randomUUID(),
      kind: 'request',
      title: 'Export',
      text: 'Export the list',
      projectId,
    })
    .expect(201);
  await f.h.intake.launcher.settled();
  return (reply.body as { data: { id: string } }).data.id;
}

async function controlsOf(f: SiteFixture, who: Person, id: string) {
  const reply = await request(f.app).get(`${place}/requests/${id}`).set(who.headers).expect(200);
  const { controls } = siteRequestReplySchema.parse(reply.body).data;
  if (controls === undefined) throw new Error('no controls');
  return controls;
}

async function toolsOf(f: SiteFixture, who: Person, conversationId: string) {
  const conversation = await getAskService().conversationOf(conversationId);
  if (conversation === null) throw new Error('no conversation');
  const mounted = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation, model: 'fake-model', opener: siteSubject(f.site.id, who.id) });
  return mounted.toolsets.flatMap((server) => server.tools);
}

async function proposed(
  f: SiteFixture,
  who: Person,
  conversationId: string,
  name: string,
  input: Record<string, unknown>,
) {
  const tool = (await toolsOf(f, who, conversationId)).find((one) => one.name === name);
  if (tool === undefined) throw new Error(`${name} not mounted`);
  expect(tool.inputSchema).not.toHaveProperty('version');
  expect(tool.inputSchema).not.toHaveProperty('destination');
  const before = f.h.approvals.all().length;
  const call = tool.handler({ opId: randomUUID(), reason: 'You asked for it.', ...input }, {
    callId: randomUUID(),
    emitEvent: (event: SessionEventBody) => {
      void getSessionHost().emit(keyOf(conversationId), event);
    },
  } as never);
  for (let i = 0; i < 50 && f.h.approvals.all().length === before; i += 1) await settle();
  await settle();
  return { proposalId: f.h.approvals.all().at(-1)?.id ?? '', call };
}

function decided(
  f: SiteFixture,
  who: Person,
  conversationId: string,
  proposalId: string,
  action: 'accept' | 'undo',
) {
  return request(f.app)
    .post(`${place}/conversations/${conversationId}/proposals/${proposalId}/${action}`)
    .set(who.headers);
}

async function cardOf(f: SiteFixture, who: Person, conversationId: string, proposalId: string) {
  const reply = await request(f.app)
    .get(`${place}/conversations/${conversationId}/events?after=0`)
    .set(who.headers)
    .expect(200);
  const events = (reply.body as { data: { events: Record<string, unknown>[] } }).data.events;
  return {
    proposal: events.find((event) => event['type'] === 'proposal' && event['id'] === proposalId),
    outcome: events.findLast(
      (event) => event['type'] === 'proposal.decided' && event['id'] === proposalId,
    )?.['outcome'],
    undoable: events.some(
      (event) => event['type'] === 'proposal.undoable' && event['id'] === proposalId,
    ),
  };
}

describe('site conversation acts: the product owner’s controls', () => {
  it('holds a request once its card is accepted, offers Undo, and resumes it on undo', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const conversation = await current(f, ada.headers);
    const id = await made(f, ada);
    const { proposalId, call } = await proposed(f, ada, conversation, 'site_request_hold', {
      requestId: id,
    });
    const card = await cardOf(f, ada, conversation, proposalId);
    expect(card.proposal?.['summary']).toMatch(/^Put Request .*Export on hold$/);
    expect((await controlsOf(f, ada, id)).held).toBeNull();
    await decided(f, ada, conversation, proposalId, 'accept').expect(200);
    await call;
    expect((await controlsOf(f, ada, id)).held).not.toBeNull();
    expect((await cardOf(f, ada, conversation, proposalId)).undoable).toBe(true);
    await decided(f, ada, conversation, proposalId, 'undo').expect(200);
    expect((await controlsOf(f, ada, id)).held).toBeNull();
  });

  it('refuses a card whose request changed after it was proposed', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const conversation = await current(f, ada.headers);
    const id = await made(f, ada);
    const { proposalId, call } = await proposed(f, ada, conversation, 'site_request_hold', {
      requestId: id,
    });
    const { version } = await controlsOf(f, ada, id);
    await request(f.app)
      .post(`${place}/requests/${id}/hold`)
      .set(ada.headers)
      .send({ opId: randomUUID(), version })
      .expect(200);
    const held = await controlsOf(f, ada, id);
    await decided(f, ada, conversation, proposalId, 'accept');
    await call.catch(() => null);
    expect((await cardOf(f, ada, conversation, proposalId)).outcome).toBe('failed');
    expect(f.h.approvals.all().at(-1)?.result).toMatchObject({ refusal: 'STALE' });
    expect(await controlsOf(f, ada, id)).toEqual(held);
  });

  it('refuses a card accepted after the person lost the role that controls work', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const conversation = await current(f, ada.headers);
    const id = await made(f, ada);
    const { proposalId } = await proposed(f, ada, conversation, 'site_request_hold', {
      requestId: id,
    });
    for (const grant of await f.people.grantsFor(ada.id)) await f.people.remove(grant.id);
    await f.people.give(ada.id, 'requester', { kind: 'customer', id: customerId });
    await decided(f, ada, conversation, proposalId, 'accept').expect(403);
    expect(f.h.approvals.all().at(-1)?.status).toBe('pending');
    const owner = await f.person('owner@example.com', 'product_owner');
    expect((await controlsOf(f, owner, id)).held).toBeNull();
  });

  it('refuses Undo once the person lost the role that controls work', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const conversation = await current(f, ada.headers);
    const id = await made(f, ada);
    const { proposalId, call } = await proposed(f, ada, conversation, 'site_request_hold', {
      requestId: id,
    });
    await decided(f, ada, conversation, proposalId, 'accept').expect(200);
    await call;
    for (const grant of await f.people.grantsFor(ada.id)) await f.people.remove(grant.id);
    await f.people.give(ada.id, 'requester', { kind: 'customer', id: customerId });
    expect((await decided(f, ada, conversation, proposalId, 'undo')).status).toBeGreaterThanOrEqual(
      400,
    );
    const owner = await f.person('owner@example.com', 'product_owner');
    expect((await controlsOf(f, owner, id)).held).not.toBeNull();
  });

  it('gives a requester neither the control tools nor the owner’s reads', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const conversation = await current(f, ada.headers);
    const id = await made(f, ada);
    const tools = await toolsOf(f, ada, conversation);
    expect(
      tools
        .map((tool) => tool.name)
        .filter((name) => name.startsWith('site_request_') || name.startsWith('site_proposal_'))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['site_request_controls', 'site_request_progress']);
    const controls = tools.find((tool) => tool.name === 'site_request_controls');
    const proposals = tools.find((tool) => tool.name === 'site_work_proposals');
    await expect(controls?.handler({ productId, requestId: id }, {} as never)).rejects.toThrow();
    await expect(proposals?.handler({ productId }, {} as never)).rejects.toThrow();
  });

  it('reads the proposals and declines one through its card, which offers no undo', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const conversation = await current(f, ada.headers);
    const system: SystemActor = {
      kind: 'system',
      systemId: randomUUID(),
      name: 'Ticket boards',
      customerId,
    };
    const { proposal } = await getWorkItemProposals().propose(
      system,
      {
        kind: 'bug',
        draft: {
          title: 'Keep the draft',
          description: 'It disappears.',
          expected: 'Kept.',
          steps: '',
        },
        rationale: 'A ticket said so.',
        key: `monday:${randomUUID()}`,
        fileInProjectId: projectId,
      },
      EVERYONE,
    );
    const read = (await toolsOf(f, ada, conversation)).find(
      (tool) => tool.name === 'site_work_proposals',
    );
    const listed = (await read?.handler({ productId }, {} as never)) as {
      proposals: { id: string; title: string; status: string }[];
    };
    expect(listed.proposals).toEqual([
      expect.objectContaining({ id: proposal.id, title: 'Keep the draft', status: 'pending' }),
    ]);
    expect(JSON.stringify(listed)).not.toContain('It disappears.');
    const { proposalId, call } = await proposed(f, ada, conversation, 'site_proposal_decline', {
      proposalId: proposal.id,
      reason: 'Not now',
    });
    expect((await cardOf(f, ada, conversation, proposalId)).proposal?.['summary']).toBe(
      'Decline Proposal “Keep the draft”. This cannot be undone',
    );
    await decided(f, ada, conversation, proposalId, 'accept').expect(200);
    await call;
    expect(
      (await getWorkItemProposals().get(customerId, proposal.id, EVERYONE)).proposal.status,
    ).toBe('declined');
    expect((await cardOf(f, ada, conversation, proposalId)).undoable).toBe(false);
  });
});
