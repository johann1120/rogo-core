// Creates the Socket.io server, attaches it to the shared http.Server,
// installs auth + room handlers. Returns the io instance so callers can
// build the IRealtimeBroadcaster adapter and run the shutdown chain.

import type { Server as HttpServer } from 'node:http';

import { type Socket, Server as SocketIOServer } from 'socket.io';
import { env } from '../../../../env.js';
import { getLogger } from '../../../../logger.js';
import { mayReceive } from './room-access.js';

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

export function createSocketIOServer(
  httpServer: HttpServer,
  verifier: SocketAuthVerifier,
  ping: SocketIOPing,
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

  io.on('connection', (socket) => {
    const data = socket.data as SocketData;
    log.info({ socketId: socket.id, userId: data.user?.sub }, 'socket.connected');

    // Phase 10 — auto-join the user room so notification pushes
    // (broadcastToUser) reach this connection without an explicit subscribe.
    if (typeof data.user?.sub === 'string') roomChange(socket, 'join', `user:${data.user.sub}`);

    // The join is ACKNOWLEDGED once the socket is in the room, so a client
    // can order its replay after it: an event fanned out before the join
    // reaches nobody, and one archived after the replay read is missed —
    // the client closes that gap by replaying only once the join is real.
    socket.on('join:cr', (payload: RoomPayload, ack?: () => void) => {
      if (typeof payload.crId !== 'string') return;
      roomChange(socket, 'join', `cr:${payload.crId}`, typeof ack === 'function' ? ack : undefined);
    });
    socket.on('leave:cr', (payload: RoomPayload) => {
      if (typeof payload.crId === 'string') roomChange(socket, 'leave', `cr:${payload.crId}`);
    });

    socket.on('join:in-flight', (payload: CustomerRoomPayload, ack?: () => void) => {
      if (typeof payload.customerId !== 'string') return;
      roomChange(
        socket,
        'join',
        `in-flight:${payload.customerId}`,
        typeof ack === 'function' ? ack : undefined,
      );
    });
    socket.on('leave:in-flight', (payload: CustomerRoomPayload) => {
      if (typeof payload.customerId === 'string') {
        roomChange(socket, 'leave', `in-flight:${payload.customerId}`);
      }
    });

    socket.on('disconnect', (reason) => {
      log.info({ socketId: socket.id, reason }, 'socket.disconnected');
    });
  });

  log.info({ pingIntervalMs: ping.intervalMs }, 'socket.io.started');
  return { io };
}

// A room joined or left: at debug when done, then the ack (a join's) — a join's ack waits for it,
// so a client orders its replay after it. A join or leave that failed is logged and never acked:
// with an adapter that can reject (Redis), an unhandled rejection would end the process
// (run-logging 15.3).
function roomChange(
  socket: Socket,
  change: 'join' | 'leave',
  room: string,
  ack?: () => void,
): void {
  const done = (): void => {
    getLogger().debug(
      { socketId: socket.id, room },
      `socket.room.${change === 'join' ? 'joined' : 'left'}`,
    );
    ack?.();
  };
  if (change === 'join') {
    void mayReceive(socket, room)
      .then(async (allowed) => {
        if (!allowed || !socket.connected) return;
        await socket.join(room);
        done();
      })
      .catch(() => {
        getLogger().warn({ socketId: socket.id }, 'socket.room.join_failed');
      });
    return;
  }
  const result = socket.leave(room);
  if (!(result instanceof Promise)) {
    done();
    return;
  }
  void result.then(done, (error: unknown) => {
    getLogger().warn({ err: error, socketId: socket.id, room }, `socket.room.${change}_failed`);
  });
}
