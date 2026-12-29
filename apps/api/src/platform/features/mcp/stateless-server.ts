// The api's MCP servers over the SDK's streamable HTTP, stateless: one server and transport per
// POST, the tools the same each time. Shared by the bots' toolsets (`/api/mcp`, `/api/mcp/ops`,
// run-insights/features/bot-tools), the change request agent interface
// (change-requests/features/agent-interface) and the work tracking agent interface
// (_plans/work-tracking-agent-interface.md, 2.2). A refused call is a tool error carrying the
// status and code its caller's routes would answer with; each caller maps its own domain errors.

import type { IncomingMessage } from 'node:http';

// eslint-disable-next-line n/no-missing-import
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { schemaIssueList } from '@rogo/api-schemas';
import { toolResultText } from '@rogo/api-schemas/primitives';
import type { Request, Response } from 'express';
import { ZodError, type ZodRawShape, z } from 'zod';
import { sessionToolResultEnvelope } from '../../../agent-execution/core/ports/session-tool-response.js';
import { SessionToolImage } from '../../../agent-execution/core/ports/session-tools.js';
import { crLogger, getLogger } from '../../../logger.js';
import { type RunIds, withRunContext } from '../../../run-context.js';
import { actorId, type SystemActor, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { ToolRefusal } from '../../core/agent-toolsets/Toolsets.port.js';
import { actorOf } from '../middleware/actor.js';

// Rogo's own System: no customer.
export type OperationsSystem = SystemActor & { customerId: null };

// One tool as a server serves it: its arguments are parsed by `run`, the shape is what the client
// is shown.
export interface StatelessTool<S> {
  name: string;
  description: string;
  inputShape: ZodRawShape;
  // Keys outside the shape reach `run` (`CatalogTool.looseInput`); otherwise the SDK strips them.
  looseInput?: boolean;
  // `signal` is the call's own: aborted when the client goes away or cancels the request. Only a
  // tool that waits (`cr_wait`) reads it; every other tool ignores it.
  run(system: S, args: unknown, signal?: AbortSignal): Promise<unknown>;
}

// What a refused call tells the agent: the catalog's shape (11-rogo-toolsets), one for every way in.
export type { ToolRefusal } from '../../core/agent-toolsets/Toolsets.port.js';

// One call as the server saw it, for a caller's own log line (the editor's `editor_tools.call`).
export interface StatelessCall {
  readonly tool: string;
  readonly ms: number;
  readonly ok: boolean;
  // The refusal's code when it was refused.
  readonly code?: string;
}

export interface StatelessServerOptions<S> {
  // The server's name in the MCP handshake (`rogo`, `rogo-ops`, `rogo-cr`, …).
  name: string;
  // Who calls: a System (the agent interfaces and the bots' toolsets) or a person through their
  // own editor (14's `POST /api/agent-tools/mcp`).
  system: S;
  tools: readonly StatelessTool<S>[];
  // The caller's mapping of what a tool threw; `refusalOf` builds one.
  errorOf: (error: unknown) => ToolRefusal;
  // The log event a failure with a status of 500 or more is logged under, at error.
  failedEvent: string;
  // Told of every call once it ends, refused or not.
  onCall?: (call: StatelessCall) => void;
}

// The refusal for what a tool threw: the problems when its arguments were refused, otherwise the
// caller's own mapping to an HttpError. A null from `toHttpError` is an error nobody knows, a 500
// whose message stays in the log.
export function refusalOf(
  toHttpError: (error: unknown) => HttpError | null,
): (error: unknown) => ToolRefusal {
  return (error) => {
    if (error instanceof ZodError) {
      return {
        code: 'VALIDATION_FAILED',
        status: 400,
        message: 'The arguments are not valid.',
        details: schemaIssueList(error, { root: '' }).map(({ path, message }) => ({
          field: path,
          message,
        })),
      };
    }
    const http = toHttpError(error);
    if (http === null) {
      return { code: 'INTERNAL', status: 500, message: 'The tool failed; it is logged.' };
    }
    return {
      code: http.code,
      status: http.statusCode,
      message: http.message,
      ...(http.details !== undefined && { details: http.details }),
    };
  };
}

// The change request a call names, when it names one: its `changeRequestId` argument, so a failed
// call's line carries the CR (`crLogger`) the way every other line about it does.
function changeRequestIdOf(args: unknown): string | null {
  if (typeof args !== 'object' || args === null) return null;
  const id = (args as Record<string, unknown>)['changeRequestId'];
  return typeof id === 'string' && id !== '' ? id : null;
}

// An act tool's refusal as its result names it (`ActOutcome` / `ActedAnswer`, status `refused`):
// what it says and, when the service gave one, its code. Null for any other result.
function actRefusalOf(result: unknown): { says?: string; code?: string } | null {
  if (typeof result !== 'object' || result === null) return null;
  const answer = result as Record<string, unknown>;
  if (answer['status'] !== 'refused') return null;
  const output = answer['output'];
  const code =
    typeof output === 'object' && output !== null
      ? (output as Record<string, unknown>)['code']
      : undefined;
  return {
    ...(typeof answer['says'] === 'string' && { says: answer['says'] }),
    ...(typeof code === 'string' && { code }),
  };
}

// The run ids a call's arguments name (run-logging 0.3): every tool's input names a change request
// `changeRequestId`, a work item `workItemId`, a ticket `ticketId`, an intake `intakeId` and a
// customer `customerId`; an `id` is never read, it means something different per tool.
const ARG_RUN_IDS = [
  'changeRequestId',
  'workItemId',
  'ticketId',
  'intakeId',
  'customerId',
] as const satisfies readonly (keyof RunIds)[];

function runIdsOfArgs(args: unknown): RunIds {
  if (typeof args !== 'object' || args === null) return {};
  const named = new Map(Object.entries(args as Record<string, unknown>));
  return Object.fromEntries(
    ARG_RUN_IDS.flatMap((key) => {
      const value = named.get(key);
      return typeof value === 'string' && value !== '' ? [[key, value]] : [];
    }),
  );
}

export function statelessServer<S extends ToolCaller>({
  name,
  system,
  tools,
  errorOf,
  failedEvent,
  onCall,
}: StatelessServerOptions<S>): McpServer {
  const mcp = new McpServer({ name, version: '1.0.0' });
  for (const tool of tools) {
    mcp.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.looseInput === true ? z.looseObject(tool.inputShape) : tool.inputShape,
      },
      // Each call in a frame with the ids its arguments name (run-logging 0.3).
      (args: Record<string, unknown>, extra: { signal: AbortSignal }) =>
        withRunContext(runIdsOfArgs(args), async () => {
          const started = Date.now();
          const crId = changeRequestIdOf(args);
          const log = crId === null ? getLogger() : crLogger(crId);
          const call = { server: name, tool: tool.name, actor: actorId(system) };
          try {
            const result = await tool.run(system, args, extra.signal);
            const ms = Date.now() - started;
            onCall?.({ tool: tool.name, ms, ok: true });
            // An act tool's own refusal is a result, not a throw (`refusalOf` in ticket-tools,
            // draft-tools): `{ status: 'refused', says }`.
            const refused = actRefusalOf(result);
            log.debug({ ...call, ms, ok: refused === null }, 'mcp.tool.called');
            if (refused !== null) log.warn({ ...call, ms, ...refused }, 'mcp.tool.refused');
            // Over the inline cap, one field per line (cr-assist-tool-limits 1.1).
            if (result instanceof SessionToolImage) return sessionToolResultEnvelope(result);
            return { content: [{ type: 'text' as const, text: toolResultText(result) }] };
          } catch (error) {
            const refusal = errorOf(error);
            const ms = Date.now() - started;
            onCall?.({ tool: tool.name, ms, ok: false, code: refusal.code });
            log.debug({ ...call, ms, ok: false, code: refusal.code }, 'mcp.tool.called');
            if (refusal.status >= 500) {
              // A tool handler that threw: ours failed (run-logging 14.1).
              log.error({ ...call, ms, code: refusal.code, err: error }, failedEvent);
            } else {
              log.warn(
                {
                  ...call,
                  ms,
                  code: refusal.code,
                  status: refusal.status,
                  message: refusal.message,
                },
                'mcp.tool.refused',
              );
            }
            return {
              content: [{ type: 'text' as const, text: toolResultText({ error: refusal }) }],
              isError: true,
            };
          }
        }),
    );
  }
  return mcp;
}

export async function serve(server: McpServer, req: Request, res: Response): Promise<void> {
  // No session id generator: stateless, every POST a whole exchange.
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  // The SDK's own transport against its own `Transport` type does not pass
  // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
  await server.connect(transport as unknown as Parameters<McpServer['connect']>[0]);
  res.once('close', () => {
    void transport.close();
    void server.close();
  });
  // Express's request carries the verified token as `auth`, in its own shape; no tool reads the
  // SDK's `authInfo`, so the request goes as the plain message it also is.
  await transport.handleRequest(req as IncomingMessage, res, req.body);
}

// The calling System when it is Rogo's operations System; a person or a customer's System is
// refused `SYSTEMS_ONLY`. `what` names the toolset in the refusal ("The ops toolset").
export function operationsSystemOf(req: Request, what: string): OperationsSystem {
  const actor = actorOf(req);
  if (actor.kind !== 'system' || actor.customerId !== null) {
    throw new HttpError(403, 'SYSTEMS_ONLY', `${what} is for Rogo’s operations System`, undefined, {
      retriable: false,
    });
  }
  return { ...actor, customerId: null };
}
