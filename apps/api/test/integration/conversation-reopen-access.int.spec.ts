import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { ConversationWorkspacesService } from '../../src/agent-execution/core/conversations/workspaces.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  findConversationCallers,
  getConversationCallers,
} from '../../src/agent-execution/core/ports/ConversationCallers.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import { registerConversationToolsets } from '../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import { registerConversationWorkspaces } from '../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const operator = { 'x-test-user': 'operator' };
type InContext = <T>(run: () => T) => T;

let h: TestHarness;
let people: FakePeopleStore;
let contexts: InContext[];
let realOpen: TestHarness['intake']['sessions']['open'];
let opening: MockInstance<TestHarness['intake']['sessions']['open']>;

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(async () => {
  people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  h = buildTestApp(people);
  for (const activityType of ['assist', 'target_chat']) {
    const assigned = await request(h.app).put('/api/activity-assignments').set(operator).send({
      activityType,
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: HOSTED_AGENT,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  }
  registerConversationToolsets(
    new ConversationToolsetsService({
      access: getConversationAccess,
      log: getAgentSessionLog,
      callers: findConversationCallers,
    }),
  );
  contexts = [];
  realOpen = h.intake.sessions.open.bind(h.intake.sessions);
  opening = vi.spyOn(h.intake.sessions, 'open').mockImplementation((input) => {
    contexts.push(AsyncLocalStorage.snapshot());
    return realOpen(input);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

async function parkedAskAbout(changeRequestId: string, who = operator) {
  const opened = await request(h.app)
    .post('/api/assist')
    .set(who)
    .send({ kind: 'cr', subjectId: changeRequestId });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  const { id, sessionKey } = opened.body.data as { id: string; sessionKey: string };
  await h.intake.sessions.untilOpen(sessionKey);
  await h.intake.sessions.close(sessionKey);
  return { id, sessionKey };
}

async function reopenedBySend(id: string, sessionKey: string, who = operator): Promise<InContext> {
  const sent = await request(h.app)
    .post(`/api/conversations/${id}/messages`)
    .set(who)
    .send({ text: 'Where does it stand?' });
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  await h.intake.sessions.untilOpen(sessionKey);
  await settle();
  const inSession = contexts.at(-1);
  if (inSession === undefined) throw new Error('no session was re-opened');
  return inSession;
}

async function workItemIn(project: string, title: string, attachmentIds: string[] = []) {
  const created = await request(h.app)
    .post('/api/work-items')
    .set(operator)
    .send({
      clientId,
      customerId,
      kind: 'request',
      title,
      description: 'Draft details',
      acceptanceCriteria: 'Review draft',
      projectIds: [project],
      attachmentIds,
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return (created.body as { data: { id: string } }).data.id;
}

async function aFile(filename: string): Promise<string> {
  const file = await h.attachments.create(
    {
      id: randomUUID(),
      customerId,
      filename,
      contentType: 'image/png',
      bytes: 4,
      sha256: 'a'.repeat(64),
      createdBy: 'operator',
    },
    Buffer.from('shot'),
  );
  return file.id;
}

describe('a parked Ask about a change request, re-opened by a 202 send', () => {
  it('answers explain_cr and delivers to its person after the sending call ended', async () => {
    const cr = await seedChangeRequest(h, { title: 'The first change', status: 'design' });
    const { id, sessionKey } = await parkedAskAbout(cr.id);
    const inSession = await reopenedBySend(id, sessionKey);
    const explained = await inSession(() =>
      h.intake.sessions.call(sessionKey, 'mcp__rogo-cr__explain_cr', { changeRequestId: cr.id }),
    );
    expect(JSON.stringify(explained)).toContain(cr.id);
    const join = await inSession(() =>
      getConversationAccess().canJoinRoom({ kind: 'person', sub: 'operator' }, sessionKey),
    );
    expect(join).toEqual({ ok: true });
  });
});

describe('a person held to one project, in work that outlives the call', () => {
  const sub = 'auth0|ada';
  const ada = { 'x-test-user': sub };
  const peer = 'auth0|bob';
  const bob = { 'x-test-user': peer };
  const siblingProject = randomUUID();
  const siblingRepository = randomUUID();
  let adaGrant: string;
  let pinned: string[];

  beforeEach(async () => {
    for (const [name, subject] of [
      ['Ada', sub],
      ['Bob', peer],
    ] as const) {
      const person = await people.create({
        name,
        identities: [{ provider: 'auth0', subject }],
      });
      const grant = await people.give(person.id, 'requester', { kind: 'project', id: projectId });
      if (subject === sub) adaGrant = grant.id;
    }
    const project = h.store.projects.get(projectId);
    const repository = h.store.repositories.get(repositoryId);
    if (!project || !repository) throw new Error('Missing fixture');
    h.store.projects.set(siblingProject, {
      ...project,
      id: siblingProject,
      name: 'Sibling project',
    });
    h.store.repositories.set(siblingRepository, {
      ...repository,
      id: siblingRepository,
      projectId: siblingProject,
      name: 'Sibling code',
    });
    pinned = [];
    registerConversationWorkspaces(
      new ConversationWorkspacesService({
        checkouts: {
          pinBranch: (id) => {
            pinned.push(id);
            return Promise.resolve({ sha: 'abcde0123456', branch: 'main', fellBack: false });
          },
          prepare: (id, pins) =>
            Promise.resolve({
              dirs: pins.map((pin) => ({
                ...pin,
                name: pin.repositoryId,
                path: `/data/${id}/${pin.repositoryId}`,
              })),
            }),
          release: () => Promise.resolve(),
        },
        logger: pino({ level: 'silent' }),
        store: getConversationStore,
      }),
    );
  });

  const askProject = async (who = ada) => {
    const opened = await request(h.app)
      .post('/api/assist')
      .set(who)
      .send({ kind: 'project', subjectId: projectId });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    return opened.body.data as { id: string; sessionKey: string };
  };

  const confinedToOwnCode = (id: string, sessionKey: string): void => {
    const { params } = h.intake.sessions.lastOpen(sessionKey);
    expect(params.confineReads).toBe(true);
    expect(params.permissionMode).toBe('default');
    expect(params.additionalDirectories).toEqual([`/data/${id}/${repositoryId}`]);
    expect(params.systemPromptAppend).not.toContain(siblingRepository);
    expect(params.systemPromptAppend).not.toContain('Sibling');
  };

  it('an Ask keeps its mounts and confinement when a 202 send re-opens it', async () => {
    await h.settings.override('ask.access', 'full');
    const { id, sessionKey } = await askProject();
    confinedToOwnCode(id, sessionKey);
    expect(pinned).toEqual([repositoryId]);
    await h.intake.sessions.close(sessionKey);

    await reopenedBySend(id, sessionKey, ada);

    expect(h.intake.sessions.opened).toHaveLength(2);
    confinedToOwnCode(id, sessionKey);
    expect(pinned).toEqual([repositoryId, repositoryId]);
  });

  it('a target chat opened by its first message is confined, and takes only files the person may see', async () => {
    const own = await aFile('own.png');
    const theirs = await aFile('theirs.png');
    const loose = await aFile('loose.png');
    await workItemIn(projectId, 'Draft visible', [own]);
    await workItemIn(siblingProject, 'Draft hidden', [theirs]);
    const state = { kind: 'request', clientId, projectIds: [projectId] };
    const started = await request(h.app)
      .post('/api/target-chats')
      .set(ada)
      .send({
        type: 'work_item',
        ref: { customerId, formId: 'new:request' },
        state,
        descriptor: {
          version: 1,
          purpose: 'Draft a request',
          fields: [{ key: 'title', label: 'Title', kind: 'text' }],
        },
      });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const { id, sessionKey } = started.body.data as { id: string; sessionKey: string };
    const send = (attachmentIds: string[]) =>
      request(h.app)
        .post(`/api/target-chats/${id}/messages`)
        .set(ada)
        .send({ text: 'See this', state, attachmentIds });

    expect((await send([theirs])).status).toBe(404);
    expect((await send([loose])).status).toBe(404);
    expect(h.intake.sessions.opened).toEqual([]);
    const sent = await send([own]);
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    await h.intake.sessions.untilOpen(sessionKey);
    await settle();

    const { params } = h.intake.sessions.lastOpen(sessionKey);
    expect(params.confineReads).toBe(true);
    expect(params.additionalDirectories).toEqual([`/data/${id}/${repositoryId}`]);
    expect(pinned).toEqual([repositoryId]);
    const inSession = contexts.at(-1);
    if (inSession === undefined) throw new Error('no session was opened');
    const lookup = () =>
      inSession(() => h.intake.sessions.call(sessionKey, 'work_items_search', { q: 'Draft' }));
    await expect(lookup()).resolves.toMatchObject({ workItems: [{ title: 'Draft visible' }] });
    await people.remove(adaGrant);
    await expect(lookup()).rejects.toMatchObject({ refusal: 'NOT_FOUND' });
  });

  it('a message that waits for the re-open is sent after it, and each tool call is checked for the person whose turn it is', async () => {
    await workItemIn(projectId, 'Draft visible');
    await workItemIn(siblingProject, 'Draft hidden');
    const { id, sessionKey } = await askProject();
    await h.intake.sessions.close(sessionKey);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    opening.mockImplementation(async (input) => {
      contexts.push(AsyncLocalStorage.snapshot());
      await gate;
      return realOpen(input);
    });
    const say = (who: Record<string, string>, text: string) =>
      request(h.app).post(`/api/conversations/${id}/messages`).set(who).send({ text });

    const first = await say(bob, 'Bob asks');
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const second = await say(ada, 'Ada asks');
    expect(second.status, JSON.stringify(second.body)).toBe(202);
    expect(h.intake.sessions.sent).toEqual([]);
    release?.();
    await h.intake.sessions.untilOpen(sessionKey);
    await vi.waitFor(() => {
      expect(h.intake.sessions.sent).toHaveLength(1);
    });
    expect(h.intake.sessions.lastOpen(sessionKey).params.initialPrompt).toContain('Bob asks');
    expect(h.intake.sessions.sent[0]?.text).toContain('Ada asks');

    const inSession = contexts.at(-1);
    if (inSession === undefined) throw new Error('no session was re-opened');
    const callers = getConversationCallers();
    const items = () =>
      inSession(() =>
        h.intake.sessions.call(sessionKey, 'mcp__rogo-work__list_work_items', { limit: 5 }),
      );
    const titles = async (): Promise<string[]> => {
      const listed = (await items()) as { workItems: { title: string }[] };
      return listed.workItems.map((item) => item.title);
    };
    expect(callers.current(sessionKey)).toBe(peer);
    expect(await titles()).toEqual(['Draft visible']);
    callers.consumed(sessionKey, sub);
    expect(await titles()).toEqual(['Draft visible']);
    await people.remove(adaGrant);
    await expect(titles()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    callers.consumed(sessionKey, peer);
    expect(await titles()).toEqual(['Draft visible']);
  });
});

describe('a parked Ask about a change request and a person who loses the grant', () => {
  it('answers explain_cr and delivers while the grant holds, and refuses both once it is gone', async () => {
    const sub = 'auth0|eve';
    const eve = { 'x-test-user': sub };
    const person = await people.create({
      name: 'Eve',
      identities: [{ provider: 'auth0', subject: sub }],
    });
    const grant = await people.give(person.id, 'engineer', { kind: 'customer', id: customerId });
    const cr = await seedChangeRequest(h, { title: 'The first change', status: 'design' });
    const { id, sessionKey } = await parkedAskAbout(cr.id, eve);
    const inSession = await reopenedBySend(id, sessionKey, eve);
    const explain = () =>
      inSession(() =>
        h.intake.sessions.call(sessionKey, 'mcp__rogo-cr__explain_cr', { changeRequestId: cr.id }),
      );
    const join = () =>
      inSession(() => getConversationAccess().canJoinRoom({ kind: 'person', sub }, sessionKey));

    expect(JSON.stringify(await explain())).toContain(cr.id);
    expect(await join()).toEqual({ ok: true });

    await people.remove(grant.id);

    await expect(explain()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await join()).ok).toBe(false);
  });
});
