// The next-actions tools of the change request interface (_plans/next-actions.md 3.1–3.2), on the
// real Express app with the toy subject (owned by a seeded change request) in place of the
// composition root's subjects: `next_actions` reads freely; `act` on a pair the policy table does
// not name asks a person (System over HTTP MCP, a conversation's card) or runs as the person (the
// editor's `perform`), and once decided calls `NextActionsService.act`. A kind not offered, or a
// version that moved, is refused at the call and files nothing.

import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import type { PersonViaConversation, PersonViaEditor } from '../../src/shared/core/domain/actor.js';
import {
  defineSubject,
  NextActionsRegistry,
  NextActionsService,
  registerNextActions,
  resetNextActions,
} from '../../src/shared/core/next-actions/index.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { jobFixture, silentAudit } from '../port-contracts/next-actions/fake-subject.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const PERSON = { 'x-test-user': 'ada@example.com' };
const REASON = 'The operator asked me to keep it moving.';
const VERSION = 'j-parked@1:parked';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}
const json = (r: ToolResult): Record<string, unknown> =>
  JSON.parse(r.content[0]?.text ?? '{}') as Record<string, unknown>;

function catalogAct() {
  const row = getToolset('rogo-cr').tools.find((t) => t.name === 'act');
  if (row?.act === undefined) throw new Error('no act row');
  return row.act;
}

describe('next_actions and act', () => {
  let h: TestHarness;
  let fixture: ReturnType<typeof jobFixture>;
  let changeRequestId: string;
  const clients: Client[] = [];

  async function connect(user: string): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': user } } },
    );
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  beforeEach(async () => {
    h = buildTestApp();
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    ({ id: changeRequestId } = await seedChangeRequest(h));
    fixture = jobFixture();
    const owned = { ...fixture.registration, auditSubject: () => ({ changeRequestId }) };
    registerNextActions(
      new NextActionsService(new NextActionsRegistry([defineSubject(owned)]), silentAudit),
    );
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetNextActions();
    resetAllPorts();
  });

  it('next_actions reads the offers for any caller, keep-first, changing nothing', async () => {
    const ops = await connect('ops-client@clients');
    const result = (await ops.callTool({
      name: 'next_actions',
      arguments: { subject: { type: 'job', id: 'j-parked' } },
    })) as ToolResult;
    expect(result.isError).toBeFalsy();
    const view = json(result) as { subject: unknown; offers: { kind: string }[] };
    expect(view.subject).toEqual({ type: 'job', id: 'j-parked', version: VERSION });
    expect(view.offers.map((o) => o.kind)).toEqual(['resume', 'grant', 'open', 'redo']);
    expect(fixture.effects('j-parked', 'resume')).toBe(0);
  });

  it('a System: act asks a person; approved, it acts as the System through the service', async () => {
    const ops = await connect('ops-client@clients');
    const result = (await ops.callTool({
      name: 'act',
      arguments: {
        subject: { type: 'job', id: 'j-parked', version: VERSION },
        kind: 'resume',
        reason: REASON,
      },
    })) as ToolResult;
    const body = json(result);
    expect(body).toMatchObject({
      status: 'needs_approval',
      policy: "resume on a job always needs a person's approval.",
    });
    expect(fixture.effects('j-parked', 'resume')).toBe(0);
    const stored = await h.approvals.byId(body['requestId'] as string);
    expect(stored).toMatchObject({
      tool: 'act',
      status: 'pending',
      subject: { kind: 'change_request', id: changeRequestId },
    });
    const approved = await request(h.app)
      .post(`/api/agent-approvals/${String(body['requestId'])}/approve`)
      .set(PERSON);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(fixture.effects('j-parked', 'resume')).toBe(1);
  });

  it('a System: a kind not offered, or a moved version, is refused at the call and files nothing', async () => {
    const ops = await connect('ops-client@clients');
    const notOffered = (await ops.callTool({
      name: 'act',
      arguments: {
        subject: { type: 'job', id: 'j-parked', version: VERSION },
        kind: 'carry_on',
        reason: REASON,
      },
    })) as ToolResult;
    expect(notOffered.isError).toBe(true);
    expect(JSON.stringify(json(notOffered))).toContain('NOT_OFFERED');
    fixture.advance('j-parked');
    const stale = (await ops.callTool({
      name: 'act',
      arguments: {
        subject: { type: 'job', id: 'j-parked', version: VERSION },
        kind: 'resume',
        reason: REASON,
      },
    })) as ToolResult;
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(json(stale))).toContain('STALE');
    expect(h.approvals.all()).toEqual([]);
  });

  it('a person in their editor: perform runs as the person at once', async () => {
    const editor: PersonViaEditor = {
      kind: 'person_via_model',
      way: 'editor',
      sub: 'ada@example.com',
      client: 'codex',
    };
    await catalogAct().perform(
      editor,
      {
        subject: { type: 'job', id: 'j-parked', version: VERSION },
        kind: 'resume',
        reason: REASON,
      },
      EVERYONE,
    );
    expect(h.approvals.all()).toMatchObject([
      { tool: 'act', status: 'approved', requestedBy: 'via:editor:codex:ada@example.com' },
    ]);
    expect(fixture.effects('j-parked', 'resume')).toBe(1);
  });

  it('a person through a conversation: act files a card, and the card acts once approved', async () => {
    const via: PersonViaConversation = {
      kind: 'person_via_model',
      way: 'conversation',
      sub: 'ada@example.com',
      conversationId: '0199f0ae-5f6a-7b7c-8d80-9e0f1a2b3c4d',
      model: 'claude-sonnet-5-5',
      customerId: null,
    };
    const filed = await catalogAct().request(
      via,
      {
        subject: { type: 'job', id: 'j-parked', version: VERSION },
        kind: 'resume',
        reason: REASON,
      },
      EVERYONE,
    );
    expect(fixture.effects('j-parked', 'resume')).toBe(0);
    const approved = await request(h.app)
      .post(`/api/agent-approvals/${filed.requestId}/approve`)
      .set(PERSON);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(fixture.effects('j-parked', 'resume')).toBe(1);
  });
});
