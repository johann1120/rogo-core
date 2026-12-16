// `cr_wait` through `rogo-cr` over MCP (_plans/agent-cr-wait-note-and-step-handoff.md 1.5): the
// operations System waits on one change request, wakes on the signal written meanwhile with its
// facts and a cursor, and a wait from that cursor with nothing new times out with nothing repeated.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { crWaitResultSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { newCrSignal } from '../../src/change-requests/core/agent-interface/cr-signal-rows.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

describe('cr_wait over rogo-cr', () => {
  let h: TestHarness;
  let ops: Client;

  beforeEach(async () => {
    h = buildTestApp();
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    ops = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': 'ops-client@clients' } } },
    );
    await ops.connect(transport as unknown as Parameters<Client['connect']>[0]);
  });

  afterEach(async () => {
    await ops.close();
    resetAllPorts();
  });

  async function wait(args: Record<string, unknown>) {
    const result = (await ops.callTool({ name: 'cr_wait', arguments: args })) as ToolResult;
    const body = JSON.parse(result.content[0]?.text ?? '{}') as unknown;
    expect(result.isError, JSON.stringify(body)).toBeFalsy();
    return crWaitResultSchema.parse(body);
  }

  it('wakes on a signal written while it waits, then from its cursor tells nothing twice', async () => {
    const cr = await seedChangeRequest(h, { title: 'Waits', status: 'blocked' });
    const id = randomUUID();
    // The wait starts first; the signal is written while it waits (its next poll reads it).
    const waiting = wait({ changeRequestId: cr.id, timeoutSeconds: 8 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await h.signalOutbox.write(
      newCrSignal({
        id,
        type: 'cr.signal.needs_you',
        changeRequestId: cr.id,
        customerId: TEST_IDS.customerId,
        causeKey: `${cr.id}:spec`,
        data: {
          signalId: id,
          changeRequestId: cr.id,
          customerId: TEST_IDS.customerId,
          state: 'yours',
          causeKind: 'ticket_review',
          causeKey: `${cr.id}:spec`,
          suggestedTool: 'approve',
          approvalRequestId: null,
          approveUrl: null,
          outcome: null,
          prUrl: null,
        },
        at: new Date(),
      }),
    );

    const first = await waiting;
    expect(first.woke).toBe('signal');
    expect(first.signals.map((s) => s.id)).toEqual([id]);
    expect(first.cursor.seenIds).toEqual([id]);

    const second = await wait({ changeRequestId: cr.id, cursor: first.cursor, timeoutSeconds: 1 });
    expect(second.woke).toBe('timeout');
    expect(second.signals).toEqual([]);
  });

  it('refuses a wait past its maximum', async () => {
    const cr = await seedChangeRequest(h, { title: 'Waits', status: 'blocked' });
    const result = (await ops.callTool({
      name: 'cr_wait',
      arguments: { changeRequestId: cr.id, timeoutSeconds: 291 },
    })) as ToolResult;
    expect(result.isError).toBe(true);
  });
});
