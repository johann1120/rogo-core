// Phase 3 — the server-side bridge between a live AgentSession and its
// realtime room. Written for a CR's ticket; since chunk 4b of
// _plans/initiatives-and-epics/detailed-design-stage2.md it relays any hosted
// session, whose key is a ticket's id or `<feature>:<id>`. Every `ticketId`
// below is that key.
//
// Responsibilities:
//   - Outbound: drain the orchestrator's single-consumer events() stream for a
//     ticket, APPEND each event to the session log, and relay the stamped
//     event to the ticket's room.
//   - Inbound: hand every client message to the base conversation
//     (`Conversations.deliver` / `answer`, _plans/mvp-rework/02-base-conversation.md, A3), which
//     checks it, echoes it through `recordOwnerEvent` and delivers it — or re-opens a parked
//     session. Permission answers and interrupts go to the orchestrator.
//   - Lifecycle: detach the relay on a terminal `session.status` 'ended'/'error',
//     on a park, or when events() completes, so a re-open starts clean. The room
//     stays while the conversation is open (02 S2): it ends on the conversation's
//     close, or on a terminal when the conversation is no longer open.
//
// The bridge is where a session becomes a TRANSCRIPT (`_plans/agent-session`
// Phase A). Three things follow from that and are easy to get wrong:
//
//   1. **Append before emit.** A viewer must never see an event that is not
//      in the log, or a reload would lose it. The stamped event returned by
//      `append` is what goes on the wire, so live viewers and replaying
//      viewers see byte-identical rows.
//   2. **The owner's turn is an event.** `user_message` used to be
//      fire-and-forget — not written anywhere, not echoed — which is exactly
//      why typing a message looked like it did nothing. The base conversation
//      echoes it (its one echo point) before it is delivered.
//   3. **The bridge owns the envelope.** Sessions emit bodies; the bridge
//      stamps `id`/`turnId`/`ts` and the log stamps `seq`/`ticketId`. A turn
//      opens when an owner event that opens one is recorded (`opensTurn`); the
//      clock is kept per key across attaches, and seeded from the transcript's
//      last turn after a restart.
//
// CRITICAL — single-consumer contract: events() is a single-consumer stream. The
// bridge is the ONE consumer that drains it. The orchestrator's own registry
// reconciliation uses AgentSession.onClosed(), NOT events(), so it does not
// compete with the bridge for items.
//
// The bridge depends on a thin AgentSessionTransport seam (emit / setInboundHandler
// / endRoom), NOT on socket.io directly, so the relay logic is unit-testable
// against a fake transport with no live socket (DIP, mirrors how the fan-out
// consumer depends on IRealtimeBroadcaster).

import { isTransientSessionEvent } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { emitCanonical, type Logger } from '../../../../logger.js';
import {
  type IFlightRecorder,
  nullFlightRecorder,
} from '../../../../platform/core/ports/FlightRecorder.port.js';
import { withRunContext } from '../../../../run-context.js';
import {
  asTransientEvent,
  stampSessionEvent,
  TurnClock,
} from '../../../core/agent-sessions/session-event-envelope.js';
import type { IAgentSessionLog } from '../../../core/ports/AgentSessionLog.port.js';
import type {
  OwnerAnswerItem,
  SessionEvent,
  SessionEventBody,
} from '../../../core/ports/AgentSessionRunner.port.js';
import type {
  IAgentSessionService,
  ParkReason,
} from '../../../core/ports/AgentSessionService.port.js';
import {
  findConversationAccess,
  type IConversationAccess,
} from '../../../core/ports/ConversationAccess.port.js';
import type { ConversationRoom } from '../../../core/ports/ConversationRoom.port.js';
import {
  ConversationRefusedError,
  type Conversations,
  findConversations,
} from '../../../core/ports/Conversations.port.js';
import type { EmitOptions } from '../../../core/ports/SessionHost.port.js';

