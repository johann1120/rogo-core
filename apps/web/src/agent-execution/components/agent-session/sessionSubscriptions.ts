// A tab's subscriptions to session rooms, over its one shared socket
// (_plans/mvp-rework/02-base-conversation.md, S3).
//
// Before this, every `useSession` joined and left the key's room on its own, and every one heard
// every event on the socket: two hooks on one ticket (the CR page's StepActions and CrLiveView) or
// two follow-ups in one retro conversation meant the first to unmount sent a leave that took the
// whole tab out of the room, and the other went deaf. Here:
//
//   - **Counted.** The first subscriber to a key joins its room, the last one out leaves it; the
//     shape `followInFlightRoom` already has (`dispatch/lib/inFlightClient.ts`).
//   - **Dispatched by key.** An event reaches only the subscribers of `event.ticketId`.
//   - **Acknowledged.** The join carries an ack (02 A3): `{ ok: true }` once the socket is in the
//     room and caught up. Every steer — a message, answers, a permission, an interrupt — waits for
//     it, because the server drops steering from a socket not yet in the room. A denied ack is the
//     action's error (`JoinRefusedError`).
//   - **Ready.** On every ok ack — the first join and each reconnect's rejoin — each subscriber's
//     `onReady` runs, so a follower reads what it missed over REST (no durable publication: the
//     read is the catch-up). A subscriber that arrives on a key already in the room is told at once.

import type { SessionEvent } from '@rogo/api-schemas';
import type { Socket } from 'socket.io-client';
import {
  ROOM_REFUSED,
  type RoomRefusal,
  type RoomRejoin,
  roomRejoin,
} from '@/shared/lib/roomRefusal';

// Wire names (agent-session Phase A). The room is implied by the key: the server derives
// `agent-session:<key>`.
export const SESSION_EVENT = 'agent-session:event';
export const SESSION_JOIN = 'agent-session:join';
export const SESSION_LEAVE = 'agent-session:leave';
export const SESSION_STEER = 'agent-session:client';
export const SESSION_ROOM_PREFIX = 'agent-session:';

// How long a steer waits for the room before it gives up and keeps the text.
export const JOIN_ACK_TIMEOUT_MS = 10_000;

type JoinAck = { ok: true } | { ok: false; reason: string };

// The join was refused (not allowed, or it failed): the steer that waited on it was not sent.
export class JoinRefusedError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'JoinRefusedError';
  }
}

export interface SessionSubscriber {
  readonly onEvent: (event: SessionEvent) => void;
  // Every ok ack: the first join, each reconnect, and at once for a late subscriber.
  readonly onReady?: () => void;
  // The socket's state as far as this key goes: joined (true) or dropped (false).
  readonly onConnection?: (connected: boolean) => void;
  // The highest seq this subscriber already has; the join asks for what comes after the lowest.
  readonly lastSeq?: () => number;
  readonly correlationId?: () => string | undefined;
}

export interface SessionSubscription {
  readonly rejoin: () => void;
  // Emit a steering message for the key once the socket is in its room. Rejects with
  // `JoinRefusedError` on a denied join or a join that never came back.
  readonly steer: (message: Record<string, unknown>) => Promise<void>;
  // This subscriber is done; the last one out leaves the room.
  readonly release: () => void;
}

interface Waiter {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

interface RoomEntry {
  readonly subscribers: Set<SessionSubscriber>;
  state: 'idle' | 'joining' | 'ready' | 'refused';
  refusal: string | null;
  waiters: Waiter[];
  // Bumped on every join, so an ack that comes back for an older join is ignored.
  attempt: number;
  // The server refused a delivery: joins again, a bounded number of times, until one is acked ok.
  recovering: boolean;
  readonly rejoin: RoomRejoin;
}

// One hub per socket object: its listeners and its rooms.
class SessionHub {
  private readonly rooms = new Map<string, RoomEntry>();

  constructor(private readonly socket: Socket) {
    socket.on(SESSION_EVENT, (event: SessionEvent) => {
      this.dispatch(event);
    });
    socket.on('connect', () => {
      for (const key of this.rooms.keys()) this.join(key);
    });
    socket.on('disconnect', () => {
      this.dropAll();
    });
    socket.on(ROOM_REFUSED, (refusal: RoomRefusal) => {
      this.refused(refusal);
    });
  }

  subscribe(key: string, subscriber: SessionSubscriber): SessionSubscription {
    let entry = this.rooms.get(key);
    if (entry === undefined) {
      entry = {
        subscribers: new Set(),
        state: 'idle',
        refusal: null,
        waiters: [],
        attempt: 0,
        recovering: false,
        rejoin: roomRejoin(() => {
          this.join(key);
        }),
      };
      this.rooms.set(key, entry);
    }
    entry.subscribers.add(subscriber);
    if (entry.state === 'ready') {
      subscriber.onConnection?.(true);
      // Already in the room: what it missed before it came is read now, off this call.
      queueMicrotask(() => {
        if (this.rooms.get(key)?.subscribers.has(subscriber) === true) subscriber.onReady?.();
      });
    } else if (entry.state !== 'joining') {
      this.join(key);
    }
    if (!this.socket.connected) this.socket.connect();
    let released = false;
    return {
      rejoin: () => {
        if (!released && this.socket.connected && entry.state === 'ready') this.join(key);
      },
      steer: (message) => this.steer(key, message),
      release: () => {
        if (released) return;
        released = true;
        this.release(key, subscriber);
      },
    };
  }

