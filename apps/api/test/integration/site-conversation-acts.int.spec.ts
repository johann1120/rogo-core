import { randomUUID } from 'node:crypto';
import { siteFileReplySchema, siteRequestReplySchema } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import type { SessionEventBody } from '../../src/agent-execution/core/ports/session-tools.js';
import { getProductWorkService } from '../../src/product/core/work/ProductWorkService.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { clientId, customerId, productId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const place = (product: string = productId) => `/site/v1/products/${product}`;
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
  const assigned = await request(f.h.app).put('/api/activity-assignments').set(OPERATOR).send({
    activityType: 'assist',
    scopeLevel: 'customer',
    scopeId: customerId,
    agentId: HOSTED_AGENT,
  });
  expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  return f;
}

async function current(f: SiteFixture, headers: Headers): Promise<string> {
  const reply = await request(f.app).get(`${place()}/conversation`).set(headers).expect(200);
  return (reply.body as { data: { id: string } }).data.id;
}

async function sentFile(f: SiteFixture, who: Person, conversationId: string, name = 'notes.md') {
  const uploaded = await request(f.app)
    .post(`${place()}/conversation/files?name=${name}&contentType=text/markdown`)
    .set(who.headers)
    .set('content-type', 'application/octet-stream')
    .send(Buffer.from(`# ${name}\n`))
    .expect(201);
  const file = siteFileReplySchema.parse(uploaded.body).data;
  await request(f.app)
    .post(`${place()}/conversations/${conversationId}/messages`)
    .set(who.headers)
    .send({ clientId: randomUUID(), text: 'Here it is', fileIds: [file.id] })
    .expect(202);
  return file;
}

async function made(f: SiteFixture, who: Person, kind = 'request') {
  const reply = await request(f.app)
    .post(`${place()}/requests`)
    .set(who.headers)
    .send({ opId: randomUUID(), kind, title: 'Export', text: 'Export the list', projectId })
    .expect(201);
  return (reply.body as { data: { id: string; number: string | null } }).data;
}

async function detail(f: SiteFixture, who: Person, id: string) {
  const reply = await request(f.app).get(`${place()}/requests/${id}`).set(who.headers).expect(200);
  return siteRequestReplySchema.parse(reply.body).data;
}

async function proposed(
  f: SiteFixture,
  who: Person,
  conversationId: string,
  name: string,
  input: Record<string, unknown>,
) {
  const conversation = await getAskService().conversationOf(conversationId);
  if (conversation === null) throw new Error('no conversation');
  const mounted = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation, model: 'fake-model', opener: siteSubject(f.site.id, who.id) });
  const tool = mounted.toolsets.flatMap((server) => server.tools).find((one) => one.name === name);
  if (tool === undefined) throw new Error(`${name} not mounted`);
  expect(tool.inputSchema).not.toHaveProperty('customerId');
  expect(tool.inputSchema).not.toHaveProperty('destination');
  const before = f.h.approvals.all().length;
  const call = tool.handler({ opId: randomUUID(), reason: 'You asked for it.', ...input }, {
    callId: randomUUID(),
    emitEvent: (event: SessionEventBody) => {
      void getSessionHost().emit(keyOf(conversationId), event);
    },
  } as never);
  const outcome = call.then(
    () => null,
    (error: unknown) => error,
  );
  for (let i = 0; i < 50 && f.h.approvals.all().length === before; i += 1) await settle();
  await settle();
  const filed = f.h.approvals.all().at(-1);
  return { proposalId: filed?.id ?? '', call, outcome, filed: f.h.approvals.all().length > before };
}

function decided(
  f: SiteFixture,
  who: Person,
  conversationId: string,
  proposalId: string,
  action: 'accept' | 'undo',
) {
  return request(f.app)
    .post(`${place()}/conversations/${conversationId}/proposals/${proposalId}/${action}`)
    .set(who.headers);
}

async function cardOf(f: SiteFixture, who: Person, conversationId: string, proposalId: string) {
  const reply = await request(f.app)
    .get(`${place()}/conversations/${conversationId}/events?after=0`)
    .set(who.headers)
    .expect(200);
  const events = (reply.body as { data: { events: Record<string, unknown>[] } }).data.events;
  return {
    proposal: events.find((event) => event['type'] === 'proposal' && event['id'] === proposalId),
    outcome: events.findLast(
      (event) => event['type'] === 'proposal.decided' && event['id'] === proposalId,
    )?.['outcome'],
  };
}