// How many trailing events a socket that joins WITHOUT a cursor is sent. A
// fresh mount renders these and asks for earlier pages over REST; a
// reconnecting socket passes its `lastSeq` and gets only what it missed.
export const SESSION_JOIN_TAIL_LIMIT = 200;

// The room a ticket's session events fan out to. Phase 4's web client joins the
// SAME room name.
export function roomForTicket(ticketId: string): string {
  return `agent-session:${ticketId}`;
}

// The wire-event name each SessionEvent is emitted under (mirrors the
// fan-out consumer's verbatim-type convention). The client listens for this one
// name and switches on the payload's `kind`.
export const AGENT_SESSION_EVENT = 'agent-session:event';

// Inbound messages a client sends to steer the session. Discriminated on
// `kind`, validated by the transport before it reaches the bridge.
export type AgentSessionClientMessage =
  // `clientId` is the composer's optimistic-echo key: it comes back on the
  // `owner.text` event so the client reconciles its provisional row instead
  // of rendering the message twice. `priority` is steer-vs-queue.
  | { kind: 'user_message'; text: string; clientId?: string; priority?: 'now' | 'next' }
  | { kind: 'permission'; toolUseId: string; decision: 'allow' | 'deny'; message?: string }
  // Request-intake §7.2 — answers for a pending ask_owner batch (may be
  // partial; the session accumulates until the batch is covered).
  | { kind: 'owner_answer'; toolUseId: string; answers: OwnerAnswerItem[] }
  | { kind: 'interrupt' };

// The tail a (re)joining socket is caught up with. `lastSeq` is the highest
// seq that socket already has: given, it gets exactly what it missed; absent
// (a fresh mount), the last SESSION_JOIN_TAIL_LIMIT events. Backed by the
// persisted log, so it is no longer capped at what one process happens to
// remember.
export type AgentSessionBacklogProvider = (
  ticketId: string,
  lastSeq?: number,
) => Promise<SessionEvent[]>;

// Phase 2 (D4 /diagnostics + B1 diagnose_cr) — one inspected attached ticket.
// A read-only projection of the bridge's three per-ticket Maps so an operator /
// AI can answer "is ticket X actually attached and relaying?" without a live
// socket or any bridge internals.
export interface AgentSessionInspection {
  ticketId: string;
  correlationId: string | undefined;
  // Events relayed on this attach. The transcript itself lives in the log —
  // this is "is it actually relaying?", which is what the field always meant.
  relayedEvents: number;
  idleTimerActive: boolean;
}

// Who sent an inbound message: the socket's principal.
export interface InboundPrincipal {
  sub: string;
}

// Why an inbound message was not taken — told to the sending socket only.
export interface InboundRefusal {
  code: string;
  message: string;
}

// The one inbound handler, for every key: a message to a parked session reaches it as one to a
// live one does (the base re-opens it), so nothing is dropped for want of a per-key handler.
export type AgentSessionInboundHandler = (
  key: string,
  message: AgentSessionClientMessage,
  principal: InboundPrincipal,
) => Promise<InboundRefusal | null>;

// The thin delivery seam. SocketIOAgentSessionTransport implements it over the
// shared Socket.IO server; the fake implements it for unit tests. The bridge
// never sees a socket.
export interface AgentSessionTransport {
  // Relay one event to the ticket's room.
  emit(room: string, event: SessionEvent): void;
  // The handler every inbound client message goes to, whatever its key. Set once, by the bridge.
  // Room membership stays the gate: only a socket the join let in reaches it.
  setInboundHandler(handler: AgentSessionInboundHandler): void;
  // End the room — disconnect / clean up any room state. Called once on terminal.
  endRoom(room: string): void;
  // Register the bridge's per-ticket tail provider. The transport calls it on
  // a successful authorized join and replays to THAT socket only (never the
  // room), so a reconnecting client catches up without re-broadcasting to
  // everyone.
  setBacklogProvider(provider: AgentSessionBacklogProvider): void;
}

