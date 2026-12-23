// The `rogo-mcp` bridge (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.4) against an in-process
// api on loopback and the fake Auth0 tenant: it forwards the api's tool list and calls, sends the
// bearer, turns a sign-in that is gone into the login line, refreshes under the per-credential lock
// (two clients on one credential, repeated rotation, a refresh interrupted before its write). That a
// spawned `cli.ts serve` writes nothing but JSON-RPC to stdout is `editor-bridge.process.spec.ts`.

import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
// eslint-disable-next-line n/no-missing-import
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { askOf, parseCli, UsageError } from '../../../src/platform/features/mcp/editor/args.js';
import { type Bridge, startBridge } from '../../../src/platform/features/mcp/editor/bridge.js';
import { FileTokenStore } from '../../../src/platform/features/mcp/editor/file-store.js';
import {
  type DeviceAuth,
  EDITOR_ENVS,
  EDITOR_PROFILES,
  type EditorProfile,
  editorProfile,
  loginLine,
} from '../../../src/platform/features/mcp/editor/profiles.js';
import {
  AccessTokens,
  deviceLogin,
  LoginError,
  logout,
  UnauthenticatedError,
} from '../../../src/platform/features/mcp/editor/token.js';
import type {
  StoredCredential,
  TokenStore,
} from '../../../src/platform/features/mcp/editor/token-store.js';
import { type FakeAuth0, startFakeAuth0 } from '../../_helpers/fake-auth0.js';
import { InMemoryTokenStore } from '../../_helpers/in-memory-token-store.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const AUDIENCE = 'https://api.rogo.test';
const SUB = 'auth0|ada';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

// What the in-process api saw of each POST.
interface Seen {
  client: string | undefined;
  bearer: string | undefined;
}

// An api on loopback serving `POST /api/agent-tools/mcp` with two tools; on a `device` profile it
// checks the bearer against the fake tenant and answers 401 as the api's auth would.
function startApi(auth0: FakeAuth0 | null): { url: string; seen: Seen[] } {
  const seen: Seen[] = [];
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
    const bearer = req.headers.authorization?.replace(/^Bearer /, '');
    const client = req.headers['x-rogo-client'];
    seen.push({ client: typeof client === 'string' ? client : undefined, bearer });
    let sub = 'dev-bypass-user';
    if (auth0 !== null) {
      const facts = bearer === undefined ? null : auth0.verify(bearer);
      if (facts === null || facts.expired) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'no' } }));
        return;
      }
      sub = facts.sub;
    }
    const mcp = new McpServer({ name: 'rogo-editor', version: '1.0.0' });
    mcp.registerTool('whoami', { description: 'who calls', inputSchema: {} }, () => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ sub }) }],
    }));
    mcp.registerTool(
      'echo',
      { description: 'echoes', inputSchema: { said: z.string() } },
      ({ said }) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ said }) }] }),
    );
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    await mcp.connect(transport as unknown as Parameters<McpServer['connect']>[0]);
    res.once('close', () => {
      void transport.close();
      void mcp.close();
    });
    await transport.handleRequest(req, res, body);
  };
  const server = onLoopback((req, res) => {
    void handle(req, res);
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, seen };
}

function deviceProfile(apiUrl: string, auth0: FakeAuth0): EditorProfile & { auth: DeviceAuth } {
  return {
    env: 'prod',
    apiUrl,
    webUrl: apiUrl,
    auth: { mode: 'device', domain: auth0.url, clientId: auth0.clientId, audience: AUDIENCE },
  };
}

const noneProfile = (apiUrl: string): EditorProfile => ({
  env: 'local',
  apiUrl,
  webUrl: apiUrl,
  auth: { mode: 'none' },
});

// A finished device-flow sign-in as SUB: the person approves the code at the first poll.
async function signIn(auth0: FakeAuth0, auth: DeviceAuth, store: TokenStore, key: string) {
  const told: string[] = [];
  await deviceLogin({
    auth,
    key,
    store,
    tell: (line) => told.push(line),
    wait: () => {
      for (const code of auth0.pendingUserCodes()) auth0.approve(code, SUB);
      return Promise.resolve();
    },
  });
  return told;
}

async function connectTo(bridge: Bridge): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await bridge.server.connect(serverSide);
  const client = new Client({ name: 'harness', version: '0' });
  await client.connect(clientSide);
  return client;
}

// A line nobody reads.
function ignore(_line: string): void {
  // The spec reads the outcome, not what the person was told.
}

const refreshCalls = (auth0: FakeAuth0): number =>
  auth0.calls.filter((c) => c.grant === 'refresh_token').length;

