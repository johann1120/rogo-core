import { spawn } from 'node:child_process';
import { realpathSync as resolveBinary } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import {
  loadSdk,
  type SdkModule,
  type SdkSpawnOptions,
} from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { observeProcessStart } from '../../src/platform/core/ports/RuntimeOperations.port.js';

export async function providerTunnel(harness: 'claude_code' | 'codex' = 'claude_code') {
  const host = harness === 'codex' ? 'chatgpt.com' : 'api.anthropic.com';
  const sockets = new Set<Duplex>();
  const stats = { opened: 0, connected: 0, rejected: 0, failed: 0 };
  function track(socket: Duplex) {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  }
  const server = createServer((_req, res) => res.writeHead(403).end());
  server.on('connection', track);
  server.on('connect', (request, client, head) => {
    if (request.url !== `${host}:443`) {
      stats.rejected++;
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    stats.opened++;
    const upstream = connect(443, host, () => {
      stats.connected++;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    track(upstream);
    upstream.once('error', () => {
      stats.failed++;
    });
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing provider tunnel address');
  return {
    port: address.port,
    stats,
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

export function literal(value: string) {
  if (
    !path.isAbsolute(value) ||
    path.normalize(value) !== value ||
    /[^a-zA-Z0-9/_.+@ -]/.test(value)
  )
    throw new Error('Unsafe sandbox path');
  return JSON.stringify(value);
}
export function profile(
  executable: string,
  worktree: string,
  privatePaths: string[],
  port: number,
  editing = false,
) {
  if (process.platform !== 'darwin' || !Number.isInteger(port) || port < 1024 || port > 65_535)
    throw new Error('Expected macOS loopback sandbox');
  const binary = literal(executable);
  const scratch = privatePaths.map((dir) => `(subpath ${literal(dir)})`).join(' ');
  return `(version 1)
(deny default)
(import "system.sb")
(allow process-exec file-map-executable (literal ${binary}))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read* (literal ${binary}) (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/private/etc/localtime") (subpath ${literal(worktree)}))
(allow file-write* (literal "/dev/null"))
(allow file-read* file-write* ${scratch})
${
  editing
    ? `(allow file-write* (subpath ${literal(worktree)}))
(deny file-write* (literal ${literal(worktree)}) (subpath ${literal(path.join(worktree, '.git'))}) (subpath ${literal(path.join(worktree, '.claude'))}) (subpath ${literal(path.join(worktree, '_rogo/change-requests'))}))`
    : ''
}
(allow network-outbound (remote tcp "localhost:${String(port)}"))`;
}

export async function confinedSdk(
  worktree: string,
  port: number,
  diagnostics: (chunk: Buffer) => void,
  editing: boolean,
  realpath: typeof resolveBinary = resolveBinary,
): Promise<SdkModule> {
  const sdk = await loadSdk();
  const launch = (options: SdkSpawnOptions) => {
    const { command, cwd, env, signal } = options;
    const executable = realpath(command);
    const root = path.resolve(process.cwd(), '../../node_modules/.pnpm');
    if (
      cwd !== worktree ||
      !executable.startsWith(`${root}/`) ||
      path.basename(executable) !== 'claude'
    )
      throw new Error('Untrusted Claude executable or working directory');
    const dirs = ['HOME', 'TMPDIR', 'CLAUDE_CONFIG_DIR'].map((key) => {
      const dir = new Map(Object.entries(env)).get(key);
      if (!dir?.startsWith(`${path.dirname(process.env['DATA_DIR'] ?? '')}/`))
        throw new Error('Expected isolated harness paths');
      return dir;
    });
    const policy = profile(executable, worktree, dirs, port, editing);
    if (env['DOCKER_HOST']) throw new Error('Unexpected Docker access for model');
    const child = observeProcessStart('bench', () =>
      spawn('/usr/bin/sandbox-exec', ['-p', policy, executable, ...options.args], {
        cwd,
        signal,
        env: {
          ...env,
          HTTPS_PROXY: `http://127.0.0.1:${String(port)}`,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          CLAUDE_CODE_TMPDIR: env['TMPDIR'],
        },
        stdio: 'pipe',
      }),
    );
    child.stderr.on('data', diagnostics);
    return child;
  };
  return {
    ...sdk,
    query: ({ prompt, options }) =>
      sdk.query({
        prompt,
        options: { ...options, strictMcpConfig: true, spawnClaudeCodeProcess: launch },
      }),
  };
}
