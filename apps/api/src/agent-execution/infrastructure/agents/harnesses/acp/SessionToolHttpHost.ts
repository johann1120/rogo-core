// The session tool host for an ACP harness: Rogo's in-process tools
// (`core/ports/session-tools.ts`) served over MCP on loopback HTTP, so a
// spawned harness reaches them across the process boundary the way it reaches
// any MCP server. This is what replaces the dsh bridge's wire for tools.
//
// One listener per process (the api hosts sessions, the worker runs headless
// steps; both wire it), one unguessable path and bearer token per session,
// minted at register time and handed to the harness in its `mcpServers`
// entry. A request without the session's own token is answered 404 — not
// 401, there is nothing to enumerate. The token dies with the session.
//
// The handlers are the port's own, called exactly as the Claude tool host
// calls them (`sdk-tool-host.ts`): a per-session `stc_<n>` call id, the
// host's bindings for events and owner answers, a thrown error surfaced as an
// `isError` tool result the model can self-repair from. Parking is NOT this
// host's business: `awaitOwnerAnswer` is the session's binding, and a session
// closed while a call is parked resolves it `pending` (DD9); the HTTP response
// then completes on its own. `unregister` only drops the session's token.
//
// Named so it does not collide with `SessionToolServer`, the port interface.
//
// _plans/code-harness-architecture/ (§5.2, B2)

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

// eslint-disable-next-line n/no-missing-import
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { z } from 'zod';
import { type RunIds, withRunContext } from '../../../../../run-context.js';
import { describeFailure } from '../../../../../shared/core/domain/describe-failure.js';
import { DomainError } from '../../../../../shared/core/domain/errors.js';
import { ToolRefusedError } from '../../../../core/conversations/tool-guard.js';
import {
  assertSessionToolResponseLimit,
  boundedSessionToolError,
  boundedSessionToolResult,
  sessionToolResultEnvelope,
} from '../../../../core/ports/session-tool-response.js';
import {
  CarriedItemRefusalError,
  GateDefectError,
  type OwnerAnswer,
  type SessionEventBody,
  type SessionToolContext,
  type SessionToolServer,
  ToolCallRefusedError,
} from '../../../../core/ports/session-tools.js';

// Everything a hosted tool handler needs that is host-specific — the same
// bindings the Claude tool host takes, declared here so this folder imports
// nothing from another harness's.
export interface ToolHostBindings {
  ticketId?: string;
  correlationId?: string;
  // Who the session works for, named on the host's own log lines (failure-logging 4.3/4.4).
  // Never handed to a handler.
  changeRequestId?: string;
  activityRecordId?: string;
  // The harness that mounts the tools: on the frame of each request (run-logging 0.3).
  harness?: string;
  emitEvent: (event: SessionEventBody) => void;
  awaitOwnerAnswer: (callId: string, questionIds: string[]) => Promise<OwnerAnswer>;
  // A hosted session's own: what its tool waits on (an act's card), and how long the harness's
  // MCP client waits for one call (11-rogo-toolsets, A2).
  beginWaiting?: SessionToolContext['beginWaiting'];
  callCeilingMs?: number;
  onGateDefect?: (error: GateDefectError) => void;
  onCarriedRefusal?: (error: CarriedItemRefusalError) => void;
}

export interface HostedTools {
  // The MCP server name the harness mounts — tool wire names are
  // `mcp__<name>__<tool>`, matching `allowedTools`.
  readonly name: string;
  readonly url: string;
  readonly token: string;
}

interface Registration {
  readonly id: string;
  readonly token: Buffer;
  readonly server: SessionToolServer;
  readonly bindings: ToolHostBindings;
  seq: number;
}

const PATH_PREFIX = '/mcp/';

export class SessionToolHttpHost {
  private readonly registrations = new Map<string, Registration>();
  private http: Server | undefined;
  private port = 0;

  constructor(private readonly logger: Logger) {}

