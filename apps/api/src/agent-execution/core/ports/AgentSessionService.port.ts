// Port for the orchestrator that binds a steerable AgentSession (behind
// IAgentSessionRunner) to an interactive ticket. The transport layer (Phase 3 —
// the Socket.IO bridge + the HTTP session endpoints) depends on THIS contract,
// not on the concrete AgentSessionService (DIP), so the bridge can be unit
// tested against a fake orchestrator and no SDK / Temporal / Prisma.
//
// Extracted from the infra concrete in Phase 3 (the Phase-2 deferred finding):
// the concrete `AgentSessionService` in infrastructure/agent-sessions implements
// this; the singleton registry lives here, matching every other port file.

import type { TicketOutcome, TicketStartOptions } from '../domain/interactive-ticket.js';

import type { AgentSession, OwnerAnswerItem, SessionEventBody } from './AgentSessionRunner.port.js';

// The verdict the transport's submit endpoint forwards to the orchestrator.
export interface SubmitVerdict {
  outcome: TicketOutcome;
  comments?: string;
  resolvedByUserId: string | null;
}

// Operator-managed (automated) session runs — the cr:test harness. Only
// 'bypassPermissions' may be requested (the same mode the headless agent runs
// with); the route rejects anything else. extraInstructions is appended to the
// ticket's promptSeed so the harness can mark the session operator-managed
// (produce the deliverable; the operator submits the verdict). The route keeps them on the ticket
// (`TicketStartOptions`) so a re-open starts the same way.
//
// `firstMessage` (_plans/mvp-rework/02-base-conversation.md, `cr_step`): the person's message that
// re-opens the session. On a resume it is the whole first prompt (the transcript holds the seed);
// on a fresh session it follows the seed.
export interface StartSessionOptions extends TicketStartOptions {
  firstMessage?: string;
}

// Why a live session was parked (architecture-review Phase 11): the idle
// clock ran out, or the bridge's relay of its events failed. Either way the
// SDK process is gone and the provider transcript is kept, so the next
// startForTicket resumes where it left off.
// `shutdown`: the api is going down now (01-session-resume, Decision 7); the session resumes on
// the next open.
export type ParkReason = 'idle' | 'relay_failed' | 'shutdown';

export interface ParkedSession {
  parkedAt: Date;
  reason: ParkReason;
}

// Notified AFTER the service has decided to park and BEFORE it tears the SDK
// process down, so the bridge can tell the room why the session went quiet
// while the room is still open. Awaited, best-effort: a throwing listener is
// logged and the park proceeds.
export type ParkedListener = (ticketId: string, reason: ParkReason) => void | Promise<void>;

// The orchestrator binds one live session per ticket and drives it through the
// existing resolve path on submit. The transport (Socket.IO bridge + HTTP
// endpoints) is the consumer; it never touches the SDK runner directly.
//
// The service is the ONE owner of a session's idle/parked state: it arms the
// idle clock on start, the bridge `touch`es it on activity in either
// direction, and on expiry the service parks the session itself and tells the
// bridge through `onParked`.
export interface IAgentSessionService {
  // Open a session for a pending interactive ticket; returns the session id.
  // `by`: the person whose request opens it — whose grants decide the Rogo tools the session is
  // offered (11 R5, 12); absent (a re-open by a message), the latest sender in the transcript.
  startForTicket(ticketId: string, options?: StartSessionOptions, by?: string): Promise<string>;
  // The live session for the ticket (throws NoSessionForTicketError if none).
  sessionFor(ticketId: string): AgentSession;
  // The single-consumer event stream for the ticket's session. The bridge is
  // the ONE consumer that drains this.
  events(ticketId: string): AsyncIterable<SessionEventBody>;
  sendMessage(ticketId: string, text: string, priority?: 'now' | 'next'): Promise<void>;
  answerPermission(
    ticketId: string,
    toolUseId: string,
    decision: 'allow' | 'deny',
    message?: string,
  ): Promise<void>;
  interrupt(ticketId: string): Promise<void>;
  // Deliver owner answers for a pending session-tool question batch
  // (request-intake §5.1) — routed by the bridge from `owner_answer`
  // client messages and from plain user messages while a batch is pending.
  answerOwnerQuestion(ticketId: string, callId: string, answers: OwnerAnswerItem[]): Promise<void>;
  // Resolve the ticket via the existing submitHumanVerdict path, then tear the
  // session down and unregister.
  submit(ticketId: string, verdict: SubmitVerdict): Promise<void>;
  // Close + unregister WITHOUT resolving the ticket (it stays pending). Also
  // clears the resume anchor — cancel means start over.
  cancel(ticketId: string): Promise<void>;
  // Tear the SDK process down (close + unregister, exactly what cancel does)
  // but KEEP the resume anchor (the session's `hosted_sessions` row), so the
  // next startForTicket resumes the transcript. Records the ticket as parked until the next
  // startForTicket / submit / cancel. A no-op when no session is live.
  park(ticketId: string, reason: ParkReason): Promise<void>;
  isParked(ticketId: string): boolean;
  parkedFor(ticketId: string): ParkedSession | undefined;
  // Activity in either direction: restart the ticket's idle clock. A no-op
  // when no session is live (a late touch must not resurrect a timer).
  touch(ticketId: string): void;
  // Diagnostics: is an idle clock armed for the ticket right now?
  idleTimerActive(ticketId: string): boolean;
  // Subscribe to parks. Returns the unsubscribe handle.
  onParked(listener: ParkedListener): () => void;
  hasSession(ticketId: string): boolean;
  // The live session's id, or undefined when there is none. Lets the start
  // route answer "it is already open" with the REAL id instead of failing —
  // see `startSessionHandler`.
  sessionIdFor(ticketId: string): string | undefined;
  // Phase-1 enabler (consumed in Phase 2 by D4 /diagnostics + B3) — list the
  // ticketIds that currently have a live session, so the registry is inspectable.
  enumerate(): { ticketId: string }[];
}

let _impl: IAgentSessionService | undefined;

export function registerAgentSessionService(impl: IAgentSessionService): void {
  _impl = impl;
}

export function getAgentSessionService(): IAgentSessionService {
  if (!_impl) {
    throw new Error('IAgentSessionService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetAgentSessionService(): void {
  _impl = undefined;
}