// What the bridge drives: the session host in production (every owner's
// sessions), or a CR ticket's orchestrator — which has always offered the
// same accessors, keyed by ticket.
export type SessionRelaySource = Pick<
  IAgentSessionService,
  | 'events'
  | 'touch'
  | 'sendMessage'
  | 'answerOwnerQuestion'
  | 'answerPermission'
  | 'interrupt'
  | 'park'
  | 'onParked'
  | 'idleTimerActive'
>;

export class AgentSessionBridge implements ConversationRoom {
  // Keys with a relay attached, so a relay is attached at most once per key and torn down on
  // terminal.
  private readonly attached = new Set<string>();

  // Events relayed on this attach, per ticket. Diagnostics only — the
  // transcript itself is in the log.
  private readonly relayedCounts = new Map<string, number>();

  // Per-key turn cursor, kept across attaches (a re-opened session continues the numbering).
  // Advanced on every owner event that opens a turn; every agent event relayed afterwards is
  // stamped with that turn's id.
  private readonly turnClocks = new Map<string, TurnClock>();

  // ticketId → its correlationId, set on attach so the fire-and-forget relay and
  // inbound handlers can re-enter the ALS frame and emit correlated logs.
  private readonly correlationIds = new Map<string, string>();

  // Keys parked on this attach (02 by-hand run): the park closes the harness, whose stream then
  // ends with its own `ended` — the session is parked, not finished, so that close is not relayed.
  private readonly parkedKeys = new Set<string>();

  constructor(
    private readonly orchestrator: SessionRelaySource,
    private readonly transport: AgentSessionTransport,
    // A FACTORY, not a captured logger: read the logger inside the correlation
    // frame at call time (see runCorrelated) so lines carry the live id. Caching
    // a `getLogger()` result here would freeze it to the boot-time empty frame.
    private readonly loggerFactory: () => Logger,
    // The persisted session transcript. Every non-transient event is appended
    // here BEFORE it is emitted, and a (re)joining socket is caught up from
    // it — so nothing a viewer saw can be missing after a reload.
    private readonly log: IAgentSessionLog,
    // B3 — the flight recorder breadcrumbs are written to. Defaults to the
    // explicit null object (the "don't record" collaborator) so the many bridge
    // unit tests that don't assert breadcrumbs construct unchanged; production
    // wiring (setupRealtime) injects the real InMemoryFlightRecorder.
    private readonly recorder: IFlightRecorder = nullFlightRecorder,
    // The base conversation every inbound message goes through; the registered one by default.
    private readonly conversations: () => Conversations | undefined = findConversations,
    // Who may steer (12, A2): a `permission` answer or an `interrupt` reaches the host only from a
    // writer. The registered one by default; none registered (a spec) keeps room membership as the
    // only gate.
    private readonly access: () => IConversationAccess | undefined = findConversationAccess,
  ) {
    // Hand the transport our tail accessor so it can catch a single
    // (re)joining socket up. Bound once; the transport caches it.
    this.transport.setBacklogProvider((ticketId, lastSeq) => this.tailFor(ticketId, lastSeq));
    // Every inbound message, for every key, attached or not.
    this.transport.setInboundHandler((key, message, principal) =>
      this.handleInbound(key, message, principal),
    );
    // Phase 11 — the orchestrator owns the idle clock and the park; the bridge
    // only hears about it, to tell the room and end the relay.
    this.orchestrator.onParked((ticketId, reason) => this.onParked(ticketId, reason));
  }

  // Re-enter the ticket's frame for its fire-and-forget work, so the injected logger — read via
  // loggerFactory() inside the frame — emits lines with the ticket and its correlation id, when
  // one was recorded (run-logging 0.3).
  private runCorrelated<T>(ticketId: string, fn: () => T): T {
    const correlationId = this.correlationIds.get(ticketId);
    return withRunContext({ ticketId, ...(correlationId !== undefined && { correlationId }) }, fn);
  }