describe('the editor bridge', () => {
  let auth0: FakeAuth0;
  let lockDir: string;
  const open: { close(): Promise<void> }[] = [];

  beforeEach(() => {
    auth0 = startFakeAuth0();
    lockDir = mkdtempSync(path.join(tmpdir(), 'rogo-mcp-spec-'));
  });

  afterEach(async () => {
    for (const thing of open.splice(0)) await thing.close();
    auth0.close();
    closeLoopbackServers();
    rmSync(lockDir, { recursive: true, force: true });
  });

  async function bridgeOf(profile: EditorProfile, tokens: AccessTokens | null): Promise<Bridge> {
    const warned: string[] = [];
    const bridge = await startBridge({
      profile,
      client: 'codex',
      tokens,
      warn: (line) => warned.push(line),
    });
    open.push(bridge);
    return bridge;
  }

  it('forwards the api’s tool list and its calls, naming the client', async () => {
    const api = startApi(null);
    const bridge = await bridgeOf(noneProfile(api.url), null);
    expect(bridge.startError).toBeNull();
    const harness = await connectTo(bridge);
    const listed = await harness.listTools();
    expect(listed.tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'echo',
      'whoami',
    ]);
    // The api's own input schema, passed through.
    expect(listed.tools.find((t) => t.name === 'echo')?.inputSchema).toMatchObject({
      properties: { said: { type: 'string' } },
    });
    const echoed = (await harness.callTool({
      name: 'echo',
      arguments: { said: 'hi' },
    })) as ToolResult;
    expect(json(echoed)).toEqual({ said: 'hi' });
    expect(json((await harness.callTool({ name: 'whoami' })) as ToolResult)).toEqual({
      sub: 'dev-bypass-user',
    });
    // Auth `none`: no bearer; every POST names the client.
    expect(api.seen.every((s) => s.client === 'codex' && s.bearer === undefined)).toBe(true);
    const unknown = (await harness.callTool({ name: 'nope' })) as ToolResult;
    expect(unknown.isError).toBe(true);
  });

  it('serves its own tools while the api is down, each saying so', async () => {
    const bridge = await startBridge({
      profile: noneProfile('http://127.0.0.1:9'),
      client: 'claude_code',
      tokens: null,
      tools: [
        {
          name: 'answer_probe',
          description: 'probe',
          inputSchema: { type: 'object', properties: {} },
          run: async (_args, upstream) => JSON.stringify(await upstream.call('whoami', {})),
        },
      ],
    });
    open.push(bridge);
    expect(bridge.startError).toContain('could not be reached');
    const harness = await connectTo(bridge);
    expect((await harness.listTools()).tools.map((t) => t.name)).toEqual(['answer_probe']);
    const probed = (await harness.callTool({ name: 'answer_probe' })) as ToolResult;
    expect(probed.isError).toBe(true);
    expect(json(probed)).toMatchObject({ error: { code: 'UNAVAILABLE' } });
  });

  it('signs in by the device flow, sends the bearer, and refreshes it when it expires', async () => {
    const api = startApi(auth0);
    const profile = deviceProfile(api.url, auth0);
    const store = new InMemoryTokenStore();
    const told = await signIn(auth0, profile.auth, store, api.url);
    expect(told[0]).toMatch(/^Open .+ and confirm the code [A-Z]{4}-[A-Z]{4}\.$/);
    expect(await store.read(api.url)).toMatchObject({ refreshToken: expect.any(String) as string });

    const tokens = new AccessTokens({
      auth: profile.auth,
      key: api.url,
      store,
      lockDir,
      now: () => auth0.now(),
    });
    const harness = await connectTo(await bridgeOf(profile, tokens));
    expect(json((await harness.callTool({ name: 'whoami' })) as ToolResult)).toEqual({ sub: SUB });
    const bearers = new Set(api.seen.map((s) => s.bearer));
    expect(bearers.size).toBe(1);
    expect(auth0.verify([...bearers][0] ?? '')).toMatchObject({ sub: SUB, audience: AUDIENCE });
    expect(refreshCalls(auth0)).toBe(1);

    // An hour on: the access token has expired; the next call refreshes first.
    auth0.advance(3_600_000);
    expect(json((await harness.callTool({ name: 'whoami' })) as ToolResult)).toEqual({ sub: SUB });
    expect(refreshCalls(auth0)).toBe(2);
    expect(new Set(api.seen.map((s) => s.bearer)).size).toBe(2);
  });

  it('a sign-in that is gone answers UNAUTHENTICATED with the login line', async () => {
    const api = startApi(auth0);
    const profile = deviceProfile(api.url, auth0);
    const store = new InMemoryTokenStore();

    // Nobody signed in: the start says the login line, and so does a call.
    const signedOut = await bridgeOf(
      profile,
      new AccessTokens({ auth: profile.auth, key: api.url, store, lockDir }),
    );
    expect(signedOut.startError).toBe('I need you to: `rogo-mcp login --env prod --client codex`');

    await signIn(auth0, profile.auth, store, api.url);
    const tokens = new AccessTokens({
      auth: profile.auth,
      key: api.url,
      store,
      lockDir,
      now: () => auth0.now(),
    });
    const harness = await connectTo(await bridgeOf(profile, tokens));
    expect((await harness.callTool({ name: 'whoami' })) as ToolResult).not.toHaveProperty(
      'isError',
      true,
    );
    // `rogo-mcp logout` while the bridge runs: its next refresh finds nothing.
    expect(await logout({ auth: profile.auth, key: api.url, store })).toBe(true);
    auth0.advance(3_600_000);
    const refused = (await harness.callTool({ name: 'whoami' })) as ToolResult;
    expect(refused.isError).toBe(true);
    expect(json(refused)).toEqual({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'I need you to: `rogo-mcp login --env prod --client codex`',
      },
    });
  });

  it('restores the tool list and calls after login without restarting the bridge', async () => {
    const api = startApi(auth0);
    const profile = deviceProfile(api.url, auth0);
    const store = new FileTokenStore(lockDir);
    const bridge = await bridgeOf(
      profile,
      new AccessTokens({ auth: profile.auth, key: api.url, store }),
    );
    const harness = await connectTo(bridge);
    expect((await harness.listTools()).tools).toEqual([]);
    const changed = vi.spyOn(bridge.server, 'sendToolListChanged');
    await signIn(auth0, profile.auth, store, api.url);
    await vi.waitFor(
      () => {
        expect(changed).toHaveBeenCalled();
      },
      { timeout: 3500 },
    );
    expect(bridge.startError).toBeNull();
    expect((await harness.listTools()).tools.map((t) => t.name)).toContain('whoami');
    expect(await bridge.upstream.call('whoami', {})).toEqual({ sub: SUB });
    expect(refreshCalls(auth0)).toBe(1);
  });

  it('reconnects concurrent calls once immediately after login', async () => {
    const api = startApi(auth0);
    const profile = deviceProfile(api.url, auth0);
    const store = new InMemoryTokenStore();
    const bridge = await bridgeOf(
      profile,
      new AccessTokens({ auth: profile.auth, key: api.url, store, lockDir }),
    );
    const harness = await connectTo(bridge);
    await signIn(auth0, profile.auth, store, api.url);
    const [who, listed] = await Promise.all([
      harness.callTool({ name: 'whoami' }),
      harness.listTools(),
    ]);
    expect(json(who as ToolResult)).toEqual({ sub: SUB });
    expect(listed.tools.map((t) => t.name)).toContain('whoami');
    expect(refreshCalls(auth0)).toBe(1);
  });

  it('serializes file-backed rotation across different temporary directories', async () => {
    const key = 'http://api.test';
    const auth = deviceProfile(key, auth0).auth;
    const dir = path.join(lockDir, 'credentials');
    const store = new FileTokenStore(dir);
    await signIn(auth0, auth, store, key);
    const clients = ['first', 'second'].map(
      (name) =>
        new AccessTokens({
          auth,
          key,
          store: new FileTokenStore(dir),
          lockDir: path.join(lockDir, name),
        }),
    );
    await Promise.all(clients.map((client) => client.get()));
    expect(refreshCalls(auth0)).toBe(2);
    expect(auth0.refreshTokenLive((await store.read(key))?.refreshToken ?? '')).toBe(true);
  });

  it('two clients refreshing one credential take turns: the second re-reads the rotated token', async () => {
    const auth = deviceProfile('http://api.test', auth0).auth;
    const store = new InMemoryTokenStore();
    await signIn(auth0, auth, store, 'http://api.test');
    const first = new AccessTokens({ auth, key: 'http://api.test', store, lockDir });
    const second = new AccessTokens({ auth, key: 'http://api.test', store, lockDir });
    const [a, b] = await Promise.all([first.get(), second.get()]);
    expect(auth0.verify(a)).toMatchObject({ sub: SUB, expired: false });
    expect(auth0.verify(b)).toMatchObject({ sub: SUB, expired: false });
    // Two refreshes, each with the token the other left: no reuse, the family lives.
    expect(refreshCalls(auth0)).toBe(2);
    expect(auth0.calls.filter((c) => c.grant === 'refresh_token').map((c) => c.status)).toEqual([
      200, 200,
    ]);
    const held = await store.read('http://api.test');
    expect(auth0.refreshTokenLive(held?.refreshToken ?? '')).toBe(true);
  });

  it('repeated rotation: each refresh writes the newest token, the old ones dead', async () => {
    const auth = deviceProfile('http://api.test', auth0).auth;
    const store = new InMemoryTokenStore();
    await signIn(auth0, auth, store, 'http://api.test');
    const tokens = new AccessTokens({
      auth,
      key: 'http://api.test',
      store,
      lockDir,
      now: () => auth0.now(),
    });
    const seen: string[] = [];
    for (let round = 0; round < 4; round += 1) {
      await tokens.get();
      seen.push((await store.read('http://api.test'))?.refreshToken ?? '');
      auth0.advance(3_600_000);
    }
    expect(new Set(seen).size).toBe(4);
    expect(seen.slice(0, -1).map((t) => auth0.refreshTokenLive(t))).toEqual([false, false, false]);
    expect(auth0.refreshTokenLive(seen.at(-1) ?? '')).toBe(true);
  });

  it('a refresh interrupted before its write: refused past the reuse leeway, kept within it', async () => {
    // The process "dies" between Auth0's rotation and the store's write.
    class DyingStore extends InMemoryTokenStore {
      dies = true;
      override async write(key: string, credential: StoredCredential): Promise<void> {
        if (this.dies) {
          this.dies = false;
          throw new Error('killed');
        }
        await super.write(key, credential);
      }
    }
    for (const leeway of [0, 60]) {
      const tenant = startFakeAuth0({ reuseLeewaySec: leeway });
      const auth = deviceProfile('http://api.test', tenant).auth;
      const store = new DyingStore();
      store.dies = false;
      await signIn(tenant, auth, store, 'http://api.test');
      store.dies = true;
      const options = { auth, key: 'http://api.test', store, lockDir, now: () => tenant.now() };
      await expect(new AccessTokens(options).get()).rejects.toThrow('killed');
      tenant.advance(1000);
      // The next bridge spends the token the store still holds: rotated out a second ago.
      const next = new AccessTokens(options).get();
      await (leeway === 0
        ? expect(next).rejects.toBeInstanceOf(UnauthenticatedError)
        : expect(next).resolves.toEqual(expect.any(String)));
      tenant.close();
    }
  });

  it('the device flow refused, and no Native application configured', async () => {
    const auth = deviceProfile('http://api.test', auth0).auth;
    const store = new InMemoryTokenStore();
    await expect(
      deviceLogin({
        auth,
        key: 'k',
        store,
        tell: ignore,
        wait: () => {
          for (const code of auth0.pendingUserCodes()) auth0.deny(code);
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow(new LoginError('The sign-in was refused.'));
    await expect(
      deviceLogin({ auth: { ...auth, clientId: '' }, key: 'k', store, tell: ignore }),
    ).rejects.toThrow(/Configure ROGO_MCP_AUTH0_CLIENT_ID/);
    expect(await store.read('k')).toBeNull();
  });
});

describe('rogo-mcp’s command line', () => {
  const config = {
    env: {},
    readEnvFile: () =>
      'AUTH0_ISSUER=https://configured.auth0.test/\nAUTH0_AUDIENCE=https://api.configured.test\nROGO_MCP_AUTH0_CLIENT_ID=native-test-client\n',
  };

  it.each([
    'claude_code',
    'codex',
  ] as const)('the sign-in line runs for %s in every environment', (client) => {
    for (const env of EDITOR_ENVS) {
      const command = loginLine(env, client).split('`')[1];
      expect(command).toBeDefined();
      expect(parseCli((command ?? '').split(' ').slice(1), config)).toMatchObject({
        command: 'login',
        profile: editorProfile(env, config),
        client,
      });
    }
  });

  it('takes a command, --env and --client, none defaulted', () => {
    expect(parseCli(['serve', '--env', 'prod', '--client', 'codex'], config)).toMatchObject({
      command: 'serve',
      profile: editorProfile('prod', config),
      client: 'codex',
    });
    expect(() => parseCli(['serve', '--client', 'codex'])).toThrow(UsageError);
    expect(() => parseCli(['serve', '--env', 'prod'])).toThrow(/--client is required/);
    expect(() => parseCli(['serve', '--env', 'staging', '--client', 'codex'])).toThrow(
      /--env is required/,
    );
    expect(() => parseCli(['serve', '--env', 'prod', '--client', 'dsh'])).toThrow(UsageError);
    expect(() => parseCli(['nap', '--env', 'prod', '--client', 'codex'])).toThrow(/usage/);
  });

  it('ask: a skill to its answer tool, a change request number where it takes one', () => {
    expect(askOf(['cr-now', '5'])).toEqual({ tool: 'answer_cr_now', args: { number: 5 } });
    expect(askOf(['cr-timing', '5', 'ledgerly'])).toEqual({
      tool: 'answer_cr_timing',
      args: { number: 5, repository: 'ledgerly' },
    });
    expect(askOf(['env-now'])).toEqual({ tool: 'answer_env', args: {} });
    expect(askOf(['waiting-now'])).toEqual({ tool: 'answer_waiting', args: {} });
    expect(() => askOf(['cr-now'])).toThrow(/takes a change request number/);
    expect(() => askOf(['cr-later', '5'])).toThrow(/ask takes one of: cr-now, /);
    expect(
      parseCli(['ask', 'cr-now', '5', '--env', 'local', '--client', 'claude_code']),
    ).toMatchObject({ command: 'ask', rest: ['cr-now', '5'] });
  });

  it('the profiles: local and develop on the bypass, prod on the device flow', () => {
    expect(EDITOR_PROFILES.local).toMatchObject({
      apiUrl: 'http://localhost:19301',
      auth: { mode: 'none' },
    });
    expect(EDITOR_PROFILES.develop).toMatchObject({
      apiUrl: 'http://localhost:19321',
      auth: { mode: 'none' },
    });
    expect(EDITOR_PROFILES.prod.auth.mode).toBe('device');
    expect(EDITOR_PROFILES['local-auth']).toMatchObject({
      apiUrl: EDITOR_PROFILES.local.apiUrl,
      auth: { mode: 'device' },
    });
    expect(editorProfile('prod', config).auth).toEqual(editorProfile('local-auth', config).auth);
    expect(editorProfile('prod', config).auth).toMatchObject({
      domain: 'https://configured.auth0.test',
      clientId: 'native-test-client',
      audience: 'https://api.configured.test',
    });
  });

  it('loads auth configuration relative to its module, and never executes dotenv content', () => {
    const files: URL[] = [];
    const previous = process.env['UNRELATED_SECRET'];
    const auth = editorProfile('local-auth', {
      env: {},
      readEnvFile: (file) => {
        files.push(file);
        return `AUTH0_DOMAIN="configured.auth0.test"\nAUTH0_AUDIENCE='https://api.configured.test'\nROGO_MCP_AUTH0_CLIENT_ID='$(do-not-execute)'\nUNRELATED_SECRET=not-imported\n`;
      },
    }).auth;
    expect(files).toEqual([new URL('../../../../../.env', import.meta.url)]);
    expect(auth).toEqual({
      mode: 'device',
      domain: 'https://configured.auth0.test',
      audience: 'https://api.configured.test',
      clientId: '$(do-not-execute)',
    });
    expect(process.env['UNRELATED_SECRET']).toBe(previous);
  });

  it('process auth settings override file settings, including an issuer supplied as a domain', () => {
    expect(
      editorProfile('prod', {
        ...config,
        env: {
          AUTH0_DOMAIN: 'override.auth0.test',
          AUTH0_AUDIENCE: 'https://api.override.test',
          ROGO_MCP_AUTH0_CLIENT_ID: 'override-native-client',
        },
      }).auth,
    ).toEqual({
      mode: 'device',
      domain: 'https://override.auth0.test',
      audience: 'https://api.override.test',
      clientId: 'override-native-client',
    });
  });

  it('missing device configuration is actionable while bypass profiles need none', () => {
    const empty = { env: {}, readEnvFile: () => '' };
    expect(() => editorProfile('prod', empty)).toThrow(
      /Configure AUTH0_ISSUER \(or AUTH0_DOMAIN\), AUTH0_AUDIENCE, ROGO_MCP_AUTH0_CLIENT_ID/,
    );
    const absent = {
      env: {},
      readEnvFile: () => {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
    };
    expect(() => editorProfile('local-auth', absent)).toThrow(/editing checkout’s .env/);
    for (const env of ['local', 'develop', 'e2e'] as const) {
      expect(editorProfile(env, absent).auth).toEqual({ mode: 'none' });
    }
    expect(() =>
      editorProfile('prod', { ...config, env: { AUTH0_ISSUER: 'http://bad.test/' } }),
    ).toThrow(/HTTPS Auth0 issuer origin/);
  });
});
