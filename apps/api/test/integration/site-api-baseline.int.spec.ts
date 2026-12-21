import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../src/agent-execution/core/ports/Conversations.port.js';
import type { AskAccess } from '../../src/shared/core/domain/ask-access.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { customerId, productId, projectId, clientId, repositoryId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
const write = () => ({ customerId, opId: randomUUID() });
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(resetAllPorts);

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 0 ? [] : [shape(value[0])];
  if (value === null) return null;
  if (typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, shape(entry)]),
    );
  return typeof value;
}

async function askTools(access: AskAccess) {
  const id = randomUUID();
  const conversation: ConversationView = {
    id,
    purpose: 'assist',
    type: 'ask',
    ref: { kind: 'ask' },
    askAccess: access,
    customerId,
    openedBy: 'ada@example.com',
    state: 'open',
    sessionKey: `assist:${id}`,
    live: false,
  };
  const mounted = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation, model: 'fake-model' });
  return [...mounted.allowedTools].toSorted((a, b) => a.localeCompare(b));
}

describe('what the site API must not change', () => {
  it.each([
    'full',
    'confined',
  ] as const)('Ask for operators at %s offers the same tools', async (access) => {
    const tools = await askTools(access);
    const pictures = tools.filter((name) => name.startsWith('mcp__pictures__'));
    expect(pictures).toEqual([
      'mcp__pictures__site_draw_diagram',
      'mcp__pictures__site_show_comparison',
      'mcp__pictures__site_show_image',
      'mcp__pictures__site_show_mockup',
    ]);
    expect(tools.filter((name) => !pictures.includes(name))).toMatchSnapshot();
  });

  it('preferences answer in the same shape', async () => {
    const reply = await request(h.app).get('/api/me/preferences/delivery.filters').set(person);
    expect(reply.status).toBe(200);
    expect(shape(reply.body)).toMatchSnapshot();
  });

  it('an area and product work are created with the same answers', async () => {
    h.product.mapOverrides.set(repositoryId, {
      status: 'ok',
      headSha: 'before',
      messages: [],
      areas: [],
    });
    const scope = await request(h.app)
      .put(`/api/product/products/${productId}/area-repositories`)
      .set(person)
      .send({ ...write(), repositoryIds: [repositoryId] });
    expect(scope.status).toBe(200);
    const area = await request(h.app)
      .post(`/api/product/products/${productId}/areas`)
      .set(person)
      .send({
        ...write(),
        title: 'Payments',
        newFunctionalArea: { repositoryId, purpose: 'Collect payments.' },
      });
    expect(area.status, JSON.stringify(area.body)).toBe(201);
    expect(shape(area.body)).toMatchSnapshot('area');
    const work = await request(h.app)
      .post(`/api/product/products/${productId}/work-items`)
      .set(person)
      .send({
        ...write(),
        projectId,
        areaIds: [area.body.data.id],
        keepAttachmentIds: [],
        draft: {
          kind: 'request',
          status: 'todo',
          customerId,
          clientId,
          projectIds: [projectId],
          title: 'Build payments',
          description: 'One cohesive change',
          functionalAreas: [],
        },
      });
    expect(work.status, JSON.stringify(work.body)).toBe(201);
    expect(shape(work.body)).toMatchSnapshot('work');
    const tree = await request(h.app)
      .get('/api/product/tree')
      .set(person)
      .query({ customerId, productId });
    expect(tree.status).toBe(200);
    expect(shape(tree.body)).toMatchSnapshot('tree');
  });

  it('an approval that does not exist is answered the same', async () => {
    const id = randomUUID();
    const read = await request(h.app).get(`/api/agent-approvals/${id}`).set(person);
    const approve = await request(h.app)
      .post(`/api/agent-approvals/${id}/approve`)
      .set(person)
      .send({});
    expect([read.status, shape(read.body), approve.status, shape(approve.body)]).toMatchSnapshot();
  });
});

describe('the main listener', () => {
  it.each([
    '/site/v1/me',
    '/api/site/v1/me',
    `/site/v1/products/${productId}/areas`,
    `/api/site/v1/products/${productId}/requests`,
  ])('serves nothing at %s', async (path) => {
    const agent = request(h.app);
    const replies = await Promise.all([
      agent.get(path).set(person),
      agent.post(path).set(person),
      agent.put(path).set(person),
      agent.patch(path).set(person),
      agent.delete(path).set(person),
    ]);
    expect(replies.map((reply) => reply.status)).toEqual([404, 404, 404, 404, 404]);
  });
});
