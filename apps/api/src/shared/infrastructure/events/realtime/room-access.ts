import type { Server, Socket } from 'socket.io';
import { getLogger } from '../../../../logger.js';
import { getActors } from '../../../../organization/core/ports/Actors.port.js';
import {
  decisionFor,
  getGrants,
  recordDecision,
} from '../../../../organization/core/ports/Grants.port.js';
import { getSubjectCustomers } from '../../../../platform/core/ports/SubjectCustomers.port.js';
import type { SocketData } from './socketAuthMiddleware.js';

export const ROOM_REFUSED = 'room.refused';

export type RoomKind = 'user' | 'in-flight' | 'cr' | 'agent-session' | 'unknown';
export type RefusalReason = 'denied' | 'unavailable';
export type RecipientDecision =
  | { ok: true }
  | { ok: false; reason: RefusalReason; detail?: string };

export interface RoomRefusal {
  room: string;
  kind: RoomKind;
  reason: RefusalReason;
}

export type RoomMoment = 'join' | 'delivery';

export type SessionRoomCheck = (input: {
  ticketId: string;
  user: { sub: string } | undefined;
  moment: RoomMoment;
}) => Promise<{ ok: true } | { ok: false; reason: string; unavailable?: true }>;

export interface SessionRooms {
  prefix: string;
  check: SessionRoomCheck;
}

export interface Recipients {
  kindOf(room: string): RoomKind;
  decide(socket: Socket, room: string, moment: RoomMoment): Promise<RecipientDecision>;
}

const DENIED = { ok: false, reason: 'denied' } as const;

export class RecipientAccess implements Recipients {
  constructor(private readonly sessions?: SessionRooms) {}

  kindOf(room: string): RoomKind {
    if (this.sessions !== undefined && room.startsWith(this.sessions.prefix))
      return 'agent-session';
    if (room.startsWith('user:')) return 'user';
    if (room.startsWith('in-flight:')) return 'in-flight';
    if (room.startsWith('cr:')) return 'cr';
    return 'unknown';
  }

  async decide(socket: Socket, room: string, moment: RoomMoment): Promise<RecipientDecision> {
    try {
      return await this.decided(socket, room, moment);
    } catch (error) {
      getLogger().warn(
        { err: error, socketId: socket.id, kind: this.kindOf(room) },
        'socket.access.failed',
      );
      return { ok: false, reason: 'unavailable' };
    }
  }

  async mayReceive(socket: Socket, room: string): Promise<boolean> {
    const decision = await this.decide(socket, room, 'delivery');
    return decision.ok;
  }

  private async decided(
    socket: Socket,
    room: string,
    moment: RoomMoment,
  ): Promise<RecipientDecision> {
    const user = (socket.data as SocketData).user;
    const kind = this.kindOf(room);
    if (kind === 'agent-session' && this.sessions !== undefined) {
      const ticketId = room.slice(this.sessions.prefix.length);
      const decision = await this.sessions.check({ ticketId, user, moment });
      if (decision.ok) return decision;
      return {
        ok: false,
        reason: decision.unavailable ? 'unavailable' : 'denied',
        detail: decision.reason,
      };
    }
    if (!user || kind === 'unknown') return DENIED;
    const actor = await getActors().resolve(user.sub);
    if (actor.kind !== 'person') return DENIED;
    const view = await getGrants().read(actor.sub);
    const decided = (status: 200 | 403 | 404): RecipientDecision =>
      recordDecision(status, actor.personId) === 200 ? { ok: true } : DENIED;
    if (kind === 'user')
      return room === `user:${actor.sub}`
        ? decided(await decisionFor(view, 'rogo.admin', 'everything'))
        : DENIED;
    if (kind === 'in-flight')
      return decided(
        await decisionFor(view, 'work.view', { customerId: room.slice('in-flight:'.length) }),
      );
    return decided(
      await decisionFor(
        view,
        'cr.view',
        await getSubjectCustomers().placeOf('changeRequestId', room.slice('cr:'.length)),
      ),
    );
  }
}

export function refuseRoom(
  socket: Socket,
  room: string,
  kind: RoomKind,
  reason: RefusalReason,
): void {
  const refusal: RoomRefusal = { room, kind, reason };
  socket.emit(ROOM_REFUSED, refusal);
}

export class RoomDelivery {
  private readonly pending = new Map<string, Promise<void>>();
  constructor(
    private readonly io: Server,
    private readonly recipients: Recipients,
  ) {}
  emit(room: string, name: string, payload: unknown): void {
    const members = [...(this.io.sockets.adapter.rooms.get(room) ?? [])];
    if (members.length === 0) return;
    const send = async () => {
      await Promise.allSettled(
        members.map(async (id) => {
          const socket = this.io.sockets.sockets.get(id);
          if (!socket?.rooms.has(room)) return;
          const decision = await this.recipients.decide(socket, room, 'delivery');
          if (decision.ok) {
            if (socket.rooms.has(room)) socket.emit(name, payload);
            return;
          }
          await socket.leave(room);
          const kind = this.recipients.kindOf(room);
          getLogger().warn(
            { socketId: socket.id, kind, reason: decision.reason },
            'realtime.delivery.refused',
          );
          refuseRoom(socket, room, kind, decision.reason);
        }),
      );
    };
    const task = (this.pending.get(room) ?? Promise.resolve()).then(send);
    this.pending.set(room, task);
    void task.then(() => {
      if (this.pending.get(room) === task) this.pending.delete(room);
    });
  }
  end(room: string): void {
    const leave = () => {
      this.io.in(room).socketsLeave(room);
    };
    const pending = this.pending.get(room);
    if (pending) void pending.then(leave);
    else leave();
  }
}