  // Loopback only, an ephemeral port: the harness is a child of this process
  // and nothing else is meant to reach it.
  async start(): Promise<void> {
    if (this.http !== undefined) return;
    const http = createServer((req, res) => {
      this.serve(req, res).catch((error: unknown) => {
        // Reached only before a request is authorized; a session's own request logs inside
        // `serve`, with the session's correlation and identity.
        this.logger.warn(
          { err: error, failure: describeFailure(error), method: req.method },
          'session_tools.http.error',
        );
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(0, '127.0.0.1', () => {
        http.off('error', reject);
        resolve();
      });
    });
    const address = http.address();
    this.port = typeof address === 'object' && address !== null ? address.port : 0;
    this.http = http;
    this.logger.info({ port: this.port }, 'session_tools.http.listening');
  }

  async close(): Promise<void> {
    const http = this.http;
    if (http === undefined) return;
    this.http = undefined;
    this.registrations.clear();
    await new Promise<void>((resolve) => {
      http.close(() => {
        resolve();
      });
      http.closeAllConnections();
    });
  }

  // Mint this session's path and token. The id in the path is random, not the
  // session's public id, so a path is as unguessable as the token it pairs with.
  register(server: SessionToolServer, bindings: ToolHostBindings): HostedTools {
    if (this.http === undefined) {
      throw new Error('SessionToolHttpHost.register before start(): the host is not listening.');
    }
    const id = randomBytes(16).toString('hex');
    const token = randomBytes(32);
    this.registrations.set(id, { id, token, server, bindings, seq: 0 });
    return {
      name: server.serverName,
      url: `http://127.0.0.1:${String(this.port)}${PATH_PREFIX}${id}`,
      token: token.toString('base64url'),
    };
  }

  // Drop the token: later requests 404. An in-flight call finishes on its own
  // — a parked one because the session's close resolved it (DD9).
  unregister(hosted: HostedTools): void {
    const id = hosted.url.slice(hosted.url.indexOf(PATH_PREFIX) + PATH_PREFIX.length);
    this.registrations.delete(id);
  }

  private authorize(req: IncomingMessage): Authorized | Refused {
    const url = req.url ?? '';
    if (!url.startsWith(PATH_PREFIX)) return { refused: 'path' };
    const id = url.slice(PATH_PREFIX.length).split(/[/?]/, 1)[0] ?? '';
    const registration = this.registrations.get(id);
    if (registration === undefined) return { refused: 'unknown_session' };
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) return { refused: 'no_token' };
    let presented: Buffer;
    try {
      presented = Buffer.from(header.slice('Bearer '.length), 'base64url');
    } catch {
      // silent-catch-ok: a token that does not decode is refused as bad_token — that is the answer
      return { refused: 'bad_token' };
    }
    if (presented.length !== registration.token.length) return { refused: 'bad_token' };
    return timingSafeEqual(presented, registration.token)
      ? { registration }
      : { refused: 'bad_token' };
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const authorized = this.authorize(req);
    if ('refused' in authorized) {
      // A harness whose session was unregistered, or something else on loopback. Still a 404 —
      // there is nothing to enumerate — but no longer a silent one (failure-logging 4.4). The
      // path's session id is cut short and the token is never logged.
      this.logger.warn(
        { reason: authorized.refused, method: req.method, path: redactedPath(req.url ?? '') },
        'session_tools.http.refused',
      );
      res.statusCode = 404;
      res.end();
      return;
    }
    const { registration } = authorized;
    // run-logging 0.3: the request in the run's frame, with every id the session was registered
    // with — a handler's own lines, and this host's, carry them.
    await withRunContext(runIdsOf(registration.bindings), () =>
      this.handle(registration, req, res),
    );
  }

  // One authorized request, inside the session's frame.
  private async handle(
    registration: Registration,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      // Stateless MCP: one transport + server per request. The tools are the
      // same objects every time; only the JSON-RPC plumbing is per request.
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      const server = buildMcpServer(registration, this.logger);
      // The SDK's own transport against its own `Transport` type does not pass
      // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
      await server.connect(transport as unknown as Parameters<McpServer['connect']>[0]);
      res.once('close', () => {
        void transport.close();
        void server.close();
      });
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      await transport.handleRequest(req, res, body);
    } catch (error) {
      this.logger.warn(
        {
          err: error,
          failure: describeFailure(error),
          method: req.method,
          ...identityOf(registration),
        },
        'session_tools.http.error',
      );
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    }
  }
}

type RefusedReason = 'path' | 'unknown_session' | 'no_token' | 'bad_token';
interface Authorized {
  registration: Registration;
}
interface Refused {
  refused: RefusedReason;
}

