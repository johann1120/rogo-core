// A loose tool's extra keys reach its handler in Claude Code's in-process host
// (_plans/work-item-kind-fields.md, 1.4): `sdk-tool-host.ts` hands the real Claude Agent SDK
// `z.looseObject(shape)` for a `looseInput` tool, so a key outside the shape is not stripped where
// the SDK validates the call; a tool without it keeps the raw shape and its strip. Driven through
// the real SDK's server over an in-memory MCP transport, as Claude Code calls it.

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import { loadSdk } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { buildSdkMcpServers } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk-tool-host.js';

interface Connectable {
  connect(transport: unknown): Promise<void>;
  close(): Promise<void>;
}

const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

// The tool the host mounts, called once with `{ title, reporter }`: what the handler received.
async function received(looseInput: boolean): Promise<Record<string, unknown>> {
  let seen: Record<string, unknown> = {};
  const def: SessionToolDefinition = {
    name: 'work_item_create',
    description: 'files one',
    inputSchema: { title: z.string() },
    ...(looseInput && { looseInput: true }),
    handler: (input) => {
      seen = input;
      return Promise.resolve('ok');
    },
  };
  const servers = buildSdkMcpServers(
    await loadSdk(),
    { serverName: 'rogo', tools: [def] },
    {
      emitEvent: () => {
        // inert
      },
      awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
    },
  );
  const { instance } = servers['rogo'] as { instance: Connectable };
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverSide);
  const client = new Client({ name: 'spec', version: '0' });
  await client.connect(clientSide);
  clients.push(client);
  const result = await client.callTool({
    name: 'work_item_create',
    arguments: { title: 'T', reporter: 'ada' },
  });
  expect(result.isError).toBeFalsy();
  return seen;
}

describe('sdk-tool-host — a loose tool’s extra keys', () => {
  it('reach the handler of a `looseInput` tool', async () => {
    expect(await received(true)).toEqual({ title: 'T', reporter: 'ada' });
  });

  it('are stripped for a tool without it, as before', async () => {
    expect(await received(false)).toEqual({ title: 'T' });
  });
});
