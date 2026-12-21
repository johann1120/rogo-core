// Shared leaf types for IN-PROCESS AGENT TOOLS — the tools, PreToolUse gates
// and owner-answer shapes an agent host may be handed, plus the event stream
// a tool handler emits onto.
//
// Why a separate module: BOTH agent contracts host these now — the steerable
// `IAgentSessionRunner` (interactive) and the single-shot `IHeadlessAgentRunner`
// (headless, design-stage §14). Those two ports are deliberately separate
// (ISP — see the note at the top of AgentSessionRunner.port.ts), so neither
// may import the other. A shared leaf type module keeps both narrow, and both
// re-export these names so every existing call site compiles unchanged.
//
// Nothing here is provider-specific: the SDK mapping lives in
// `infrastructure/agents/harnesses/claude-code/sdk-tool-host.ts`, used by both hosts.

import type { CarriedRefusalItem, SessionEventBody } from '@rogo/api-schemas';
import type { ZodRawShape } from 'zod';

import type { TokenUsage } from '../domain/agent.js';

// The session event log's shapes (`packages/api-schemas/src/agent-execution/session-event.ts`,
// `_plans/agent-session` Phase A) are re-exported here so every existing call
// site keeps ONE import path for "what a session emits".
//
//   SessionEventBody   — what a TOOL HANDLER emits: kind + payload + actor.
//   SessionEventDraft  — what a SESSION emits: body + envelope (id/turnId/ts).
//   SessionEvent       — what the LOG stores and the wire carries: + seq/ticketId.
export type {
  SessionEvent,
  SessionEventBody,
  SessionEventDraft,
  ToolCategory,
} from '@rogo/api-schemas';

// A tool call refused on what the model sent — a submit gate's denial, an input that does not
// parse: the model's to repair in the same session, not a failure of the tool. A handler throws
// it like any error (the host still returns it as an `isError` result); a host logs it at warn and
// every other thrown error at error (failure-logging-and-diagnosis 4.4).
export class ToolCallRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolCallRefusedError';
  }
}

// A repeated refusal on unchanged carried work is a broken gate, not another repair request.
// Every tool transport recognizes this typed stop before applying its generic rejection cap.
export class CarriedItemRefusalError extends ToolCallRefusedError {
  constructor(
    message: string,
    readonly item: CarriedRefusalItem,
  ) {
    super(message);
    this.name = 'CarriedItemRefusalError';
  }
}

export class GateDefectError extends CarriedItemRefusalError {
  constructor(item: CarriedRefusalItem) {
    super(
      `Gate defect: ${item.code} refused the unchanged carried ${item.field} item ${item.id} three submits in a row. Retry after fixing the check.`,
      item,
    );
    this.name = 'GateDefectError';
  }
}

// A declared ceiling counts the complete serialized MCP result envelope, including text escaping.
export class SessionToolImage {
  constructor(
    readonly caption: string,
    readonly data: string,
    readonly mimeType: string,
  ) {}
}
export const SESSION_TOOL_IMAGE_CHARGE = 8000;

export interface SessionToolResponseLimit {
  readonly serializedResultChars: number;
}

// One in-process tool server. Tool wire names become
// `mcp__<serverName>__<toolName>` — allowedTools entries must match.
export interface SessionToolServer {
  // Trusted host declaration: handlers only inspect supplied data in memory, with no filesystem,
  // network or external side effects. Such tools need no harness access to a repository copy.
  dataOnly?: true;
  responseLimit?: SessionToolResponseLimit;
  serverName: string;
  tools: SessionToolDefinition[];
}

export interface SessionToolDefinition {
  name: string;
  description: string;
  // Zod raw shape — the adapter hands it to the provider SDK for validation.
  inputSchema: ZodRawShape;
  // Keys outside the shape reach the handler rather than being stripped by the provider SDK.
  looseInput?: boolean;
  // Runs in-process when the model calls the tool. The return value is
  // JSON-serialized as the tool result. A thrown error surfaces to the model
  // as a corrective tool error (it self-repairs in-session).
  handler: (input: Record<string, unknown>, ctx: SessionToolContext) => Promise<unknown>;
}

