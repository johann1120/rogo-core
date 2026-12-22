// The person's acts as a conversation's cards (_plans/cr-assist-all-tools.md): a tool that acts as
// the person (`work_item_create`, `withdraw_request`, …) files an approval request from a
// conversation, nothing done; approved, it runs as that person through the model and the work item
// exists. Without a change request to name, a work item from a conversation is refused before
// anything is filed.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import type { PersonViaConversation } from '../../src/shared/core/domain/actor.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const ADA_SUB = 'ada@example.com';
const ADA = { 'x-test-user': ADA_SUB };

let h: TestHarness;
let customerId: string;

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

function act(toolset: 'rogo' | 'rogo-cr', name: string) {
  const tool = getToolset(toolset).tools.find((t) => t.name === name);
  if (tool?.act === undefined) throw new Error(`${toolset}.${name} has no card`);
  return tool.act;
}

const conversation = (): PersonViaConversation => ({
  kind: 'person_via_model',
  way: 'conversation',
  sub: ADA_SUB,
  conversationId: randomUUID(),
  model: 'fake-model',
  customerId,
});

const FILE = {
  kind: 'tech_debt',
  title: 'Raise the developer’s turn cap',
  description: 'It costs a failed attempt per CR.',
  cost: 'A failed attempt per CR',
  proposedFix: 'Raise the cap',
  foundIn: 'CR-1',
};

beforeEach(() => {
  h = buildTestApp();
  customerId = first(h.store.customers.values()).id;
});

afterEach(() => {
  resetAllPorts();
});

