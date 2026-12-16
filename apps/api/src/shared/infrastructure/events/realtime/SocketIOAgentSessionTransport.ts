// Phase 3 — the Socket.IO implementation of the AgentSessionTransport seam. It
// reuses the SHARED Socket.IO server (the same instance the realtime broadcaster
// uses), keeping the auth (WEB_ORIGIN cors + AUTH_BYPASS) and room conventions
// identical. The bridge depends on the seam, never on this concrete (DIP).
//
// Room keying mirrors `cr:{id}` / `user:{id}`: `agent-session:{ticketId}`, via
// roomForTicket(). Outbound events are emitted under the single AGENT_SESSION_EVENT
// wire-name; the client switches on the payload `kind` (like the fan-out
// consumer's verbatim-type fan-out).
//
// Inbound: a client in a key's room emits AGENT_SESSION_CLIENT with
// `{ ticketId, ...message }`. We validate the shape here (transport boundary)
// and hand it, with the socket's principal, to the ONE inbound handler the
// bridge set — for every key, a parked session's too
// (_plans/mvp-rework/02-base-conversation.md, A3). Sockets that never joined
// the room are ignored; a refused message is told to its socket only.
//
// The join is acknowledged: a client that passes an ack gets `{ ok: true }`
// once its socket is in the room (and caught up), or `{ ok: false, reason }`
// on a deny or a failed join — so it steers only after its steering can land.

import { ownerAnswerItemSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Socket, Server as SocketIOServer } from 'socket.io';
import type { SessionEvent } from '../../../../agent-execution/core/ports/AgentSessionRunner.port.js';
import type {
  AgentSessionBacklogProvider,
  AgentSessionClientMessage,
  AgentSessionInboundHandler,
  AgentSessionTransport,
  InboundRefusal,
} from '../../../../agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import {
  AGENT_SESSION_EVENT,
  roomForTicket,
} from '../../../../agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import type { AgentSessionJoinAuthorizer } from '../../../../agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';
import { getLogger } from '../../../../logger.js';
import { type RunIds, withRunContext } from '../../../../run-context.js';
import { RoomDelivery } from './room-access.js';
import type { SocketData } from './socketAuthMiddleware.js';

// Client → server inbound channel name. The web client emits this with the
// ticketId plus the discriminated message body.
export const AGENT_SESSION_CLIENT = 'agent-session:client';
// Client → server room-join / leave (mirrors `join:cr` / `leave:cr`).
export const AGENT_SESSION_JOIN = 'agent-session:join';
export const AGENT_SESSION_LEAVE = 'agent-session:leave';

interface JoinPayload {
  ticketId?: string;
  // P1.1 — the session's canonical correlationId (the ticket's), minted server-
  // side and echoed to the client in the start 201. Carried per-ticket on the
  // payload (not the handshake) because one socket multiplexes many tickets.
  correlationId?: string;
  // The highest log `seq` this client already has. Present ⇒ a reconnect that
  // wants exactly what it missed; absent ⇒ a fresh mount, which gets the
  // trailing window and pages earlier over REST.
  lastSeq?: number;
}

// The join's acknowledgement, when the client asked for one.
export type JoinAck = { ok: true } | { ok: false; reason: string };
type JoinAckFn = (ack: JoinAck) => void;

interface InboundPayload {
  ticketId?: string;
  kind?: string;
  text?: string;
  toolUseId?: string;
  decision?: string;
  message?: string;
  answers?: unknown;
  clientId?: string;
  priority?: string;
}

export class SocketIOAgentSessionTransport implements AgentSessionTransport {
  // The bridge's one inbound handler, for every key.
  private inbound?: AgentSessionInboundHandler;

  // Phase 5b — the bridge's per-ticket replay backlog accessor, set once in the
  // bridge constructor. On a successful authorized join we pull the backlog and
  // replay it to THAT socket only, so a reconnecting client catches up.
  private backlogProvider?: AgentSessionBacklogProvider;

