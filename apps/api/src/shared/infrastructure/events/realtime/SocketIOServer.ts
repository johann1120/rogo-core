// Creates the Socket.io server, attaches it to the shared http.Server,
// installs auth + room handlers. Returns the io instance so callers can
// build the IRealtimeBroadcaster adapter and run the shutdown chain.

import type { Server as HttpServer } from 'node:http';

import { type Socket, Server as SocketIOServer } from 'socket.io';
import { env } from '../../../../env.js';
import { getLogger } from '../../../../logger.js';
import type { RecipientDecision, Recipients } from './room-access.js';

import {
  type SocketAuthVerifier,
  type SocketData,
  socketAuthMiddleware,
} from './socketAuthMiddleware.js';

// The heartbeat: how often the server pings, and how long it waits for the pong. Read at boot
// through the settings registry (`events-plumbing.ping*Ms`, 6.2) and handed in.
export interface SocketIOPing {
  intervalMs: number;
  timeoutMs: number;
}

export interface SocketIOServerHandles {
  io: SocketIOServer;
}

interface RoomPayload {
  crId?: string;
}

interface CustomerRoomPayload {
  customerId?: string;
}

type JoinAck = (decision: RecipientDecision) => void;
const ackOf = (ack: unknown): JoinAck | undefined =>
  typeof ack === 'function' ? (ack as JoinAck) : undefined;

export function createSocketIOServer(
  httpServer: HttpServer,
  verifier: SocketAuthVerifier,
  ping: SocketIOPing,
  recipients: Recipients,
): SocketIOServerHandles {
  const log = getLogger();
  const io = new SocketIOServer(httpServer, {
    cors: { origin: env.WEB_ORIGIN, credentials: true },
    pingInterval: ping.intervalMs,
    pingTimeout: ping.timeoutMs,
    transports: ['websocket', 'polling'],
    path: '/socket.io',
  });

  io.use(socketAuthMiddleware(verifier));
  installRooms(io, recipients);

  log.info({ pingIntervalMs: ping.intervalMs }, 'socket.io.started');
  return { io };
}

export function installRooms(io: SocketIOServer, recipients: Recipients): void {
  const log = getLogger();
  io.on('connection', (socket) => {
    const data = socket.data as SocketData;
    log.info({ socketId: socket.id, userId: data.user?.sub }, 'socket.connected');

    // Phase 10 — auto-join the user room so notification pushes
    // (broadcastToUser) reach this connection without an explicit subscribe.
    if (typeof data.user?.sub === 'string') joinRoom(recipients, socket, `user:${data.user.sub}`);

    // The join is ACKNOWLEDGED once the socket is in the room, so a client
    // can order its replay after it: an event fanned out before the join
    // reaches nobody, and one archived after the replay read is missed —
    // the client closes that gap by replaying only once the join is real.
    socket.on('join:cr', (payload: RoomPayload, ack?: unknown) => {
      if (typeof payload.crId !== 'string') return;
      joinRoom(recipients, socket, `cr:${payload.crId}`, ackOf(ack));
    });
    socket.on('leave:cr', (payload: RoomPayload) => {
      if (typeof payload.crId === 'string') leaveRoom(socket, `cr:${payload.crId}`);
    });

    socket.on('join:in-flight', (payload: CustomerRoomPayload, ack?: unknown) => {
      if (typeof payload.customerId !== 'string') return;
      joinRoom(recipients, socket, `in-flight:${payload.customerId}`, ackOf(ack));
    });
    socket.on('leave:in-flight', (payload: CustomerRoomPayload) => {
      if (typeof payload.customerId === 'string') {
        leaveRoom(socket, `in-flight:${payload.customerId}`);
      }
    });

    socket.on('disconnect', (reason) => {
      log.info({ socketId: socket.id, reason }, 'socket.disconnected');
    });
  });
}

function joinRoom(recipients: Recipients, socket: Socket, room: string, ack?: JoinAck): void {
  void recipients
    .decide(socket, room, 'join')
    .then(async (decision) => {
      if (!decision.ok) {
        getLogger().info(
          { socketId: socket.id, kind: recipients.kindOf(room), reason: decision.reason },
          'socket.room.join_refused',
        );
        ack?.({ ok: false, reason: decision.reason });
        return;
      }
      if (!socket.connected) return;
      await socket.join(room);
      getLogger().debug({ socketId: socket.id, room }, 'socket.room.joined');
      ack?.({ ok: true });
    })
    .catch((error: unknown) => {
      getLogger().warn({ err: error, socketId: socket.id }, 'socket.room.join_failed');
      ack?.({ ok: false, reason: 'unavailable' });
    });
}

function leaveRoom(socket: Socket, room: string): void {
  const done = (): void => {
    getLogger().debug({ socketId: socket.id, room }, 'socket.room.left');
  };
  const result = socket.leave(room);
  if (!(result instanceof Promise)) {
    done();
    return;
  }
  void result.then(done, (error: unknown) => {
    getLogger().warn({ err: error, socketId: socket.id, room }, 'socket.room.leave_failed');
  });
}