// What a session tool handler may do beyond computing a result (§3.2).
export interface SessionToolContext {
  // Unique id for THIS tool invocation — the correlation key between emitted
  // events (e.g. a question card) and the client answers that resolve them.
  callId: string;
  ticketId?: string;
  correlationId?: string;
  // Push an event onto the host's event stream. Interactive: the session's
  // single consumable stream (the bridge appends it to the log and relays the
  // stamped event to every viewer). Headless: adapted onto
  // `RunParams.onProgress` / the logger — there is no viewer, so only the
  // shapes the runner understands survive.
  //
  // A tool emits a BODY: what happened, not where it sits in the transcript.
  // The host stamps the envelope (`id`, `turnId`, `ts`).
  emitEvent: (event: SessionEventBody) => void;
  // Block until the owner has answered every listed question id (answers may
  // arrive across several partial deliveries — the pending-promise map
  // mirrors pendingPermissions). A session closed or reclaimed while the call
  // is parked resolves it with `pending: true` and the ids still unanswered —
  // a NAMED result, never a partial answer set dressed as a complete one — so
  // an aborted ask never wedges the handler and the model, on resume, asks
  // again and reads the answers the ticket holds by then. One shape for every
  // host (code-harness-architecture DD9).
  //
  // HEADLESS: there is no owner. The headless host's implementation REJECTS
  // with a corrective error, which the tool wrapper surfaces to the model as
  // a tool error it can self-repair from. Headless contracts simply do not
  // register ask-style tools; the rejection is the fail-loud backstop.
  awaitOwnerAnswer: (callId: string, questionIds: string[]) => Promise<OwnerAnswer>;
  // While an act's card waits for a person (_plans/mvp-rework/11-rogo-toolsets.md, "Act tools: the
  // card"): the host says the session waits on it (`session.status` `waiting_owner`, `waitingOn`
  // kind `approval`) until the returned function is called, so a card's wait does not read as a
  // stalled session. Absent: a host that keeps no such state (a headless run, which mounts no
  // toolsets).
  beginWaiting?: (item: WaitingItem) => () => void;
  // How long this host's MCP client waits for one tool call before it gives up on it — dsh's is 60 s
  // (`@deepseek-ai/dsh-mcp-client`'s default, which ACP's `session/new` cannot change). A handler
  // that waits on a person returns before it. Absent: no known bound (Claude's in-process tools,
  // where `ask_owner` waits as long as the person takes).
  callCeilingMs?: number;
}

// What a tool handler may tell its host the session waits on.
export interface WaitingItem {
  kind: 'approval';
  refId: string;
}

export interface OwnerAnswerItem {
  questionId: string;
  optionId?: string;
  text?: string;
}

export type OwnerAnswer =
  | { pending: false; answers: OwnerAnswerItem[] }
  // The session closed (or was reclaimed) while the ask was parked. The ids
  // are the questions still unanswered at that moment.
  | { pending: true; questionIds: string[] };

// The headless `awaitOwnerAnswer`: fail loud, correctively. Hosts turn the
// rejection into a tool error the model can self-repair from — the same
// channel a thrown handler error uses. Headless contracts do not register
// ask-style tools; this is the backstop, not a silent no-op. Shared so the
// real headless adapter and FakeClaudeCodeRunner behave identically (LSP).
function rejectOwnerAnswer(): Promise<OwnerAnswer> {
  return Promise.reject(
    new Error(
      'This is a headless run — there is no owner to ask. Record an assumption in the ' +
        'payload instead of asking a question.',
    ),
  );
}

export function headlessOwnerAnswerRejector(): SessionToolContext['awaitOwnerAnswer'] {
  return rejectOwnerAnswer;
}

export interface AgentSessionResult {
  // Final assistant text (from the terminal `result`, or last assistant turn).
  finalText: string;
  sessionId: string;
  // Present when the provider reports it (Claude does).
  usage?: TokenUsage;
  // What THIS drive cost (_plans/mvp-rework/01-session-resume.md, Decision 4). The
  // 2026-10-18 spike (SDK 0.3.281) found Claude's `total_cost_usd` CUMULATIVE across a
  // resumed transcript on a success and on a budget-cap end alike (the older note here, "a
  // success reports this query only", does not hold): a resumed session reports the total
  // less the transcript's saved total at its start here, and the total itself in
  // `sessionCostUsd`.
  //
  // `null` is a THIRD state, distinct from absent and from 0: the run was
  // billed and the provider did not say how much (a keyed route that reports
  // no cost). `0` claims the run was free, which only an unauthenticated
  // local endpoint ever is. Never coerce one into the other.
  totalCostUsd?: number | null;
  // The session's CUMULATIVE cost as the provider reports it, when that differs from this
  // drive's (a resumed Claude session): what the resume anchor keeps, and what a budget-cap end
  // raises the next cap by (`HostedSessions.budgetFor`). Absent: `totalCostUsd` is both.
  sessionCostUsd?: number | null;
  // The model the provider says ANSWERED, when it differs from the one asked
  // for — a gateway preset names a fallback chain, so a ledger that records
  // only the requested id names the wrong producer.
  answeredModel?: string;
  stopReason?: string;
  // Provider result subtype: 'success', or a terminal error such as
  // 'error_max_budget_usd' / 'error_max_turns' / 'error_during_execution'.
  // Only spent caps are unrecoverable; everything else may resume.
  resultSubtype?: string;
}
