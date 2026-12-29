import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect } from 'vitest';
import type { TestHarness } from '../integration/_setup.js';

interface Part {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}
export interface EditorResult {
  isError?: boolean;
  content: Part[];
}

const open: Client[] = [];

export async function closeEditors(): Promise<void> {
  for (const client of open.splice(0)) await client.close();
}

export const jsonOf = (result: EditorResult) =>
  JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;

export async function editorOf(
  h: TestHarness,
  user = 'operator',
  always: Record<string, unknown> = {},
) {
  if (!h.app.listening) await once(h.app, 'listening');
  const { port } = h.app.address() as AddressInfo;
  const origin = `http://127.0.0.1:${String(port)}`;
  const headers = { 'x-test-user': user, 'x-rogo-client': 'claude_code' };
  const client = new Client({ name: 'spec', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/api/agent-tools/mcp`), {
    requestInit: { headers },
  });
  await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
  open.push(client);
  const raw = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: { ...always, ...args } })) as EditorResult;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const result = await raw(name, args);
    expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBeFalsy();
    return jsonOf(result);
  };
  const refused = async (name: string, args: Record<string, unknown>) => {
    const result = await raw(name, args);
    expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBe(true);
    return result.content[0]?.text ?? '';
  };
  return { origin, headers, raw, ok, refused };
}
