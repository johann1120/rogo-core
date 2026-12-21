// A person's decision on a System's proposal signals the System
// (_plans/work-tracking-agent-interface.md, 4.4): an accept and a decline write
// `work.signal.proposal_decided` to the signal outbox with the decision, and the filing of an
// accept's work item — right after the accept, or later through File it — writes a second row
// naming the work item. One row per cause; a decision that lost its race writes none. Against the
// fakes: the proposal store writes to the registered in-memory outbox in the decision's own call.

import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { workSignalProposalDecidedDataSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SignalRow } from '../../src/platform/core/agent-signals/SignalOutbox.port.js';
import { registerWorkItemCreator } from '../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { WorkItemCreatorService } from '../../src/work-tracking/core/work-items/work-item-creator.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };

const TECH_DEBT = {
  kind: 'tech_debt',
  title: 'Raise the developer’s turn cap',
  description: 'It costs a failed attempt per CR.',
  cost: 'A failed attempt per CR',
  proposedFix: 'Raise the cap',
  rationale: 'Three runs this week hit the cap.',
};

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

describe('proposal decisions signal the proposing System', () => {
  let h: TestHarness;
  let systemId: string;
  let ops: Client;

  async function propose(key: string): Promise<string> {
    const result = (await ops.callTool({
      name: 'work_item_propose',
      arguments: { ...TECH_DEBT, key },
    })) as ToolResult;
    expect(result.isError).toBeFalsy();
    const [part] = result.content;
    return String((JSON.parse(part?.text ?? '{}') as Record<string, unknown>)['id']);
  }

  const accept = (id: string) =>
    request(h.app)
      .post(`/api/work-item-proposals/${id}/accept`)
      .set(PERSON)
      .send({ customerId: TEST_IDS.customerId, projectId: TEST_IDS.projectId });
  const decline = (id: string) =>
    request(h.app)
      .post(`/api/work-item-proposals/${id}/decline`)
      .set(PERSON)
      .send({ customerId: TEST_IDS.customerId, note: 'Not now.' });
  const fileIt = (id: string) =>
    request(h.app)
      .post(`/api/work-item-proposals/${id}/file`)
      .set(PERSON)
      .send({ customerId: TEST_IDS.customerId });

  // The proposal's rows, oldest first.
  function signalsOf(proposalId: string): SignalRow[] {
    return h.signalOutbox.rows.filter(
      (r) => r.subject.kind === 'work_item_proposal' && r.subject.id === proposalId,
    );
  }

  function rowsOf(proposalId: string): SignalRow[] {
    return signalsOf(proposalId).filter((r) => r.type === 'work.signal.proposal_decided');
  }

  function expectRow(row: SignalRow | undefined, proposalId: string, data: object): void {
    expect(row).toMatchObject({
      type: 'work.signal.proposal_decided',
      subject: { kind: 'work_item_proposal', id: proposalId },
      changeRequestId: null,
      customerId: TEST_IDS.customerId,
      publishedAt: null,
    });
    const parsed = workSignalProposalDecidedDataSchema.parse(row?.data);
    expect(parsed).toMatchObject({
      signalId: row?.id,
      customerId: TEST_IDS.customerId,
      causeKey: row?.causeKey,
      proposalId,
      systemId,
      ...data,
    });
  }

  beforeEach(async () => {
    h = buildTestApp();
    const system = await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      proposesForCustomerId: TEST_IDS.customerId,
      createdBy: 'ops',
    });
    systemId = system.id;
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    ops = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}/api/mcp/ops`),
      { requestInit: { headers: { 'x-test-user': 'ops-client@clients' } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await ops.connect(transport as unknown as Parameters<Client['connect']>[0]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await ops.close();
    resetAllPorts();
  });

  it('writes only its creation on a proposal, naming the project it is filed in', async () => {
    const id = await propose('models/quiet');
    expect(rowsOf(id)).toEqual([]);
    const [created, ...rest] = signalsOf(id);
    expect(rest).toEqual([]);
    expect(created).toMatchObject({
      type: 'work.signal.proposal_created',
      causeKey: `proposal_created:${id}`,
      data: { proposalId: id, proposalKey: 'models/quiet', fileInProjectId: null },
    });
  });

  it('an accept that files writes the decision, then the filing naming the work item', async () => {
    const id = await propose('models/turn-cap');
    const accepted = await accept(id);
    expect(accepted.status).toBe(200);
    const workItem = accepted.body.data.workItem as { id: string; displayNumber: string };
    const [decided, filed, ...rest] = rowsOf(id);
    expect(rest).toEqual([]);
    expectRow(decided, id, {
      causeKey: `proposal_decided:${id}:accepted`,
      proposalKey: 'models/turn-cap',
      decision: 'accepted',
      workItemId: null,
      workItemNumber: null,
    });
    expectRow(filed, id, {
      causeKey: `proposal_decided:${id}:accepted:${workItem.id}`,
      proposalKey: 'models/turn-cap',
      decision: 'accepted',
      workItemId: workItem.id,
      workItemNumber: workItem.displayNumber,
    });
    expect(workItem.displayNumber).toMatch(/^TD-\d+$/);
    // No record text: ids, the key, the decision and the number only.
    expect(JSON.stringify(decided?.data)).not.toContain('turn cap');
  });

  it('a decline writes one row', async () => {
    const id = await propose('models/not-now');
    expect((await decline(id)).status).toBe(200);
    const [declined, ...rest] = rowsOf(id);
    expect(rest).toEqual([]);
    expectRow(declined, id, {
      causeKey: `proposal_decided:${id}:declined`,
      proposalKey: 'models/not-now',
      decision: 'declined',
      workItemId: null,
      workItemNumber: null,
    });
  });

  it('an accept that lost its race to a decline writes no row of its own', async () => {
    const id = await propose('models/race');
    const store = h.proposals;
    const acceptOnce = store.accept.bind(store);
    // A person declines between the accept's read and its write.
    vi.spyOn(store, 'accept').mockImplementationOnce(async (proposalId, decision, signal) => {
      expect((await decline(proposalId)).status).toBe(200);
      return acceptOnce(proposalId, decision, signal);
    });
    const lost = await accept(id);
    expect(lost.status).toBe(409);
    expect(lost.body.error.code).toBe('NOT_PENDING');
    expect(rowsOf(id).map((r) => r.causeKey)).toEqual([`proposal_decided:${id}:declined`]);
    expect(h.workItems.items.size).toBe(0);
  });

  it('of two accepts at once, one writes the decision and the filing', async () => {
    const id = await propose('models/twice');
    const answers = await Promise.all([accept(id), accept(id)]);
    expect(answers.map((a) => a.status).toSorted((a, b) => a - b)).toEqual([200, 409]);
    const filed = answers.find((a) => a.status === 200)?.body.data.workItem as { id: string };
    expect(rowsOf(id).map((r) => r.causeKey)).toEqual([
      `proposal_decided:${id}:accepted`,
      `proposal_decided:${id}:accepted:${filed.id}`,
    ]);
  });

  it('a filing File it finishes later writes the filed row once, and a second File it none', async () => {
    const id = await propose('models/flaky');
    registerWorkItemCreator({ create: () => Promise.reject(new Error('the database went away')) });
    const accepted = await accept(id);
    registerWorkItemCreator(new WorkItemCreatorService());
    expect(accepted.body.data.filingError).toBe('the database went away');
    expect(rowsOf(id).map((r) => r.causeKey)).toEqual([`proposal_decided:${id}:accepted`]);

    const filed = await fileIt(id);
    expect(filed.status).toBe(200);
    const workItem = filed.body.data.workItem as { id: string; displayNumber: string };
    const [, later, ...rest] = rowsOf(id);
    expect(rest).toEqual([]);
    expectRow(later, id, {
      causeKey: `proposal_decided:${id}:accepted:${workItem.id}`,
      decision: 'accepted',
      workItemId: workItem.id,
      workItemNumber: workItem.displayNumber,
    });

    const twice = await fileIt(id);
    expect(twice.body.data.workItem).toEqual(workItem);
    expect(rowsOf(id)).toHaveLength(2);
  });
});
