// Thin Socket.io adapter behind IRealtimeBroadcaster. The fan-out consumer
// depends on the port; nothing else in the codebase touches Socket.io
// types — that's the DIP boundary (P6-D13).

import type { Server as SocketIOServer } from 'socket.io';
import type { IRealtimeBroadcaster } from '../../../core/ports/RealtimeBroadcaster.port.js';
import { type Recipients, RoomDelivery } from './room-access.js';

export class SocketIORealtimeBroadcaster implements IRealtimeBroadcaster {
  private readonly delivery: RoomDelivery;
  constructor(
    private readonly io: SocketIOServer,
    recipients: Recipients,
  ) {
    this.delivery = new RoomDelivery(io, recipients);
  }

  broadcastToCr(crId: string, name: string, payload: unknown): void {
    this.delivery.emit(`cr:${crId}`, name, payload);
  }

  broadcastToUser(userId: string, name: string, payload: unknown): void {
    this.delivery.emit(`user:${userId}`, name, payload);
  }

  broadcastToCustomer(customerId: string, name: string, payload: unknown): void {
    this.delivery.emit(`in-flight:${customerId}`, name, payload);
  }

  roomMemberCount(crId: string): number {
    return this.io.sockets.adapter.rooms.get(`cr:${crId}`)?.size ?? 0;
  }
}
