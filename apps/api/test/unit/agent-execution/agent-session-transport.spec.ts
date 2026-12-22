// Phase 3 + Phase 5a — the Socket.IO transport adapter, tested behind a FAKE
// socket.io Server + Socket (no live socket, no network). This file holds the
// two gates the steering channel relies on:
//   - JOIN authorization (Phase 5a): an injected authorizer must approve before
//     a socket joins a ticket room. Room membership is in turn the ONLY gate on
//     the write-capable inbound steering, so a denied join keeps a socket out of
//     both. On deny the socket gets a single terminal `session.status` error and
//     is NOT joined.
//   - inbound dispatch (Phase 3): dispatchInbound() drops a message unless the
//     socket is a room member AND carries a principal (defense-in-depth), and
//     parseClientMessage() rejects malformed wire payloads at the boundary.
// Asserts:
//   - authorized join (present user + authorizer ok) → socket joins the room;
//   - deny: missing principal → NOT joined + a terminal status emitted to it;
//   - deny: authorizer rejects (unknown / non-pending / non-interactive ticket)
//     → NOT joined + a terminal status emitted to it;
//   - a socket IN the room routes a valid message to the bridge's handler;
//   - inbound dropped when the principal is absent (defense-in-depth);
//   - inbound dropped when the socket is not a room member (existing behavior);
//   - malformed payloads (bad decision, missing text, unknown kind, non-string
//     ticketId) are dropped;
//   - emit() targets the right room; endRoom() calls socketsLeave on it;
//   - join/leave join/leave the ticket's room;
//   - (02-base-conversation, A3) one inbound handler for every key, given the socket's principal;
//     a refusal is told to the sending socket only; the join is acknowledged — `{ ok: true }` once
//     the socket is in the room and caught up, `{ ok: false, reason }` on a deny — and a steer sent
//     before the ack is still dropped.

import type { Socket, Server as SocketIOServer } from 'socket.io';
import { afterEach, describe, expect, it } from 'vitest';

