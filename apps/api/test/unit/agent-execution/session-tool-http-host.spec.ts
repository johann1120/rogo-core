// code-harness-architecture B2 — the session tool host over loopback HTTP:
// a real MCP client (the SDK's own, over Streamable HTTP, the transport dsh
// mounts) lists and calls Rogo's port-level tools; a call without the
// session's token is refused; a parked owner ask resolves the way the
// session's binding resolves it.
//
// 11-rogo-toolsets R4: a hosted ACP session mounts several servers — its own tools and each Rogo
// toolset — one registration and token each, all handed to the harness on `session/new`; a
// permission ask for a mounted toolset's wire name is allowed by policy (`isAutomatic`), one for
// the session's own tools is asked as before; a harness that takes Rogo's servers from its own
// configuration is told every one of them at launch.

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod';

import type {
  AgentSession,
  AgentSessionParams,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type { SessionToolResultEnvelope } from '../../../src/agent-execution/core/ports/session-tool-response.js';
import {
  type OwnerAnswer,
  type SessionEventBody,
  type SessionToolServer,
  ToolCallRefusedError,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import type {
  LaunchProfile,
  McpMount,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import {
  type HostedTools,
  SessionToolHttpHost,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { correlationStore } from '../../../src/logger.js';
import {
  createFakeAcpAgent,
  type FakeAcpAgent,
  type FakeScript,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import { sessionToolResponseContract } from '../../port-contracts/SessionToolResponse.contract.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

let host: SessionToolHttpHost;
let lastEmitted: SessionEventBody | undefined;
let parked:
  | { callId: string; questionIds: string[]; resolve: (a: OwnerAnswer) => void }
  | undefined;

function bindings() {
  return {
    ticketId: 'ticket-1',
    emitEvent: (event: SessionEventBody): void => {
      lastEmitted = event;
    },
    awaitOwnerAnswer: (callId: string, questionIds: string[]): Promise<OwnerAnswer> =>
      new Promise<OwnerAnswer>((resolve) => {
        parked = { callId, questionIds, resolve };
      }),
  };
}

function tools() {
  return {
    serverName: 'rogo',
    tools: [
      {
        name: 'echo',
        description: 'echo the input',
        inputSchema: { text: z.string() },
        handler: (input: Record<string, unknown>, ctx: { callId: string; ticketId?: string }) =>
          Promise.resolve({ echoed: input['text'], callId: ctx.callId, ticketId: ctx.ticketId }),
      },
      {
        name: 'boom',
        description: 'throws',
        inputSchema: {},
        handler: (): Promise<unknown> => Promise.reject(new Error('GATE: not like that')),
      },
      {
        name: 'ask',
        description: 'asks the owner',
        inputSchema: {},
        handler: (
          _input: Record<string, unknown>,
          ctx: {
            callId: string;
            awaitOwnerAnswer: (c: string, q: string[]) => Promise<OwnerAnswer>;
          },
        ) => ctx.awaitOwnerAnswer(ctx.callId, ['q1']),
      },
    ],
  };
}

async function connect(hosted: HostedTools, token = hosted.token): Promise<Client> {
  const client = new Client({ name: 'spec', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL(hosted.url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  // The SDK's own transport against its own `Transport` type does not pass
  // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
  await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
  return client;
}

function text(result: unknown): string {
  const content = (result as { content?: { type: string; text?: string }[] }).content;
  return content?.[0]?.text ?? '';
}

beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});

afterAll(async () => {
  await host.close();
});

describe('SessionToolHttpHost', () => {
  it.each([
    'object',
    'string',
    'error',
  ] as const)('preserves the complete large non-evidence %s result', async (kind) => {
    const body = `escaped\n\t"\\${'payload'.repeat(20_000)}end`;
    const value = kind === 'object' ? { body } : body;
    const hosted = host.register(
      {
        serverName: 'baseline',
        tools: [
          {
            name: 'large',
            description: 'non-evidence serialization baseline',
            inputSchema: {},
            handler: () =>
              kind === 'error' ? Promise.reject(new Error(body)) : Promise.resolve(value),
          },
        ],
      },
      bindings(),
    );
    const client = await connect(hosted);
    try {
      const result = await client.callTool({ name: 'large', arguments: {} });
      expect(text(result)).toBe(kind === 'object' ? JSON.stringify(value) : body);
      expect(result.isError === true).toBe(kind === 'error');
    } finally {
      await client.close();
      host.unregister(hosted);
    }
  });

  it('serves the port tools as MCP tools under mcp__<server>__<tool> names, with the host bindings', async () => {
    const hosted = host.register(tools(), bindings());
    expect(hosted.name).toBe('rogo');
    expect(hosted.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{32}$/);
    const client = await connect(hosted);
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'ask',
      'boom',
      'echo',
    ]);
    expect(lastEmitted).toBeUndefined();

    const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
    expect(JSON.parse(text(result))).toEqual({
      echoed: 'hi',
      callId: 'stc_1',
      ticketId: 'ticket-1',
    });
    const second = await client.callTool({ name: 'echo', arguments: { text: 'again' } });
    expect(JSON.parse(text(second)).callId).toBe('stc_2');
    await client.close();
    host.unregister(hosted);
  });

  it('surfaces a thrown handler as an isError result the model can self-repair from', async () => {
    const hosted = host.register(tools(), bindings());
    const client = await connect(hosted);
    const result = await client.callTool({ name: 'boom', arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('GATE: not like that');
    await client.close();
    host.unregister(hosted);
  });

  it('refuses a call with another session token, and every call after unregister', async () => {
    const a = host.register(tools(), bindings());
    const b = host.register(tools(), bindings());
    await expect(connect(a, b.token)).rejects.toThrow(/404|POSTing/);
    const client = await connect(a);
    host.unregister(a);
    await expect(client.callTool({ name: 'echo', arguments: { text: 'x' } })).rejects.toThrow();
    await client.close();
    host.unregister(b);
  });

  it("a parked owner ask returns whatever the session's binding resolves — answers, or pending", async () => {
    const hosted = host.register(tools(), bindings());
    const client = await connect(hosted);
    const call = client.callTool({ name: 'ask', arguments: {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(parked?.questionIds).toEqual(['q1']);
    parked?.resolve({ pending: true, questionIds: ['q1'] });
    expect(JSON.parse(text(await call))).toEqual({ pending: true, questionIds: ['q1'] });
    await client.close();
    host.unregister(hosted);
  });
});

// What a tool's handler receives for `{ title, reporter }`, loose or not.
async function received(looseInput: boolean): Promise<Record<string, unknown>> {
  let seen: Record<string, unknown> = {};
  const hosted = host.register(
    {
      serverName: 'rogo',
      tools: [
        {
          name: 'work_item_create',
          description: 'files one',
          inputSchema: { title: z.string() },
          ...(looseInput && { looseInput: true }),
          handler: (input: Record<string, unknown>) => {
            seen = input;
            return Promise.resolve('ok');
          },
        },
      ],
    },
    bindings(),
  );
  const client = await connect(hosted);
  const result = await client.callTool({
    name: 'work_item_create',
    arguments: { title: 'T', reporter: 'ada' },
  });
  expect(result.isError).toBeFalsy();
  await client.close();
  host.unregister(hosted);
  return seen;
}

// _plans/work-item-kind-fields.md, 1.4: a `looseInput` tool (`work_item_create`) is registered with
// `z.looseObject(shape)`, so a key outside its shape reaches the handler; any other tool's is
// stripped by the SDK as before.
describe('SessionToolHttpHost — a loose tool’s extra keys', () => {
  it('reach the handler of a `looseInput` tool', async () => {
    expect(await received(true)).toEqual({ title: 'T', reporter: 'ada' });
  });

  it('are stripped for a tool without it, as before', async () => {
    expect(await received(false)).toEqual({ title: 'T' });
  });
});

describe('SessionToolHttpHost — one session, several servers', () => {
  it('each server its own path and token; unregistering one keeps the others serving', async () => {
    const own = host.register(tools(), bindings());
    const toolset = host.register({ ...tools(), serverName: 'rogo-cr' }, bindings());
    expect(toolset.name).toBe('rogo-cr');
    expect(toolset.url).not.toBe(own.url);
    expect(toolset.token).not.toBe(own.token);
    await expect(connect(toolset, own.token)).rejects.toThrow(/404|POSTing/);
    host.unregister(own);
    const client = await connect(toolset);
    const result = await client.callTool({ name: 'echo', arguments: { text: 'still here' } });
    expect(JSON.parse(text(result)).echoed).toBe('still here');
    await client.close();
    host.unregister(toolset);
  });
});

// failure-logging-and-diagnosis 4.3 / 4.4: a handler exception is still the model's `isError`
// result AND an error line naming the tool, the CR and the error under `err`; a refused request is
// a warn line that never carries the token; a session's request runs in its correlation frame.
describe('SessionToolHttpHost — failure lines', () => {
  const lines: { level: string; obj: Record<string, unknown>; msg: string }[] = [];
  const at =
    (level: string) =>
    (obj: Record<string, unknown>, msg: string): void => {
      lines.push({ level, obj, msg });
    };
  const recording = {
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    debug: at('debug'),
  } as unknown as Logger;
  let logged: SessionToolHttpHost;

  beforeAll(async () => {
    logged = new SessionToolHttpHost(recording);
    await logged.start();
  });
  afterAll(async () => {
    await logged.close();
  });

  it('a thrown handler is returned as isError and logged at error with tool, CR and err', async () => {
    lines.length = 0;
    const hosted = logged.register(tools(), {
      ...bindings(),
      correlationId: 'corr-7',
      changeRequestId: 'cr-7',
      activityRecordId: 'rec-7',
    });
    const client = await connect(hosted);
    const result = await client.callTool({ name: 'boom', arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('GATE: not like that');

    const line = lines.find((l) => l.msg === 'session_tools.handler.failed');
    expect(line?.level).toBe('error');
    expect(line?.obj).toMatchObject({
      tool: 'boom',
      callId: 'stc_1',
      changeRequestId: 'cr-7',
      activityRecordId: 'rec-7',
      correlationId: 'corr-7',
      ticketId: 'ticket-1',
      failure: { message: 'GATE: not like that', type: 'Error' },
    });
    expect(line?.obj['err']).toBeInstanceOf(Error);
    expect((line?.obj['err'] as Error).message).toBe('GATE: not like that');
    await client.close();
    logged.unregister(hosted);
  });

  it("a submit gate's refusal (ToolCallRefusedError) is isError and logged at warn, not error", async () => {
    lines.length = 0;
    const hosted = logged.register(
      {
        serverName: 'rogo',
        tools: [
          {
            name: 'submit',
            description: 'refuses',
            inputSchema: {},
            handler: () => Promise.reject(new ToolCallRefusedError('submit refused: add evidence')),
          },
        ],
      },
      { ...bindings(), changeRequestId: 'cr-8' },
    );
    const client = await connect(hosted);
    const result = await client.callTool({ name: 'submit', arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('submit refused: add evidence');

    const handlerLines = lines.filter((l) => l.msg.startsWith('session_tools.handler.'));
    expect(handlerLines).toHaveLength(1);
    expect(handlerLines[0]?.level).toBe('warn');
    expect(handlerLines[0]?.msg).toBe('session_tools.handler.refused');
    expect(handlerLines[0]?.obj).toMatchObject({ tool: 'submit', changeRequestId: 'cr-8' });
    await client.close();
    logged.unregister(hosted);
  });

  it("runs a session's request inside its correlation frame", async () => {
    let seen: string | undefined;
    const hosted = logged.register(
      {
        serverName: 'rogo',
        tools: [
          {
            name: 'where',
            description: 'reads the frame',
            inputSchema: {},
            handler: () => {
              seen = correlationStore.getStore()?.correlationId;
              return Promise.resolve('ok');
            },
          },
        ],
      },
      { ...bindings(), correlationId: 'corr-frame' },
    );
    const client = await connect(hosted);
    await client.callTool({ name: 'where', arguments: {} });
    expect(seen).toBe('corr-frame');
    await client.close();
    logged.unregister(hosted);
  });

  it('a request with a wrong token or an unknown path is a 404 logged at warn, without the token', async () => {
    lines.length = 0;
    const a = logged.register(tools(), bindings());
    const b = logged.register(tools(), bindings());
    await expect(connect(a, b.token)).rejects.toThrow(/404|POSTing/);
    const bad = lines.filter((l) => l.msg === 'session_tools.http.refused');
    expect(bad.length).toBeGreaterThan(0);
    expect(bad[0]?.level).toBe('warn');
    expect(bad[0]?.obj['reason']).toBe('bad_token');

    lines.length = 0;
    const response = await fetch(new URL('/elsewhere', a.url), { method: 'POST' });
    expect(response.status).toBe(404);
    const unknownSession = await fetch(a.url.replace(/[0-9a-f]{32}$/, '0'.repeat(32)), {
      method: 'POST',
      headers: { Authorization: `Bearer ${a.token}` },
    });
    expect(unknownSession.status).toBe(404);
    const refused = lines.filter((l) => l.msg === 'session_tools.http.refused');
    expect(refused.map((l) => l.obj['reason'])).toEqual(['path', 'unknown_session']);
    expect(refused[1]?.obj['path']).toBe('/mcp/000000…');

    // The token never reaches a line, nor the full session id.
    const everything = JSON.stringify(lines);
    for (const hosted of [a, b]) {
      expect(everything).not.toContain(hosted.token);
      expect(everything).not.toContain(hosted.url.slice(hosted.url.lastIndexOf('/') + 1));
    }
    logged.unregister(a);
    logged.unregister(b);
  });
});

// ── a hosted ACP session with Rogo toolsets ─────────────────────────────────

const fakeProfile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: (run) => [{ id: 'model', value: run.model }],
  toolNames: new Map([['bash', 'Bash']]),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
};

function sessionOver(fake: FakeAcpAgent, profile: LaunchProfile = fakeProfile): AcpSessionRunner {
  return new AcpSessionRunner(
    { profile, routes: routesThrough('ollama'), host, dataDir: '/data', spawn: () => fake.spawn() },
    silentLogger,
  );
}

// A toolset server whose one read records the call and answers where it ran.
function toolsetServer(serverName: string, calls: string[]): SessionToolServer {
  return {
    serverName,
    tools: [
      {
        name: 'explain',
        description: `${serverName} explain`,
        inputSchema: { id: z.string() },
        handler: (input: Record<string, unknown>) => {
          calls.push(`${serverName}:${String(input['id'])}`);
          return Promise.resolve({ from: serverName });
        },
      },
    ],
  };
}

function sessionParams(over: Partial<AgentSessionParams>): AgentSessionParams {
  return {
    cwd: '/data/worktrees/cr-1',
    initialPrompt: 'hello',
    model: 'ollama/qwen3-coder:30b',
    permissionMode: 'default',
    authMode: 'api_key',
    ...over,
  };
}

async function eventsUntil(
  session: AgentSession,
  until: (events: SessionEventBody[]) => boolean,
): Promise<SessionEventBody[]> {
  const events: SessionEventBody[] = [];
  for await (const event of session.events()) {
    events.push(event);
    if (until(events)) break;
  }
  return events;
}

describe('AcpSession — Rogo toolsets mounted beside its own tools', () => {
  it('mounts every server on session/new and a call reaches the toolset it names', async () => {
    const calls: string[] = [];
    const script: FakeScript = [
      [
        { kind: 'mcpCall', server: 'rogo-work', tool: 'explain', args: { id: 'WI-1' } },
        { kind: 'mcpCall', server: 'rogo-cr', tool: 'explain', args: { id: 'CR-1' } },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const session = await sessionOver(fake).open(
      sessionParams({
        sessionTools: tools(),
        toolsets: [toolsetServer('rogo-cr', calls), toolsetServer('rogo-work', calls)],
      }),
    );
    await eventsUntil(session, (evs) =>
      evs.some((e) => e.kind === 'session.status' && e.status === 'idle'),
    );
    const [state] = [...fake.sessions.values()];
    expect(state?.mcpServers.map((m) => m.name)).toEqual(['rogo', 'rogo-cr', 'rogo-work']);
    const urls = new Set(state?.mcpServers.map((m) => ('url' in m ? m.url : '')));
    expect(urls.size).toBe(3);
    expect(calls).toEqual(['rogo-work:WI-1', 'rogo-cr:CR-1']);
    await session.close();
    // Closed, every token is gone: the harness can no longer reach any of them.
    const entry = state?.mcpServers.find((m) => m.name === 'rogo-cr');
    if (entry === undefined || !('url' in entry)) throw new Error('no rogo-cr mount');
    const token = entry.headers[0]?.value.replace('Bearer ', '') ?? '';
    await expect(connect({ name: 'rogo-cr', url: entry.url, token })).rejects.toThrow(
      /404|POSTing/,
    );
  });

  it("allows a mounted toolset's wire name by policy; the session's own tools are asked as before", async () => {
    const script: FakeScript = [
      [
        { kind: 'toolCall', title: 'mcp__rogo-cr__explain', permission: true },
        { kind: 'toolCall', title: 'mcp__rogo__echo', permission: true },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const session = await sessionOver(fake).open(
      sessionParams({ sessionTools: tools(), toolsets: [toolsetServer('rogo-cr', [])] }),
    );
    const first = await eventsUntil(session, (evs) =>
      evs.some((e) => e.kind === 'permission.requested'),
    );
    // The toolset's ask: decided by policy, no card.
    const decided = first.filter((e) => e.kind === 'permission.decided');
    expect(decided).toEqual([expect.objectContaining({ decision: 'allow', isAutomatic: true })]);
    // The session's own tool: asked of the person, as today.
    const asked = first.filter((e) => e.kind === 'permission.requested');
    expect(asked).toEqual([expect.objectContaining({ toolName: 'mcp__rogo__echo' })]);
    expect(fake.permissionAsks).toBe(2);
    await session.close();
  });

  it('a session with no toolsets auto-allows nothing: a toolset-shaped name is asked', async () => {
    const script: FakeScript = [
      [
        { kind: 'toolCall', title: 'mcp__rogo-cr__explain', permission: true },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const session = await sessionOver(fake).open(sessionParams({ sessionTools: tools() }));
    const events = await eventsUntil(session, (evs) =>
      evs.some((e) => e.kind === 'permission.requested'),
    );
    expect(events.some((e) => e.kind === 'permission.decided')).toBe(false);
    const [state] = [...fake.sessions.values()];
    expect(state?.mcpServers.map((m) => m.name)).toEqual(['rogo']);
    await session.close();
  });

  it.each([
    { resumed: false },
    { resumed: true },
  ])('a harness that takes its MCP servers from its own configuration is told every one at launch (resumed: $resumed)', async ({
    resumed,
  }) => {
    const calls: string[] = [];
    const fake = createFakeAcpAgent({
      script: [
        [{ kind: 'end', stopReason: 'end_turn' }],
        [{ kind: 'end', stopReason: 'end_turn' }],
      ],
    });
    let launched: readonly McpMount[] = [];
    const profile: LaunchProfile = {
      ...fakeProfile,
      mcpInConfig: true,
      env: (run) => {
        launched = run.mcp;
        return {};
      },
    };
    let resume: string | undefined;
    if (resumed) {
      const earlier = await sessionOver(fake, profile).open(sessionParams({}));
      await eventsUntil(earlier, (evs) =>
        evs.some((e) => e.kind === 'session.status' && e.status === 'idle'),
      );
      await earlier.close();
      resume = [...fake.persisted.keys()][0];
      expect(resume).toBeDefined();
    }
    const session = await sessionOver(fake, profile).open(
      sessionParams({
        sessionTools: tools(),
        toolsets: [toolsetServer('rogo-cr', calls), toolsetServer('rogo-work', calls)],
        ...(resume !== undefined && { resume }),
      }),
    );
    await eventsUntil(session, (evs) =>
      evs.some((e) => e.kind === 'session.status' && e.status === 'idle'),
    );
    expect(launched.map((m) => m.name)).toEqual(['rogo', 'rogo-cr', 'rogo-work']);
    const [state] = [...fake.sessions.values()];
    expect(state?.mcpServers).toEqual([]);
    const mount = launched.find((m) => m.name === 'rogo-work');
    if (mount === undefined) throw new Error('no rogo-work mount');
    const client = await connect(mount);
    await client.callTool({ name: 'explain', arguments: { id: 'WI-1' } });
    await client.close();
    expect(calls).toEqual(['rogo-work:WI-1']);
    await session.close();
    await expect(connect(mount)).rejects.toThrow(/404|POSTing/);
  });
});

sessionToolResponseContract('ACP', async (handler, responseLimit) => {
  const hosted = host.register(
    {
      serverName: 'bounded_response',
      ...(responseLimit === undefined ? {} : { responseLimit }),
      tools: [{ name: 'result', description: 'response contract', inputSchema: {}, handler }],
    },
    bindings(),
  );
  const client = await connect(hosted);
  try {
    return (await client.callTool({ name: 'result', arguments: {} })) as SessionToolResultEnvelope;
  } finally {
    await client.close();
    host.unregister(hosted);
  }
});