  private noteTerminal(
    ticketId: string,
    correlationId: string | undefined,
    kind: string,
    terminal: 'ended' | 'error',
  ): void {
    this.loggerFactory().info(
      { ticketId, kind, status: terminal },
      'agent_session.bridge.relay_terminal',
    );
    // B3 — a terminal error is a trigger: flush the buffer so the
    // failing session's full breadcrumb trail survives in Loki.
    if (terminal === 'error') this.recorder.dump(correlationId, 'relay_terminal_error');
  }

  // The `ended` a park's own close produces (02 by-hand run): not relayed, the park said `paused`.
  private closedByPark(ticketId: string, body: SessionEventBody): boolean {
    return this.parkedKeys.has(ticketId) && isEnded(body);
  }

  // Begin relaying for a ticket that already has an open session: subscribe to
  // inbound client messages and start draining events() to the room. Idempotent
  // — a second attach for the same ticket is a no-op (one consumer of events()).
  // correlationId is the ticket's id (P1.1 canonical), recorded so the relay and
  // inbound handlers run inside its frame.
  attach(ticketId: string, correlationId: string): void {
    if (this.attached.has(ticketId)) return;

    this.correlationIds.set(ticketId, correlationId);
    this.attached.add(ticketId);
    this.parkedKeys.delete(ticketId);
    this.relayedCounts.set(ticketId, 0);
    // Attaching is activity: restart the orchestrator's idle clock.
    this.orchestrator.touch(ticketId);

    // Fire-and-forget: the relay loop owns the single-consumer events() stream
    // for this ticket and runs until a terminal event or stream completion.
    void this.relay(ticketId).catch((error: unknown) => {
      this.loggerFactory().error({ ticketId, error }, 'agent_session.bridge.relay_unhandled');
      this.detach(ticketId);
    });
  }

  // True while a relay is attached for the ticket (one consumer at a time).
  isAttached(ticketId: string): boolean {
    return this.attached.has(ticketId);
  }

  // Phase 2 (D4 /diagnostics + B1) — a read-only projection of every attached
  // ticket's live relay state, over the three per-ticket Maps. Stable shape, no
  // socket required; the diagnostics endpoint and the diagnose bundle read this.
  inspect(): AgentSessionInspection[] {
    return [...this.attached.keys()].map((ticketId) => ({
      ticketId,
      correlationId: this.correlationIds.get(ticketId),
      relayedEvents: this.relayedCounts.get(ticketId) ?? 0,
      idleTimerActive: this.orchestrator.idleTimerActive(ticketId),
    }));
  }

  // Phase 2 (B4 session read model) — the ticket's transcript, oldest first.
  // The session snapshot/events endpoints fold this into a pullable read model
  // so an AI can ask "what happened in this session" without a live
  // connection. Unlike the old in-memory backlog this survives detach, a
  // restart, and approval.
  transcriptFor(ticketId: string, limit = SESSION_JOIN_TAIL_LIMIT): Promise<SessionEvent[]> {
    return this.log.readLatest(ticketId, limit);
  }

