// Proposed work items through their tools and routes, against the fakes
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.7): a customer's System proposes on
// `/api/mcp` into its customer, an operations System on `/api/mcp/ops` into its proposals customer;
// nothing is filed until a person accepts on `/api/work-item-proposals`, when the work item is
// created as that person with the System as reporter. One proposal per System and key; the accept
// is written before the filing, and a filing that did not finish is filed again only by File it.
// A review follow-up with a model-written title and summary (CR-12) is a plain-text draft like any
// other: proposed by the Review follow-ups System, accepted by a person, its finding kept whole.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ORIGINAL_FINDING_MARKER, splitOriginalFinding } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  followUpKey,
  REVIEW_FOLLOW_UPS_SYSTEM_ID,
  WorkItemReviewFollowUps,
  type WorkItemReviewFollowUpsDeps,
} from '../../src/change-requests/core/review-protocol/follow-ups.js';
import { registerWorkItemCreator } from '../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemProposals } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { WorkItemCreatorService } from '../../src/work-tracking/core/work-items/work-item-creator.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

function codeOf(result: ToolResult): string | undefined {
  return (json(result)['error'] as { code?: string } | undefined)?.code;
}

function base() {
  const now = new Date('2026-09-01');
  return { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
}

const TECH_DEBT = {
  kind: 'tech_debt',
  title: 'Raise the developer’s turn cap',
  description: 'It costs a failed attempt per CR.',
  cost: 'A failed attempt per CR',
  proposedFix: 'Raise the cap',
  rationale: 'Three runs this week hit the cap.',
};

describe('proposed work items', () => {
  let h: TestHarness;
  let customerId: string;
  let otherCustomer: string;
  let otherProject: string;
  let crId: string;
  let analyst: Client;
  let ops: Client;
  const clients: Client[] = [];

  async function connect(user: string, path: string): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${path}`),
      { requestInit: { headers: { 'x-test-user': user } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  const call = async (
    client: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> => (await client.callTool({ name, arguments: args })) as ToolResult;

  async function propose(client: Client, args: Record<string, unknown>): Promise<string> {
    const result = await call(client, 'work_item_propose', args);
    expect(result.isError).toBeFalsy();
    return String(json(result)['id']);
  }

  const accept = (id: string, body: Record<string, unknown>) =>
    request(h.app).post(`/api/work-item-proposals/${id}/accept`).set(PERSON).send(body);

  beforeEach(async () => {
    h = buildTestApp();
    customerId = TEST_IDS.customerId;
    otherCustomer = randomUUID();
    const product = randomUUID();
    otherProject = randomUUID();
    h.store.customers.set(otherCustomer, {
      ...base(),
      id: otherCustomer,
      clientId: TEST_IDS.clientId,
      name: 'Another',
    });
    h.store.products.set(product, { ...base(), id: product, customerId: otherCustomer, name: 'P' });
    h.store.projects.set(otherProject, {
      ...base(),
      id: otherProject,
      productId: product,
      name: 'Q',
    });
    await h.systems.add({
      name: 'Analyst',
      auth0ClientId: 'analyst-client',
      customerId,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Elsewhere',
      auth0ClientId: 'else-client',
      customerId: otherCustomer,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      proposesForCustomerId: customerId,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Unset ops',
      auth0ClientId: 'unset-ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    crId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
        'tester',
      )
    ).id;
    analyst = await connect('analyst-client@clients', '/api/mcp');
    ops = await connect('ops-client@clients', '/api/mcp/ops');
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetAllPorts();
  });

  it('a customer’s System and an operations System propose into their customer; nothing is filed', async () => {
    const fromAnalyst = await call(analyst, 'work_item_propose', {
      ...TECH_DEBT,
      key: 'analyst/turn-cap',
      changeRequestId: crId,
    });
    expect(fromAnalyst.isError).toBeFalsy();
    const analystId = String(json(fromAnalyst)['id']);
    expect(json(fromAnalyst)).toMatchObject({
      key: 'analyst/turn-cap',
      kind: 'tech_debt',
      status: 'pending',
      link: `http://web.test/work-item-proposals/${analystId}`,
      workItemRef: null,
    });

    const fromOps = await call(ops, 'work_item_propose', {
      kind: 'request',
      title: 'Switch the fast tier’s fallback',
      description: 'GPT-6-Luna leads Sonnet 5.5 on the leaderboard.',
      rationale: 'The leaderboard moved.',
      key: 'models/fast-fallback',
      proposedBy: 'models',
    });
    expect(fromOps.isError).toBeFalsy();
    expect(json(fromOps)).toMatchObject({ status: 'pending', key: 'models/fast-fallback' });

    expect(h.workItems.items.size).toBe(0);
    const listed = await request(h.app)
      .get('/api/work-item-proposals')
      .query({ customerId })
      .set(PERSON);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toEqual([
      expect.objectContaining({
        key: 'models/fast-fallback',
        proposer: expect.objectContaining({ kind: 'system', name: 'Rogo ops bots' }),
        proposedBy: 'models',
        changeRequestId: null,
      }),
      expect.objectContaining({
        key: 'analyst/turn-cap',
        proposer: expect.objectContaining({ kind: 'system', name: 'Analyst' }),
        changeRequestId: crId,
        changeRequestRef: expect.stringMatching(/^CR-\d+$/),
        draft: expect.objectContaining({ cost: 'A failed attempt per CR' }),
      }),
    ]);

    const customer = await request(h.app)
      .get(`/api/work-item-proposals/${analystId}/customer`)
      .set(PERSON);
    expect(customer.body.data).toEqual({ customerId });
    const one = await request(h.app)
      .get(`/api/work-item-proposals/${analystId}`)
      .query({ customerId })
      .set(PERSON);
    expect(one.body.data).toMatchObject({ id: analystId, key: 'analyst/turn-cap' });
    const elsewhere = await request(h.app)
      .get(`/api/work-item-proposals/${analystId}`)
      .query({ customerId: otherCustomer })
      .set(PERSON);
    expect(elsewhere.status).toBe(404);
  });

  // Phase 0 baseline (_plans/work-item-kind-fields.md): a valid draft of each kind is kept as
  // sent — its description exact, its own fields, nothing added.
  it.each([
    { kind: 'request', fields: { requestType: 'change', why: 'Operators ask weekly.' } },
    {
      kind: 'bug',
      fields: {
        expected: 'The pane stays.',
        severity: 'low',
        steps: 'Save twice.',
        environment: 'Safari 19',
        evidence: 'A screen recording.',
      },
    },
    {
      kind: 'tech_debt',
      fields: {
        cost: 'Slow builds',
        proposedFix: 'Cache them',
        foundIn: 'CR-3',
        category: 'tests',
      },
    },
  ])('keeps a valid $kind draft as it was proposed', async ({ kind, fields }) => {
    const draft = {
      title: `A ${kind}`,
      description: `What the ${kind} is.\n\nA second paragraph.`,
      acceptanceCriteria: 'It is done',
      ...fields,
    };
    const id = await propose(analyst, {
      kind,
      ...draft,
      rationale: 'Seen twice.',
      key: `analyst/${kind}`,
    });
    const one = await request(h.app)
      .get(`/api/work-item-proposals/${id}`)
      .query({ customerId })
      .set(PERSON);
    expect(one.status).toBe(200);
    expect(one.body.data).toMatchObject({ kind, draft });
    expect(one.body.data.draft).toEqual(draft);
  });

  // Phase 1.3 (_plans/work-item-kind-fields.md): a draft's field its kind does not take is kept in
  // its description under "Other fields" — read back so on the proposal and, accepted, on the work
  // item — never dropped.
  it.each([
    { kind: 'bug', fields: { expected: 'It loads.' }, other: { foundIn: 'CR-7' } },
    { kind: 'request', fields: {}, other: { severity: 'high' } },
    { kind: 'tech_debt', fields: { cost: 'Slow builds' }, other: { expected: 'Fast builds' } },
    { kind: 'request', fields: {}, other: { reporter: 'someone@example.com' } },
  ])('keeps a $kind draft’s $other under "Other fields", proposed and accepted', async (c) => {
    const [[field, value]] = Object.entries(c.other) as [[string, string]];
    const title = `A ${c.kind} with more`;
    const kept = `What it is.\n\n## Other fields\n\n${field}: ${value}`;
    const id = await propose(analyst, {
      kind: c.kind,
      title,
      description: 'What it is.',
      ...c.fields,
      ...c.other,
      rationale: 'Seen twice.',
      key: `analyst/other-${c.kind}-${field}`,
    });
    const one = await request(h.app)
      .get(`/api/work-item-proposals/${id}`)
      .query({ customerId })
      .set(PERSON);
    expect(one.status).toBe(200);
    expect(one.body.data.draft).toEqual({ title, description: kept, ...c.fields });

    const accepted = await accept(id, { customerId, projectId: TEST_IDS.projectId });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const workItemId = String(accepted.body.data.workItem.id);
    expect(h.workItems.items.get(workItemId)).toMatchObject({ description: kept, ...c.fields });
  });

  it('refuses a draft its other fields take over the description’s limit, naming `description`', async () => {
    const refused = await call(analyst, 'work_item_propose', {
      kind: 'request',
      title: 'Too much',
      description: 'x'.repeat(19_990),
      reporter: 'someone@example.com',
      rationale: 'Seen twice.',
      key: 'analyst/too-much',
    });
    expect(codeOf(refused)).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(json(refused))).toContain('"field":"description"');
    expect(h.proposals.proposals.size).toBe(0);
  });

  it('answers a System its own proposals, never the work item’s title or text', async () => {
    await propose(ops, { ...TECH_DEBT, key: 'models/turn-cap' });
    await propose(analyst, { ...TECH_DEBT, key: 'analyst/turn-cap' });
    const mine = await call(ops, 'work_item_proposals', {});
    expect(mine.isError).toBeFalsy();
    const proposals = json(mine)['proposals'] as Record<string, unknown>[];
    expect(proposals.map((p) => p['key'])).toEqual(['models/turn-cap']);
    expect(Object.keys(proposals[0] ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'createdAt',
      'decidedAt',
      'id',
      'key',
      'kind',
      'link',
      'status',
      'workItemRef',
    ]);
    const analysts = json(await call(analyst, 'work_item_proposals', {}))['proposals'];
    expect((analysts as { key: string }[]).map((p) => p.key)).toEqual(['analyst/turn-cap']);
  });

  it('refuses an Epic, a draft the form would refuse, an unset proposals customer and another customer’s CR', async () => {
    // The MCP server refuses an argument its input schema refuses before the tool runs.
    const epic = await call(ops, 'work_item_propose', { ...TECH_DEBT, kind: 'epic', key: 'm/e' });
    expect(epic.isError).toBe(true);
    expect(epic.content[0]?.text).toMatch(/Input validation error[\s\S]*kind/);

    const noExpected = await call(ops, 'work_item_propose', {
      kind: 'bug',
      title: 'The pane flickers',
      description: 'On every save.',
      rationale: 'Seen twice.',
      key: 'models/flicker',
    });
    expect(codeOf(noExpected)).toBe('VALIDATION_FAILED');
    expect(json(noExpected)['error']).toMatchObject({
      status: 422,
      details: { problems: [expect.objectContaining({ field: 'expected' })] },
    });

    const unset = await connect('unset-ops-client@clients', '/api/mcp/ops');
    const refused = await call(unset, 'work_item_propose', { ...TECH_DEBT, key: 'ops/x' });
    expect(codeOf(refused)).toBe('NO_PROPOSALS_CUSTOMER');

    const elsewhere = await connect('else-client@clients', '/api/mcp');
    const outside = await call(elsewhere, 'work_item_propose', {
      ...TECH_DEBT,
      key: 'else/x',
      changeRequestId: crId,
    });
    expect(codeOf(outside)).toBe('OUTSIDE_CUSTOMER');
    expect(h.proposals.proposals.size).toBe(0);
  });

  it('answers a pending key with that proposal, and an accepted one with its work item', async () => {
    const id = await propose(ops, { ...TECH_DEBT, key: 'models/turn-cap', proposedBy: 'models' });
    const again = await call(ops, 'work_item_propose', {
      ...TECH_DEBT,
      title: 'Another title',
      key: 'models/turn-cap',
    });
    expect(json(again)).toMatchObject({ id, status: 'pending' });
    expect(h.proposals.proposals.size).toBe(1);

    const accepted = await accept(id, { customerId, projectId: TEST_IDS.projectId });
    expect(accepted.status).toBe(200);
    const ref = String(accepted.body.data.workItem.displayNumber);
    expect(ref).toMatch(/^TD-\d+$/);

    const afterAccept = await call(ops, 'work_item_propose', {
      ...TECH_DEBT,
      key: 'models/turn-cap',
    });
    expect(json(afterAccept)).toMatchObject({ id, status: 'accepted', workItemRef: ref });
    expect(h.workItems.items.size).toBe(1);
  });

  it('files the draft as the person who accepts it, with the System as reporter', async () => {
    const id = await propose(ops, { ...TECH_DEBT, key: 'models/turn-cap', proposedBy: 'models' });
    const accepted = await accept(id, { customerId, projectId: TEST_IDS.projectId });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data).toMatchObject({
      proposal: { status: 'accepted', decidedBy: 'ada@example.com', projectId: TEST_IDS.projectId },
      filingError: null,
    });
    const item = await request(h.app)
      .get(`/api/work-items/${String(accepted.body.data.workItem.id)}`)
      .query({ customerId })
      .set(PERSON);
    expect(item.body.data).toMatchObject({
      kind: 'tech_debt',
      title: 'Raise the developer’s turn cap',
      cost: 'A failed attempt per CR',
      reporter: 'Rogo ops bots · models',
      projectIds: [TEST_IDS.projectId],
      createdBy: { kind: 'person', name: 'ada@example.com' },
    });
  });

  it('takes the project from the change request the draft came from', async () => {
    const id = await propose(analyst, { ...TECH_DEBT, key: 'analyst/cr', changeRequestId: crId });
    const accepted = await accept(id, { customerId });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.proposal.projectId).toBe(TEST_IDS.projectId);
  });

  it('answers an accept with no project 422 and keeps it pending', async () => {
    const id = await propose(ops, { ...TECH_DEBT, key: 'models/no-project' });
    const refused = await accept(id, { customerId });
    expect(refused.status).toBe(422);
    expect(refused.body.error.details.problems).toEqual([
      expect.objectContaining({ field: 'projectIds' }),
    ]);
    const foreign = await accept(id, { customerId, projectId: otherProject });
    expect(foreign.status).toBe(422);
    expect(h.proposals.proposals.get(id)?.status).toBe('pending');
    expect(h.workItems.items.size).toBe(0);
  });

  it('files one work item when two accepts arrive at once', async () => {
    const id = await propose(ops, { ...TECH_DEBT, key: 'models/race' });
    const body = { customerId, projectId: TEST_IDS.projectId };
    const answers = await Promise.all([accept(id, body), accept(id, body)]);
    expect(answers.map((a) => a.status).toSorted((a, b) => a - b)).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)?.body.error.code).toBe('ALREADY_ACCEPTED');
    expect(h.workItems.items.size).toBe(1);
  });

  it('keeps an accept whose filing failed, and File it files it once', async () => {
    const id = await propose(ops, { ...TECH_DEBT, key: 'models/flaky' });
    registerWorkItemCreator({ create: () => Promise.reject(new Error('the database went away')) });
    const accepted = await accept(id, { customerId, projectId: TEST_IDS.projectId });
    registerWorkItemCreator(new WorkItemCreatorService());
    expect(accepted.status).toBe(200);
    expect(accepted.body.data).toMatchObject({
      proposal: { status: 'accepted', workItemId: null },
      workItem: null,
      filingError: 'the database went away',
    });
    const open = await request(h.app)
      .get('/api/work-item-proposals')
      .query({ customerId })
      .set(PERSON);
    // The failure is kept on the proposal, read back after a refresh
    // (failures-always-visible 2.6), and File it clears it.
    expect(open.body.data).toEqual([
      expect.objectContaining({ id, status: 'accepted', filingError: 'the database went away' }),
    ]);

    const filed = await request(h.app)
      .post(`/api/work-item-proposals/${id}/file`)
      .set(PERSON)
      .send({ customerId });
    expect(filed.status).toBe(200);
    expect(filed.body.data.workItem.displayNumber).toMatch(/^TD-\d+$/);
    expect(filed.body.data.proposal.filingError).toBeNull();
    const twice = await request(h.app)
      .post(`/api/work-item-proposals/${id}/file`)
      .set(PERSON)
      .send({ customerId });
    expect(twice.body.data.workItem).toEqual(filed.body.data.workItem);
    expect(h.workItems.items.size).toBe(1);
    const pendingOne = await propose(ops, { ...TECH_DEBT, key: 'models/pending' });
    const notAccepted = await request(h.app)
      .post(`/api/work-item-proposals/${pendingOne}/file`)
      .set(PERSON)
      .send({ customerId });
    expect(notAccepted.body.error.code).toBe('NOT_ACCEPTED');
  });

  it('refuses a declined key until a person reconsiders it', async () => {
    const id = await propose(ops, { ...TECH_DEBT, key: 'models/not-now' });
    const declined = await request(h.app)
      .post(`/api/work-item-proposals/${id}/decline`)
      .set(PERSON)
      .send({ customerId, note: 'Not this quarter.' });
    expect(declined.status).toBe(200);
    expect(declined.body.data).toMatchObject({ status: 'declined', note: 'Not this quarter.' });
    expect(
      codeOf(await call(ops, 'work_item_propose', { ...TECH_DEBT, key: 'models/not-now' })),
    ).toBe('DECLINED');
    expect((await accept(id, { customerId, projectId: TEST_IDS.projectId })).status).toBe(409);

    const reconsidered = await request(h.app)
      .post(`/api/work-item-proposals/${id}/reconsider`)
      .set(PERSON)
      .send({ customerId });
    expect(reconsidered.body.data).toMatchObject({
      status: 'pending',
      decidedBy: null,
      note: null,
    });
    const again = await call(ops, 'work_item_propose', { ...TECH_DEBT, key: 'models/not-now' });
    expect(json(again)).toMatchObject({ id, status: 'pending' });
    const twice = await request(h.app)
      .post(`/api/work-item-proposals/${id}/reconsider`)
      .set(PERSON)
      .send({ customerId });
    expect(twice.body.error.code).toBe('NOT_DECLINED');
  });

  it('answers 404 for a proposal under another customer, and refuses a System on the people’s routes', async () => {
    const id = await propose(ops, { ...TECH_DEBT, key: 'models/x' });
    const other = await accept(id, { customerId: otherCustomer, projectId: otherProject });
    expect(other.status).toBe(404);
    const otherDecline = await request(h.app)
      .post(`/api/work-item-proposals/${id}/decline`)
      .set(PERSON)
      .send({ customerId: otherCustomer });
    expect(otherDecline.status).toBe(404);
    const otherList = await request(h.app)
      .get('/api/work-item-proposals')
      .query({ customerId: otherCustomer })
      .set(PERSON);
    expect(otherList.body.data).toEqual([]);

    for (const res of [
      await request(h.app)
        .get('/api/work-item-proposals')
        .query({ customerId })
        .set({ 'x-test-user': 'analyst-client@clients' }),
      await request(h.app)
        .post(`/api/work-item-proposals/${id}/accept`)
        .set({ 'x-test-user': 'ops-client@clients' })
        .send({ customerId, projectId: TEST_IDS.projectId }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
    }
    expect(h.proposals.proposals.get(id)?.status).toBe('pending');
  });

  // CR-12: the Review follow-ups System's enriched draft, through the real proposal service and the
  // person's accept route.
  describe('a review follow-up with a model-written title and summary', () => {
    const TITLE = 'Audit log keeps rows forever';
    const SUMMARY = 'The audit log has no retention period. Set one before it grows.';
    // 900 characters, a marker line of its own inside it, CRLF line endings, trailing whitespace.
    const FINDING = `${'The audit log keeps every row. '.repeat(26)}\r\n${ORIGINAL_FINDING_MARKER}\r\nquoted ${'x'.repeat(51)}  \r\n`;

    function filer(title: string): WorkItemReviewFollowUps {
      const summariser: WorkItemReviewFollowUpsDeps['summariser'] = () =>
        Promise.resolve(() => Promise.resolve({ ok: true, value: { title, summary: SUMMARY } }));
      return new WorkItemReviewFollowUps({
        proposals: {
          propose: (system, input) => getWorkItemProposals().propose(system, input, EVERYONE),
        },
        customerOf: () => Promise.resolve(customerId),
        summariser,
        info: () => {
          // Not read here.
        },
        warn: () => {
          // Not read here.
        },
      });
    }
    const followUp = () => ({
      changeRequestId: crId,
      stepId: 'default-cr-3',
      ref: 'c1',
      raisedBy: 'code_review_l3',
      obligationId: null,
      anchor: 'src/audit.ts:12',
      text: FINDING,
      toHold: 'Set a 30-day retention.',
    });

    it('is proposed, accepted by a person and filed with the System as reporter, the finding whole', async () => {
      expect(FINDING).toHaveLength(900);
      await filer(TITLE).file([followUp()]);
      const [stored] = [...h.proposals.proposals.values()];
      expect(stored).toMatchObject({
        key: followUpKey(followUp()),
        kind: 'tech_debt',
        status: 'pending',
        proposer: { kind: 'system', id: REVIEW_FOLLOW_UPS_SYSTEM_ID },
        draft: { title: TITLE, proposedFix: 'Set a 30-day retention.', foundIn: 'src/audit.ts:12' },
      });
      // Plain text, as an old reader shows it: the summary first, the finding after the marker.
      const description = stored?.draft.description ?? '';
      expect(
        description.startsWith(`${SUMMARY}\n\nRaised in review step default-cr-3 (c1).\n\n`),
      ).toBe(true);
      // The proposal keeps it as written; the draft schema trims only where a draft is parsed.
      expect(splitOriginalFinding(description)?.original).toBe(FINDING);

      // A System cannot accept it; a person can.
      const bySystem = await request(h.app)
        .post(`/api/work-item-proposals/${stored?.id ?? ''}/accept`)
        .set({ 'x-test-user': 'ops-client@clients' })
        .send({ customerId });
      expect(bySystem.status).toBe(403);
      const accepted = await accept(stored?.id ?? '', { customerId });
      expect(accepted.status).toBe(200);
      expect(accepted.body.data.proposal).toMatchObject({
        status: 'accepted',
        decidedBy: 'ada@example.com',
      });
      const item = await request(h.app)
        .get(`/api/work-items/${String(accepted.body.data.workItem.id)}`)
        .query({ customerId })
        .set(PERSON);
      expect(item.body.data).toMatchObject({
        kind: 'tech_debt',
        title: TITLE,
        // Filed through the draft schema: the existing trailing trim, and nothing else.
        description: description.trimEnd(),
        createdBy: { kind: 'person', name: 'ada@example.com' },
      });
      expect(item.body.data.reporter).toEqual(expect.stringContaining('code_review_l3'));
      expect(splitOriginalFinding(String(item.body.data.description))?.original).toBe(
        FINDING.trimEnd(),
      );
    });

    it('keeps the first stored draft when the same key is enriched again', async () => {
      await filer(TITLE).file([followUp()]);
      await filer('A different wording of it').file([followUp()]);
      expect(h.proposals.proposals.size).toBe(1);
      expect([...h.proposals.proposals.values()][0]?.draft.title).toBe(TITLE);
    });
  });
});
