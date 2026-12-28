import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  registerRepositoryQuestions,
  resetRepositoryQuestions,
} from '../../src/models/core/ports/RepositoryQuestions.port.js';
import { RepositoryQuestionService } from '../../src/models/core/repository-questions/service.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { customerId, repositoryId, clientId } = TEST_IDS;
const question = "Where is a customer's language preference stored and consumed?";
const owner = 'ada@example.com';
let h: TestHarness;
let grants: FakeGrants;
let pending = false;
let active = 0;

beforeEach(() => {
  pending = false;
  active = 0;
  h = buildTestApp();
  grants = new FakeGrants().grant(owner, 'requester', { kind: 'client', id: clientId });
  registerGrants(grants);
  registerRepositoryQuestions(
    new RepositoryQuestionService({
      resolve: async (request) => {
        const repositories = [];
        for (const selection of request.repositories) {
          if (!(await request.authorize(selection.repositoryId)))
            return { ok: false, failure: 'forbidden' };
          repositories.push({
            ...selection,
            product: 'Accounts',
            revision: 'a'.repeat(40),
            aliases: [],
            responsibilities: 'Store preferences',
          });
        }
        return { ok: true, repositories };
      },
      run: async ({ signal }, repo) => {
        if (pending && signal && !signal.aborted) {
          active++;
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          });
          active--;
        }
        return {
          ...repo,
          sessionId: randomUUID(),
          status: 'supported',
          finding: repo.repositoryId === repositoryId ? 'Stored on user' : 'Stored in browser',
          uncertainty: '',
          evidence: [{ path: 'settings.ts', fromLine: 1, toLine: 2 }],
        };
      },
      synthesize: (request, answers) =>
        Promise.resolve(
          `${request.question} Conflicting evidence: ${answers.map((row) => row.finding).join(', ')}`,
        ),
    }),
  );
});
afterEach(() => {
  resetRepositoryQuestions();
  resetAllPorts();
});

async function mount(
  openedBy = owner,
  customer: string = customerId,
  askAccess: 'site' | 'confined' = 'confined',
) {
  const id = randomUUID();
  const mounted = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({
    model: 'fake',
    conversation: {
      id,
      purpose: 'assist',
      type: 'ask',
      ref: { kind: 'ask' },
      askAccess,
      customerId: customer,
      openedBy,
      state: 'open',
      sessionKey: `assist:${id}`,
      live: false,
    },
  });
  const tools = mounted.toolsets.find((set) => set.serverName === 'product')?.tools ?? [];
  return {
    tools,
    call: (name: string, input: Record<string, unknown>) => {
      const tool = tools.find((row) => row.name === name);
      if (!tool) throw new Error(`missing ${name}`);
      return tool.handler(input, undefined as never);
    },
  };
}
it('returns both conflicting findings and leaves Product and Monday untouched', async () => {
  const another = randomUUID();
  const repo = h.store.repositories.get(repositoryId);
  if (!repo) throw new Error('Missing fixture');
  h.store.repositories.set(another, { ...repo, id: another, name: 'other' });
  const { call } = await mount();
  const lookup = (await call('repository_ask', {
    repositoryIds: [repositoryId, another],
    question,
  })) as { questionId: string };
  await vi.waitFor(async () => {
    expect(await call('repository_answer', { questionId: lookup.questionId })).toMatchObject({
      state: 'complete',
      answer: expect.stringContaining('Conflicting evidence: Stored on user, Stored in browser'),
      answers: [
        { repositoryId, evidence: [{ path: 'settings.ts' }] },
        { repositoryId: another, evidence: [{ path: 'settings.ts' }] },
      ],
    });
  });
  expect(h.tickets.boards.calls).toHaveLength(0);
  expect(h.store.changeRequests.size).toBe(0);
  expect(h.proposals.proposals.size).toBe(0);
  expect(await h.workItems.listSources(customerId, EVERYONE)).toHaveLength(0);
});
it('confines a Nexus question to that product even when a sibling product has the same customer and name', async () => {
  const { productId, projectId } = TEST_IDS;
  const repo = h.store.repositories.get(repositoryId);
  const project = h.store.projects.get(projectId);
  const product = h.store.products.get(productId);
  if (!repo || !project || !product) throw new Error('Missing fixture');
  const sibling = randomUUID(),
    otherProject = randomUUID(),
    otherRepo = randomUUID();
  h.store.products.set(productId, { ...product, name: 'Nexus' });
  h.store.products.set(sibling, { ...product, id: sibling, name: 'Nexus' });
  h.store.projects.set(otherProject, { ...project, id: otherProject, productId: sibling });
  h.store.repositories.set(otherRepo, { ...repo, id: otherRepo, projectId: otherProject });
  const { call } = await mount();
  const input = { question, repositoryIds: [repositoryId] };
  await expect(call('repository_ask', { ...input, productId: sibling })).rejects.toThrow();
  await expect(
    call('repository_ask', { ...input, repositoryIds: [repositoryId, otherRepo] }),
  ).rejects.toThrow();
  const { questionId } = (await call('repository_ask', { ...input, productId })) as {
    questionId: string;
  };
  h.store.repositories.set(repositoryId, { ...repo, projectId: otherProject });
  await expect(call('repository_answer', { questionId })).rejects.toThrow();
});
it('refuses site tools, path overrides, a second customer under the same client and revoked access', async () => {
  const site = await mount(owner, customerId, 'site');
  expect(site.tools.filter((row) => row.name.startsWith('repository_'))).toHaveLength(0);
  const { call } = await mount();
  const input = { question, repositoryIds: [repositoryId] };
  await expect(
    call('repository_ask', { ...input, root: '/tmp', revision: 'main' }),
  ).rejects.toThrow();
  const { questionId } = (await call('repository_ask', input)) as { questionId: string };
  const other = randomUUID();
  const customer = h.store.customers.get(customerId);
  if (!customer) throw new Error('Missing customer');
  h.store.customers.set(other, { ...customer, id: other });
  const foreign = await mount(owner, other);
  await expect(foreign.call('repository_ask', input)).rejects.toThrow();
  await expect(foreign.call('repository_answer', { questionId })).rejects.toThrow();
  grants.revokeAll(owner);
  await expect(call('repository_answer', { questionId })).rejects.toThrow();
  await expect(call('repository_ask', input)).rejects.toThrow();
});
it.each([
  owner,
  'manager',
])('lets only the owner or manager stop and release active work (%s)', async (who) => {
  pending = true;
  grants.grant('viewer', 'viewer', customerId).grant('manager', 'product_owner', customerId);
  const { call } = await mount();
  const { questionId } = (await call('repository_ask', {
    repositoryIds: [repositoryId],
    question,
  })) as { questionId: string };
  await vi.waitFor(() => {
    expect(active).toBe(1);
  });
  const viewer = await mount('viewer');
  await expect(viewer.call('repository_cancel', { questionId })).rejects.toThrow();
  expect(active).toBe(1);
  const authorized = await mount(who);
  await authorized.call('repository_cancel', { questionId });
  await vi.waitFor(async () => {
    expect(await call('repository_answer', { questionId })).toMatchObject({ state: 'stopped' });
  });
  expect(active).toBe(0);
});