  private join(key: string): void {
    const entry = this.rooms.get(key);
    if (entry === undefined) return;
    // Not connected: the `connect` listener joins every held room.
    if (!this.socket.connected) {
      entry.state = 'idle';
      return;
    }
    entry.state = 'joining';
    entry.attempt += 1;
    const attempt = entry.attempt;
    const lastSeq = lowestCursor(entry);
    const correlationId = firstDefined(entry, (s) => s.correlationId?.());
    for (const subscriber of entry.subscribers) subscriber.onConnection?.(true);
    this.socket.emit(
      SESSION_JOIN,
      {
        ticketId: key,
        ...(correlationId !== undefined && { correlationId }),
        ...(lastSeq > 0 && { lastSeq }),
      },
      (ack: JoinAck) => {
        this.acked(key, attempt, ack);
      },
    );
  }

  private acked(key: string, attempt: number, ack: JoinAck): void {
    const entry = this.rooms.get(key);
    if (entry?.attempt !== attempt) return;
    const waiters = entry.waiters;
    entry.waiters = [];
    if (ack.ok) {
      entry.state = 'ready';
      entry.refusal = null;
      entry.recovering = false;
      entry.rejoin.joined();
      for (const waiter of waiters) waiter.resolve();
      for (const subscriber of entry.subscribers) subscriber.onReady?.();
      return;
    }
    entry.state = 'refused';
    entry.refusal = ack.reason;
    for (const waiter of waiters) waiter.reject(new JoinRefusedError(ack.reason));
    if (entry.recovering && !entry.rejoin.refused()) entry.recovering = false;
  }

  // The server took this socket out of the key's room (its delivery check refused it): the entry
  // is no longer ready, and the room is joined again. The ok ack's `onReady` is the catch-up.
  private refused(refusal: RoomRefusal): void {
    if (!refusal.room.startsWith(SESSION_ROOM_PREFIX)) return;
    const key = refusal.room.slice(SESSION_ROOM_PREFIX.length);
    const entry = this.rooms.get(key);
    if (entry === undefined) return;
    entry.state = 'idle';
    entry.refusal = refusal.reason;
    entry.recovering = true;
    entry.rejoin.joined();
    this.join(key);
  }

  private async steer(key: string, message: Record<string, unknown>): Promise<void> {
    await this.inRoom(key);
    this.socket.emit(SESSION_STEER, { ticketId: key, ...message });
  }

  // Resolves once the socket is in the key's room. A refused room is asked again: whatever refused
  // it (a ticket not yet pending, a dropped connection) may have changed.
  private inRoom(key: string): Promise<void> {
    const entry = this.rooms.get(key);
    if (entry === undefined)
      return Promise.reject(new JoinRefusedError('not following this session'));
    if (entry.state === 'ready') return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.waiters = entry.waiters.filter((w) => w !== waiter);
        reject(new JoinRefusedError('could not reach the session; try again'));
      }, JOIN_ACK_TIMEOUT_MS);
      const waiter: Waiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      entry.waiters.push(waiter);
      if (entry.state === 'refused') this.join(key);
    });
  }

  private release(key: string, subscriber: SessionSubscriber): void {
    const entry = this.rooms.get(key);
    if (entry === undefined) return;
    entry.subscribers.delete(subscriber);
    if (entry.subscribers.size > 0) return;
    this.rooms.delete(key);
    entry.rejoin.stop();
    for (const waiter of entry.waiters) waiter.reject(new JoinRefusedError('stopped following'));
    this.socket.emit(SESSION_LEAVE, { ticketId: key });
  }

  private dispatch(event: SessionEvent): void {
    const entry = this.rooms.get(event.ticketId);
    if (entry === undefined) return;
    for (const subscriber of entry.subscribers) subscriber.onEvent(event);
  }

  // The socket dropped: every room is out until the reconnect's rejoin is acknowledged. Waiters
  // keep waiting (their timeout still runs); the rejoin resolves them.
  private dropAll(): void {
    for (const entry of this.rooms.values()) {
      entry.state = 'idle';
      entry.attempt += 1;
      entry.rejoin.stop();
      for (const subscriber of entry.subscribers) subscriber.onConnection?.(false);
    }
  }
}

function lowestCursor(entry: RoomEntry): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (const subscriber of entry.subscribers) {
    lowest = Math.min(lowest, subscriber.lastSeq?.() ?? 0);
  }
  return Number.isFinite(lowest) ? lowest : 0;
}

function firstDefined(
  entry: RoomEntry,
  read: (subscriber: SessionSubscriber) => string | undefined,
): string | undefined {
  for (const subscriber of entry.subscribers) {
    const value = read(subscriber);
    if (value !== undefined) return value;
  }
  return undefined;
}

let hubs = new WeakMap<Socket, SessionHub>();

// Follow a key's room on the tab's socket.
export function subscribeSession(
  socket: Socket,
  key: string,
  subscriber: SessionSubscriber,
): SessionSubscription {
  let hub = hubs.get(socket);
  if (hub === undefined) {
    hub = new SessionHub(socket);
    hubs.set(socket, hub);
  }
  return hub.subscribe(key, subscriber);
}

// Specs only: forget every hub, as a fresh tab would have none (a mocked socket keeps its object
// across specs while its listeners are cleared).
export function resetSessionSubscriptions(): void {
  hubs = new WeakMap();
}