  constructor(
    private readonly io: SocketIOServer,
    // The authz seam (DIP). Called before a socket may join a ticket room; the
    // transport stays a thin delivery layer and never knows the rules.
    private readonly authorize: AgentSessionJoinAuthorizer,
  ) {
    this.delivery = new RoomDelivery(io, async (socket, room) => {
      const decision = await this.authorize({
        ticketId: room.slice(roomForTicket('').length),
        user: (socket.data as SocketData).user,
      });
      return decision.ok;
    });
  }
  private readonly delivery: RoomDelivery;

  // Install the per-connection join/leave + inbound listeners. Called once at
  // wiring, alongside the realtime server's own connection handlers.
  install(): void {
    this.io.on('connection', (socket) => {
      socket.on(AGENT_SESSION_JOIN, (payload: JoinPayload, ack?: unknown) => {
        const reply: JoinAckFn | undefined =
          typeof ack === 'function' ? (ack as JoinAckFn) : undefined;
        // In the ticket's frame (run-logging 0.3).
        withRunContext(ticketIdsOf(payload), () => {
          this.join(socket, payload, reply);
        });
      });
      socket.on(AGENT_SESSION_LEAVE, (payload: JoinPayload) => {
        const { ticketId } = payload;
        if (typeof ticketId !== 'string') return;
        // In the ticket's frame (run-logging 15.3).
        withRunContext(ticketIdsOf(payload), () => {
          leaveTicketRoom(socket, ticketId);
        });
      });
      socket.on(AGENT_SESSION_CLIENT, (payload: InboundPayload) => {
        // In the ticket's frame (run-logging 0.3).
        withRunContext(ticketIdsOf(payload), () => {
          this.dispatchInbound(socket, payload);
        });
      });
    });
  }

  // A join reaches an authorizer and the session log, both of which can
  // fail. Dispatched with `void`, an unhandled rejection here takes the
  // whole API process down — which is how one bad log read turned into
  // every page 500-ing. One socket's bad join is that socket's problem.
  private join(socket: Socket, payload: JoinPayload, reply?: JoinAckFn): void {
    void this.handleJoin(socket, payload, reply).catch((error: unknown) => {
      this.failJoin(socket, payload.ticketId, error, reply);
    });
  }

  // Authorize, then join. The authorizer is the ONLY gate on room membership,
  // and membership is in turn the gate on the write-capable inbound steering —
  // so a deny here keeps the socket out of both. On deny we DO NOT join and emit
  // a single terminal `error` to THIS socket only (the Phase 4 reducer treats it
  // as terminal and renders "Session error: <reason>", so no client change).
  private async handleJoin(socket: Socket, payload: JoinPayload, ack?: JoinAckFn): Promise<void> {
    const { ticketId, lastSeq } = payload;
    if (typeof ticketId !== 'string') {
      ack?.({ ok: false, reason: 'no session key' });
      return;
    }

    const decision = await this.authorize({
      ticketId,
      user: (socket.data as SocketData).user,
    });
    if (!decision.ok) {
      // A denied join gets ONE terminal status on this socket only. It is not
      // part of any transcript (no session was joined), but the server's log
      // keeps it (run-logging 15.3).
      getLogger().warn(
        {
          socketId: socket.id,
          userSub: (socket.data as SocketData).user?.sub,
          reason: decision.reason,
        },
        'agent_session.join.denied',
      );
      emitSocketError(socket, ticketId, 'unknown session', `join-denied-${ticketId}`);
      ack?.({ ok: false, reason: 'unknown session' });
      return;
    }

    // Read the tail BEFORE joining the room so the catch-up and the live
    // stream cannot overlap. `await socket.join` is a real async boundary and
    // the relay loop runs concurrently; reading AFTER joining would let an
    // event the relay emits in that window reach this socket BOTH live (via
    // io.to(room)) and in the catch-up. Every event now carries a stable
    // `seq` and `id`, so a client CAN dedup — but not sending a duplicate at
    // all is still cheaper and keeps ordering obvious.
    const tail = (await this.backlogProvider?.(ticketId, lastSeq)) ?? [];
    await socket.join(roomForTicket(ticketId));
    for (const event of tail) {
      socket.emit(AGENT_SESSION_EVENT, event);
    }
    getLogger().debug(
      { socketId: socket.id, replayed: tail.length, ...(lastSeq !== undefined && { lastSeq }) },
      'agent_session.joined',
    );
    // In the room and caught up: the client may steer now.
    ack?.({ ok: true });
  }