  // Drain the orchestrator's single-consumer event stream for the ticket and
  // relay every event to the room. Ends the room + detaches on the terminal
  // `done`/`error` or when the stream completes.
  private async relay(ticketId: string): Promise<void> {
    await this.runCorrelated(ticketId, async () => {
      const room = roomForTicket(ticketId);
      const correlationId = this.correlationIds.get(ticketId);
      const startedAt = Date.now();
      let events = 0;
      let outcome = 'incomplete';
      // The session's own terminal status, when it sent one (not a failed relay, not a close).
      let terminalSeen = false;
      try {
        this.loggerFactory().info({ ticketId }, 'agent_session.bridge.relay_started');
        this.recorder.record(correlationId, 'relay.started', { ticketId });
        for await (const body of this.orchestrator.events(ticketId)) {
          // The close a park caused is no finish: the transcript keeps the park's `paused`.
          if (this.closedByPark(ticketId, body)) break;
          // Append THEN emit: a viewer must never see an event the log does
          // not have, or a reload would lose it.
          const event = await this.record(ticketId, body);
          this.transport.emit(room, event);
          events += 1;
          this.relayedCounts.set(ticketId, events);
          // B3 — a breadcrumb per relayed event (kind + seq only; never the raw
          // payload). Stays in memory; only dumped to Loki on a terminal error.
          this.recorder.record(correlationId, 'relay.event', { kind: event.kind, seq: events });
          // Reset the idle clock: an outbound event is the agent being active.
          this.orchestrator.touch(ticketId);
          const terminal = terminalStatusOf(event);
          if (terminal !== undefined) {
            outcome = terminal;
            terminalSeen = true;
            this.noteTerminal(ticketId, correlationId, event.kind, terminal);
            // Terminal: stop consuming. The orchestrator's onClosed() watcher
            // drops the registry entry independently.
            break;
          }
        }
      } catch (error) {
        outcome = 'error';
        this.loggerFactory().warn({ ticketId, error }, 'agent_session.bridge.relay_failed');
        // B3 — the iterator itself rejected (adapter crash): record + flush.
        this.recorder.record(correlationId, 'relay.failed', {
          ticketId,
          error: errorMessage(error),
        });
        this.recorder.dump(correlationId, 'relay_failed');
        // Surface the failure to the client before the room closes — and put
        // it in the log, so "why did this session die" survives the process.
        await this.emitSystemStatus(ticketId, room, {
          status: 'error',
          reason: errorMessage(error),
        });
        // Phase 11 — park, don't leak: the SDK process behind a relay nobody
        // is draining any more is torn down, the resume anchor stays, and the
        // next open picks the transcript back up. Best-effort — the room is
        // ending either way.
        try {
          await this.orchestrator.park(ticketId, 'relay_failed');
        } catch (parkError) {
          this.loggerFactory().warn(
            { ticketId, error: parkError },
            'agent_session.bridge.relay_failed_park_failed',
          );
        }
      } finally {
        // B6 — one wide canonical line summarizing the whole session.
        emitCanonical('agent_session.canonical', {
          ticketId,
          outcome,
          events,
          durationMs: Date.now() - startedAt,
        });
        // 02 S2 — the relay ends; the room does not. Viewers stay in it while the conversation
        // is open, whatever its session does, so a re-open's events reach them with no rejoin.
        // Only a session's own terminal on a conversation that is closed (a resolved ticket)
        // ends the room here; a close ends it through `ConversationRoom.endRoom`.
        this.detach(ticketId);
        if (terminalSeen) await this.endRoomIfClosed(ticketId, room);
      }
    });
  }

  // End the key's room when its conversation is not open. With no base wired nothing says it is
  // open, so the room ends as it always did; a failed check keeps it (a viewer that stays costs
  // nothing, one dropped stops hearing).
  private async endRoomIfClosed(key: string, room: string): Promise<void> {
    const base = this.conversations();
    if (base === undefined) {
      this.transport.endRoom(room);
      return;
    }
    try {
      if (!(await base.isConversationOpen(key))) this.transport.endRoom(room);
    } catch (error) {
      this.loggerFactory().warn({ ticketId: key, error }, 'agent_session.bridge.room_check_failed');
    }
  }