// The request path with its session id cut to a short prefix: enough to tell two sessions apart
// in a log, not enough to reach one.
function redactedPath(url: string): string {
  const path = url.split('?', 1)[0] ?? '';
  if (!path.startsWith(PATH_PREFIX)) return path.slice(0, 64);
  const id = path.slice(PATH_PREFIX.length).split('/', 1)[0] ?? '';
  return `${PATH_PREFIX}${id.slice(0, 6)}…`;
}

function runIdsOf(bindings: ToolHostBindings): RunIds {
  return {
    ...(bindings.correlationId !== undefined && { correlationId: bindings.correlationId }),
    ...(bindings.ticketId !== undefined && { ticketId: bindings.ticketId }),
    ...(bindings.changeRequestId !== undefined && { changeRequestId: bindings.changeRequestId }),
    ...(bindings.activityRecordId !== undefined && { activityRecordId: bindings.activityRecordId }),
    ...(bindings.harness !== undefined && { harness: bindings.harness }),
  };
}

// What the host's lines say about the session a request belongs to; never the token.
function identityOf(registration: Registration): Record<string, string> {
  const { bindings } = registration;
  return {
    hostedServer: registration.server.serverName,
    ...(bindings.correlationId !== undefined && { correlationId: bindings.correlationId }),
    ...(bindings.ticketId !== undefined && { ticketId: bindings.ticketId }),
    ...(bindings.changeRequestId !== undefined && { changeRequestId: bindings.changeRequestId }),
    ...(bindings.activityRecordId !== undefined && {
      activityRecordId: bindings.activityRecordId,
    }),
  };
}

function buildMcpServer(registration: Registration, logger: Logger): McpServer {
  const { server, bindings } = registration;
  if (server.responseLimit !== undefined) assertSessionToolResponseLimit(server.responseLimit);
  const mcp = new McpServer({ name: server.serverName, version: '1.0.0' });
  for (const def of server.tools) {
    mcp.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: def.looseInput === true ? z.looseObject(def.inputSchema) : def.inputSchema,
      },
      async (args: Record<string, unknown>) => {
        registration.seq += 1;
        const callId = `stc_${String(registration.seq)}`;
        try {
          const result = await def.handler(args, {
            callId,
            ...(bindings.ticketId !== undefined && { ticketId: bindings.ticketId }),
            ...(bindings.correlationId !== undefined && { correlationId: bindings.correlationId }),
            emitEvent: bindings.emitEvent,
            awaitOwnerAnswer: bindings.awaitOwnerAnswer,
            ...(bindings.beginWaiting !== undefined && { beginWaiting: bindings.beginWaiting }),
            ...(bindings.callCeilingMs !== undefined && { callCeilingMs: bindings.callCeilingMs }),
          });
          return toolResultOf(server, result);
        } catch (error) {
          if (error instanceof GateDefectError) bindings.onGateDefect?.(error);
          else if (error instanceof CarriedItemRefusalError) bindings.onCarriedRefusal?.(error);
          // Still the model's to repair from (an `isError` result, below), and now also on the
          // record (failure-logging 4.4): a refusal of what the model sent — a submit gate's
          // denial, a guard's refusal, a domain rule — at warn; anything else is a failure of
          // Rogo's tool, at error.
          const refusal = isExpectedRefusal(error);
          logger[refusal ? 'warn' : 'error'](
            {
              err: error,
              failure: describeFailure(error),
              tool: def.name,
              callId,
              ...identityOf(registration),
            },
            refusal ? 'session_tools.handler.refused' : 'session_tools.handler.failed',
          );
          return toolErrorOf(server, errorMessage(error));
        }
      },
    );
  }
  return mcp;
}

function toolResultOf(server: SessionToolServer, value: unknown) {
  return server.responseLimit === undefined
    ? sessionToolResultEnvelope(value)
    : boundedSessionToolResult(value, server.responseLimit);
}
function toolErrorOf(server: SessionToolServer, message: string) {
  return server.responseLimit === undefined
    ? sessionToolResultEnvelope(message, true)
    : boundedSessionToolError(message, server.responseLimit);
}

// A handler error that refuses the model's call rather than failing the tool.
function isExpectedRefusal(error: unknown): boolean {
  return (
    error instanceof ToolCallRefusedError ||
    error instanceof ToolRefusedError ||
    error instanceof DomainError
  );
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw.length === 0 ? undefined : (JSON.parse(raw) as unknown);
}