  // A join that threw. The socket is NOT in the room (the throw happened
  // before or during the join), so it gets a terminal status and nothing
  // else — and the process stays up.
  private failJoin(
    socket: Socket,
    ticketId: string | undefined,
    error: unknown,
    ack?: JoinAckFn,
  ): void {
    const reason = 'unknown session';
    // Logged in the ticket's frame the join ran in (run-logging 15.3).
    getLogger().warn({ err: error, socketId: socket.id }, 'agent_session.join.failed');
    ack?.({ ok: false, reason });
    if (typeof ticketId !== 'string') return;
    emitSocketError(socket, ticketId, reason, `join-failed-${ticketId}`);
  }

  emit(room: string, event: SessionEvent): void {
    this.delivery.emit(room, AGENT_SESSION_EVENT, event);
  }

  setInboundHandler(handler: AgentSessionInboundHandler): void {
    this.inbound = handler;
  }

  endRoom(room: string): void {
    // Detach every socket from the room so a re-open starts clean. The sockets
    // stay connected (they may be in other rooms).
    this.delivery.end(room);
  }

  setBacklogProvider(provider: AgentSessionBacklogProvider): void {
    this.backlogProvider = provider;
  }

  // Validate + route one inbound payload to the inbound handler. Room
  // membership is the PRIMARY gate: now that join is authorized, membership ⇒
  // authorized. The principal check is defense-in-depth — a socket should never
  // be in a room without one, but a missing principal drops the write anyway.
  // A refusal goes back to the sending socket only, as a note no transcript keeps.
  private dispatchInbound(socket: Socket, payload: InboundPayload): void {
    const { ticketId } = payload;
    // Each message dropped here says why, at debug (run-logging 15.3).
    const dropped = (why: string): void => {
      getLogger().debug(
        { socketId: socket.id, kind: payload.kind, why },
        'agent_session.inbound.dropped',
      );
    };
    if (typeof ticketId !== 'string') {
      dropped('no_ticket');
      return;
    }
    const user = (socket.data as SocketData).user;
    if (!user) {
      dropped('no_principal');
      return;
    }
    if (!socket.rooms.has(roomForTicket(ticketId))) {
      dropped('not_in_room');
      return;
    }
    const handler = this.inbound;
    if (!handler) {
      dropped('no_handler');
      return;
    }
    const message = parseClientMessage(payload);
    if (!message) {
      dropped('unreadable');
      return;
    }
    void handler(ticketId, message, { sub: user.sub })
      .then((refusal) => {
        if (refusal !== null) {
          getLogger().warn(
            {
              socketId: socket.id,
              kind: message.kind,
              code: refusal.code,
              message: refusal.message,
            },
            'agent_session.inbound.refused',
          );
          emitSocketRefusal(socket, ticketId, refusal);
        }
      })
      .catch((error: unknown) => {
        // The inbound handler threw: ours failed (run-logging 15.3).
        getLogger().error(
          { err: error, socketId: socket.id, kind: message.kind },
          'agent_session.inbound.failed',
        );
        emitSocketRefusal(socket, ticketId, {
          code: 'FAILED',
          message: errorMessage(error, 'the message could not be handled'),
        });
      });
  }
}

// Leaves a ticket's room: at debug when done, a failure at warn — never an unhandled rejection
// (run-logging 15.3).
function leaveTicketRoom(socket: Socket, ticketId: string): void {
  void Promise.resolve(socket.leave(roomForTicket(ticketId))).then(
    () => {
      getLogger().debug({ socketId: socket.id }, 'agent_session.left');
    },
    (error: unknown) => {
      getLogger().warn({ err: error, socketId: socket.id }, 'agent_session.leave.failed');
    },
  );
}

