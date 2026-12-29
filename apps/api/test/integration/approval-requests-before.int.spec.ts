import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const ADA = 'ada@example.com';
const AS_ADA = { 'x-test-user': ADA };
const CONVERSATION = '66666666-6666-4666-8666-666666666666';
const VIA_CHAT = `via:${CONVERSATION}:${ADA}`;

describe('approval requests filed before the act mechanisms were one', () => {
  let h: TestHarness;
  let itemId: string;
  let crId: string;

  beforeEach(async () => {
    h = buildTestApp();
    crId = (await seedChangeRequest(h)).id;
    const res = await request(h.app)
      .post('/api/work-items')
      .set(AS_ADA)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Show the VAT number on invoices',
        description: 'Every invoice shows it.',
        acceptanceCriteria: 'The invoice shows the VAT number',
        projectIds: [projectId],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    itemId = (res.body.data as { id: string }).id;
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function approved(stored: {
    tool: string;
    subject: { kind: 'work_item' | 'change_request' | 'project'; id: string };
    args: Record<string, unknown>;
    facts: Record<string, unknown>;
    requestedBy: string;
  }) {
    const at = new Date();
    const { request: row } = await h.approvals.createOrFindPending({
      ...stored,
      id: randomUUID(),
      reason: 'Asked before.',
      requestedBySub: stored.requestedBy.startsWith('via:') ? ADA : null,
      ...(stored.requestedBy === VIA_CHAT && {
        via: { conversationId: CONVERSATION, model: 'fake-model' },
      }),
      dedupeKey: randomUUID(),
      expiresAt: new Date(at.getTime() + 60_000),
      at,
    });
    const res = await request(h.app).post(`/api/agent-approvals/${row.id}/approve`).set(AS_ADA);
    return res.body.data?.request as { status: string; result: unknown };
  }

  const titles = async (): Promise<string> =>
    JSON.stringify(
      (await request(h.app).get(`/api/work-items?customerId=${customerId}`).set(AS_ADA)).body,
    );

  it.each([VIA_CHAT, 'system:run:r1'])('an act with facts, filed by %s', async (requestedBy) => {
    const edited = await approved({
      tool: 'edit_work_item',
      subject: { kind: 'work_item', id: itemId },
      args: { customerId, workItemId: itemId, title: 'On every invoice', reason: 'Asked before.' },
      facts: { workItemId: itemId },
      requestedBy,
    });
    expect(edited, JSON.stringify(edited)).toMatchObject({ status: 'approved' });
    expect(await titles()).toContain('On every invoice');
  });

  it('an act whose facts moved is refused as stale', async () => {
    const stale = await approved({
      tool: 'edit_work_item',
      subject: { kind: 'work_item', id: itemId },
      args: { customerId, workItemId: itemId, title: 'On every invoice', reason: 'Asked before.' },
      facts: { status: 'done' },
      requestedBy: VIA_CHAT,
    });
    expect(stale.status).toBe('failed');
    expect(await titles()).not.toContain('On every invoice');
  });

  it.each([VIA_CHAT, 'system:run:r1'])('an act run as the person, filed by %s', async (by) => {
    const created = await approved({
      tool: 'work_item_create',
      subject: { kind: 'change_request', id: crId },
      args: {
        kind: 'request',
        title: 'Rounding is off by a cent',
        description: 'Totals are rounded per line.',
        acceptanceCriteria: 'Totals match the invoice',
        changeRequestId: crId,
        projectIds: [projectId],
      },
      facts: {},
      requestedBy: by,
    });
    expect(created, JSON.stringify(created)).toMatchObject({ status: 'approved' });
    expect(await titles()).toContain('Rounding is off by a cent');
  });

  it('a reversible product act', async () => {
    const captured = await approved({
      tool: 'idea_capture',
      subject: { kind: 'project', id: projectId },
      args: { customerId, opId: 'before-1', projectId, title: 'Dark invoices' },
      facts: {},
      requestedBy: VIA_CHAT,
    });
    expect(captured, JSON.stringify(captured)).toMatchObject({ status: 'approved' });
    expect([...h.product.memory.state.ideas.values()].map(({ title }) => title)).toEqual([
      'Dark invoices',
    ]);
  });

  it('an act run as the person is refused for an ordinary System', async () => {
    const refused = await approved({
      tool: 'idea_capture',
      subject: { kind: 'project', id: projectId },
      args: { customerId, opId: 'before-2', projectId, title: 'Dark invoices' },
      facts: {},
      requestedBy: 'system:bot',
    });
    expect(refused.status).toBe('failed');
    expect(JSON.stringify(refused.result)).toContain('not a person through a model');
  });
});
