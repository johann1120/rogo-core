import { randomUUID } from 'node:crypto';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { ConversationWorkspacesService } from '../../src/agent-execution/core/conversations/workspaces.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import {
  getConversationAccess,
  withSessionGrants,
} from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import { registerConversationToolsets } from '../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import {
  registerConversationWorkspaces,
  scopedWorkspace,
  type WorkspaceNeed,
} from '../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getTargetChatService } from '../../src/work-tracking/core/target-chat/TargetChatService.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { projectId, repositoryId, customerId, productId, clientId } = TEST_IDS;
const otherProject = randomUUID();
const otherRepository = randomUUID();
const subject = 'auth0|ada';
const ada = { 'x-test-user': subject };
const operator = { 'x-test-user': 'operator' };
const state = { kind: 'request', clientId, projectIds: [projectId] };
const target = {
  type: 'work_item',
  ref: { customerId, formId: 'new:request' },
  state,
  descriptor: {
    version: 1,
    purpose: 'Draft a request',
    fields: [{ key: 'title', label: 'Title', kind: 'text' }],
  },
};
let people: FakePeopleStore;
let grantId: string;
let personId: string;
let h: TestHarness;
let pinned: string[];

beforeEach(async () => {
  people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  personId = (await people.create({ name: 'Ada', identities: [{ provider: 'auth0', subject }] }))
    .id;
  grantId = (await people.give(personId, 'requester', { kind: 'project', id: projectId })).id;
  h = buildTestApp(people);
  await h.settings.override('ask.access', 'full');
  const project = h.store.projects.get(projectId);
  const repository = h.store.repositories.get(repositoryId);
  if (!project || !repository) throw new Error('Missing fixture');
  h.store.projects.set(otherProject, { ...project, id: otherProject, name: 'Sibling project' });
  h.store.repositories.set(otherRepository, {
    ...repository,
    id: otherRepository,
    projectId: otherProject,
    name: 'Sibling code',
  });
  for (const activityType of ['assist', 'target_chat']) {
    const assigned = await request(h.app).put('/api/activity-assignments').set(operator).send({
      activityType,
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: '00000000-0000-4000-8000-000000000030',
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  }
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
  registerConversationToolsets(
    new ConversationToolsetsService({ access: getConversationAccess, log: getAgentSessionLog }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

const ask = (id: string, who = ada) =>
  request(h.app).post('/api/assist').set(who).send({ kind: 'project', subjectId: id });
const openTarget = (draft: unknown = state) =>
  request(h.app)
    .post('/api/target-chats')
    .set(ada)
    .send({ ...target, state: draft });

describe('Ask and target chat use current grants', () => {
  it('restricts live worktrees to folders tied to an allowed repository', async () => {
    const needs: WorkspaceNeed[] = [
      { kind: 'folder', repositoryId, name: 'Own worktrees', path: '/own' },
      { kind: 'folder', repositoryId: otherRepository, name: 'Sibling worktrees', path: '/other' },
      { kind: 'folder', name: 'Unknown worktrees', path: '/unknown' },
    ];
    const mounted = await withSessionGrants(subject, true, () =>
      scopedWorkspace(customerId, needs),
    );
    expect(mounted).toEqual([needs[0]]);
  });

  it('confines a project Ask even when the configured preset is full, checks project reach, and rechecks on reopen', async () => {
    const outside = await ask(otherProject);
    expect(outside.status, JSON.stringify(outside.body)).toBe(404);
    expect(JSON.stringify(outside.body)).not.toContain('Sibling');
    const opened = await ask(projectId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const { id, sessionKey } = opened.body.data as { id: string; sessionKey: string };
    const params = h.intake.sessions.lastOpen(sessionKey).params;
    expect(params.permissionMode).toBe('default');
    expect(params.confineReads).toBe(true);
    expect(params.allowedTools).not.toContain('mcp__rogo-ops__bench_start');
    expect(params.additionalDirectories).toEqual([`/data/${id}/${repositoryId}`]);
    expect(params.systemPromptAppend).not.toContain(otherRepository);
    expect(params.systemPromptAppend).not.toContain('Sibling');
    expect(pinned).toEqual([repositoryId]);
    await h.intake.sessions.close(sessionKey);
    await getAskService().reopen(id, 'Again');
    expect(pinned).toEqual([repositoryId, repositoryId]);
    await h.intake.sessions.close(sessionKey);
    await people.remove(grantId);
    await expect(getAskService().reopen(id, 'After removal')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(h.intake.sessions.opened).toHaveLength(2);
    expect(pinned).toHaveLength(2);
  });

  it('keeps the all-access preset and isolates the old transcript after a narrower grant replaces it', async () => {
    await people.remove(grantId);
    const full = await people.give(personId, 'super_admin', { kind: 'everything' });
    const opened = await ask(projectId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const { id, sessionKey } = opened.body.data as { id: string; sessionKey: string };
    expect(h.intake.sessions.lastOpen(sessionKey).params.permissionMode).toBe('bypassPermissions');
    await h.intake.sessions.close(sessionKey);
    await people.remove(full.id);
    await people.give(personId, 'requester', { kind: 'product', id: productId });
    await expect(getAskService().reopen(id, 'Again')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const replacement = await ask(projectId);
    expect(replacement.status, JSON.stringify(replacement.body)).toBe(201);
    expect(replacement.body.data.id).not.toBe(id);
    expect(
      h.intake.sessions.lastOpen(replacement.body.data.sessionKey as string).params.permissionMode,
    ).toBe('default');
  });

  it('rejects a sibling project on open and before the echo, binds target tools to fresh grants, and refuses a revoked reopen', async () => {
    for (const [id, title] of [
      [projectId, 'Draft visible'],
      [otherProject, 'Draft hidden'],
    ]) {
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
          projectIds: [id],
        });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
    }
    const other = { ...state, projectIds: [otherProject] };
    expect((await openTarget(other)).status).toBe(404);
    expect(h.targetChats.conversations.size).toBe(0);
    const started = await openTarget();
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const { id, sessionKey } = started.body.data as { id: string; sessionKey: string };
    const send = (values: unknown) =>
      request(h.app)
        .post(`/api/target-chats/${id}/messages`)
        .set(ada)
        .send({ text: 'Start', state: values });
    expect((await send(other)).status).toBe(404);
    expect(h.intake.sessions.opened).toEqual([]);
    expect(await getAgentSessionLog().readSince(sessionKey, 0)).toEqual([]);
    const sent = await send(state);
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    await vi.waitFor(() => {
      expect(h.intake.sessions.opened).toHaveLength(1);
    });
    expect(pinned).toEqual([repositoryId]);
    expect(h.intake.sessions.lastOpen(sessionKey).params.confineReads).toBe(true);
    const lookup = () => h.intake.sessions.call(sessionKey, 'work_items_search', { q: 'Draft' });
    await expect(lookup()).resolves.toMatchObject({ workItems: [{ title: 'Draft visible' }] });
    await people.remove(grantId);
    await expect(lookup()).rejects.toMatchObject({ refusal: 'NOT_FOUND' });
    await expect(getTargetChatService().reopen(id, 'Again')).rejects.toMatchObject({
      refusal: 'NOT_FOUND',
    });
    expect(
      (await getConversationAccess().canJoinRoom({ kind: 'person', sub: subject }, sessionKey)).ok,
    ).toBe(false);
    expect(h.intake.sessions.opened).toHaveLength(1);
  });

  it('rejects missing or unreadable grants before the session and mounted context', async () => {
    vi.spyOn(people, 'grantsFor').mockRejectedValue(new Error('unavailable'));
    const failed = await ask(projectId);
    expect(failed.status).toBe(503);
    expect((await openTarget()).status).toBe(503);
    expect(h.intake.sessions.opened).toHaveLength(0);
    expect(h.targetChats.conversations.size).toBe(0);
    expect(pinned).toEqual([]);
  });
});
