import type { Socket } from 'socket.io-client';

export const ROOM_REFUSED = 'room.refused';

export interface RoomRefusal {
  readonly room: string;
  readonly kind: string;
  readonly reason: string;
}

export type RoomJoinAck = { ok: true } | { ok: false; reason: string } | undefined;

export const REJOIN_DELAYS_MS: readonly number[] = [1000, 3000, 10_000];

export function joinRefused(ack: RoomJoinAck): boolean {
  return ack?.ok === false;
}

export interface RoomRejoin {
  refused(): boolean;
  joined(): void;
  stop(): void;
}

export function roomRejoin(
  join: () => void,
  delays: readonly number[] = REJOIN_DELAYS_MS,
): RoomRejoin {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    refused: () => {
      clear();
      const delay = delays.at(attempt);
      if (delay === undefined) return false;
      attempt += 1;
      timer = setTimeout(() => {
        timer = null;
        join();
      }, delay);
      return true;
    },
    joined: () => {
      clear();
      attempt = 0;
    },
    stop: clear,
  };
}

export function onRoomRefused(
  socket: Socket,
  room: string,
  handle: (refusal: RoomRefusal) => void,
): () => void {
  const listener = (refusal: RoomRefusal): void => {
    if (refusal.room === room) handle(refusal);
  };
  socket.on(ROOM_REFUSED, listener);
  return () => {
    socket.off(ROOM_REFUSED, listener);
  };
}