describe('a person’s acts from a conversation', () => {
  it('work_item_create files a card about the change request; approved, the work item exists', async () => {
    const cr = await seedChangeRequest(h, { title: 'Assist me', status: 'design' });
    const before = (await h.workItems.listSources(customerId, EVERYONE)).length;

    const filed = await act('rogo', 'work_item_create').request(
      conversation(),
      {
        ...FILE,
        changeRequestId: cr.id,
      },
      EVERYONE,
    );
    expect(filed).toMatchObject({ status: 'needs_approval', created: true });
    expect(filed.summary).toBe('File tech_debt: Raise the developer’s turn cap');
    expect((await h.workItems.listSources(customerId, EVERYONE)).length).toBe(before);

    const approved = await request(h.app)
      .post(`/api/agent-approvals/${filed.requestId}/approve`)
      .set(ADA);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data).toMatchObject({
      request: { status: 'approved', subject: { kind: 'change_request', id: cr.id } },
    });
    const items = await h.workItems.listSources(customerId, EVERYONE);
    expect(items.length).toBe(before + 1);
    expect(items.map((item) => item.title)).toContain(FILE.title);
  });

  it('work_item_create from a conversation without a change request: refused, nothing filed', async () => {
    await expect(
      act('rogo', 'work_item_create').request(conversation(), FILE, EVERYONE),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  // Phase 1.3 (_plans/work-item-kind-fields.md): the fold runs when the card is filed, so the
  // stored request — what the person approves — already holds the other fields in its description;
  // approved, the work item is saved with that description.
  it.each([
    { kind: 'bug', fields: { expected: 'It loads.' }, other: { foundIn: 'CR-7' } },
    { kind: 'request', fields: {}, other: { severity: 'high' } },
    { kind: 'tech_debt', fields: { cost: 'Slow builds' }, other: { expected: 'Fast builds' } },
    { kind: 'request', fields: {}, other: { reporter: 'someone@example.com' } },
  ])('work_item_create’s card keeps a $kind’s $other under "Other fields"', async (c) => {
    const cr = await seedChangeRequest(h, { title: 'Assist me', status: 'design' });
    const [[field, value]] = Object.entries(c.other) as [[string, string]];
    const title = `A ${c.kind} with more`;
    const description = `What the ${c.kind} is.`;
    const kept = `${description}\n\n## Other fields\n\n${field}: ${value}`;

    const filed = await act('rogo', 'work_item_create').request(
      conversation(),
      {
        kind: c.kind,
        title,
        description,
        changeRequestId: cr.id,
        ...c.fields,
        ...c.other,
      },
      EVERYONE,
    );
    expect(filed).toMatchObject({ status: 'needs_approval', created: true });
    expect(filed.filedArgs).toMatchObject({ description: kept });
    expect(filed.filedArgs).not.toHaveProperty(field);
    const stored = await h.approvals.byId(filed.requestId);
    expect(stored?.args).toEqual({
      kind: c.kind,
      title,
      description: kept,
      changeRequestId: cr.id,
      ...c.fields,
    });

    const approved = await request(h.app)
      .post(`/api/agent-approvals/${filed.requestId}/approve`)
      .set(ADA);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const item = [...h.workItems.items.values()].find((one) => one.title === title);
    expect(item).toMatchObject({ kind: c.kind, description: kept, ...c.fields });
  });

  it('work_item_create’s card refuses other fields that take the description over its limit', async () => {
    const cr = await seedChangeRequest(h, { title: 'Assist me', status: 'design' });
    await expect(
      act('rogo', 'work_item_create').request(
        conversation(),
        {
          kind: 'request',
          title: 'Too much',
          description: 'x'.repeat(19_990),
          changeRequestId: cr.id,
          reporter: 'someone@example.com',
        },
        EVERYONE,
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      statusCode: 422,
      details: { problems: [expect.objectContaining({ field: 'description' })] },
    });
    expect(h.approvals.all()).toEqual([]);
  });

  // Before approval only: approved, a conversation's propose card runs as a requester rebuilt from
  // `requestedBy` (`requesterOf`), which carries no customer, so the proposals service refuses it
  // NO_PROPOSALS_CUSTOMER — with or without other fields (reported, not pinned here).
  it('work_item_propose’s card keeps the draft’s other fields in the stored request', async () => {
    const cr = await seedChangeRequest(h, { title: 'Assist me', status: 'design' });
    const filed = await act('rogo', 'work_item_propose').request(
      conversation(),
      {
        kind: 'bug',
        title: 'The list is empty',
        description: 'It shows nothing.',
        expected: 'The list loads.',
        foundIn: 'CR-7',
        reporter: 'someone@example.com',
        rationale: 'Seen twice.',
        key: 'chat/empty-list',
        changeRequestId: cr.id,
      },
      EVERYONE,
    );
    expect(filed).toMatchObject({ status: 'needs_approval', created: true });
    const kept =
      'It shows nothing.\n\n## Other fields\n\nfoundIn: CR-7\nreporter: someone@example.com';
    expect(filed.filedArgs).toMatchObject({ description: kept });
    const stored = await h.approvals.byId(filed.requestId);
    expect(stored?.args).toEqual({
      kind: 'bug',
      title: 'The list is empty',
      description: kept,
      expected: 'The list loads.',
      rationale: 'Seen twice.',
      key: 'chat/empty-list',
      changeRequestId: cr.id,
    });
  });

  it('withdraw_request withdraws the person’s own pending request once approved', async () => {
    const cr = await seedChangeRequest(h, { title: 'Assist me', status: 'design' });
    const way = conversation();
    const pending = await act('rogo', 'work_item_create').request(
      way,
      {
        ...FILE,
        changeRequestId: cr.id,
      },
      EVERYONE,
    );
    const withdraw = await act('rogo-cr', 'withdraw_request').request(
      way,
      {
        requestId: pending.requestId,
      },
      EVERYONE,
    );
    expect(withdraw).toMatchObject({ status: 'needs_approval' });

    const approved = await request(h.app)
      .post(`/api/agent-approvals/${withdraw.requestId}/approve`)
      .set(ADA);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const listed = await request(h.app).get(`/api/agent-approvals/${pending.requestId}`).set(ADA);
    expect(listed.body.data).toMatchObject({ status: 'withdrawn' });
  });
});