// The frame of a ticket's handler (run-logging 0.3): the ticket, and its session's correlation id
// when the client sent it (P1.1), so the authorize/replay path is searchable by it.
function ticketIdsOf(payload: { ticketId?: unknown; correlationId?: unknown }): RunIds {
  return {
    ...(typeof payload.ticketId === 'string' && { ticketId: payload.ticketId }),
    ...(typeof payload.correlationId === 'string' &&
      payload.correlationId !== '' && { correlationId: payload.correlationId }),
  };
}

// One terminal status to ONE socket. Not logged: no session was joined, so it
// is not part of any transcript — it is this connection's own bad news.
function emitSocketError(socket: Socket, ticketId: string, reason: string, id: string): void {
  socket.emit(AGENT_SESSION_EVENT, {
    kind: 'session.status',
    actor: 'system',
    status: 'error',
    reason,
    id,
    seq: 0,
    ticketId,
    turnId: 't0',
    ts: new Date().toISOString(),
  });
}

// A refused message, told to the socket that sent it: a note, not a terminal status — the
// session goes on, only this message did not. Not logged, as `emitSocketError`.
function emitSocketRefusal(socket: Socket, ticketId: string, refusal: InboundRefusal): void {
  socket.emit(AGENT_SESSION_EVENT, {
    kind: 'system.note',
    actor: 'system',
    level: 'error',
    text: `Not sent: ${refusal.message}`,
    key: `refused-${refusal.code}`,
    id: `refused-${ticketId}-${String(Date.now())}`,
    seq: 0,
    ticketId,
    turnId: 't0',
    ts: new Date().toISOString(),
  });
}

// An unrecognised priority is DROPPED, not coerced: the provider's own default
// is the honest fallback, and inventing 'now' here would be a silent policy
// nobody asked for.
function parseUserMessage(payload: InboundPayload): AgentSessionClientMessage | undefined {
  if (typeof payload.text !== 'string') return undefined;
  const priority =
    payload.priority === 'now' || payload.priority === 'next' ? payload.priority : undefined;
  return {
    kind: 'user_message',
    text: payload.text,
    ...(typeof payload.clientId === 'string' && { clientId: payload.clientId }),
    ...(priority !== undefined && { priority }),
  };
}

// Narrow the wire payload into a typed client message. Unknown / malformed
// shapes are dropped (returns undefined) — never trusted past the boundary.
function parseClientMessage(payload: InboundPayload): AgentSessionClientMessage | undefined {
  switch (payload.kind) {
    case 'user_message': {
      return parseUserMessage(payload);
    }
    case 'permission': {
      if (typeof payload.toolUseId !== 'string') return undefined;
      if (payload.decision !== 'allow' && payload.decision !== 'deny') return undefined;
      return {
        kind: 'permission',
        toolUseId: payload.toolUseId,
        decision: payload.decision,
        ...(typeof payload.message === 'string' && { message: payload.message }),
      };
    }
    case 'owner_answer': {
      // Request-intake §7.2 — validated with the shared zod shape; a
      // malformed batch is dropped whole, never partially trusted.
      if (typeof payload.toolUseId !== 'string' || !Array.isArray(payload.answers)) {
        return undefined;
      }
      const answers = payload.answers
        .map((raw) => ownerAnswerItemSchema.safeParse(raw))
        .filter((parsed) => parsed.success)
        .map((parsed) => ({
          questionId: parsed.data.questionId,
          ...(parsed.data.optionId !== undefined && { optionId: parsed.data.optionId }),
          ...(parsed.data.text !== undefined && { text: parsed.data.text }),
        }));
      if (answers.length === 0) return undefined;
      return { kind: 'owner_answer', toolUseId: payload.toolUseId, answers };
    }
    case 'interrupt': {
      return { kind: 'interrupt' };
    }
    default: {
      return undefined;
    }
  }
}
