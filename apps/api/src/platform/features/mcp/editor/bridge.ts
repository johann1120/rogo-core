// The `rogo-mcp` bridge (_plans/mvp-rework/14-skills-for-my-sessions.md, `bridge.ts`): a stdio MCP
// server a person's harness (Claude Code, Codex) runs, forwarding to the api's editor way in,
// `POST <api>/api/agent-tools/mcp`, as that person.
//
//   At start  a streamable-HTTP MCP client to the api (header `x-rogo-client` = `--client`, a
//             bearer on a `device` profile) lists the api's tools; each is served here as a
//             forwarder with the api's own name, description and input schema. The `answer_*`
//             tools (3.5) are the bridge's own and are served even when the api is down at start,
//             each then reporting the connection error per call.
//   A call    forwarded as it is; a bearer the api refuses is refreshed once, and a sign-in that is
//             gone answers `UNAUTHENTICATED` with the login line.
//
// An HTTP client of the api, never an importer of it (`editor-bridge-is-a-client`): the MCP SDK,
// `@rogo/api-schemas`, node built-ins and this folder.

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
// eslint-disable-next-line n/no-missing-import
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
  // eslint-disable-next-line n/no-missing-import
} from '@modelcontextprotocol/sdk/types.js';
import type { EditorClient } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { type EditorProfile, loginLine } from './profiles.js';
import { type AccessTokens, UnauthenticatedError } from './token.js';

type Fetch = typeof fetch;

export const EDITOR_PATH = '/api/agent-tools/mcp';

// What a bridge-side tool reads through: the api's tools by name, each answer parsed as JSON.
export interface Upstream {
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  request(path: string, init?: RequestInit): Promise<Response>;
  // The api's tool names, as listed at start.
  readonly offered: ReadonlySet<string>;
}

// One of the bridge's own tools (the `answer_*` tools, 3.5): it composes the api's reads into text.
export interface BridgeTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Tool['inputSchema'];
  run(args: Record<string, unknown>, upstream: Upstream): Promise<string>;
}

// A refused call, as the api's tool errors read: `{ error: { code, message } }`.
export class BridgeToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeToolError';
  }
}

export interface BridgeOptions {
  readonly profile: EditorProfile;
  readonly client: EditorClient;
  // The access tokens of a `device` profile; null for `none`.
  readonly tokens: AccessTokens | null;
  readonly tools?: readonly BridgeTool[];
  readonly fetch?: Fetch;
  // Where the bridge says what went wrong at start: stderr in `cli.ts` (stdout is JSON-RPC only).
  readonly warn?: (line: string) => void;
}

function errorResult(code: string, message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }],
  };
}

function isUnauthorized(error: unknown): boolean {
  if (error instanceof UnauthenticatedError) return true;
  const code = (error as { code?: unknown } | null)?.code;
  return code === 401;
}

// The api's MCP endpoint through a fetch that names the client and carries the bearer: a 401
// refreshes once; a sign-in that cannot be refreshed throws `UnauthenticatedError`.
function authedFetch(options: BridgeOptions): Fetch {
  const base = options.fetch ?? fetch;
  const { tokens, client } = options;
  const send = async (
    input: Parameters<Fetch>[0],
    init: RequestInit | undefined,
    fresh: boolean,
  ) => {
    const headers = new Headers(init?.headers);
    headers.set('x-rogo-client', client);
    if (tokens !== null) {
      if (fresh) tokens.invalidate();
      headers.set('authorization', `Bearer ${await tokens.get()}`);
    }
    return base(input, { ...init, headers });
  };
  return async (input, init) => {
    const first = await send(input, init, false);
    if (first.status !== 401 || tokens === null) return first;
    const again = await send(input, init, true);
    if (again.status === 401) throw new UnauthenticatedError('The api refused the sign-in.');
    return again;
  };
}

// The api's deployed commit, short, from its unauthenticated liveness route; `unknown` when it does
// not answer or says none. What every answer's `read at` line names.
export async function livezSha(apiUrl: string, fetchFn: Fetch = fetch): Promise<string> {
  try {
    const res = await fetchFn(new URL('/livez', apiUrl), { signal: AbortSignal.timeout(5000) });
    const body = (await res.json()) as { sha?: unknown };
    const sha = typeof body.sha === 'string' ? body.sha : '';
    return /^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 7) : 'unknown';
  } catch {
    // silent-catch-ok: a sibling process with no logger (stdout is JSON-RPC); `unknown` is the
    // answer's own `read at` line
    return 'unknown';
  }
}

export interface Bridge {
  readonly server: McpServer['server'];
  readonly upstream: Upstream;
  // The api's tools as listed at start; empty when it could not be reached.
  readonly apiTools: readonly Tool[];
  // The bridge's own tools.
  readonly tools: readonly BridgeTool[];
  // Why the api's tools could not be listed at start, or null.
  readonly startError: string | null;
  close(): Promise<void>;
}

// The text of the first content part, parsed as JSON; a tool error is thrown as the api said it.
function answerOf(tool: string, result: CallToolResult): unknown {
  const [part] = result.content;
  const raw = part?.type === 'text' ? part.text : '';
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new BridgeToolError('BAD_ANSWER', `${tool} answered something that is not JSON`);
  }
  if (result.isError === true) {
    const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    throw new BridgeToolError(
      typeof error?.code === 'string' ? error.code : 'TOOL_ERROR',
      typeof error?.message === 'string' ? error.message : raw,
    );
  }
  return body;
}

