// A spawned `rogo-mcp serve` (`cli.ts`, _plans/mvp-rework/14-skills-for-my-sessions.md, 3.4) writes
// nothing but JSON-RPC to stdout. A real child process, so the `real` project
// (_plans/fake-only-build-gate.md); the bridge itself is `editor-bridge.spec.ts`, in process.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

describe('rogo-mcp’s command line, as a process', () => {
  it('a spawned `serve` writes only JSON-RPC to stdout', async () => {
    const cli = fileURLToPath(
      new URL('../../../src/platform/features/mcp/editor/cli.ts', import.meta.url),
    );
    const tsx = fileURLToPath(new URL('../../../node_modules/.bin/tsx', import.meta.url));
    // `e2e`'s api: up or down, the bridge starts and answers the harness on stdout.
    const child = spawn(tsx, [cli, 'serve', '--env', 'e2e', '--client', 'claude_code'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    const send = (message: object): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'spec', version: '0' },
      },
    });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const deadline = Date.now() + 30_000;
    while (!stdout.includes('"id":2') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    child.stdin.end();
    await new Promise((resolve) => child.once('close', resolve));
    const lines = stdout.split('\n').filter((line) => line !== '');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
    }
    expect(lines.some((line) => line.includes('"id":2'))).toBe(true);
  }, 40_000);
});
