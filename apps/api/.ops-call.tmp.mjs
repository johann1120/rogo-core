import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [tool, json] = process.env.CALL.split('\u0001');
const print = (...parts) => process.stdout.write(`${parts.join(' ')}\n`);
const transport = new StdioClientTransport({
  command: 'pnpm',
  args: [
    '--silent',
    'exec',
    'tsx',
    'src/platform/features/mcp/editor/cli.ts',
    'serve',
    '--env',
    process.env.ENV ?? 'prod',
    '--client',
    'claude_code',
  ],
  stderr: 'ignore',
});
const client = new Client({ name: 'ops-call', version: '1' });
await client.connect(transport);
if (tool === 'list') {
  const { tools } = await client.listTools();
  for (const t of tools)
    if (!process.env.FILTER || t.name.includes(process.env.FILTER))
      print(t.name, JSON.stringify(t.inputSchema));
} else {
  const res = await client.callTool(
    { name: tool, arguments: JSON.parse(json || '{}') },
    undefined,
    { timeout: 600_000 },
  );
  for (const c of res.content ?? []) print(c.type === 'text' ? c.text : JSON.stringify(c));
  if (res.isError) print('[isError]');
}
await client.close();