  // One inbound client message, for any key (02, A3). A person's message and answers go through
  // the base conversation — check, then echo, then delivery, a parked session re-opened — with the
  // socket's principal as their sender; permission answers and interrupts reach the session they
  // steer. Never throws: a refusal is returned for the sending socket, a failure logged.
  private async handleInbound(
    key: string,
    message: AgentSessionClientMessage,
    principal: InboundPrincipal,
  ): Promise<InboundRefusal | null> {
    // Phase 5b — an inbound message is the operator being active: reset the idle clock. Done
    // before dispatch so even a message that later fails counts as activity.
    this.orchestrator.touch(key);
    const correlationId = this.correlationIds.get(key);
    return await this.runCorrelated(key, async () => {
      try {
        this.loggerFactory().info(
          { ticketId: key, kind: message.kind },
          'agent_session.bridge.client_message',
        );
        this.recorder.record(correlationId, 'inbound', { ticketId: key, kind: message.kind });
        await this.dispatchInbound(key, message, principal);
        return null;
      } catch (error) {
        if (error instanceof ConversationRefusedError) {
          this.loggerFactory().info(
            { ticketId: key, kind: message.kind, code: error.code },
            'agent_session.bridge.client_message_refused',
          );
          return { code: error.code, message: error.message };
        }
        this.loggerFactory().warn(
          { ticketId: key, kind: message.kind, error },
          'agent_session.bridge.client_message_failed',
        );
        // B3 — a failed inbound dispatch is a trigger: record + flush.
        this.recorder.record(correlationId, 'inbound.failed', {
          ticketId: key,
          kind: message.kind,
          error: errorMessage(error),
        });
        this.recorder.dump(correlationId, 'client_message_failed');
        return {
          code: 'FAILED',
          message: errorMessage(error, 'the message could not be handled'),
        };
      }
    });
  }

  private async dispatchInbound(
    key: string,
    message: AgentSessionClientMessage,
    principal: InboundPrincipal,
  ): Promise<void> {
    switch (message.kind) {
      case 'user_message': {
        await this.base().deliver(key, {
          text: message.text,
          by: principal.sub,
          ...(message.clientId !== undefined && { localId: message.clientId }),
          ...(message.priority !== undefined && { priority: message.priority }),
        });
        return;
      }
      case 'owner_answer': {
        await this.base().answer(key, message.toolUseId, message.answers, principal.sub);
        return;
      }
      case 'permission': {
        await this.mayWrite(key, principal);
        await this.orchestrator.answerPermission(
          key,
          message.toolUseId,
          message.decision,
          message.message,
        );
        return;
      }
      case 'interrupt': {
        const conversations = this.conversations();
        if (conversations === undefined) {
          await this.mayWrite(key, principal);
          await this.orchestrator.interrupt(key);
          return;
        }
        await conversations.interrupt({ kind: 'person', sub: principal.sub }, key);
        return;
      }
    }
  }

  // A reader of the room is not a writer: refused before anything reaches the host (12, A2).
  private async mayWrite(key: string, principal: InboundPrincipal): Promise<void> {
    const access = this.access();
    if (access === undefined) return;
    const decision = await access.canSteer({ kind: 'person', sub: principal.sub }, key);
    if (!decision.ok) {
      throw new ConversationRefusedError(decision.code, decision.says, 403);
    }
  }

  private base(): Conversations {
    const conversations = this.conversations();
    if (conversations === undefined) {
      throw new Error('no base conversation is wired: the message was not delivered');
    }
    return conversations;
  }

  // Drop the per-key relay state — the attachment, its counters, its correlation id (idempotent;
  // returns whether there was a relay to drop). The turn clock stays: the key's next attach
  // continues its turns. NOTE — a socket merely disconnecting does NOT reach here: by design a
  // dropped socket leaves the server-side session running (the UI reconnects and replays the
  // backlog); the orchestrator's idle timeout is what eventually reclaims an abandoned session.
  private detach(ticketId: string): boolean {
    if (!this.attached.has(ticketId)) return false;
    this.attached.delete(ticketId);
    this.relayedCounts.delete(ticketId);
    this.correlationIds.delete(ticketId);
    return true;
  }

