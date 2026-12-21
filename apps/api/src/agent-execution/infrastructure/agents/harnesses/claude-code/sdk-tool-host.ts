// The ONE place port-level in-process tools and PreToolUse gates are mapped
// onto the Claude Agent SDK. Both hosts use it (design-stage machinery §2):
//
//   - ClaudeSdkInteractiveSession — steerable session, events go to the
//     session's single-consumer stream, awaitOwnerAnswer parks on the owner.
//   - ClaudeAgentSdkRunner — headless single-shot run, events are adapted onto
//     RunParams.onProgress (so Temporal heartbeats keep flowing through long
//     tool turns) and awaitOwnerAnswer REJECTS: there is no owner.
//
// Only the bindings differ, so the SDK mapping is written once. Like the two
// adapters, this file never names the SDK package — the shapes come from
// `./sdk.js` and the caller passes the loaded module through.

import { errorMessage, toolResultText } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { z } from 'zod';
import { getLogger } from '../../../../../logger.js';
import { type RunIds, withRunContext } from '../../../../../run-context.js';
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
  type SessionToolDefinition,
  SessionToolImage,
  type SessionToolServer,
  ToolCallRefusedError,
} from '../../../../core/ports/session-tools.js';
import type { SdkModule, SdkToolResult } from './sdk.js';

// The slice of the SDK module the tool host needs.
export type SdkToolHostModule = Pick<SdkModule, 'createSdkMcpServer' | 'tool'>;

// ── Host bindings ───────────────────────────────────────────────────────────

// Everything a hosted tool handler needs that is host-specific. The tool host
// itself knows nothing about sessions, tickets or Temporal.
export interface ToolHostBindings {
  ticketId?: string;
  correlationId?: string;
  // The change request the run works, when it works one: a handler's failure line names it.
  changeRequestId?: string;
  // Where a handler's failure is logged; absent: the logger of the call's own correlation frame.
  logger?: Pick<Logger, 'warn' | 'error'>;
  // Interactive: push onto the session's event queue.
  // Headless: adapt onto onProgress / the log.
  emitEvent: (event: SessionEventBody) => void;
  // Interactive: park until the owner answers.
  // Headless: reject with a corrective error (see headlessOwnerAnswerRejector).
  awaitOwnerAnswer: (callId: string, questionIds: string[]) => Promise<OwnerAnswer>;
  // A hosted session's own: what its tool waits on (an act's card), and how long the harness's
  // MCP client waits for one call (11-rogo-toolsets, A2).
  beginWaiting?: SessionToolContext['beginWaiting'];
  callCeilingMs?: number;
  onGateDefect?: (error: GateDefectError) => void;
  onCarriedRefusal?: (error: CarriedItemRefusalError) => void;
}

// ── Mapping ─────────────────────────────────────────────────────────────────

// Wrap the injected tool servers into in-process MCP servers, one per server: a run's own session
// tools, and a hosted session's Rogo toolsets beside them (11-rogo-toolsets, R4). The host knows
// NOTHING about what the tools do — it hosts whatever it is handed (the open/closed seam for
// capabilities).
export function buildSdkMcpServers(
  sdk: SdkToolHostModule,
  hosted: SessionToolServer | readonly SessionToolServer[],
  bindings: ToolHostBindings,
): Record<string, unknown> {
  const servers = 'serverName' in hosted ? [hosted] : hosted;
  // Per-run callId sequence, shared by every server's wrapped tools so a call id names one call.
  let seq = 0;
  const nextCallId = (): string => {
    seq += 1;
    return `stc_${String(seq)}`;
  };
  const names = new Set(servers.map((server) => server.serverName));
  if (names.size !== servers.length) throw new Error('two tool servers share a name');
  return Object.fromEntries(
    servers.map((server) => {
      if (server.responseLimit !== undefined) assertSessionToolResponseLimit(server.responseLimit);
      const tools = server.tools.map((def) =>
        wrapTool(sdk, def, bindings, nextCallId, server.responseLimit),
      );
      return [server.serverName, sdk.createSdkMcpServer({ name: server.serverName, tools })];
    }),
  );
}

