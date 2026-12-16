import type { Server, Socket } from 'socket.io';
import { getLogger } from '../../../../logger.js';
import { getActors } from '../../../../organization/core/ports/Actors.port.js';
import {
  decisionFor,
  getGrants,
  recordDecision,
  withGrantView,
} from '../../../../organization/core/ports/Grants.port.js';
import { getSubjectCustomers } from '../../../../platform/core/ports/SubjectCustomers.port.js';
import type { SocketData } from './socketAuthMiddleware.js';

export async function mayReceive(socket: Socket, room: string): Promise<boolean> {
  const user = (socket.data as SocketData).user;
  if (!user) return false;
  const actor = await getActors().resolve(user.sub);
  if (actor.kind !== 'person') return false;
  const view = await getGrants().read(actor.sub);
  const allowed = (status: 200 | 403 | 404) => recordDecision(status, actor.personId) === 200;
  if (room === 'user:' + actor.sub)
    return allowed(await decisionFor(view, 'rogo.admin', 'everything'));
  if (room.startsWith('in-flight:'))
    return allowed(
      await decisionFor(view, 'work.view', { customerId: room.slice('in-flight:'.length) }),
    );
  if (!room.startsWith('cr:')) return false;
  return withGrantView(actor.sub, view, async () =>
    allowed(
      await decisionFor(
        view,
        'cr.view',
        await getSubjectCustomers().placeOf('changeRequestId', room.slice(3)),
      ),
    ),
  );
}

type Check = (socket: Socket, room: string) => Promise<boolean>;

export class RoomDelivery {
  private readonly pending = new Map<string, Promise<void>>();
  constructor(
    private readonly io: Server,
    private readonly check: Check = mayReceive,
  ) {}
  emit(room: string, name: string, payload: unknown): void {
    const members = [...(this.io.sockets.adapter.rooms.get(room) ?? [])];
    if (members.length === 0) return;
    const send = async () => {
      await Promise.allSettled(
        members.map(async (id) => {
          const socket = this.io.sockets.sockets.get(id);
          if (!socket?.rooms.has(room)) return;
          const allowed = await this.check(socket, room).catch((error: unknown) => {
            getLogger().warn({ err: error }, 'socket.access.failed');
            return false;
          });
          if (!allowed) await socket.leave(room);
          else if (socket.rooms.has(room)) socket.emit(name, payload);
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