  // A wire-only event to the key's room — `conversation.changed` for a record moved outside a
  // session (02, A5). Never logged: a transient kind only; anything else is refused.
  async emitTransient(key: string, body: SessionEventBody): Promise<void> {
    const clock = await this.clockFor(key);
    const draft = stampSessionEvent(body, clock.current());
    if (!isTransientSessionEvent(draft)) {
      throw new Error(`${body.kind} is not a transient event; it goes through recordOwnerEvent`);
    }
    this.transport.emit(roomForTicket(key), asTransientEvent(draft, key));
  }

  // ConversationRoom — the conversation is closed: every viewer leaves its room.
  endRoom(key: string): void {
    this.transport.endRoom(roomForTicket(key));
  }

  // ── Phase 11 — the orchestrator parked the session ───────────────────────

  // The orchestrator parked the session (an idle reclaim, the api shutting down, a failed relay).
  // It calls this BEFORE closing the SDK process, so the room hears why. Every park but a failed
  // relay's writes ONE 'paused' status (02 S1: 'paused', not 'error' — the session stays
  // re-openable, and the composer says "Paused — type to resume"). A failed relay's catch has
  // already written its 'error', which stays the latest status: a 'paused' after it would clear
  // the reason the view shows. For an idle reclaim the relay ends here rather than waiting for the
  // close to complete events(): a close that fails would otherwise leave the relay attached
  // server-side forever. The room stays (02 S2): its viewers hear the next session's events.
  private async onParked(ticketId: string, reason: ParkReason): Promise<void> {
    if (!this.attached.has(ticketId)) return;
    const room = roomForTicket(ticketId);
    const correlationId = this.correlationIds.get(ticketId);
    if (reason !== 'relay_failed') this.parkedKeys.add(ticketId);
    await this.runCorrelated(ticketId, async () => {
      if (reason === 'relay_failed') {
        this.loggerFactory().info({ ticketId, reason }, 'agent_session.bridge.parked');
        return;
      }
      await this.emitSystemStatus(ticketId, room, {
        status: 'paused',
        reason: pausedReason(reason),
      });
      if (reason !== 'idle') {
        this.loggerFactory().info({ ticketId, reason }, 'agent_session.bridge.parked');
        return;
      }
      this.loggerFactory().info({ ticketId }, 'agent_session.bridge.idle');
      // B3 — an idle reclaim is a trigger: flush so an abandoned session's trail
      // is durable (the ring buffer is about to be torn down on detach).
      this.recorder.record(correlationId, 'idle_timeout', { ticketId });
      this.recorder.dump(correlationId, 'idle_timeout');
      this.detach(ticketId);
    });
  }

  // ── Owner edits made outside the composer ───────────────────────────────
  //
  // A revision, an attachment, an area change, an override, a confirm: each
  // arrives on its own HTTP route, and each is an owner turn the agent must
  // acknowledge (`_plans/agent-session` principle 6). Routes call this so
  // there is ONE way an owner event reaches the transcript — the same
  // append-then-emit order the composer path uses. Throws when the event did not land, so the
  // base conversation sends nothing it could not echo (02, A3); `opensTurn` advances the key's
  // turn first, so a delivered message and the reply to it share a turn.
  async recordOwnerEvent(
    ticketId: string,
    body: SessionEventBody,
    opts?: EmitOptions,
  ): Promise<void> {
    try {
      if (opts?.opensTurn === true) {
        const clock = await this.clockFor(ticketId);
        clock.next();
      }
      const event = await this.record(ticketId, body);
      this.transport.emit(roomForTicket(ticketId), event);
    } catch (error) {
      this.loggerFactory().warn({ ticketId, error }, 'agent_session.bridge.owner_echo_failed');
      throw error;
    }
  }

  // The revision number for the next edit of a document in this session:
  // 1-based, counted from the transcript rather than a counter in memory, so
  // a restarted process does not restart the numbering.
  async nextDocumentRevision(ticketId: string, documentId: string): Promise<number> {
    const events = await this.log.readLatest(ticketId, SESSION_JOIN_TAIL_LIMIT);
    const prior = events.filter(
      (event) => event.kind === 'owner.document.revised' && event.documentId === documentId,
    ).length;
    return prior + 1;
  }

