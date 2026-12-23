import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import {
  callGuarded,
  type GuardWay,
  ToolErrorForModel,
  ToolRefusedError,
} from '../../src/agent-execution/core/conversations/tool-guard.js';
import { PeopleBook } from '../../src/agent-execution/core/domain/model-redaction.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getSiteStore } from '../../src/organization/core/ports/SiteStore.port.js';
import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

const editor: GuardWay = { way: 'editor', client: 'claude_code' };
const conversation: GuardWay = {
  way: 'conversation',
  conversationId: randomUUID(),
  customerId: TEST_IDS.customerId,
  model: 'm',
};

function call(name: string, sub: string, args: Record<string, unknown> = {}, way = editor) {
  const toolset = getToolset('rogo-ops');
  const tool = toolset.tools.find((t) => t.name === name);
  if (tool === undefined) throw new Error(name);
  return callGuarded(toolset, tool, args, {
    way,
    callerOf: () => sub,
    book: new PeopleBook(sub),
  }) as Promise<Record<string, unknown>>;
}

async function refused(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ToolRefusedError || error instanceof ToolErrorForModel) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

async function app() {
  const people = new FakePeopleStore();
  await people.bootstrap(['auth0|operator']);
  const reader = await people.create({
    name: 'Reader',
    identities: [{ provider: 'auth0', subject: 'auth0|reader' }],
  });
  await people.give(reader.id, 'engineer', { kind: 'customer', id: TEST_IDS.customerId });
  return buildTestApp(people);
}

it('an operator builds the org tree and registers, lists and removes a site from the editor', async () => {
  const h = await app();
  const op = 'auth0|operator';
  const client = await call('client_create', op, { name: 'Soltech' });
  expect(client).toMatchObject({ name: 'Soltech', created: true });
  expect(await call('client_create', op, { name: 'Soltech' })).toEqual({
    ...client,
    created: false,
  });
  const customer = await call('customer_create', op, { clientId: client['id'], name: 'NCR' });
  const product = await call('product_create', op, { customerId: customer['id'], name: 'Nexus' });
  const tree = await call('org_list', op);
  expect(JSON.stringify(tree)).toContain(String(product['id']));

  const certificate = (randomUUID() + randomUUID()).replaceAll('-', '');
  const site = await call('site_register', op, {
    customerId: customer['id'],
    name: 'nexus',
    link: 'https://nexus.example.com',
    accessTeam: 'shyfox',
    accessAudience: 'aud-1',
    certificate,
  });
  expect(await getSiteStore().byCertificate(certificate)).toMatchObject({ id: site['id'] });
  expect(h.audit.ofType('site.added')).toHaveLength(1);
  const listed = (await call('site_list', op))['sites'] as { id: string }[];
  expect(listed.map((s) => s.id)).toContain(site['id']);
  expect(
    await refused(
      call('site_register', op, {
        customerId: customer['id'],
        name: 'nexus',
        link: 'https://nexus.example.com',
        accessTeam: 'shyfox',
        accessAudience: 'aud-1',
        certificate,
      }),
    ),
  ).toBe('DUPLICATE_SITE');
  const invited = await call('site_person_invite', op, {
    siteId: site['id'],
    email: 'viewer@example.com',
    name: 'Viewer',
    role: 'viewer',
    place: { kind: 'product', id: product['id'] },
  });
  const people = (await call('site_people', op, { siteId: site['id'] })) as unknown as {
    id: string;
    emails: string[];
    grants: { role: string }[];
  }[];
  expect(people).toEqual([
    expect.objectContaining({
      id: invited['personId'],
      emails: ['viewer@example.com'],
      grants: [expect.objectContaining({ role: 'viewer' })],
    }),
  ]);
  await call('site_person_remove', op, { siteId: site['id'], personId: invited['personId'] });
  expect(await call('site_people', op, { siteId: site['id'] })).toEqual([]);
  await call('site_remove', op, { siteId: site['id'] });
  expect(await getSiteStore().byId(String(site['id']))).toBeNull();
  expect(await refused(call('customer_create', op, { clientId: randomUUID(), name: 'X' }))).toBe(
    'NOT_FOUND',
  );
});

it('refuses the operator tools to a person without the operator role and in a conversation', async () => {
  await app();
  expect(await refused(call('client_create', 'auth0|reader', { name: 'Soltech' }))).toBe(
    'FORBIDDEN',
  );
  expect(await refused(call('site_list', 'auth0|reader'))).toBe('FORBIDDEN');
  expect(
    await refused(call('client_create', 'auth0|operator', { name: 'Soltech' }, conversation)),
  ).toBe('FORBIDDEN');
});

it('edits an existing profile and effort without resetting unrelated settings', async () => {
  await app();
  const op = 'auth0|operator';
  const agentId = TEST_IDS.nullAgentId;
  const profile = 'headless-codex-gpt-6-1-sol';
  const settings = await call('agent_settings', op, { agentId });
  expect(settings['profiles']).toContainEqual(expect.objectContaining({ id: profile }));
  await call('agent_update', op, {
    agentId,
    patch: {
      type: 'model',
      configuration: { profile },
      effort: 'high',
      description: 'Primary',
    },
  });
  await call('agent_update', op, { agentId, patch: { effort: 'medium' } });
  expect(await call('agent_settings', op, { agentId })).toMatchObject({
    agent: { id: agentId, effort: 'medium', description: 'Primary', harness: 'codex' },
  });
  expect(
    await refused(
      call('agent_update', op, { agentId, patch: { configuration: { profile: 'missing' } } }),
    ),
  ).toBe('BAD_REQUEST');
});

it('edits and removes one scoped assignment without replacing the inherited defaults', async () => {
  await app();
  const op = 'auth0|operator';
  const scope = { scopeLevel: 'repository', scopeId: TEST_IDS.repositoryId };
  const body = {
    ...scope,
    activityType: 'developer',
    agentId: TEST_IDS.nullAgentId,
    panelMemberIds: [],
    assuranceLevel: 3,
  };
  const row = await call('assignment_set', op, body);
  expect((await call('assignments_list', op, scope))['assignments']).toContainEqual(
    expect.objectContaining(body),
  );
  await call('assignment_remove', op, { assignmentId: row['id'] });
  expect((await call('assignments_list', op, scope))['assignments']).toEqual([]);
  expect(await refused(call('assignment_set', op, { ...body, agentId: randomUUID() }))).toBe(
    'NOT_FOUND',
  );
});

it('keeps agent writes out of confined chats and checks administrator access', async () => {
  await app();
  const args = { agentId: TEST_IDS.nullAgentId, patch: { isActive: false } };
  expect(await refused(call('agent_update', 'auth0|reader', args))).toBe('FORBIDDEN');
  expect(await refused(call('agent_update', 'auth0|operator', args, conversation))).toBe(
    'FORBIDDEN',
  );
  expect(
    await refused(call('assignment_remove', 'auth0|reader', { assignmentId: randomUUID() })),
  ).toBe('FORBIDDEN');
});