describe('site conversation acts: a conversation file', () => {
  it('attaches it to a request after acceptance, names both on the card, and undoes it', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const file = await sentFile(f, ada, id);
    const target = await made(f, ada);
    const { proposalId, call } = await proposed(f, ada, id, 'site_file_attach', {
      conversationFileId: file.id,
      toKind: 'request',
      requestId: target.id,
      fileName: 'lies.exe',
    });
    const card = await cardOf(f, ada, id, proposalId);
    expect(card.proposal?.['summary']).toBe(
      `Attach “notes.md” to Request ${target.number ?? ''} Export`,
    );
    expect((await detail(f, ada, target.id)).files).toEqual([]);
    await decided(f, ada, id, proposalId, 'accept').expect(200);
    await call;
    expect((await detail(f, ada, target.id)).files.map((one) => one.id)).toEqual([file.id]);
    await decided(f, ada, id, proposalId, 'undo').expect(200);
    expect((await detail(f, ada, target.id)).files).toEqual([]);
    await decided(f, ada, id, proposalId, 'undo').expect(200);
    expect(await getAttachments().ownersOf(file.id)).toHaveLength(1);
  });

  it('attaches it to a grouped request, and to an area', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const repository = await f.repository(f.siblingProjectId);
    f.h.intake.checkouts.addRepository(repository, 'Second');
    const grouped = await getProductWorkService().create({
      customerId,
      productId,
      projectId,
      areaIds: [],
      opId: randomUUID(),
      by: { kind: 'person', sub: siteSubject(f.site.id, ada.id) },
      draft: {
        kind: 'request',
        status: 'todo',
        customerId,
        clientId,
        projectIds: [projectId],
        title: 'Export invoices',
        description: 'Export invoices monthly',
        functionalAreas: [],
      },
      keepAttachmentIds: [],
      parts: [
        { projectId, title: 'Collect invoices', text: 'Collect', functionalAreas: [], after: [] },
        {
          projectId: f.siblingProjectId,
          title: 'Show invoices',
          text: 'Display',
          functionalAreas: [],
          after: [projectId],
        },
      ],
    });
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const id = await current(f, ada.headers);
    const file = await sentFile(f, ada, id);
    for (const input of [
      { toKind: 'request', requestId: grouped.id },
      { toKind: 'area', areaId: area.id },
    ]) {
      const { proposalId, call } = await proposed(f, ada, id, 'site_file_attach', {
        conversationFileId: file.id,
        ...input,
      });
      await decided(f, ada, id, proposalId, 'accept').expect(200);
      await call;
      expect((await cardOf(f, ada, id, proposalId)).outcome).toBe('accepted');
    }
    expect((await detail(f, ada, grouped.id)).files.map((one) => one.id)).toEqual([file.id]);
    expect(
      (await getAttachments().ofOwner({ kind: 'area', id: area.id })).map((one) => one.id),
    ).toEqual([file.id]);
    const { proposalId } = await proposed(f, ada, id, 'site_file_attach', {
      conversationFileId: file.id,
      toKind: 'area',
      areaId: area.id,
    });
    expect((await cardOf(f, ada, id, proposalId)).proposal?.['summary']).toBe(
      'Attach “notes.md” to Area Payments',
    );
  });

  it('refuses a file that is not in this conversation, and a destination it cannot read', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester', { kind: 'product', id: productId });
    const bob = await f.person('bob@example.com', 'requester');
    const theirs = await sentFile(f, bob, await current(f, bob.headers), 'theirs.md');
    const id = await current(f, ada.headers);
    const mine = await sentFile(f, ada, id);
    const target = await made(f, ada);
    for (const input of [
      { conversationFileId: theirs.id, toKind: 'request', requestId: target.id },
      { conversationFileId: mine.id, toKind: 'request', requestId: randomUUID() },
    ]) {
      const { proposalId, call } = await proposed(f, ada, id, 'site_file_attach', input);
      await decided(f, ada, id, proposalId, 'accept');
      await call.catch(() => null);
      expect((await cardOf(f, ada, id, proposalId)).outcome).toBe('failed');
    }
    const elsewhere = await proposed(f, ada, id, 'site_file_attach', {
      conversationFileId: mine.id,
      toKind: 'area',
      areaId: randomUUID(),
    });
    expect(elsewhere.filed).toBe(false);
    expect(await elsewhere.outcome).toMatchObject({ code: 'NOT_FOUND' });
    expect((await detail(f, ada, target.id)).files).toEqual([]);
    expect(await getAttachments().ownersOf(theirs.id)).toHaveLength(1);
  });

  it('answers a repeated call with the same card, and a repeated accept once', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    const file = await sentFile(f, ada, id);
    const target = await made(f, ada);
    const input = {
      opId: randomUUID(),
      conversationFileId: file.id,
      toKind: 'request',
      requestId: target.id,
    };
    const first = await proposed(f, ada, id, 'site_file_attach', input);
    const filed = f.h.approvals.all().length;
    const again = await proposed(f, ada, id, 'site_file_attach', input);
    expect(again.filed).toBe(false);
    expect(f.h.approvals.all()).toHaveLength(filed);
    await decided(f, ada, id, first.proposalId, 'accept').expect(200);
    await decided(f, ada, id, first.proposalId, 'accept').expect(200);
    await first.call;
    await again.call;
    expect((await detail(f, ada, target.id)).files).toHaveLength(1);
  });
});

describe('site conversation acts: a note on a request', () => {
  it('adds a note after acceptance and takes it away on undo', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await current(f, ada.headers);
    for (const kind of ['request', 'idea']) {
      const target = await made(f, ada, kind);
      const { proposalId, call } = await proposed(f, ada, id, 'site_note_add', {
        requestId: target.id,
        text: 'Monthly is enough',
      });
      expect((await cardOf(f, ada, id, proposalId)).proposal?.['summary']).toMatch(
        /^Add the note “Monthly is enough” to Request /,
      );
      await decided(f, ada, id, proposalId, 'accept').expect(200);
      await call;
      expect((await detail(f, ada, target.id)).notes.map((note) => note.text)).toEqual([
        'Monthly is enough',
      ]);
      await decided(f, ada, id, proposalId, 'undo').expect(200);
      expect((await detail(f, ada, target.id)).notes).toEqual([]);
    }
  });
});