  // ── The log seam ─────────────────────────────────────────────────────────

  // The transport's tail provider. `lastSeq` present ⇒ a reconnecting socket
  // that wants exactly what it missed; absent ⇒ a fresh mount, which gets the
  // trailing window and pages earlier over REST.
  private tailFor(ticketId: string, lastSeq?: number): Promise<SessionEvent[]> {
    return lastSeq === undefined
      ? this.log.readLatest(ticketId, SESSION_JOIN_TAIL_LIMIT)
      : this.log.readSince(ticketId, lastSeq);
  }

  // The key's turn clock; one this process has not kept yet (a restart, a first event) continues
  // from the transcript's latest turn, so turn ids never repeat.
  private async clockFor(ticketId: string): Promise<TurnClock> {
    const existing = this.turnClocks.get(ticketId);
    if (existing !== undefined) return existing;
    const [latest] = await this.log.readLatest(ticketId, 1);
    // Another call may have seeded it while the read was out.
    const seeded = this.turnClocks.get(ticketId) ?? TurnClock.from(latest?.turnId);
    this.turnClocks.set(ticketId, seeded);
    return seeded;
  }

  // Stamp the transcript envelope and persist. Transient events (deltas,
  // tool heartbeats) skip the log entirely — they are wire-only by
  // definition, and replaying them would double the text a late joiner sees.
  private async record(ticketId: string, body: SessionEventBody): Promise<SessionEvent> {
    const clock = await this.clockFor(ticketId);
    const draft = stampSessionEvent(body, clock.current());
    return isTransientSessionEvent(draft)
      ? asTransientEvent(draft, ticketId)
      : await this.log.append(ticketId, draft);
  }

  // A system status the BRIDGE authors (not the session): a relay crash, an
  // idle reclaim. Logged like any other event so the transcript explains
  // itself without a live socket.
  private async emitSystemStatus(
    ticketId: string,
    room: string,
    status: { status: 'paused' | 'error'; reason: string },
  ): Promise<void> {
    try {
      const event = await this.record(ticketId, {
        kind: 'session.status',
        actor: 'system',
        status: status.status,
        reason: status.reason,
      });
      this.transport.emit(room, event);
    } catch (error) {
      this.loggerFactory().warn({ ticketId, error }, 'agent_session.bridge.status_emit_failed');
    }
  }
}

// Why a parked session went quiet, as its `paused` status says (every park but a failed relay's).
function pausedReason(reason: Exclude<ParkReason, 'relay_failed'>): string {
  return reason === 'idle' ? 'session closed: idle timeout' : 'session closed: Rogo is restarting';
}

// The two statuses that end a relay. Everything else — thinking, streaming,
// waiting_owner, idle, paused — is mid-session.
function terminalStatusOf(event: SessionEvent): 'ended' | 'error' | undefined {
  if (event.kind !== 'session.status') return undefined;
  if (event.status === 'ended') return 'ended';
  if (event.status === 'error') return 'error';
  return undefined;
}

// A session body that says the session ended (the close a park causes, 02).
function isEnded(body: SessionEventBody): boolean {
  return body.kind === 'session.status' && body.status === 'ended';
}

// ── Singleton registry (consistent with the port-registration pattern) ──────
// The HTTP start handler attaches a relay via getAgentSessionBridge() once a
// session opens. Wired in setupRealtime alongside the Socket.io server. In tests
// that don't exercise the live relay, leaving it unset is fine — the start
// handler attaches only when a bridge is registered.

let _bridge: AgentSessionBridge | undefined;

export function registerAgentSessionBridge(bridge: AgentSessionBridge): void {
  _bridge = bridge;
}

export function getAgentSessionBridge(): AgentSessionBridge | undefined {
  return _bridge;
}

export function resetAgentSessionBridge(): void {
  _bridge = undefined;
}