import type { SessionEvent } from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type {
  AgentSessionClientMessage,
  InboundRefusal,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import {
  AGENT_SESSION_EVENT,
  roomForTicket,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import type { AgentSessionJoinAuthorizer } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import {
  decisionFor,
  getGrants,
  registerGrants,
  resetGrants,
} from '../../../src/organization/core/ports/Grants.port.js';
import {
  RecipientAccess,
  ROOM_REFUSED,
} from '../../../src/shared/infrastructure/events/realtime/room-access.js';
import {
  AGENT_SESSION_CLIENT,
  AGENT_SESSION_JOIN,
  AGENT_SESSION_LEAVE,
  SocketIOAgentSessionTransport,
} from '../../../src/shared/infrastructure/events/realtime/SocketIOAgentSessionTransport.js';
import type { SocketUser } from '../../../src/shared/infrastructure/events/realtime/socketAuthMiddleware.js';
import { sessionEvent, stamped } from '../../_helpers/session-events.js';

const TICKET = 'ticket-1';
const ROOM = roomForTicket(TICKET);
const USER: SocketUser = { sub: 'user-1', email: 'u@local' };

// Test authorizers (module-scoped — they close over nothing). The transport's
// own authz wiring is covered by agent-session-join-authorizer.spec.ts; here we
// only need stand-ins that approve, or deny via each branch.
const allowAll: AgentSessionJoinAuthorizer = () => Promise.resolve({ ok: true });
// Mirrors the default rule (1): a missing principal denies.
const requirePrincipal: AgentSessionJoinAuthorizer = ({ user }) =>
  Promise.resolve(user ? { ok: true } : { ok: false, reason: 'unauthorized' });
// Stands in for an unknown / non-pending / non-interactive ticket (rule 2).
const denyTicket: AgentSessionJoinAuthorizer = () =>
  Promise.resolve({ ok: false, reason: 'ticket is not a pending interactive ticket' });

// A minimal fake socket.io Socket: tracks room membership, the authenticated
// principal on socket.data, the per-event listeners install() registers, and the
// emit() calls the deny path makes — and lets a test fire an inbound payload.
class FakeSocket {
  public readonly rooms = new Set<string>();
  public readonly data: { user?: SocketUser } = {};
  public readonly emitted: { event: string; payload: unknown }[] = [];
  private readonly listeners = new Map<string, (payload: unknown, ack?: unknown) => unknown>();

  constructor(user?: SocketUser) {
    if (user) this.data.user = user;
  }

  on(event: string, handler: (payload: unknown, ack?: unknown) => unknown): this {
    this.listeners.set(event, handler);
    return this;
  }

  join(room: string): void {
    this.rooms.add(room);
  }

  leave(room: string): void {
    this.rooms.delete(room);
  }

  emit(event: string, payload: unknown): void {
    this.emitted.push({ event, payload });
  }

  // Test helper: deliver a wire payload to the named listener, as socket.io
  // would. The join handler is async and the transport dispatches it with
  // `void`, so awaiting the listener's return value is not enough — the
  // authorizer AND the log read each cost microtasks. Drain the queue.
  async fire(event: string, payload: unknown, ack?: (reply: unknown) => void): Promise<void> {
    await this.listeners.get(event)?.(payload, ack);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  }

  asSocket(): Socket {
    return this as unknown as Socket;
  }
}

// A minimal fake socket.io Server: captures emits per room and the rooms that
// socketsLeave was called on, and drives the single connection handler install()
// registers.
class FakeServer {
  readonly sockets = {
    adapter: { rooms: new Map<string, Set<string>>() },
    sockets: new Map<string, Socket>(),
  };
  public readonly emitted: { room: string; event: string; payload: SessionEvent }[] = [];
  public readonly leftRooms: string[] = [];
  private connectionHandler?: (socket: Socket) => void;

  on(event: string, handler: (socket: Socket) => void): this {
    if (event === 'connection') this.connectionHandler = handler;
    return this;
  }

  to(room: string): { emit: (event: string, payload: SessionEvent) => void } {
    return {
      emit: (event, payload) => {
        this.emitted.push({ room, event, payload });
      },
    };
  }

  in(_room: string): { socketsLeave: (target: string) => void } {
    return {
      socketsLeave: (target) => {
        this.leftRooms.push(target);
      },
    };
  }

  // Test helper: simulate a client connecting (runs install()'s handler).
  connect(socket: FakeSocket): void {
    this.connectionHandler?.(socket.asSocket());
  }

  asServer(): SocketIOServer {
    return this as unknown as SocketIOServer;
  }
}

interface Inbound {
  key: string;
  message: AgentSessionClientMessage;
  by: string;
}

function build(
  authorize: AgentSessionJoinAuthorizer = allowAll,
  refuse: InboundRefusal | null = null,
): {
  server: FakeServer;
  transport: SocketIOAgentSessionTransport;
  received: AgentSessionClientMessage[];
  inbound: Inbound[];
} {
  const server = new FakeServer();
  const transport = new SocketIOAgentSessionTransport(
    server.asServer(),
    new RecipientAccess({ prefix: roomForTicket(''), check: authorize }),
  );
  transport.install();
  const received: AgentSessionClientMessage[] = [];
  const inbound: Inbound[] = [];
  transport.setInboundHandler((key, message, principal) => {
    received.push(message);
    inbound.push({ key, message, by: principal.sub });
    return Promise.resolve(refuse);
  });
  return { server, transport, received, inbound };
}

describe('SocketIOAgentSessionTransport (Phase 3 + 5a)', () => {
  afterEach(() => {
    resetGrants();
  });

  it('joins the room when the authorizer approves a socket with a principal', async () => {
    const { server } = build();
    const socket = new FakeSocket(USER);
    server.connect(socket);

    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    expect(socket.rooms.has(ROOM)).toBe(true);
    // No error event on the happy path.
    expect(socket.emitted).toEqual([]);
  });

  it('denies the join (no error room state) when the socket has no principal', async () => {
    const { server } = build(requirePrincipal);
    const socket = new FakeSocket(); // no user
    server.connect(socket);

    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    expect(socket.rooms.has(ROOM)).toBe(false);
    expect(socket.emitted).toEqual([
      {
        event: AGENT_SESSION_EVENT,
        payload: expect.objectContaining({
          kind: 'session.status',
          status: 'error',
          reason: 'unknown session',
        }) as unknown,
      },
    ]);
  });

  it('denies the join + emits an error when the authorizer rejects the ticket', async () => {
    const { server } = build(denyTicket);
    const socket = new FakeSocket(USER);
    server.connect(socket);

    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    expect(socket.rooms.has(ROOM)).toBe(false);
    expect(socket.emitted).toEqual([
      {
        event: AGENT_SESSION_EVENT,
        payload: expect.objectContaining({
          kind: 'session.status',
          status: 'error',
          reason: 'unknown session',
        }) as unknown,
      },
    ]);
  });

  it('drops a join with a non-string / missing ticketId before consulting the authorizer', async () => {
    // The join handler short-circuits on a bad ticketId shape (a missing/non-string
    // ticketId can't authorize against any room) BEFORE the authorizer runs. Use a
    // spy that would otherwise approve, to prove it is never even called: no room is
    // joined and nothing is emitted on either malformed shape.
    let authorizerCalls = 0;
    const spyAllow: AgentSessionJoinAuthorizer = () => {
      authorizerCalls += 1;
      return Promise.resolve({ ok: true });
    };
    const { server } = build(spyAllow);
    const socket = new FakeSocket(USER);
    server.connect(socket);

    await socket.fire(AGENT_SESSION_JOIN, { ticketId: 42 });
    await socket.fire(AGENT_SESSION_JOIN, {});

    expect(socket.rooms.size).toBe(0);
    expect(socket.emitted).toEqual([]);
    expect(authorizerCalls).toBe(0);
  });

  it('ignores an inbound message from a socket that never joined the ticket room', async () => {
    const { server, received } = build();
    const socket = new FakeSocket(USER);
    server.connect(socket);

    // No JOIN — the socket is not a member of the room. The message is dropped:
    // room membership is the primary inbound authorization gate.
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'user_message', text: 'hi' });
    expect(received).toEqual([]);
  });

  it('drops inbound steering from a member socket that lost its principal (defense-in-depth)', async () => {
    const { server, received } = build();
    const socket = new FakeSocket(USER);
    server.connect(socket);

    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    expect(socket.rooms.has(ROOM)).toBe(true);

    // A socket should never be in a room without a principal, but if it is the
    // write is dropped anyway — the second, defense-in-depth gate.
    delete socket.data.user;
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'interrupt' });
    expect(received).toEqual([]);
  });

  it('routes a valid message to the bridge handler once the socket joined the room', async () => {
    const { server, received } = build();
    const socket = new FakeSocket(USER);
    server.connect(socket);

    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    expect(socket.rooms.has(ROOM)).toBe(true);

    await socket.fire(AGENT_SESSION_CLIENT, {
      ticketId: TICKET,
      kind: 'user_message',
      text: 'use TS',
    });
    await socket.fire(AGENT_SESSION_CLIENT, {
      ticketId: TICKET,
      kind: 'permission',
      toolUseId: 't1',
      decision: 'deny',
      message: 'too risky',
    });
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'interrupt' });

    expect(received).toEqual([
      { kind: 'user_message', text: 'use TS' },
      { kind: 'permission', toolUseId: 't1', decision: 'deny', message: 'too risky' },
      { kind: 'interrupt' },
    ]);
  });

  it('stops routing after the socket leaves the room', async () => {
    const { server, received } = build();
    const socket = new FakeSocket(USER);
    server.connect(socket);

    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    await socket.fire(AGENT_SESSION_LEAVE, { ticketId: TICKET });
    expect(socket.rooms.has(ROOM)).toBe(false);

    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'interrupt' });
    expect(received).toEqual([]);
  });

  it('drops malformed payloads even from a socket in the room', async () => {
    const { server, received } = build();
    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    // user_message without a string text.
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'user_message' });
    // permission with a decision outside {allow,deny}.
    await socket.fire(AGENT_SESSION_CLIENT, {
      ticketId: TICKET,
      kind: 'permission',
      toolUseId: 't1',
      decision: 'maybe',
    });
    // permission missing the toolUseId.
    await socket.fire(AGENT_SESSION_CLIENT, {
      ticketId: TICKET,
      kind: 'permission',
      decision: 'allow',
    });
    // unknown kind.
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'nonsense' });
    // non-string ticketId — dropped before the room check.
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: 42, kind: 'interrupt' });

    expect(received).toEqual([]);
  });

  it('checks the recipient after the sending request ends and honours revocation', async () => {
    const grants = new FakeGrants().grant(USER.sub, 'viewer', 'customer-1');
    registerGrants(grants);
    const { server, transport } = build(async ({ user }) => {
      const view = await getGrants().read(user?.sub ?? '');
      return (await decisionFor(view, 'cr.view', { customerId: 'customer-1' })) === 200
        ? { ok: true }
        : { ok: false, reason: 'hidden' };
    });
    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    server.sockets.sockets.set('one', socket.asSocket());
    server.sockets.adapter.rooms.set(ROOM, new Set(['one']));
    const event = stamped(sessionEvent.text('thinking')) as unknown as SessionEvent;
    setImmediate(() => {
      transport.emit(ROOM, event);
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(socket.emitted).toEqual([{ event: AGENT_SESSION_EVENT, payload: event }]);
    expect(socket.rooms.has(ROOM)).toBe(true);
    grants.revokeAll(USER.sub);
    transport.emit(ROOM, event);
    await new Promise((resolve) => setImmediate(resolve));
    expect(socket.emitted).toEqual([
      { event: AGENT_SESSION_EVENT, payload: event },
      { event: ROOM_REFUSED, payload: { room: ROOM, kind: 'agent-session', reason: 'denied' } },
    ]);
    expect(socket.rooms.has(ROOM)).toBe(false);
  });

  it('delivers the last event of a session that no longer admits joins to its member', async () => {
    registerGrants(new FakeGrants());
    let open = true;
    const { server, transport } = build(({ moment }) =>
      Promise.resolve(moment === 'join' && !open ? { ok: false, reason: 'closed' } : { ok: true }),
    );
    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    server.sockets.sockets.set('one', socket.asSocket());
    server.sockets.adapter.rooms.set(ROOM, new Set(['one']));
    open = false;
    const event = stamped(sessionEvent.text('ended')) as unknown as SessionEvent;
    transport.emit(ROOM, event);
    await new Promise((resolve) => setImmediate(resolve));
    expect(socket.emitted).toEqual([{ event: AGENT_SESSION_EVENT, payload: event }]);
    expect(socket.rooms.has(ROOM)).toBe(true);

    const late = new FakeSocket(USER);
    server.connect(late);
    await late.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    expect(late.rooms.has(ROOM)).toBe(false);
  });

  it('delivers in order and stops when a joined person loses access', async () => {
    registerGrants(new FakeGrants());
    let allowed = true;
    const { server, transport } = build(() =>
      Promise.resolve(allowed ? { ok: true } : { ok: false, reason: 'hidden' }),
    );
    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    server.sockets.sockets.set('one', socket.asSocket());
    server.sockets.adapter.rooms.set(ROOM, new Set(['one']));
    const event = stamped(sessionEvent.text('thinking')) as unknown as SessionEvent;
    transport.emit(ROOM, event);

    await new Promise((resolve) => setImmediate(resolve));
    expect(socket.emitted).toEqual([{ event: AGENT_SESSION_EVENT, payload: event }]);
    allowed = false;
    transport.emit(ROOM, event);
    await new Promise((resolve) => setImmediate(resolve));
    expect(socket.emitted).toEqual([
      { event: AGENT_SESSION_EVENT, payload: event },
      { event: ROOM_REFUSED, payload: { room: ROOM, kind: 'agent-session', reason: 'denied' } },
    ]);
    expect(socket.rooms.has(ROOM)).toBe(false);
  });

  it('endRoom() detaches every socket from the room (socketsLeave)', () => {
    const { server, transport } = build();
    transport.endRoom(ROOM);
    expect(server.leftRooms).toEqual([ROOM]);
  });

  it('catches the joining socket up from the log, and only that socket', async () => {
    const { server, transport } = build();
    const tail = [
      stamped(sessionEvent.started('sdk-1'), { seq: 1 }),
      stamped(sessionEvent.text('caught up'), { seq: 2 }),
    ] as unknown as SessionEvent[];
    transport.setBacklogProvider(() => Promise.resolve(tail));

    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    // Joined, and the tail was replayed to THIS socket (socket.emit), in
    // order — never re-broadcast to the room (server.emitted stays empty).
    expect(socket.rooms.has(ROOM)).toBe(true);
    expect(socket.emitted).toEqual([
      { event: AGENT_SESSION_EVENT, payload: tail[0] },
      { event: AGENT_SESSION_EVENT, payload: tail[1] },
    ]);
    expect(server.emitted).toEqual([]);
  });

  it("passes the joiner's lastSeq through, so a reconnect asks only for what it missed", async () => {
    const { server, transport } = build();
    const seen: (number | undefined)[] = [];
    transport.setBacklogProvider((_ticketId, lastSeq) => {
      seen.push(lastSeq);
      return Promise.resolve([]);
    });

    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET, lastSeq: 12 });
    // A fresh mount sends no cursor and gets the trailing window instead.
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    expect(seen).toEqual([12, undefined]);
  });

  it('reads the tail BEFORE joining the room so catch-up and the live stream cannot overlap', async () => {
    const { server, transport } = build();
    const socket = new FakeSocket(USER);

    // The provider is consulted to take the catch-up snapshot. Record whether
    // the socket was already a room member at that moment: if the read happens
    // AFTER join, an event the relay emits in the join window reaches the
    // socket both live (io.to(room)) and in the catch-up. Reading BEFORE join
    // (socket not yet a member) closes that window.
    let memberWhenSnapshotted: boolean | undefined;
    const tail = [stamped(sessionEvent.started('sdk-1'), { seq: 1 })] as unknown as SessionEvent[];
    transport.setBacklogProvider(() => {
      memberWhenSnapshotted = socket.rooms.has(ROOM);
      return Promise.resolve(tail);
    });

    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    expect(memberWhenSnapshotted).toBe(false);
    // And the join still completed + replayed the snapshot to this socket only.
    expect(socket.rooms.has(ROOM)).toBe(true);
    expect(socket.emitted).toEqual([{ event: AGENT_SESSION_EVENT, payload: tail[0] }]);
  });

  it('does NOT catch up a socket whose join was denied', async () => {
    const { server, transport } = build(denyTicket);
    let providerCalls = 0;
    transport.setBacklogProvider(() => {
      providerCalls += 1;
      return Promise.resolve([]);
    });

    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    // Denied join: not in the room, only the terminal status emitted, the log
    // was never read for this socket.
    expect(socket.rooms.has(ROOM)).toBe(false);
    expect(socket.emitted).toEqual([
      {
        event: AGENT_SESSION_EVENT,
        payload: expect.objectContaining({
          kind: 'session.status',
          status: 'error',
          reason: 'unknown session',
        }) as unknown,
      },
    ]);
    expect(providerCalls).toBe(0);
  });

  it('one handler takes every key, with the sending socket as its principal', async () => {
    const { server, inbound } = build();
    const socket = new FakeSocket(USER);
    server.connect(socket);
    const other = 'target-chat:c-1';
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: other });

    // A parked session's key has no relay attached; its message still reaches the handler.
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: other, kind: 'user_message', text: 'hi' });
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'interrupt' });

    expect(inbound).toEqual([
      { key: other, message: { kind: 'user_message', text: 'hi' }, by: USER.sub },
      { key: TICKET, message: { kind: 'interrupt' }, by: USER.sub },
    ]);
  });

  it('tells a refused message to the sending socket only, as a note — never the room', async () => {
    const { server } = build(allowAll, { code: 'CLOSED', message: 'the conversation is closed' });
    const socket = new FakeSocket(USER);
    server.connect(socket);
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET });

    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'user_message', text: 'x' });

    expect(server.emitted).toEqual([]);
    expect(socket.emitted).toEqual([
      {
        event: AGENT_SESSION_EVENT,
        payload: expect.objectContaining({
          kind: 'system.note',
          level: 'error',
          text: 'Not sent: the conversation is closed',
          seq: 0,
          ticketId: TICKET,
        }) as unknown,
      },
    ]);
  });

  it('acknowledges the join only once the socket is in the room and caught up', async () => {
    // A slow authorizer and a slow backlog: the ack must wait for both.
    let release: (() => void) | undefined;
    const slowAuthorizer: AgentSessionJoinAuthorizer = () =>
      new Promise((resolve) => {
        release = () => {
          resolve({ ok: true });
        };
      });
    const { server, transport, received } = build(slowAuthorizer);
    const tail = [stamped(sessionEvent.started('sdk-1'), { seq: 1 })] as unknown as SessionEvent[];
    transport.setBacklogProvider(async () => {
      await Promise.resolve();
      return tail;
    });
    const socket = new FakeSocket(USER);
    server.connect(socket);
    const acks: unknown[] = [];
    let memberAtAck: boolean | undefined;
    let caughtUpAtAck: number | undefined;
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET }, (reply) => {
      acks.push(reply);
      memberAtAck = socket.rooms.has(ROOM);
      caughtUpAtAck = socket.emitted.length;
    });

    // Not authorized yet: no ack, not in the room — and a steer sent now is dropped (the gate).
    expect(acks).toEqual([]);
    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'interrupt' });
    expect(received).toEqual([]);

    release?.();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(acks).toEqual([{ ok: true }]);
    expect(memberAtAck).toBe(true);
    expect(caughtUpAtAck).toBe(1);

    await socket.fire(AGENT_SESSION_CLIENT, { ticketId: TICKET, kind: 'interrupt' });
    expect(received).toEqual([{ kind: 'interrupt' }]);
  });

  it('hides the reason for denied and failed joins', async () => {
    const denied = build(denyTicket);
    const socket = new FakeSocket(USER);
    denied.server.connect(socket);
    const acks: unknown[] = [];
    await socket.fire(AGENT_SESSION_JOIN, { ticketId: TICKET }, (reply) => acks.push(reply));
    expect(acks).toEqual([{ ok: false, reason: 'unknown session' }]);
    expect(socket.rooms.has(ROOM)).toBe(false);

    const failing = build(() => Promise.reject(new Error('the log is down')));
    const second = new FakeSocket(USER);
    failing.server.connect(second);
    const failed: unknown[] = [];
    await second.fire(AGENT_SESSION_JOIN, { ticketId: TICKET }, (reply) => failed.push(reply));
    expect(failed).toEqual([{ ok: false, reason: 'unknown session' }]);
  });
});