function wrapTool(
  sdk: SdkToolHostModule,
  def: SessionToolDefinition,
  bindings: ToolHostBindings,
  nextCallId: () => string,
  responseLimit: SessionToolServer['responseLimit'],
): unknown {
  return sdk.tool(
    def.name,
    def.description,
    // A loose tool's schema whole, so the keys outside its shape reach the handler: the SDK's
    // `registerTool` takes a schema as well as a shape.
    def.looseInput === true
      ? (z.looseObject(def.inputSchema) as unknown as Record<string, unknown>)
      : def.inputSchema,
    async (args: Record<string, unknown>): Promise<SdkToolResult> => {
      const callId = nextCallId();
      try {
        // The handler in the run's frame, with the ids the host knows (run-logging 0.3).
        const result = await withRunContext(runIdsOf(bindings), () =>
          def.handler(args, {
            callId,
            ...(bindings.ticketId !== undefined && { ticketId: bindings.ticketId }),
            ...(bindings.correlationId !== undefined && { correlationId: bindings.correlationId }),
            emitEvent: bindings.emitEvent,
            awaitOwnerAnswer: bindings.awaitOwnerAnswer,
            ...(bindings.beginWaiting !== undefined && { beginWaiting: bindings.beginWaiting }),
            ...(bindings.callCeilingMs !== undefined && { callCeilingMs: bindings.callCeilingMs }),
          }),
        );
        return responseLimit === undefined
          ? unboundedResult(result)
          : boundedSessionToolResult(result, responseLimit);
      } catch (error) {
        if (error instanceof GateDefectError) bindings.onGateDefect?.(error);
        else if (error instanceof CarriedItemRefusalError) bindings.onCarriedRefusal?.(error);
        // A thrown handler error is the corrective channel: Claude sees it
        // as a tool error and self-repairs in-session (§5.4). It is logged too
        // (failure-logging-and-diagnosis 4.4): a refusal of what the model sent
        // at warn, a handler that broke at error — as SessionToolHttpHost does.
        const logger = bindings.logger ?? getLogger();
        const refused = isRefusal(error);
        (refused ? logger.warn.bind(logger) : logger.error.bind(logger))(
          {
            err: error,
            tool: def.name,
            callId,
            ...(bindings.changeRequestId !== undefined && {
              changeRequestId: bindings.changeRequestId,
            }),
            ...(bindings.ticketId !== undefined && { ticketId: bindings.ticketId }),
            ...(bindings.correlationId !== undefined && { correlationId: bindings.correlationId }),
          },
          refused ? 'session_tools.handler.refused' : 'session_tools.handler.failed',
        );
        if (responseLimit !== undefined)
          return boundedSessionToolError(errorMessage(error), responseLimit);
        return {
          content: [{ type: 'text', text: errorMessage(error) }],
          isError: true,
        };
      }
    },
  );
}

function runIdsOf(bindings: ToolHostBindings): RunIds {
  return {
    ...(bindings.correlationId !== undefined && { correlationId: bindings.correlationId }),
    ...(bindings.changeRequestId !== undefined && { changeRequestId: bindings.changeRequestId }),
    ...(bindings.ticketId !== undefined && { ticketId: bindings.ticketId }),
  };
}

// In-process PreToolUse gates: deny surfaces to the model as a permission
// decision with the gate's corrective reason.

// A refusal of what the model sent — a submit gate's denial, a guard's refusal, a domain rule —
// is the model's to repair, not a failure of the tool.
function isRefusal(error: unknown): boolean {
  return (
    error instanceof ToolCallRefusedError ||
    error instanceof ToolRefusedError ||
    error instanceof DomainError
  );
}

function unboundedResult(result: unknown): SdkToolResult {
  if (result instanceof SessionToolImage) return sessionToolResultEnvelope(result);
  // Over the inline cap, one field per line: Claude Code saves it to a file the model pages
  // with Read and Grep (cr-assist-tool-limits 1.1).
  return {
    content: [{ type: 'text', text: typeof result === 'string' ? result : toolResultText(result) }],
  };
}