export async function startBridge(options: BridgeOptions): Promise<Bridge> {
  const { profile } = options;
  const own = options.tools ?? [];
  const ownNames = new Set(own.map((tool) => tool.name));
  const offered = new Set<string>();
  let forwarded: Tool[] = [];
  let startError: string | null = null;
  let active: Client | null = null;
  let connecting: Promise<void> | undefined;
  let retry: NodeJS.Timeout | undefined;
  let closed = false;
  const mcpServer = new McpServer({ name: `rogo-${profile.env}`, version: '1.0.0' });
  const { server } = mcpServer;
  server.registerCapabilities({ tools: { listChanged: true } });

  function report(error: unknown): void {
    options.warn?.(errorMessage(error));
  }

  function waitForLogin(): void {
    if (closed || active) return;
    retry = setTimeout(() => {
      void recover().catch(report).finally(waitForLogin);
    }, 1000);
    retry.unref();
  }

  async function connect(): Promise<void> {
    const mcp = new Client({ name: `rogo-mcp-${profile.env}`, version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(EDITOR_PATH, profile.apiUrl), {
      fetch: authedFetch(options),
    });
    try {
      // The SDK's own transport against its own `Transport` type does not pass
      // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
      await mcp.connect(transport as unknown as Parameters<Client['connect']>[0]);
      const listed = await mcp.listTools();
      for (const tool of listed.tools) offered.add(tool.name);
      forwarded = listed.tools.filter((tool) => !ownNames.has(tool.name));
      active = mcp;
      startError = null;
      clearTimeout(retry);
      if (retry && !closed && server.transport) {
        void server.sendToolListChanged().catch(report);
      }
      retry = undefined;
    } catch (error) {
      await mcp.close();
      startError = isUnauthorized(error)
        ? loginLine(profile.env, options.client)
        : `The api at ${profile.apiUrl} could not be reached: ${errorMessage(error)}`;
      options.warn?.(startError);
      if (isUnauthorized(error) && options.tokens && !retry && !closed) {
        options.tokens.invalidate();
        waitForLogin();
      }
    }
  }

  async function ensureConnected(): Promise<void> {
    if (active !== null || closed) return;
    connecting ??= connect().finally(() => {
      connecting = undefined;
    });
    await connecting;
  }

  async function recover(): Promise<void> {
    if (closed || active || connecting || !(await options.tokens?.credentialChanged())) return;
    await ensureConnected();
  }

  await ensureConnected();

  // A call to the api: refused as `UNAUTHENTICATED` with the login line when the sign-in is gone.
  async function forward(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    if (!active) {
      throw new BridgeToolError(
        'UNAVAILABLE',
        startError ?? `The api at ${profile.apiUrl} is not connected`,
      );
    }
    try {
      return (await active.callTool({ name, arguments: args })) as CallToolResult;
    } catch (error) {
      if (isUnauthorized(error))
        throw new BridgeToolError('UNAUTHENTICATED', loginLine(profile.env, options.client));
      throw new BridgeToolError(
        'UNAVAILABLE',
        `The api at ${profile.apiUrl} did not answer: ${errorMessage(error)}`,
      );
    }
  }

  const send = authedFetch(options);
  async function request(route: string, init?: RequestInit): Promise<Response> {
    try {
      return await send(new URL(route, profile.apiUrl), init);
    } catch (error) {
      if (isUnauthorized(error))
        throw new BridgeToolError('UNAUTHENTICATED', loginLine(profile.env, options.client));
      throw new BridgeToolError(
        'UNAVAILABLE',
        `The api at ${profile.apiUrl} did not answer: ${errorMessage(error)}`,
      );
    }
  }

  const upstream: Upstream = {
    offered,
    request,
    call: async (tool, args) => {
      await ensureConnected();
      if (active && !offered.has(tool)) {
        throw new BridgeToolError('NOT_OFFERED', `The api does not offer ${tool} to you`);
      }
      return answerOf(tool, await forward(tool, args));
    },
  };

  // The high-level server registers no tool of its own here: the bridge serves the api's tools with
  // the api's own JSON schemas, so it answers `tools/list` and `tools/call` on the protocol server.
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    await ensureConnected();
    return {
      tools: [
        ...forwarded,
        ...own.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      ],
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    const args = request.params.arguments ?? {};
    try {
      const mine = own.find((tool) => tool.name === name);
      if (mine !== undefined) {
        return { content: [{ type: 'text', text: await mine.run(args, upstream) }] };
      }
      await ensureConnected();
      if (active && !offered.has(name)) return errorResult('NOT_FOUND', `No tool ${name}`);
      return await forward(name, args);
    } catch (error) {
      if (error instanceof BridgeToolError) return errorResult(error.code, error.message);
      return errorResult('INTERNAL', errorMessage(error));
    }
  });

  return {
    server,
    upstream,
    get apiTools() {
      return forwarded;
    },
    tools: own,
    get startError() {
      return startError;
    },
    close: async () => {
      closed = true;
      clearTimeout(retry);
      await connecting;
      await mcpServer.close();
      await active?.close();
    },
  };
}
